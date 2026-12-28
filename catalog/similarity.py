"""ListenBrainz artist similarity as a separate, versioned reference dataset.

ListenBrainz publishes no bulk similarity file, so the dataset is built from its official endpoint, one artist
per request. Seeds come from public popularity alone. A private history never shapes a request. Planning,
status, loading and scoring are offline. Acquisition needs the digest of a reviewed plan.

Layout under the public catalog directory:
    similarity/work/<plan>/answers.ndjson       every raw answer, resumable
    similarity/datasets/<version>/              edges.parquet, lookups.parquet, manifest.json
    similarity/current.json                     moves last, so readers never see a partial dataset
"""
from __future__ import annotations

import fcntl
import hashlib
import json
import os
import shutil
import time
import urllib.error
import urllib.request
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path
from typing import Iterator

import duckdb
import pyarrow as pa
import pyarrow.parquet as pq

from .config import MIN_FREE_DISK_GIB, USER_AGENT
from .storage import LocalCatalogStore, atomic_write_json, ensure_safe_subpath, free_disk_gib, sha256_file

ENDPOINT = "https://labs.api.listenbrainz.org/similar-artists/json"
ALGORITHM = "session_based_days_7500_session_300_contribution_5_threshold_10_limit_100_filter_True_skip_30"
DATASET_VERSION = 2
UNIVERSE_VERSION = "public-waves-v2"
DEFAULT_ARTISTS = 20_000
# The endpoint keeps far more than its default 100 rows for well-known artists. 500 covers most artists completely.
NEIGHBORS = 500
# ListenBrainz allows one call per second for each application. Measured between request starts.
MIN_INTERVAL = 1.1
MAX_TRIES = 3
MAX_CONSECUTIVE_ERRORS = 6
MAX_FAILED_SHARE = 0.01
MAX_BYTES = 8_000_000
# Measured on 2026-12-25 with 100 public artists.
OBSERVED_SECONDS, OBSERVED_BYTES = 1.2, 45_000

LICENSE = {
    "stated": "CC0-1.0",
    "stated_by": "https://blog.metabrainz.org/?p=12333",
    "treated_as": "noncommercial",
    "reason": "LB-2099 says similarity endpoints include MLHD+ data, which allows only noncommercial use. The public "
              "source computes artist similarity from ListenBrainz listens alone. Use privately until this is settled.",
}
EDGE_SCHEMA = pa.schema([
    ("source_mbid", pa.string()), ("related_mbid", pa.string()), ("rank", pa.int32()), ("score", pa.int32()),
    ("redirected", pa.bool_()),
])
LOOKUP_SCHEMA = pa.schema([
    ("source_mbid", pa.string()), ("status", pa.string()), ("neighbors", pa.int32()), ("truncated", pa.bool_()),
    ("wave", pa.int8()), ("fetched_at_utc", pa.string()), ("error", pa.string()),
])


def public_universe(con: duckdb.DuckDBPyConnection, limit: int) -> list[str]:
    """Rank artists by ratings, genre votes and catalog size. Uses no listening history."""
    return [row[0] for row in con.execute("""
        WITH releases AS (
            SELECT n.artist, count(*) n FROM mb_core.artist_credit_name n
            JOIN mb_core.release_group g ON g.artist_credit = n.artist_credit GROUP BY 1
        ), votes AS (SELECT artist_id, sum(vote_count) v FROM ref.artist_genres WHERE vote_count > 0 GROUP BY 1)
        SELECT a.gid::VARCHAR FROM mb_core.artist a JOIN mb_derived.artist_meta m ON m.id = a.id
        LEFT JOIN votes ON votes.artist_id = a.id LEFT JOIN releases r ON r.artist = a.id
        ORDER BY 2 * ln(1 + coalesce(m.rating_count, 0)) + ln(1 + coalesce(v, 0)) + 0.5 * ln(1 + coalesce(n, 0)) DESC, a.id
        LIMIT ?
    """, [limit]).fetchall()]


def wave_ends(artists: int) -> list[int]:
    """MusicBrainz popularity opens. Later waves follow artists that appear in the most public answers so far."""
    return sorted({max(1, artists * 2 // 5), max(1, artists * 7 // 10), artists})


def make_plan(store: LocalCatalogStore, artists: int = DEFAULT_ARTISTS) -> tuple[dict, list[str]]:
    snapshot = store.read_latest_snapshot_id()
    if not snapshot:
        raise ValueError("Missing validated catalog")
    ends = wave_ends(artists)
    with duckdb.connect(str(store.root / "duckdb" / snapshot / "catalog.duckdb"), read_only=True) as con:
        first = public_universe(con, ends[0])
    plan = {
        "dataset_version": DATASET_VERSION, "endpoint": ENDPOINT, "algorithm": ALGORITHM, "neighbors": NEIGHBORS,
        "universe": UNIVERSE_VERSION, "snapshot_id": snapshot, "requests": artists, "wave_ends": ends,
        "first_wave_sha256": hashlib.sha256("\n".join(first).encode()).hexdigest(), "user_agent": USER_AGENT,
    }
    digest = hashlib.sha256(json.dumps(plan, sort_keys=True).encode()).hexdigest()
    return {
        **plan, "plan_digest": digest,
        "estimate": {
            "hours": round(artists * max(MIN_INTERVAL, OBSERVED_SECONDS) / 3600, 1),
            "transfer_mb": round(artists * OBSERVED_BYTES / 1e6),
            "sends": "Public artist MBIDs chosen by public popularity, one per request. No listening data.",
        },
    }, first


def fetch(mbid: str) -> bytes:
    # One artist per request. With several, the endpoint credits a shared neighbor to only one of them.
    body = json.dumps([{"artist_mbids": [mbid], "algorithm": ALGORITHM}]).encode()
    request = urllib.request.Request(f"{ENDPOINT}?count={NEIGHBORS}", body,
                                     {"Content-Type": "application/json", "User-Agent": USER_AGENT})
    with urllib.request.urlopen(request, timeout=60) as response:
        data = response.read(MAX_BYTES + 1)
    if len(data) > MAX_BYTES:
        raise ValueError("Unexpectedly large similarity response")
    return data


def parse(mbid: str, data: bytes) -> list[list]:
    """Rows of related artist, raw score and, for a merged artist, 1. Provider order is kept."""
    rows = json.loads(data)
    # A neighbor that has since been merged comes back under its new MBID and without a reference.
    if not isinstance(rows, list) or any(row["reference_mbid"] not in (mbid, None) for row in rows):
        raise ValueError("Unexpected similarity response")
    best: dict[str, list] = {}
    for row in rows:
        key, score = row["artist_mbid"], int(row["score"])
        if not key or key == mbid or score <= 0:
            continue
        if key not in best or score > best[key][1]:
            best[key] = [key, score] if row["reference_mbid"] else [key, score, 1]
    return sorted(best.values(), key=lambda row: (-row[1], row[0]))


def read_answers(path: Path, before_wave: int | None = None) -> Iterator[dict]:
    """The last answer for each artist wins. A crash can leave one unfinished line, which is dropped."""
    if not path.exists():
        return
    last: dict[str, int] = {}
    with path.open("rb") as file:
        offset = 0
        for line in file:
            if line.endswith(b"\n"):
                row = json.loads(line)
                # Later retries do not change the public answers used to plan an earlier wave.
                if before_wave is not None and row["wave"] >= before_wave:
                    break
                last[row["mbid"]] = offset
            offset += len(line)
        for start in last.values():
            file.seek(start)
            yield json.loads(file.readline())


def trim_unfinished(path: Path) -> None:
    if not path.exists() or not path.stat().st_size:
        return
    data = path.read_bytes()
    if not data.endswith(b"\n"):
        with path.open("r+b") as file:
            file.truncate(data.rfind(b"\n") + 1)


def next_wave(answers: Path, size: int, previous: set[str], wave: int) -> list[str]:
    """Artists seen beside the most seeds, using only public answers already received."""
    lists: Counter[str] = Counter()
    for row in read_answers(answers, wave):
        if row["mbid"] not in previous:
            continue
        lists.update(item[0] for item in row.get("rows", []))
    ranked = sorted((key for key in lists if key not in previous), key=lambda key: (-lists[key], key))
    return ranked[:size]


def _now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def acquire(store: LocalCatalogStore, approve: str, artists: int = DEFAULT_ARTISTS, limit: int | None = None,
            get=fetch, sleep=time.sleep, clock=time.monotonic, log=lambda text: None) -> dict:
    """Resume from the answers already saved. Stop on repeated errors and publish only a complete plan."""
    plan, first = make_plan(store, artists)
    if approve != plan["plan_digest"]:
        raise PermissionError("Pass the digest of the reviewed plan with --approve")
    if free_disk_gib(store.root) < MIN_FREE_DISK_GIB:
        raise OSError("Insufficient free disk space")
    work = ensure_safe_subpath(store.root, f"similarity/work/{plan['plan_digest'][:16]}")
    work.mkdir(parents=True, exist_ok=True)
    answers = work / "answers.ndjson"
    with (work / "lock").open("w") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise RuntimeError("Another process is already acquiring this plan") from None
        atomic_write_json(work / "plan.json", {k: v for k, v in plan.items() if k != "estimate"})
        trim_unfinished(answers)
        done = {row["mbid"]: row["status"] for row in read_answers(answers)}
        budget = [limit if limit is not None else artists + len(done)]
        errors = [0]
        due = [0.0]

        def ask(mbid: str, wave: int) -> dict:
            for attempt in range(1, MAX_TRIES + 1):
                sleep(max(0.0, due[0] - clock()))
                due[0] = clock() + MIN_INTERVAL
                try:
                    rows = parse(mbid, get(mbid))
                    errors[0] = 0
                    return {"mbid": mbid, "status": "ok" if rows else "empty", "wave": wave, "at": _now(), "rows": rows}
                except (urllib.error.URLError, TimeoutError, ConnectionError) as error:
                    errors[0] += 1
                    code = getattr(error, "code", None)
                    # A refusal is an instruction to stop, never something to work around.
                    if errors[0] >= MAX_CONSECUTIVE_ERRORS or (code and code < 500 and code != 429):
                        raise
                    after = getattr(error, "headers", None) and error.headers.get("Retry-After")
                    sleep(min(900.0, float(after)) if after and after.isdigit() else 5.0 * 2 ** errors[0])
                    reason = f"status {code}" if code else type(error).__name__
                except (ValueError, KeyError, TypeError) as error:
                    # Record an unreadable answer and move on. Several in a row mean the endpoint has changed.
                    errors[0] += 1
                    if errors[0] >= MAX_CONSECUTIVE_ERRORS:
                        raise
                    reason = f"unreadable: {type(error).__name__}"
            return {"mbid": mbid, "status": "failed", "wave": wave, "at": _now(), "error": reason}

        with answers.open("a") as file:
            start = 0
            approved: set[str] = set()
            for wave, end in enumerate(plan["wave_ends"], 1):
                saved = work / f"wave-{wave}.json"
                # Recompute from approved earlier waves only. Never send arbitrary IDs from a resume file.
                seeds = first if wave == 1 else next_wave(answers, end - start, approved, wave)
                if len(set(seeds) - approved) != end - start or len(seeds) != end - start:
                    return {"complete": False, **_progress(done, artists)}
                if saved.exists() and json.loads(saved.read_text()) != seeds:
                    raise ValueError("Saved wave disagrees with the reviewed plan and public answers")
                if not saved.exists():
                    atomic_write_json(saved, seeds)
                approved.update(seeds)
                start = end
                for mbid in seeds:
                    if done.get(mbid) in ("ok", "empty"):
                        continue
                    if budget[0] <= 0:
                        return {"complete": False, **_progress(done, artists)}
                    row = ask(mbid, wave)
                    file.write(json.dumps(row, separators=(",", ":")) + "\n")
                    file.flush()
                    done[mbid] = row["status"]
                    budget[0] -= 1
                    if len(done) % 100 == 0:
                        os.fsync(file.fileno())
                        log(f"{_now()} {json.dumps(_progress(done, artists))}")
        if set(done) != approved or len(done) != plan["requests"]:
            raise ValueError("Unexpected answer set")
        failed = sum(status == "failed" for status in done.values())
        if failed > MAX_FAILED_SHARE * len(done):
            return {"complete": False, "retry": "Run the same command to ask again for failed artists", **_progress(done, artists)}
        return publish(store.root, plan, answers)


def _progress(done: dict[str, str], artists: int) -> dict:
    counts = Counter(done.values())
    return {"answered": len(done), "target": artists, "with_neighbors": counts["ok"], "empty": counts["empty"], "failed": counts["failed"]}


def status(store: LocalCatalogStore) -> dict:
    """Offline progress for every plan, plus the published dataset."""
    root = ensure_safe_subpath(store.root, "similarity")
    plans = {}
    for work in sorted(root.glob("work/*")):
        plan = json.loads((work / "plan.json").read_text())
        rows = {row["mbid"]: row for row in read_answers(work / "answers.ndjson")}
        latest = max((row["at"] for row in rows.values()), default=None)
        left = max(0, plan["requests"] - len(rows))
        plans[work.name] = {**_progress({k: v["status"] for k, v in rows.items()}, plan["requests"]),
                            "last_answer_utc": latest, "hours_left": round(left * OBSERVED_SECONDS / 3600, 1)}
    current = root / "current.json"
    return {"plans": plans, "published": json.loads(current.read_text())["dataset_id"] if current.exists() else None}


def publish(catalog: Path, plan: dict, answers: Path) -> dict:
    """Write an immutable dataset, verify it, then move the pointer."""
    root = ensure_safe_subpath(catalog, "similarity")
    (root / "datasets").mkdir(parents=True, exist_ok=True)
    rows = sorted(read_answers(answers), key=lambda row: row["mbid"])
    content = hashlib.sha256()
    source, related, rank, score, redirected = [], [], [], [], []
    for row in rows:
        content.update(json.dumps([row["mbid"], row["status"], row.get("rows", [])]).encode())
        for position, item in enumerate(row.get("rows", []), 1):
            source.append(row["mbid"])
            related.append(item[0])
            rank.append(position)
            score.append(item[1])
            redirected.append(len(item) > 2)
    dataset_id = f"lb-{content.hexdigest()[:16]}"
    edges = pa.table([source, related, rank, score, redirected], schema=EDGE_SCHEMA)
    lookups = pa.Table.from_pylist([{
        "source_mbid": row["mbid"], "status": row["status"], "neighbors": len(row.get("rows", [])),
        "truncated": len(row.get("rows", [])) >= plan["neighbors"], "wave": row["wave"], "fetched_at_utc": row["at"],
        "error": row.get("error"),
    } for row in rows], schema=LOOKUP_SCHEMA)
    target, temporary = root / "datasets" / dataset_id, root / "datasets" / f".{dataset_id}.tmp"
    if not target.exists():
        shutil.rmtree(temporary, ignore_errors=True)
        temporary.mkdir()
        for name, table in (("edges", edges), ("lookups", lookups)):
            pq.write_table(table, temporary / f"{name}.parquet", compression="zstd")
        manifest = {
            **{k: v for k, v in plan.items() if k != "estimate"}, "dataset_id": dataset_id, "provider": "ListenBrainz",
            "entity": "artist", "license": LICENSE, "published_at_utc": _now(),
            "acquired_utc": [min(row["at"] for row in rows), max(row["at"] for row in rows)],
            "counts": {"lookups": len(rows), "edges": len(source), **Counter(row["status"] for row in rows),
                       "truncated": sum(lookups["truncated"].to_pylist())},
            "files": {f"{name}.parquet": sha256_file(temporary / f"{name}.parquet") for name in ("edges", "lookups")},
            "semantics": "Raw scores count co-listening within sessions, capped per user. They grow with audience size and are "
                         "not probabilities. The provider keeps each artist's strongest pairs in one MBID order, and lists stop at "
                         "`neighbors`. A missing pair is unknown, not dissimilar.",
        }
        atomic_write_json(temporary / "manifest.json", manifest)
        temporary.replace(target)
    manifest = verify(root, dataset_id)
    atomic_write_json(root / "current.json", {"dataset_id": dataset_id, "manifest_sha256": sha256_file(target / "manifest.json")})
    return {"complete": True, "dataset_id": dataset_id, "counts": manifest["counts"]}


def verify(root: Path, dataset_id: str) -> dict:
    base = ensure_safe_subpath(root, f"datasets/{dataset_id}")
    manifest = json.loads((base / "manifest.json").read_text())
    if manifest["dataset_version"] != DATASET_VERSION or manifest["dataset_id"] != dataset_id:
        raise ValueError("Unsupported similarity dataset")
    if not isinstance(manifest["files"], dict) or set(manifest["files"]) != {"edges.parquet", "lookups.parquet"}:
        raise ValueError("Incomplete similarity dataset")
    for name, digest in manifest["files"].items():
        if sha256_file(ensure_safe_subpath(base, name)) != digest:
            raise ValueError("Altered similarity dataset")
    return manifest


def current_dataset(catalog: Path) -> tuple[Path, dict] | None:
    """The verified active dataset, or None when it is absent or damaged. Never contacts the provider."""
    try:
        root = ensure_safe_subpath(catalog, "similarity")
        pointer = json.loads(ensure_safe_subpath(root, "current.json").read_text())
        base = ensure_safe_subpath(root, f"datasets/{pointer['dataset_id']}")
        if sha256_file(base / "manifest.json") != pointer["manifest_sha256"]:
            return None
        return base, verify(root, pointer["dataset_id"])
    except (OSError, ValueError, KeyError, TypeError, EOFError):
        return None


# Chosen by the public evaluation in docs/similarity.md. Zero keeps raw popularity, 0.5 is cosine-like.
POPULARITY_ADJUSTMENT = 0.4
# Small raw scores are noisy, so they need more agreement before they count fully.
SUPPORT = 25
MAX_RANK = 100


def score_pairs(con: duckdb.DuckDBPyConnection, base: Path, adjustment: float = POPULARITY_ADJUSTMENT) -> None:
    """Create the temp table `pairs`, one row per observed unordered pair.

    Raw scores favor artists with large audiences. Discount both sides by their total observed co-listening,
    then rank again inside each artist's own list. `rank_a` is b's place in a's list, and is null when that
    list was not requested or stopped before b. Null means unknown.
    """
    edges = str(base / "edges.parquet").replace("'", "''")
    lookups = str(base / "lookups.parquet").replace("'", "''")
    con.execute(f"""
        CREATE OR REPLACE TEMP TABLE raw_edges AS
        SELECT e.source_mbid s, e.related_mbid r, e.score FROM read_parquet('{edges}') e
        JOIN read_parquet('{lookups}') l USING (source_mbid) WHERE l.status = 'ok'
    """)
    con.execute("""
        CREATE OR REPLACE TEMP TABLE reach AS
        SELECT key, max(total) total, max(degree) degree FROM (
            SELECT s key, sum(score) total, count(*) degree FROM raw_edges GROUP BY 1
            UNION ALL SELECT r, sum(score), count(*) FROM raw_edges GROUP BY 1) GROUP BY 1
    """)
    con.execute(f"""
        CREATE OR REPLACE TEMP TABLE pairs AS
        WITH directed AS (
            SELECT e.s, e.r, e.score, e.score / pow(x.total::DOUBLE * y.total, {adjustment}) * e.score / (e.score + {SUPPORT}) adjusted
            FROM raw_edges e JOIN reach x ON x.key = e.s JOIN reach y ON y.key = e.r
        ), ranked AS (
            SELECT *, row_number() OVER (PARTITION BY s ORDER BY adjusted DESC, r) place FROM directed
        )
        SELECT least(s, r) a, greatest(s, r) b, max(score) score,
               max(place) FILTER (s < r) rank_a, max(place) FILTER (s > r) rank_b
        FROM ranked GROUP BY 1, 2
    """)


def project_similarity(con: duckdb.DuckDBPyConnection, catalog: Path, artists: set[str]) -> dict | None:
    """Pairs in which both artists matter to a prepared library. None when no dataset is published."""
    found = current_dataset(catalog)
    if not found or not artists:
        return None
    base, manifest = found
    score_pairs(con, base)
    con.execute("CREATE OR REPLACE TEMP TABLE wanted AS SELECT unnest(?::VARCHAR[]) key", [sorted(artists)])
    rows = con.execute(f"""
        SELECT p.a, p.b, p.score, p.rank_a, p.rank_b FROM pairs p JOIN wanted x ON x.key = p.a JOIN wanted y ON y.key = p.b
        WHERE least(coalesce(p.rank_a, 999999), coalesce(p.rank_b, 999999)) <= {MAX_RANK} ORDER BY 1, 2
    """).fetchall()
    audience = con.execute("""
        SELECT key, place FROM (SELECT key, row_number() OVER (ORDER BY total DESC, key) place FROM reach) JOIN wanted USING (key) ORDER BY 1
    """).fetchall()
    return {"version": manifest["dataset_id"], "algorithm": manifest["algorithm"], "edges": rows, "audience": audience}
