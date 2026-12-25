"""Optional ListenBrainz artist-similarity cache. Planning is offline. Acquisition needs an approved plan.

ListenBrainz publishes no bulk similarity file, so the cache is built from its official dataset endpoint.
Artists are chosen from public MusicBrainz popularity alone. A private history never shapes a request.
"""
from __future__ import annotations

import gzip
import hashlib
import json
import math
import os
import time
import urllib.error
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

import duckdb

from .config import MIN_FREE_DISK_GIB
from .storage import LocalCatalogStore, atomic_write_json, ensure_safe_subpath, free_disk_gib, sha256_file

ENDPOINT = "https://labs.api.listenbrainz.org/similar-artists/json"
ALGORITHM = "session_based_days_7500_session_300_contribution_5_threshold_10_limit_100_filter_True_skip_30"
SIMILARITY_VERSION = 1
UNIVERSE_VERSION = "public-popularity-v1"
DEFAULT_ARTISTS = 20_000
MIN_INTERVAL = 1.0
MAX_CONSECUTIVE_ERRORS = 5
# Observed on 2026-12-25 for one public example artist, 100 neighbors.
OBSERVED_BYTES, OBSERVED_SECONDS = 21_500, 0.95
AGENT = "ListenomeCatalog/0.1.0"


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


def make_plan(store: LocalCatalogStore, artists: int = DEFAULT_ARTISTS) -> tuple[dict, list[str]]:
    snapshot = store.read_latest_snapshot_id()
    if not snapshot:
        raise ValueError("Missing validated catalog")
    with duckdb.connect(str(store.root / "duckdb" / snapshot / "catalog.duckdb"), read_only=True) as con:
        universe = public_universe(con, artists)
    plan = {
        "similarity_version": SIMILARITY_VERSION, "endpoint": ENDPOINT, "algorithm": ALGORITHM,
        "universe": UNIVERSE_VERSION, "snapshot_id": snapshot, "requests": len(universe),
        "universe_sha256": hashlib.sha256("\n".join(universe).encode()).hexdigest(),
    }
    digest = hashlib.sha256(json.dumps(plan, sort_keys=True).encode()).hexdigest()
    return {
        **plan, "plan_digest": digest,
        "estimate": {
            "hours": round(len(universe) * max(MIN_INTERVAL, OBSERVED_SECONDS) / 3600, 1),
            "transfer_mb": round(len(universe) * OBSERVED_BYTES / 1e6),
            "sends": "Public artist MBIDs chosen by public popularity, one per request. No listening data.",
        },
    }, universe


def fetch(mbid: str) -> list[dict]:
    # One artist per request. With several, the endpoint credits a shared neighbor to only one of them.
    body = json.dumps([{"artist_mbids": [mbid], "algorithm": ALGORITHM}]).encode()
    request = urllib.request.Request(ENDPOINT, body, {"Content-Type": "application/json", "User-Agent": AGENT})
    with urllib.request.urlopen(request, timeout=60) as response:
        return json.load(response)


def parse(mbid: str, rows: list[dict]) -> list[list]:
    if not isinstance(rows, list) or any(row["reference_mbid"] != mbid for row in rows):
        raise ValueError("Unexpected similarity response")
    pairs = {row["artist_mbid"]: int(row["score"]) for row in rows if row["artist_mbid"] and row["artist_mbid"] != mbid}
    return [[key, score] for key, score in sorted(pairs.items(), key=lambda x: (-x[1], x[0])) if score > 0]


def acquire(store: LocalCatalogStore, approve: str, artists: int = DEFAULT_ARTISTS, limit: int | None = None,
            get=fetch, sleep=time.sleep) -> dict:
    """Resume from the rows already saved. Stop on repeated errors and publish only a complete plan."""
    plan, universe = make_plan(store, artists)
    if approve != plan["plan_digest"]:
        raise PermissionError("Pass the digest of the reviewed plan with --approve")
    if free_disk_gib(store.root) < MIN_FREE_DISK_GIB:
        raise OSError("Insufficient free disk space")
    root = ensure_safe_subpath(store.root, "similarity")
    root.mkdir(exist_ok=True)
    partial = ensure_safe_subpath(root, f"partial-{plan['plan_digest'][:16]}.ndjson")
    done: dict[str, list] = {}
    if partial.exists():
        lines = partial.read_text().splitlines(keepends=True)
        # A crash can leave one unfinished line at the end. Drop it and ask again.
        if lines and not lines[-1].endswith("\n"):
            partial.write_text("".join(lines[:-1]))
            lines.pop()
        done = dict(json.loads(line) for line in lines)
    pending = [mbid for mbid in universe if mbid not in done][:limit]
    errors = 0
    with partial.open("a") as file:
        for mbid in pending:
            while True:
                try:
                    done[mbid] = parse(mbid, get(mbid))
                    errors = 0
                    break
                except (urllib.error.URLError, TimeoutError) as error:
                    errors += 1
                    code = getattr(error, "code", None)
                    if errors >= MAX_CONSECUTIVE_ERRORS or (code and code < 500 and code != 429):
                        raise
                    after = getattr(error, "headers", None) and error.headers.get("Retry-After")
                    sleep(min(300, float(after)) if after and after.isdigit() else 5 * 2 ** errors)
            file.write(json.dumps([mbid, done[mbid]]) + "\n")
            file.flush()
            os.fsync(file.fileno())
            sleep(MIN_INTERVAL)
    remaining = len(universe) - len(done)
    return {"complete": False, "remaining": remaining} if remaining else publish(root, plan, done)


def edges(neighbors: dict[str, list]) -> list[list]:
    """Turn raw co-listening counts into a relative strength from 0 to 1.

    Scores grow with an artist's audience. Divide by the strongest neighbor of the same seed, then
    discount artists who appear beside everybody. The strength orders evidence. It is not a probability.
    """
    seen: dict[str, int] = {}
    for rows in neighbors.values():
        for key, _ in rows:
            seen[key] = seen.get(key, 0) + 1
    scale = math.log(1 + len(neighbors))
    best: dict[tuple[str, str], list] = {}
    for seed, rows in neighbors.items():
        for rank, (key, score) in enumerate(rows, 1):
            strength = score / rows[0][1] * (1 - math.log(seen[key]) / scale)
            pair = (seed, key) if seed < key else (key, seed)
            if pair not in best or strength > best[pair][4]:
                best[pair] = [*pair, score, rank, round(strength, 4)]
    return [best[pair] for pair in sorted(best)]


def publish(root: Path, plan: dict, neighbors: dict[str, list]) -> dict:
    data = gzip.compress(json.dumps(edges(neighbors), separators=(",", ":")).encode(), mtime=0)
    digest = hashlib.sha256(data).hexdigest()
    name = f"listenbrainz-{digest[:16]}.json.gz"
    temporary = root / f".{name}.tmp"
    temporary.write_bytes(data)
    temporary.replace(root / name)
    manifest = {
        **plan, "file": name, "sha256": digest, "dataset_version": f"lb-{digest[:16]}",
        "published_at_utc": datetime.now(timezone.utc).isoformat(), "artists": len(neighbors),
        "empty": sum(not rows for rows in neighbors.values()),
        "license": "CC0-1.0 (ListenBrainz states that user listen data is public domain)",
    }
    atomic_write_json(root / "current.json", manifest)
    return {"complete": True, **manifest}


def load_similarity(root: Path, artists: set[str]) -> dict | None:
    """Keep pairs in which both artists appear in the prepared libraries. None when no cache is published."""
    try:
        base = ensure_safe_subpath(root, "similarity")
        manifest = json.loads(ensure_safe_subpath(base, "current.json").read_text())
        path = ensure_safe_subpath(base, manifest["file"])
        if manifest["similarity_version"] != SIMILARITY_VERSION or sha256_file(path) != manifest["sha256"]:
            return None
        rows = json.loads(gzip.decompress(path.read_bytes()))
    except (OSError, ValueError, KeyError):
        return None
    return {"version": manifest["dataset_version"], "algorithm": manifest["algorithm"],
            "edges": [row for row in rows if row[0] in artists and row[1] in artists]}
