"""Private musical context for discovery: public MusicBrainz facts limited to the prepared libraries.

The rows are public. Their selection reveals which artists appear in a private history, so the
output stays in the owner-only private directory. Listening counts, dates and listeners are omitted.
"""
from __future__ import annotations

import gzip
import hashlib
import json
import os
import uuid
from datetime import datetime, timezone
from pathlib import Path

from .storage import ensure_safe_contained_path, ensure_safe_subpath, sha256_file

CONTEXT_VERSION = 1
CONTEXT_TABLES = (
    "artist", "artist_credit", "artist_credit_name", "artist_type", "area", "recording", "track", "medium",
    "release", "release_group", "release_group_primary_type", "release_group_secondary_type_join",
    "l_artist_artist", "l_artist_recording", "l_artist_work", "l_recording_work",
    "link", "link_type", "link_attribute", "link_attribute_type", "artist_tag", "genre", "tag",
)
# Orchestras and choirs have hundreds of members. Prolific staff connect nearly everything.
MAX_GROUP_MEMBERS = 30
MAX_PERSON_GROUPS = 25
MAX_SHARED_CREDIT_ARTISTS = 60
MIN_SHARED_CREDIT_SONGS = 2

# MusicBrainz artist-to-artist types with a musical meaning. Family and personal types are excluded on purpose.
DIRECT = {
    "member of band": "member",
    "collaboration": "project",
    "subgroup": "subgroup",
    "founder": "founder",
    "artist rename": "renamed",
    "is person": "alias",
    "supporting musician": "support",
    "instrumental supporting musician": "support",
    "vocal supporting musician": "support",
}
CREDITS = {
    "producer": "produced", "composer": "wrote", "lyricist": "wrote", "writer": "wrote",
    "instrument": "played", "vocal": "played", "performer": "played", "remixer": "remixed",
}


def _values(mapping: dict[str, str]) -> str:
    return ", ".join(f"('{k}','{v}')" for k, v in mapping.items())


def build_tables(con, generation: Path) -> None:
    """Create the temp tables shared by each projection below."""
    for table in ("artists", "recordings", "tracks"):
        con.read_parquet(str(generation / f"resolved_{table}.parquet")).create_view(f"ctx_{table}")
    con.execute("""
        CREATE TEMP TABLE heard AS
        SELECT a.resolved_artist_id aid, any_value(a.resolved_artist_mbid)::VARCHAR mbid
        FROM ctx_tracks t JOIN ctx_artists a USING (local_artist_id)
        WHERE a.match_scope = 'exact_artist' AND a.status IN ('verified','probable') AND t.qualifying_plays > 0
        GROUP BY 1
    """)
    # Match a performance name to the person behind it, so credits follow the musician across names.
    con.execute("""
        CREATE TEMP TABLE persona AS
        SELECT l.entity1 aid, min(l.entity0) person
        FROM cat.mb_core.l_artist_artist l JOIN cat.mb_core.link k ON k.id = l.link
        JOIN cat.mb_core.link_type t ON t.id = k.link_type
        WHERE t.name = 'is person' GROUP BY 1 HAVING count(DISTINCT l.entity0) = 1
    """)
    con.execute("""
        CREATE TEMP TABLE songs AS
        SELECT DISTINCT a.resolved_artist_id aid, r.resolved_recording_id rid,
               coalesce(r.canonical_recording_mbid, r.resolved_recording_mbid)::VARCHAR family,
               r.resolved_recording_name title, sum(r.qualifying_plays) OVER (PARTITION BY r.resolved_recording_id) weight
        FROM ctx_recordings r JOIN ctx_artists a USING (local_artist_id)
        WHERE r.status IN ('verified','probable') AND r.match_scope IN ('exact_recording','canonical_recording')
          AND a.match_scope = 'exact_artist' AND a.status IN ('verified','probable') AND r.qualifying_plays > 0
    """)
    con.execute(f"""
        CREATE TEMP TABLE credits AS
        WITH kinds(name, kind) AS (VALUES {_values(CREDITS)}), credited AS (
            SELECT l.entity1 rid, l.entity0 pid, k.kind, l.link FROM cat.mb_core.l_artist_recording l
            JOIN cat.mb_core.link x ON x.id = l.link JOIN cat.mb_core.link_type t ON t.id = x.link_type
            JOIN kinds k ON k.name = t.name WHERE l.entity1 IN (SELECT rid FROM songs)
            UNION
            SELECT rw.entity0, l.entity0, k.kind, l.link FROM cat.mb_core.l_recording_work rw
            JOIN cat.mb_core.l_artist_work l ON l.entity1 = rw.entity1
            JOIN cat.mb_core.link x ON x.id = l.link JOIN cat.mb_core.link_type t ON t.id = x.link_type
            JOIN kinds k ON k.name = t.name WHERE rw.entity0 IN (SELECT rid FROM songs)
        )
        SELECT s.aid, s.family, s.title, s.weight, coalesce(p.person, c.pid) person, c.kind,
               string_agg(DISTINCT a.name, ', ' ORDER BY a.name) roles
        FROM credited c JOIN songs s USING (rid) LEFT JOIN persona p ON p.aid = c.pid
        LEFT JOIN cat.mb_core.link_attribute la ON la.link = c.link
        LEFT JOIN cat.mb_core.link_attribute_type a ON a.id = la.attribute_type
             AND a.name NOT IN ('additional','guest','solo','co','assistant','associate','executive')
        GROUP BY ALL
    """)
    # Current and former members, including the person behind a performance name.
    con.execute("""
        CREATE TEMP TABLE members AS
        SELECT coalesce(p.person, l.entity0) person, l.entity1 band,
               min(k.begin_date_year) begin_year, max(k.end_date_year) end_year, bool_or(k.ended) ended
        FROM cat.mb_core.l_artist_artist l JOIN cat.mb_core.link k ON k.id = l.link
        JOIN cat.mb_core.link_type t ON t.id = k.link_type LEFT JOIN persona p ON p.aid = l.entity0
        WHERE t.name = 'member of band'
          -- Touring and guest players are credited as additional. Do not present them as members.
          AND NOT EXISTS (SELECT 1 FROM cat.mb_core.link_attribute la JOIN cat.mb_core.link_attribute_type a
                          ON a.id = la.attribute_type WHERE la.link = l.link AND a.name IN ('additional','guest'))
        GROUP BY 1, 2
    """)
    con.execute(f"""
        CREATE TEMP TABLE close_members AS SELECT * FROM members
        WHERE band IN (SELECT band FROM members GROUP BY 1 HAVING count(*) <= {MAX_GROUP_MEMBERS})
          AND person IN (SELECT person FROM members GROUP BY 1 HAVING count(*) <= {MAX_PERSON_GROUPS})
    """)
    # Show musicians under their most-credited name, so Brian Burton reads as Danger Mouse.
    con.execute("""
        CREATE TEMP TABLE known_as AS
        WITH people AS (SELECT person FROM credits UNION SELECT person FROM close_members), names AS (
            SELECT person, person aid FROM people UNION SELECT p.person, p.aid FROM persona p JOIN people USING (person)
        )
        SELECT n.person, arg_max(a.name, (coalesce(u.uses, 0), n.aid = n.person, -n.aid)) name FROM names n
        JOIN cat.mb_core.artist a ON a.id = n.aid
        LEFT JOIN (SELECT artist, sum(c.ref_count) uses FROM cat.mb_core.artist_credit_name x
                   JOIN cat.mb_core.artist_credit c ON c.id = x.artist_credit GROUP BY 1) u ON u.artist = n.aid
        GROUP BY 1
    """)
    con.execute("CREATE TEMP TABLE who AS SELECT h.aid, coalesce(p.person, h.aid) person FROM heard h LEFT JOIN persona p USING (aid)")


def project_links(con) -> list[tuple]:
    """Rows of kind, from, to, via, reach, songs, examples, roles, begin and end.

    `from` and `to` are heard artists. `via` names a connecting person who need not be heard.
    `reach` counts the distinct heard artists linked to that person in the same way.
    """
    names = "(SELECT name FROM known_as WHERE person = {})"
    direct = f"""
        SELECT k.kind, x.mbid a, y.mbid b, NULL via, 1 reach, 0 na, 0 nb, NULL ea, NULL eb, NULL roles,
               min(l.begin_date_year) begin_year, max(l.end_date_year) end_year
        FROM cat.mb_core.l_artist_artist r JOIN cat.mb_core.link l ON l.id = r.link
        JOIN cat.mb_core.link_type t ON t.id = l.link_type
        JOIN (VALUES {_values(DIRECT)}) k(name, kind) ON k.name = t.name
        JOIN heard x ON x.aid = r.entity0 JOIN heard y ON y.aid = r.entity1
        WHERE x.aid <> y.aid
          AND (k.kind <> 'member' OR NOT EXISTS (
              SELECT 1 FROM cat.mb_core.link_attribute la JOIN cat.mb_core.link_attribute_type z ON z.id = la.attribute_type
              WHERE la.link = l.id AND z.name IN ('additional','guest')))
        GROUP BY ALL
    """
    shared_member = f"""
        SELECT 'shared-member', x.mbid, y.mbid, {names.format('m.person')},
               (SELECT count(*) FROM close_members c WHERE c.person = m.person), 0, 0, NULL, NULL, NULL,
               n.begin_year, n.end_year
        FROM close_members m JOIN close_members n ON n.person = m.person AND m.band < n.band
        JOIN heard x ON x.aid = m.band JOIN heard y ON y.aid = n.band
    """
    # Mashups, bootlegs, concerts and mixes also credit two artists. Keep songs made for an official release.
    together = """
        WITH joint AS (
            SELECT DISTINCT h.aid a, i.aid b, r.name title, r.id FROM cat.mb_core.artist_credit_name x
            JOIN cat.mb_core.artist_credit_name y ON x.artist_credit = y.artist_credit AND x.artist < y.artist
            JOIN cat.mb_core.artist_credit c ON c.id = x.artist_credit AND c.artist_count BETWEEN 2 AND 4
            JOIN cat.mb_core.recording r ON r.artist_credit = c.id
            JOIN heard h ON h.aid = x.artist JOIN heard i ON i.aid = y.artist
            JOIN cat.mb_core.track t ON t.recording = r.id JOIN cat.mb_core.medium m ON m.id = t.medium
            JOIN cat.mb_core.release rl ON rl.id = m.release AND rl.status = 1
            JOIN cat.mb_core.release_group g ON g.id = rl.release_group
            JOIN cat.mb_core.release_group_primary_type p ON p.id = g.type AND p.name IN ('Album','EP','Single')
            WHERE NOT EXISTS (SELECT 1 FROM cat.mb_core.release_group_secondary_type_join s WHERE s.release_group = g.id)
              AND NOT regexp_matches(r.name, 'mash.?up|\\bvs\\.? |interview|\\blive\\b', 'i')
        ), counted AS (
            SELECT a, b, title, count(*) versions FROM joint GROUP BY ALL
        )
        SELECT 'together', h.mbid, i.mbid, NULL, 1, count(*), count(*), arg_max(title, (versions, title)), NULL, NULL, NULL, NULL
        FROM counted JOIN heard h ON h.aid = a JOIN heard i ON i.aid = b GROUP BY h.mbid, i.mbid
    """
    # A heard artist, or a member of a heard band, contributed to songs actually in a library.
    contributed = f"""
        WITH source AS (
            SELECT aid, person, NULL::INTEGER via FROM who
            UNION SELECT h.aid, m.person, m.person FROM close_members m JOIN heard h ON h.aid = m.band
        )
        SELECT c.kind, h.mbid, i.mbid, {names.format('any_value(s.via)')}, 1, 0, count(DISTINCT c.family),
               NULL, arg_max(c.title, c.weight), string_agg(DISTINCT c.roles, ', '), NULL, NULL
        FROM credits c JOIN source s ON s.person = c.person JOIN heard h ON h.aid = s.aid JOIN heard i ON i.aid = c.aid
        WHERE s.aid <> c.aid
          -- Skip self-evident credits on a musician's own band or on their other performance name.
          AND NOT EXISTS (SELECT 1 FROM members m WHERE m.band = c.aid AND m.person = c.person)
          AND NOT EXISTS (SELECT 1 FROM who w WHERE w.aid = c.aid AND w.person = c.person)
        GROUP BY c.kind, h.mbid, i.mbid, s.via
    """
    shared_credit = f"""
        WITH counted AS (
            SELECT person, kind, aid, count(DISTINCT family) n, arg_max(title, weight) example,
                   string_agg(DISTINCT roles, ', ') roles
            FROM credits c WHERE kind IN ('produced','wrote','played')
              AND NOT EXISTS (SELECT 1 FROM members m WHERE m.band = c.aid AND m.person = c.person)
              AND NOT EXISTS (SELECT 1 FROM who w WHERE w.aid = c.aid AND w.person = c.person)
            GROUP BY ALL
        ), reach AS (SELECT person, kind, count(*) reach FROM counted GROUP BY ALL)
        SELECT 'shared-' || x.kind, h.mbid, i.mbid, {names.format('x.person')}, r.reach, x.n, y.n, x.example, y.example,
               x.roles, NULL, NULL
        FROM counted x JOIN counted y ON x.person = y.person AND x.kind = y.kind AND x.aid < y.aid
        JOIN reach r ON r.person = x.person AND r.kind = x.kind JOIN heard h ON h.aid = x.aid JOIN heard i ON i.aid = y.aid
        WHERE r.reach <= {MAX_SHARED_CREDIT_ARTISTS} AND least(x.n, y.n) >= {MIN_SHARED_CREDIT_SONGS}
    """
    rows: list[tuple] = []
    for query in (direct, shared_member, together, contributed, shared_credit):
        rows += con.execute(f"SELECT * FROM ({query}) ORDER BY ALL").fetchall()
    # Joining credits repeats instruments. Keep a short, distinct list.
    def brief(roles: str | None) -> str | None:
        return ", ".join(list(dict.fromkeys(roles.split(", ")))[:3]) if roles else None
    return [(*row[:9], brief(row[9]), *row[10:]) for row in rows]


def project_song_albums(con) -> list[tuple[str, list]]:
    """Official studio albums and EPs containing a matched song, earliest first. No playback is implied."""
    return con.execute("""
        WITH versions AS (
            SELECT DISTINCT family, rid FROM songs
            UNION SELECT DISTINCT s.family, r.id FROM (SELECT DISTINCT family FROM songs) s
                  JOIN cat.mb_core.recording r ON r.gid::VARCHAR = s.family
        ), appearances AS (
            SELECT DISTINCT v.family, rl.release_group rg FROM versions v
            JOIN cat.mb_core.track t ON t.recording = v.rid JOIN cat.mb_core.medium m ON m.id = t.medium
            JOIN cat.mb_core.release rl ON rl.id = m.release WHERE rl.status = 1
        ), eligible AS (
            SELECT a.family, g.gid::VARCHAR gid, g.name, c.name credit, d.first_year, p.name kind,
                   EXISTS (SELECT 1 FROM cat.mb_core.artist_credit_name n JOIN songs s ON s.aid = n.artist
                           WHERE n.artist_credit = g.artist_credit AND s.family = a.family) own
            FROM appearances a JOIN cat.mb_core.release_group g ON g.id = a.rg
            JOIN cat.mb_core.release_group_primary_type p ON p.id = g.type AND p.name IN ('Album','EP')
            JOIN cat.mb_core.artist_credit c ON c.id = g.artist_credit
            LEFT JOIN cat.ref.release_group_first_dates_cc0 d ON d.release_group_id = g.id
            WHERE NOT EXISTS (SELECT 1 FROM cat.mb_core.release_group_secondary_type_join s WHERE s.release_group = g.id)
        )
        SELECT family, list([gid, name, credit, first_year::VARCHAR, kind]
                            ORDER BY kind = 'EP', first_year NULLS LAST, gid)[1:4]
        FROM eligible WHERE own GROUP BY 1 ORDER BY 1
    """).fetchall()


def project_artists(con) -> list[tuple]:
    return con.execute("""
        SELECT h.mbid, e.artist_type, e.area_name, e.begin_date_year, e.end_date_year, nullif(e.disambiguation, '')
        FROM heard h JOIN cat.ref.artists_enriched e ON e.artist_id = h.aid ORDER BY 1
    """).fetchall()


def project_tag_reach(con) -> dict:
    total = con.execute("SELECT count(DISTINCT artist_id) FROM cat.ref.artist_genres WHERE vote_count > 0").fetchone()[0]
    rows = con.execute("""
        SELECT genre_name, count(DISTINCT artist_id) FROM cat.ref.artist_genres WHERE vote_count > 0 GROUP BY 1 ORDER BY 1
    """).fetchall()
    return {"total": total, "artists": rows}


def project_context(con, generation: Path) -> dict:
    build_tables(con, generation)
    return dict(links=project_links(con), songAlbums=project_song_albums(con),
                artists=project_artists(con), tagReach=project_tag_reach(con))


def _write_private(path: Path, data: bytes) -> None:
    tmp = path.with_name(f".{path.name}.{uuid.uuid4().hex}")
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(fd, "wb") as file:
        file.write(data)
        file.flush()
        os.fsync(file.fileno())
    tmp.replace(path)


def context_dir(private: Path) -> Path:
    return ensure_safe_contained_path(private, private / "musical-context", label="musical context")


def publish_context(private: Path, payload: dict, provenance: dict) -> dict:
    """Write a content-addressed file, then move the pointer. An interrupted build leaves the old pointer."""
    root = context_dir(private)
    root.mkdir(mode=0o700, exist_ok=True)
    data = gzip.compress(json.dumps(payload, separators=(",", ":"), ensure_ascii=False).encode(), mtime=0)
    digest = hashlib.sha256(data).hexdigest()
    name = f"context-{digest[:16]}.json.gz"
    _write_private(root / name, data)
    pointer = {
        **provenance, "context_version": CONTEXT_VERSION, "file": name, "sha256": digest,
        "built_at_utc": datetime.now(timezone.utc).isoformat(), "bytes": len(data),
        "counts": {k: len(v["artists"] if k == "tagReach" else v) for k, v in payload.items()},
    }
    _write_private(root / "current.json", json.dumps(pointer, indent=2).encode())
    return pointer


def load_context(private: Path, provenance: dict) -> dict | None:
    """Return the context for exactly this history, generation and catalog, or None when absent or stale."""
    try:
        root = context_dir(private)
        pointer = json.loads(ensure_safe_subpath(root, "current.json").read_text())
        if pointer["context_version"] != CONTEXT_VERSION or any(pointer.get(k) != v for k, v in provenance.items()):
            return None
        path = ensure_safe_subpath(root, pointer["file"])
        if sha256_file(path) != pointer["sha256"]:
            return None
        return json.loads(gzip.decompress(path.read_bytes()))
    except (OSError, ValueError, KeyError):
        return None
