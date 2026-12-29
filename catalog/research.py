"""Targeted, offline MusicBrainz lookup independent of which libraries contain an artist."""
import json
import os
import stat
import sys
from pathlib import Path

from .compare import catalog_connection, verified_inputs
from .covers import MBID
from .similarity import MAX_RANK, current_dataset, score_pairs

TABLES = ("artist", "artist_credit", "artist_credit_name", "release_group",
          "release_group_primary_type", "release_group_secondary_type_join", "release", "release_country", "release_unknown_country")


def neighbors(con, root, artist, version):
    """Use only the checked public dataset. The seed need not occur in a library."""
    dataset = current_dataset(root)
    if not MBID.fullmatch(artist) or not dataset or dataset[1]["dataset_id"] != version:
        raise ValueError("Expected an artist MBID and matching similarity dataset")
    score_pairs(con, dataset[0])
    rows = con.execute("""
        WITH related AS (
            SELECT CASE WHEN a = ? THEN b ELSE a END AS mbid, least(rank_a, rank_b) AS best,
                   CASE WHEN rank_a IS NOT NULL AND rank_b IS NOT NULL THEN greatest(rank_a, rank_b) END AS farther
            FROM pairs WHERE a = ? OR b = ?
        )
        SELECT r.mbid, a.name, r.best, r.farther FROM related r JOIN cat.mb_core.artist a ON a.gid::VARCHAR = r.mbid
        WHERE r.best <= ? ORDER BY r.best, r.farther NULLS LAST, r.mbid LIMIT 250
    """, [artist, artist, artist, MAX_RANK]).fetchall()
    return [dict(zip(("key", "name", "rank", "farther"), row)) for row in rows]


def lookup(con, query):
    """Search by exact public name, or resolve named groups by their own artist credits."""
    if "search" in query:
        name = query["search"]
        if not isinstance(name, str) or not 1 <= len(name.strip()) <= 200:
            raise ValueError("Expected a public artist name")
        return con.execute("""
            SELECT gid::VARCHAR AS artist, name, comment, begin_date_year
            FROM cat.mb_core.artist WHERE lower(name) = lower(?) ORDER BY gid LIMIT 30
        """, [name]).fetchall()
    artists = query["artists"]
    if not 1 <= len(artists) <= 5 or not all(MBID.fullmatch(key) for key in artists):
        raise ValueError("Expected one to five artist MBIDs")
    groups = query.get("groups", [])
    if len(groups) > 5 or not all(MBID.fullmatch(key) for key in groups):
        raise ValueError("Invalid release groups")
    rows = con.execute("""
        SELECT DISTINCT a.gid::VARCHAR, a.name, g.gid::VARCHAR, g.name, c.name, d.first_year, p.name
        FROM cat.mb_core.artist a JOIN cat.mb_core.artist_credit_name n ON n.artist = a.id
        JOIN cat.mb_core.release_group g ON g.artist_credit = n.artist_credit
        JOIN cat.mb_core.release_group_primary_type p ON p.id = g.type AND p.name IN ('Album','EP')
        JOIN cat.mb_core.artist_credit c ON c.id = g.artist_credit
        LEFT JOIN cat.ref.release_group_first_dates_cc0 d ON d.release_group_id = g.id
        WHERE a.gid::VARCHAR IN (SELECT unnest(?)) AND (? OR g.gid::VARCHAR IN (SELECT unnest(?::VARCHAR[])))
          AND NOT EXISTS (SELECT 1 FROM cat.mb_core.release_group_secondary_type_join s WHERE s.release_group = g.id)
          AND EXISTS (SELECT 1 FROM cat.mb_core.release r WHERE r.release_group = g.id AND r.status = 1)
        ORDER BY 1, 6, 4, 3 LIMIT 250
    """, [artists, not groups, groups]).fetchall()
    return [dict(zip(("artist", "name", "group", "title", "credit", "year", "kind"), row)) for row in rows]


if __name__ == "__main__":
    mode = os.fstat(sys.stdout.fileno()).st_mode
    if not stat.S_ISFIFO(mode) and not stat.S_ISSOCK(mode):
        sys.exit("Private music queries require a pipe")
    request = json.load(sys.stdin)
    store, private, _, manifest = verified_inputs(Path(__file__).resolve().parents[2], TABLES)
    if request["fingerprint"] != manifest["catalog_fingerprint"]:
        sys.exit("Catalog changed")
    with catalog_connection(store, private, manifest) as connection:
        if "neighbors" in request:
            result = neighbors(connection, store.root, request["neighbors"], request["version"])
        else:
            result = lookup(connection, request)
        json.dump(result, sys.stdout)
