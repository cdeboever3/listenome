import duckdb

from catalog.compare import project_tables


def test_projection_scopes_and_tag_order(tmp_path):
    with duckdb.connect() as con:
        con.execute("ATTACH ':memory:' AS cat; CREATE SCHEMA cat.ref")
        con.execute("""CREATE TABLE cat.ref.artist_genres AS
            SELECT 1 artist_id, unnest(['folk','pop','location','ambient']) genre_name,
                   unnest([2,4,-1,2]) vote_count""")
        for table, sql in {
            "artists": """SELECT * FROM (VALUES ('x','verified','exact_artist','art',1),
                ('y','probable','artist_credit','art',1), ('z','conflicting','exact_artist','art',1))
                t(local_artist_id,status,match_scope,resolved_artist_mbid,resolved_artist_id)""",
            "albums": """SELECT * FROM (VALUES ('x','verified','exact_release','one',false,'Edition'),
                ('y','probable','release_group','two',true,'Unknown album'))
                t(local_album_id,status,match_scope,resolved_release_group_mbid,is_placeholder,source_album_name)""",
            "recordings": """SELECT * FROM (VALUES ('x','probable','exact_recording','edition','family'),
                ('y','verified','exact_recording','single',NULL), ('z','ambiguous','none','edition','family'))
                t(local_recording_id,status,match_scope,resolved_recording_mbid,canonical_recording_mbid)""",
        }.items():
            con.sql(sql).write_parquet(str(tmp_path / f"resolved_{table}.parquet"))
        result = project_tables(con, tmp_path)
        assert result["artist"] == [("x", "verified", "art"), ("y", "credit", None), ("z", "conflicting", None)]
        assert result["genres"] == [("art", ["pop", "ambient", "folk"])]
        assert result["album"] == [("x", "verified", "one"), ("y", "missing_source_album", None)]
        assert [key for _, _, key in result["recording"]] == ["family", "single", None]
