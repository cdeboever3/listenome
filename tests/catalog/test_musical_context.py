import duckdb
import pytest

from catalog.context import _role, _song, _title, load_context, project_context, publish_context

A, B, C, D = "aaa", "bbb", "ccc", "ddd"


@pytest.fixture
def catalog(tmp_path):
    """Four heard artists. Ada (5) belongs to A and B. Bo (6) produced songs by C and D."""
    con = duckdb.connect()
    con.execute("ATTACH ':memory:' AS cat; CREATE SCHEMA cat.mb_core; CREATE SCHEMA cat.ref; CREATE SCHEMA cat.mb_derived")
    tables = {
        "artist": ("id, name, gid, begin_date_year, end_date_year", "(1,'A','aaa',1990,NULL::INT),(2,'B','bbb',2000,NULL::INT),(3,'C','ccc',NULL,NULL::INT),(4,'D','ddd',NULL,1950),(5,'Ada','p5',NULL,NULL::INT),(6,'Bo Legal','p6',NULL,NULL::INT),(7,'Bo','p7',NULL,NULL::INT)"),
        "artist_credit": ("id, name, artist_count, ref_count", "(1,'A',1,9),(2,'B',1,9),(3,'C',1,9),(4,'D',1,9),(5,'A & C',2,9),(8,'A & D',2,9),(7,'Bo',1,50),(6,'Bo Legal',1,1)"),
        "artist_credit_name": ("artist_credit, position, artist, name, join_phrase", "(1,0,1,'A',''),(2,0,2,'B',''),(3,0,3,'C',''),(4,0,4,'D',''),(5,0,1,'A',' & '),(5,1,3,'C',''),(8,0,1,'A',' & '),(8,1,4,'D',''),(7,0,7,'Bo',''),(6,0,6,'Bo Legal','')"),
        "link_type": ("id, name", "(1,'member of band'),(2,'producer'),(3,'married'),(4,'is person'),(5,'composer'),(6,'performance')"),
        "link": ("id, link_type, begin_date_year, end_date_year, ended",
                 "(1,1,2001,NULL::INT,false),(2,2,NULL,NULL,false),(3,3,NULL,NULL,false),(4,4,NULL,NULL,false),(5,1,NULL,NULL,false),(6,5,NULL,NULL,false),(7,6,NULL,NULL,false),(8,6,NULL,NULL,false)"),
        # Ada joined A and B. Bo performs under another name. A married B. D was only an additional player in C.
        "l_artist_artist": ("entity0, entity1, link", "(5,1,1),(5,2,1),(6,7,4),(1,2,3),(4,3,5)"),
        "link_attribute": ("link, attribute_type", "(5,1),(7,2)"),
        "link_attribute_type": ("id, name", "(1,'additional'),(2,'cover')"),
        "l_artist_recording": ("entity0, entity1, link", "(7,31,2),(7,32,2),(7,41,2),(7,42,2)"),
        # A wrote two works. C's C1 is marked as a cover of one. A never recorded the other, which D sings.
        "l_artist_work": ("entity0, entity1, link", "(1,91,6),(1,92,6)"),
        "l_recording_work": ("entity0, entity1, link", "(31,91,7),(41,92,8)"),
        "recording": ("id, gid, name, artist_credit",
                      "(11,'r11','One',1),(31,'r31','C1',3),(32,'r32','C2',3),(41,'r41','D1',4),(42,'r42','D2',4),(51,'r51','Duet',5),(52,'r52','Mash-up',5),(53,'r53','Nocturne',8)"),
        "track": ("recording, medium", "(11,1),(11,2),(11,3),(51,1),(52,1),(53,1)"),
        "medium": ("id, release", "(1,1),(2,2),(3,3)"),
        "release": ("id, release_group, status", "(1,1,1),(2,2,1),(3,3,1),(4,4,1)"),
        "release_group": ("id, gid, name, artist_credit, type", "(1,'g1','Debut',1,1),(2,'g2','Hits',1,1),(3,'g3','Later',1,1),(4,'g4','A Christmas Album',1,1)"),
        "release_group_primary_type": ("id, name", "(1,'Album')"),
        "release_group_secondary_type_join": ("release_group, secondary_type", "(2,1)"),
        "release_group_secondary_type": ("id, name", "(1,'Interview')"),
    }
    for name, (columns, rows) in tables.items():
        con.execute(f"CREATE TABLE cat.mb_core.{name} AS SELECT * FROM (VALUES {rows}) t({columns})")
    con.execute("""CREATE TABLE cat.mb_derived.tag AS SELECT 1 id, 'christmas' name;
        CREATE TABLE cat.mb_derived.recording_tag AS SELECT 32 recording, 1 tag, 1 count;
        CREATE TABLE cat.mb_derived.release_group_tag AS SELECT 0 release_group, 1 tag, 1 count;
        CREATE TABLE cat.mb_derived.release_group_meta AS SELECT 3 id, 9 rating_count, 4 release_count;
        CREATE TABLE cat.ref.release_group_genres AS SELECT 3 release_group_id, 'folk' genre_name, 2 vote_count""")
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
    assert set(links) == {("shared-member", A, B), ("together", A, C), ("shared-produced", C, D), ("covered", A, C), ("wrote", A, D)}
    assert links["shared-member", A, B][3] == "Ada"
    # Ada joined A eleven years after it began.
    assert links["shared-member", A, B][12] is False
    assert links["shared-produced", C, D][3:7] == ("Bo", 2, 2, 2)
    # The joint "Mash-up" title is not a collaboration, and D died decades before A began.
    assert links["together", A, C][5:8] == (1, 1, "Duet")
    assert context["tagReach"] == {"total": 2, "artists": [("folk", 2)]}


def test_a_shared_song_says_whose_it_is(catalog, tmp_path):
    con = catalog
    # C is a guest on two versions of A's song, and joins D as a guest of Bo, who is in no library.
    con.execute("""INSERT INTO cat.mb_core.artist_credit VALUES (20,'A feat. C',2,1),(21,'Bo feat. C & D',3,1);
        INSERT INTO cat.mb_core.artist_credit_name VALUES (20,0,1,'A',' feat. '),(20,1,3,'C',''),(21,0,7,'Bo',' feat. '),(21,1,3,'C',' & '),(21,2,4,'D','');
        DELETE FROM cat.mb_core.recording WHERE id = 51;
        INSERT INTO cat.mb_core.recording VALUES (61,'r61','Kite',20),(62,'r62','Kite (Night remix)',20),(63,'r63','Raft',21);
        INSERT INTO cat.mb_core.track VALUES (61,1),(62,1),(63,1)""")
    links = {(row[0], row[1], row[2]): row for row in project_context(con, tmp_path)["links"]}
    kite = links["featured", A, C]
    assert kite[5:8] == (1, 1, "Kite") and kite[13] == {"credit": "A feat. C", "main": "A", "albums": ["Debut", None]}
    assert ("together", A, C) not in links
    # The album belongs to A, but Bo's credit still names the main artist.
    assert links["guests", C, D][13]["main"] == "Bo"


def test_credits_are_read_as_written():
    joint = [(1, "A", " & "), (2, "B", " feat. "), (3, "C", "")]
    assert _role(joint, 1, 2) == ("together", None, "A & B")
    assert _role(joint, 2, 3) == ("featured", 2, "A & B")
    assert _role([(1, "A", " feat. "), (2, "B", " & "), (3, "C", "")], 2, 3) == ("guests", None, "A")
    # Two sides of one single share nothing. A plain slash joins two names.
    single = [(1, "A", " & "), (2, "B", " / "), (3, "C", " & "), (4, "D", "")]
    assert _role(single, 1, 3) is None and _role(single, 3, 4)[0] == "together"
    assert _role([(1, "A", " / "), (2, "B", "")], 1, 2)[0] == "together"
    assert _song("Kite (Night remix)") == _song("Kite – 2002 remaster") == "kite"
    assert _title("Kite (Night remix)") == "Kite" and _title("Kite (A’s version)") == "Kite (A’s version)"


def test_executive_producers_and_short_stays_carry_less(catalog, tmp_path):
    con = catalog
    con.execute("INSERT INTO cat.mb_core.link_attribute_type VALUES (3,'executive'); INSERT INTO cat.mb_core.link_attribute VALUES (2,3)")
    con.execute("UPDATE cat.mb_core.link SET end_date_year = 2002 WHERE id = 1; UPDATE cat.mb_core.artist SET begin_date_year = 2000 WHERE id IN (1,2)")
    links = {row[0]: row for row in project_context(con, tmp_path)["links"]}
    assert "shared-produced" not in links
    assert links["shared-member"][12] is False
    assert links["shared-member"][13]["years"] == [2001, 2002, 2001, 2002]


def test_albums_and_song_flags_support_good_starting_points(catalog, tmp_path):
    context = project_context(catalog, tmp_path)
    # Compilations drop out, and the earliest studio album leads a song's list.
    assert dict(context["songAlbums"]) == {"r11": ["g1", "g3"]}
    # An artist's own list opens with the most rated record.
    assert dict(context["artistAlbums"])[A][0] == "g3"
    albums = {row[0]: row for row in context["albums"]}
    assert albums["g3"][1:8] == ("Later", "A", 2010, "Album", 9, 4, ["folk"])
    assert "g2" not in albums and albums["g4"][8] and not albums["g1"][8]
    assert dict(context["songFlags"]) == {"r31": "c", "r32": "s"}


def test_context_is_bound_to_its_sources(tmp_path):
    payload = {"links": [], "songAlbums": [], "artists": [], "tagReach": {"total": 0, "artists": []}}
    source = {"generation_id": "one", "source_history_sha256": "x"}
    pointer = publish_context(tmp_path, payload, source)
    assert load_context(tmp_path, source) == payload
    assert load_context(tmp_path, {**source, "generation_id": "two"}) is None
    (tmp_path / "musical-context" / pointer["file"]).write_bytes(b"changed")
    assert load_context(tmp_path, source) is None


def test_personal_discography_uses_official_primary_groups_and_artist_credit(catalog):
    from catalog.research import lookup

    artist = "10000000-0000-0000-0000-000000000001"
    group = "20000000-0000-0000-0000-000000000001"
    catalog.execute("ALTER TABLE cat.mb_core.artist ADD COLUMN comment VARCHAR")
    catalog.execute("UPDATE cat.mb_core.artist SET gid = ? WHERE id = 1", [artist])
    catalog.execute("UPDATE cat.mb_core.release_group SET gid = ? WHERE id = 1", [group])
    assert lookup(catalog, {"search": "a"}) == [(artist, "A", None, 1990)]
    assert lookup(catalog, {"artists": [artist], "groups": [group]}) == [
        dict(artist=artist, name="A", group=group, title="Debut", credit="A", year=1999, kind="Album")]
    assert "Hits" not in [item["title"] for item in lookup(catalog, {"artists": [artist]})]
    assert lookup(catalog, {"artists": [group], "groups": [group]}) == []
    catalog.execute("UPDATE cat.mb_core.release SET status = 2 WHERE id = 1")
    assert lookup(catalog, {"artists": [artist], "groups": [group]}) == []
