import json
import urllib.error

import duckdb
import pyarrow.parquet as pq
import pytest

from catalog import similarity

DIGEST = "d" * 64
# Public answers. m9 and m8 turn up beside several seeds, so they form the second wave.
ROWS = {
    "m1": [("m2", 90), ("m9", 30), ("m8", 12)], "m2": [("m1", 90), ("m9", 40)], "m3": [],
    "m9": [("m1", 30), ("m2", 40)], "m8": [("m1", 12)],
}


def answer(mbid):
    return json.dumps([{"artist_mbid": k, "score": s, "reference_mbid": mbid} for k, s in ROWS[mbid]]).encode()


class Store:
    def __init__(self, root):
        self.root = root


@pytest.fixture
def store(monkeypatch, tmp_path):
    plan = {"plan_digest": DIGEST, "dataset_version": similarity.DATASET_VERSION, "algorithm": "test", "neighbors": 3,
            "requests": 5, "wave_ends": [3, 5]}
    monkeypatch.setattr(similarity, "make_plan", lambda store, artists: (dict(plan), ["m1", "m2", "m3"]))
    monkeypatch.setattr(similarity, "free_disk_gib", lambda root: 10_000)
    return Store(tmp_path)


def run(store, get=answer, **options):
    return similarity.acquire(store, DIGEST, 5, get=get, **{"sleep": lambda _: None, **options})


def work(store):
    return store.root / "similarity" / "work" / DIGEST[:16]


def test_acquisition_needs_the_reviewed_plan(store):
    with pytest.raises(PermissionError):
        similarity.acquire(store, "", get=lambda _: pytest.fail("no request expected"))


def test_acquisition_resumes_after_a_crash_and_publishes_only_when_complete(store):
    asked = []

    def get(mbid):
        asked.append(mbid)
        return answer(mbid)

    first = run(store, get, limit=1)
    assert first == {"complete": False, "answered": 1, "target": 5, "with_neighbors": 1, "empty": 0, "failed": 0}
    assert similarity.current_dataset(store.root) is None
    # An interrupted write leaves half a line, which is dropped and asked again.
    with (work(store) / "answers.ndjson").open("a") as file:
        file.write('{"mbid":"m2","sta')
    done = run(store, get)
    assert done["complete"] and done["counts"]["lookups"] == 5 and done["counts"]["empty"] == 1
    assert asked == ["m1", "m2", "m3", "m9", "m8"]
    base, manifest = similarity.current_dataset(store.root)
    lookups = {row["source_mbid"]: row for row in pq.read_table(base / "lookups.parquet").to_pylist()}
    assert lookups["m3"]["status"] == "empty" and lookups["m1"]["truncated"] and not lookups["m2"]["truncated"]
    assert lookups["m9"]["wave"] == 2
    assert manifest["license"]["treated_as"] == "noncommercial"
    # The same answers always make the same dataset, and nothing is asked twice.
    assert run(store, lambda _: pytest.fail("no request expected"))["dataset_id"] == done["dataset_id"]


def test_requests_are_spaced_and_servers_that_ask_for_time_get_it(store):
    now, waits, busy = [0.0], [], [True]

    def sleep(seconds):
        waits.append(seconds)
        now[0] += seconds

    def get(mbid):
        now[0] += .2
        if mbid == "m2" and busy:
            busy.clear()
            raise urllib.error.HTTPError("url", 429, "busy", {"Retry-After": "7"}, None)
        return answer(mbid)

    run(store, get, sleep=sleep, clock=lambda: now[0])
    assert 7.0 in waits
    assert waits[1] == pytest.approx(similarity.MIN_INTERVAL - .2)


@pytest.mark.parametrize("code", [401, 403, 404])
def test_a_refusal_stops_at_once(store, code):
    calls = []

    def refuse(mbid):
        calls.append(mbid)
        raise urllib.error.HTTPError("url", code, "no", {}, None)

    with pytest.raises(urllib.error.HTTPError):
        run(store, refuse)
    assert len(calls) == 1


def test_repeated_errors_stop_the_run(store):
    def broken(mbid):
        raise urllib.error.HTTPError("url", 503, "down", {}, None)

    with pytest.raises(urllib.error.HTTPError):
        run(store, broken)
    assert similarity.current_dataset(store.root) is None


def test_a_failed_artist_is_recorded_and_asked_again(store):
    result = run(store, lambda mbid: b"<html>" if mbid == "m2" else answer(mbid))
    assert result["failed"] == 1 and not result["complete"]
    assert run(store)["complete"]


def test_unusual_rows_are_understood_or_rejected():
    with pytest.raises(ValueError):
        similarity.parse("m3", answer("m1"))
    rows = [{"artist_mbid": "merged", "score": 5, "reference_mbid": None}, {"artist_mbid": "x", "score": 9, "reference_mbid": "m"},
            {"artist_mbid": "x", "score": 4, "reference_mbid": "m"}, {"artist_mbid": "m", "score": 99, "reference_mbid": "m"}]
    # Duplicates keep the best score, an artist is never its own neighbor, and a merged neighbor is marked.
    assert similarity.parse("m", json.dumps(rows).encode()) == [["x", 9], ["merged", 5, 1]]


def test_altered_datasets_are_not_read(store):
    done = run(store)
    base, _ = similarity.current_dataset(store.root)
    (base / "edges.parquet").write_bytes(b"changed")
    assert similarity.current_dataset(store.root) is None
    assert similarity.project_similarity(duckdb.connect(), store.root, {"m1", "m2"}) is None
    assert done["dataset_id"] == base.name


def test_projection_keeps_unknown_places_unknown(store):
    ROWS_ = {**ROWS, "m9": [("m1", 30)]}
    run(store, lambda mbid: json.dumps([{"artist_mbid": k, "score": s, "reference_mbid": mbid} for k, s in ROWS_[mbid]]).encode())
    result = similarity.project_similarity(duckdb.connect(), store.root, {"m1", "m2", "m9", "m3"})
    pairs = {(a, b): (score, x, y) for a, b, score, x, y in result["edges"]}
    assert set(pairs) == {("m1", "m2"), ("m1", "m9"), ("m2", "m9")}
    assert pairs["m1", "m2"][0] == 90 and None not in pairs["m1", "m2"]
    # m9's own answer omits m2. That place is unknown, while m2 still vouches for the pair.
    assert pairs["m2", "m9"][2] is None and pairs["m2", "m9"][1] is not None
    assert [key for key, place in sorted(result["audience"], key=lambda x: x[1])][0] == "m1"
    assert similarity.project_similarity(duckdb.connect(), store.root, set()) is None


def test_popularity_adjustment_demotes_an_artist_who_appears_beside_everyone(tmp_path, monkeypatch):
    rows = {"a": [["hub", 100], ["rare", 80]], **{x: [["hub", 100]] for x in "bcdefgh"}}
    answers = tmp_path / "answers.ndjson"
    answers.write_text("".join(json.dumps({"mbid": k, "status": "ok", "wave": 1, "at": "2026", "rows": v}) + "\n" for k, v in rows.items()))
    similarity.publish(tmp_path, {"dataset_version": similarity.DATASET_VERSION, "algorithm": "x", "neighbors": 9}, answers)
    base, _ = similarity.current_dataset(tmp_path)

    def nearest(adjustment):
        con = duckdb.connect()
        similarity.score_pairs(con, base, adjustment)
        return con.execute("SELECT b FROM pairs WHERE a = 'a' ORDER BY rank_a LIMIT 1").fetchone()[0]
    assert (nearest(0), nearest(.4)) == ("hub", "rare")


def test_short_or_changed_waves_never_publish(store):
    assert not run(store, lambda _: b"[]")["complete"]
    assert similarity.current_dataset(store.root) is None
    (work(store) / "wave-1.json").write_text('["m1","m2","unexpected"]')
    with pytest.raises(ValueError, match="Saved wave"):
        run(store, lambda _: pytest.fail("no request expected"))


def test_resume_checks_derived_wave_before_request(store):
    assert not run(store, limit=3)["complete"]
    (work(store) / "wave-2.json").write_text('["unexpected","m8"]')
    with pytest.raises(ValueError, match="Saved wave"):
        run(store, lambda _: pytest.fail("no request expected"))


def test_invalid_pointer_and_incomplete_digest_inventory(store):
    run(store)
    base, manifest = similarity.current_dataset(store.root)
    del manifest["files"]["edges.parquet"]
    (base / "manifest.json").write_text(json.dumps(manifest))
    with pytest.raises(ValueError, match="Incomplete"):
        similarity.verify(store.root / "similarity", base.name)
    (store.root / "similarity/current.json").write_text("null")
    assert similarity.current_dataset(store.root) is None


def test_research_can_follow_a_neighbor_outside_every_library(store):
    from catalog.research import neighbors

    seed = "00000000-0000-0000-0000-000000000001"
    run(store, lambda key: json.dumps([{"artist_mbid": k, "score": s, "reference_mbid": key}
                                       for k, s in (ROWS[key] + ([(seed, 3)] if key == "m8" else []))]).encode())
    _, manifest = similarity.current_dataset(store.root)
    with duckdb.connect() as con:
        con.execute("""ATTACH ':memory:' AS cat; CREATE SCHEMA cat.mb_core;
                       CREATE TABLE cat.mb_core.artist AS SELECT 'm8' gid, 'Public artist' AS name""")
        assert neighbors(con, store.root, seed, manifest["dataset_id"]) == [
            {"key": "m8", "name": "Public artist", "rank": 2, "farther": None}]
        with pytest.raises(ValueError):
            neighbors(con, store.root, seed, "stale")
