import urllib.error

import duckdb
import pytest

from catalog import similarity
from catalog.context import load_context, project_context, publish_context

A, B, C, D = "aaa", "bbb", "ccc", "ddd"


@pytest.fixture
def catalog(tmp_path):
    """Four heard artists. Ada (5) belongs to A and B. Bo (6) produced songs by C and D."""
    con = duckdb.connect()
    con.execute("ATTACH ':memory:' AS cat; CREATE SCHEMA cat.mb_core; CREATE SCHEMA cat.ref")
    tables = {
        "artist": ("id, name, gid", "(1,'A','aaa'),(2,'B','bbb'),(3,'C','ccc'),(4,'D','ddd'),(5,'Ada','p5'),(6,'Bo Legal','p6'),(7,'Bo','p7')"),
        "artist_credit": ("id, name, artist_count, ref_count", "(1,'A',1,9),(2,'B',1,9),(3,'C',1,9),(4,'D',1,9),(5,'A & C',2,9),(7,'Bo',1,50),(6,'Bo Legal',1,1)"),
        "artist_credit_name": ("artist_credit, artist", "(1,1),(2,2),(3,3),(4,4),(5,1),(5,3),(7,7),(6,6)"),
        "link_type": ("id, name", "(1,'member of band'),(2,'producer'),(3,'married'),(4,'is person')"),
        "link": ("id, link_type, begin_date_year, end_date_year, ended",
                 "(1,1,2001,NULL::INT,false),(2,2,NULL,NULL,false),(3,3,NULL,NULL,false),(4,4,NULL,NULL,false),(5,1,NULL,NULL,false)"),
        # Ada joined A and B. Bo performs under another name. A married B. D was only an additional player in C.
        "l_artist_artist": ("entity0, entity1, link", "(5,1,1),(5,2,1),(6,7,4),(1,2,3),(4,3,5)"),
        "link_attribute": ("link, attribute_type", "(5,1)"),
        "link_attribute_type": ("id, name", "(1,'additional')"),
        "l_artist_recording": ("entity0, entity1, link", "(7,31,2),(7,32,2),(7,41,2),(7,42,2)"),
        "l_artist_work": ("entity0, entity1, link", "(0,0,0)"),
        "l_recording_work": ("entity0, entity1, link", "(0,0,0)"),
        "recording": ("id, gid, name, artist_credit",
                      "(11,'r11','One',1),(31,'r31','C1',3),(32,'r32','C2',3),(41,'r41','D1',4),(42,'r42','D2',4),(51,'r51','Duet',5),(52,'r52','Mash-up',5)"),
        "track": ("recording, medium", "(11,1),(11,2),(11,3),(51,1),(52,1)"),
        "medium": ("id, release", "(1,1),(2,2),(3,3)"),
        "release": ("id, release_group, status", "(1,1,1),(2,2,1),(3,3,1)"),
        "release_group": ("id, gid, name, artist_credit, type", "(1,'g1','Debut',1,1),(2,'g2','Hits',1,1),(3,'g3','Later',1,1)"),
        "release_group_primary_type": ("id, name", "(1,'Album')"),
        "release_group_secondary_type_join": ("release_group", "(2)"),
    }
    for name, (columns, rows) in tables.items():
        con.execute(f"CREATE TABLE cat.mb_core.{name} AS SELECT * FROM (VALUES {rows}) t({columns})")
    con.execute("CREATE TABLE cat.ref.release_group_first_dates_cc0 AS SELECT * FROM (VALUES (1,1999),(2,2005),(3,2010)) t(release_group_id,first_year)")
    con.execute("""CREATE TABLE cat.ref.artists_enriched AS SELECT id artist_id, 'Group' artist_type, 'Town' area_name,
        1990 begin_date_year, NULL::INT end_date_year, '' disambiguation FROM cat.mb_core.artist""")
    con.execute("CREATE TABLE cat.ref.artist_genres AS SELECT * FROM (VALUES (1,'folk',3),(2,'folk',1),(3,'noise',-1)) t(artist_id,genre_name,vote_count)")
    artists = "(1,'aaa'),(2,'bbb'),(3,'ccc'),(4,'ddd')"
    con.sql(f"""SELECT 'l' || id local_artist_id, 'verified' status, 'exact_artist' match_scope, id resolved_artist_id,
        gid resolved_artist_mbid FROM (VALUES {artists}) t(id, gid)""").write_parquet(str(tmp_path / "resolved_artists.parquet"))
    con.sql(f"""SELECT 'l' || id local_artist_id, 5 qualifying_plays
        FROM (VALUES {artists}) t(id, gid)""").write_parquet(str(tmp_path / "resolved_tracks.parquet"))
    con.sql("""SELECT 'l' || artist local_artist_id, 'verified' status, 'exact_recording' match_scope, id resolved_recording_id,
        gid resolved_recording_mbid, NULL::VARCHAR canonical_recording_mbid, name resolved_recording_name, 5 qualifying_plays
        FROM (VALUES (1,11,'r11','One'),(3,31,'r31','C1'),(3,32,'r32','C2'),(4,41,'r41','D1'),(4,42,'r42','D2')) t(artist,id,gid,name)
        """).write_parquet(str(tmp_path / "resolved_recordings.parquet"))
    yield con
    con.close()


def test_links_keep_musical_relationships_and_familiar_names(catalog, tmp_path):
    context = project_context(catalog, tmp_path)
    links = {(row[0], row[1], row[2]): row for row in context["links"]}
    # Marriage and an additional player's band membership never become recommendations.
    assert set(links) == {("shared-member", A, B), ("together", A, C), ("shared-produced", C, D)}
    assert links["shared-member", A, B][3] == "Ada"
    assert links["shared-produced", C, D][3:7] == ("Bo", 2, 2, 2)
    assert links["together", A, C][5:8] == (1, 1, "Duet")
    # Compilations drop out, and the earliest studio album leads.
    assert [row[1] for row in dict(context["songAlbums"])["r11"]] == ["Debut", "Later"]
    assert set(dict(context["songAlbums"])) == {"r11"}
    assert context["tagReach"] == {"total": 2, "artists": [("folk", 2)]}


def test_context_is_bound_to_its_sources(tmp_path):
    payload = {"links": [], "songAlbums": [], "artists": [], "tagReach": {"total": 0, "artists": []}}
    source = {"generation_id": "one", "source_history_sha256": "x"}
    pointer = publish_context(tmp_path, payload, source)
    assert load_context(tmp_path, source) == payload
    assert load_context(tmp_path, {**source, "generation_id": "two"}) is None
    (tmp_path / "musical-context" / pointer["file"]).write_bytes(b"changed")
    assert load_context(tmp_path, source) is None


SEEDS = ["m1", "m2", "m3"]
ROWS = {"m1": [("m2", 90), ("m9", 30)], "m2": [("m1", 90)], "m3": []}


def answer(mbid):
    return [{"artist_mbid": k, "score": s, "reference_mbid": mbid} for k, s in ROWS[mbid]]


class Store:
    def __init__(self, root):
        self.root = root


@pytest.fixture
def plan(monkeypatch, tmp_path):
    monkeypatch.setattr(similarity, "make_plan", lambda store, artists: (
        {"plan_digest": "d" * 64, "similarity_version": 1, "algorithm": "test"}, SEEDS))
    monkeypatch.setattr(similarity, "free_disk_gib", lambda root: 10_000)
    return Store(tmp_path)


def test_acquisition_needs_the_reviewed_plan(plan):
    with pytest.raises(PermissionError):
        similarity.acquire(plan, "", get=lambda _: pytest.fail("no request expected"))


def test_acquisition_resumes_and_publishes_only_when_complete(plan, tmp_path):
    asked = []

    def get(mbid):
        asked.append(mbid)
        return answer(mbid)

    first = similarity.acquire(plan, "d" * 64, 3, limit=1, get=get, sleep=lambda _: None)
    assert first == {"complete": False, "remaining": 2}
    assert similarity.load_similarity(tmp_path, {"m1", "m2"}) is None
    # An interrupted write leaves half a line, which is asked again.
    with next((tmp_path / "similarity").glob("partial-*")).open("a") as file:
        file.write('["m2", [')
    done = similarity.acquire(plan, "d" * 64, 3, get=get, sleep=lambda _: None)
    assert done["complete"] and done["empty"] == 1
    assert asked == SEEDS
    loaded = similarity.load_similarity(tmp_path, {"m1", "m2"})
    assert [row[:3] for row in loaded["edges"]] == [["m1", "m2", 90]]
    assert loaded["version"] == done["dataset_version"]


def test_acquisition_waits_when_asked_and_stops_after_repeated_errors(plan):
    waits, calls = [], []

    def busy(mbid):
        calls.append(mbid)
        raise urllib.error.HTTPError("url", 429, "busy", {"Retry-After": "7"}, None)

    with pytest.raises(urllib.error.HTTPError):
        similarity.acquire(plan, "d" * 64, 3, get=busy, sleep=waits.append)
    assert len(calls) == similarity.MAX_CONSECUTIVE_ERRORS and set(waits) == {7.0}


def test_responses_for_another_artist_are_rejected():
    with pytest.raises(ValueError):
        similarity.parse("m3", answer("m1"))
    assert similarity.parse("m1", answer("m1") + answer("m1")) == [["m2", 90], ["m9", 30]]


def test_strength_discounts_artists_who_appear_beside_everyone():
    rows = {"a": [["hub", 100], ["rare", 100]], "b": [["hub", 100]], "c": [["hub", 100]], "d": [["hub", 100]]}
    strength = {(x, y): s for x, y, _, _, s in similarity.edges(rows)}
    assert strength["a", "rare"] == 1 and strength["a", "hub"] < .2
