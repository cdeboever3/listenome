"""Private musical context for discovery: public MusicBrainz facts limited to the prepared libraries.

The rows are public. Their selection reveals which artists appear in a private history, so the
output stays in the owner-only private directory. Listening counts, dates and listeners are omitted.
"""
from __future__ import annotations

import gzip
import hashlib
import json
import os
import re
import uuid
from collections import Counter, defaultdict
from datetime import datetime, timezone
from pathlib import Path

from .storage import ensure_safe_contained_path, ensure_safe_subpath, sha256_file

CONTEXT_VERSION = 4
CONTEXT_TABLES = (
    "artist", "artist_credit", "artist_credit_name", "artist_type", "area", "recording", "track", "medium",
    "release", "release_country", "release_unknown_country", "release_group_secondary_type", "release_group", "release_group_primary_type", "release_group_secondary_type_join",
    "l_artist_artist", "l_artist_recording", "l_artist_work", "l_recording_work",
    "link", "link_type", "link_attribute", "link_attribute_type", "artist_tag", "genre", "tag",
    "recording_tag", "release_group_tag", "release_group_meta",
)
# Orchestras and choirs have hundreds of members. Prolific staff connect nearly everything.
MAX_GROUP_MEMBERS = 30
MAX_PERSON_GROUPS = 25
MAX_SHARED_CREDIT_ARTISTS = 60
MIN_SHARED_CREDIT_SONGS = 2
# Someone who joined decades in, or stayed for a season, explains little about a band's sound.
EARLY_MEMBER_YEARS = 6
BRIEF_MEMBER_YEARS = 1
ALBUMS_PER_ARTIST = 8
SEASONAL_TAGS = ("christmas", "christmas music", "christmas/holiday", "holiday", "holidays", "holiday music", "country christmas", "xmas")
SPOKEN_TYPES = ("Interview", "Spokenword", "Audiobook", "Audio drama")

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
        SELECT a.resolved_artist_id aid, any_value(a.resolved_artist_mbid)::VARCHAR mbid, sum(t.qualifying_plays) plays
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
    con.execute("""
        CREATE TEMP TABLE cover_links AS
        SELECT DISTINCT la.link FROM cat.mb_core.link_attribute la JOIN cat.mb_core.link_attribute_type a
        ON a.id = la.attribute_type WHERE a.name = 'cover'
    """)
    # Works a writer has also recorded, alone or with a band they belong to.
    con.execute("""
        CREATE TEMP TABLE own_works AS
        WITH played AS (
            SELECT DISTINCT entity1 work FROM cat.mb_core.l_recording_work WHERE entity0 IN (SELECT rid FROM songs)
        ), performed AS (
            SELECT DISTINCT rw.entity1 work, n.artist FROM cat.mb_core.l_recording_work rw JOIN played p ON p.work = rw.entity1
            JOIN cat.mb_core.recording r ON r.id = rw.entity0 JOIN cat.mb_core.artist_credit_name n ON n.artist_credit = r.artist_credit
        )
        SELECT work, artist FROM performed
        UNION SELECT f.work, l.entity0 FROM performed f JOIN cat.mb_core.l_artist_artist l ON l.entity1 = f.artist
              JOIN cat.mb_core.link k ON k.id = l.link JOIN cat.mb_core.link_type t ON t.id = k.link_type
              WHERE t.name IN ('member of band', 'is person')
    """)
    con.execute(f"""
        CREATE TEMP TABLE credits AS
        WITH kinds(name, kind) AS (VALUES {_values(CREDITS)}), credited AS (
            SELECT l.entity1 rid, l.entity0 pid, k.kind, l.link FROM cat.mb_core.l_artist_recording l
            JOIN cat.mb_core.link x ON x.id = l.link JOIN cat.mb_core.link_type t ON t.id = x.link_type
            JOIN kinds k ON k.name = t.name WHERE l.entity1 IN (SELECT rid FROM songs)
              -- Executive producers pay for or oversee a record. The credit says nothing about its sound.
              AND NOT (t.name = 'producer' AND EXISTS (
                  SELECT 1 FROM cat.mb_core.link_attribute la JOIN cat.mb_core.link_attribute_type z ON z.id = la.attribute_type
                  WHERE la.link = l.link AND z.name IN ('executive','associate','assistant')))
            UNION
            -- Recording somebody's existing song is a cover. Writing a song for somebody is a collaboration.
            SELECT rw.entity0, l.entity0, CASE WHEN rw.link IN (SELECT link FROM cover_links) OR EXISTS (
                       SELECT 1 FROM own_works o WHERE o.work = rw.entity1 AND o.artist = l.entity0) THEN 'covered' ELSE k.kind END, l.link
            FROM cat.mb_core.l_recording_work rw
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
    con.execute(f"""
        CREATE TEMP TABLE members AS
        SELECT coalesce(p.person, l.entity0) person, l.entity1 band,
               min(k.begin_date_year) begin_year, max(k.end_date_year) end_year, bool_or(k.ended) ended,
               -- Unknown dates count as early. Only a documented late arrival or short stay loses weight.
               coalesce(min(k.begin_date_year) <= min(b.begin_date_year) + {EARLY_MEMBER_YEARS}, true)
                 AND NOT coalesce(max(k.end_date_year) - min(k.begin_date_year) <= {BRIEF_MEMBER_YEARS}
                     -- A short-lived band has no other kind of member.
                     AND coalesce(min(b.end_date_year) > max(k.end_date_year) + 1, true), false) early
        FROM cat.mb_core.l_artist_artist l JOIN cat.mb_core.link k ON k.id = l.link
        JOIN cat.mb_core.link_type t ON t.id = k.link_type JOIN cat.mb_core.artist b ON b.id = l.entity1
        LEFT JOIN persona p ON p.aid = l.entity0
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
        SELECT n.person, arg_max(a.name, (coalesce(u.uses, 0), n.aid = n.person, -n.aid)) name, any_value(own.name) legal FROM names n
        JOIN cat.mb_core.artist a ON a.id = n.aid JOIN cat.mb_core.artist own ON own.id = n.person
        LEFT JOIN (SELECT artist, sum(c.ref_count) uses FROM cat.mb_core.artist_credit_name x
                   JOIN cat.mb_core.artist_credit c ON c.id = x.artist_credit GROUP BY 1) u ON u.artist = n.aid
        GROUP BY 1
    """)
    con.execute("CREATE TEMP TABLE who AS SELECT h.aid, coalesce(p.person, h.aid) person FROM heard h LEFT JOIN persona p USING (aid)")


REMIX = re.compile(r"\b(remix(es|ed)?|rework|re-?edit|bootleg|mix)\b", re.I)
FEATURED = re.compile(r"\b(feat|ft|featuring)\b", re.I)
VARIOUS = "Various Artists"


def _song(title: str) -> str:
    """One name for every version of a song, so that five remixes count once."""
    bare = re.sub(r"[(\[].*?[)\]]", " ", title)
    bare = re.split(r"\s[-‐–—]\s", bare)[0]
    return re.sub(r"\W+", " ", bare).strip().lower() or title.lower()


def _title(title: str) -> str:
    """Drop the name of a mix or remaster, and keep parentheses that belong to the title."""
    return re.sub(r"\s*[(\[][^()\[\]]*\b(remix|mix|edit|remaster(ed)?|clean|dirty|instrumental|mono|stereo)\b[^()\[\]]*[)\]]\s*$", "", title, flags=re.I) or title


def _role(parts: list[tuple[int, str, str]], a: int, b: int) -> tuple[str, int | None, str] | None:
    """How two artists share a credit: the relation, the main artist's ID for a feature, and the main credit."""
    segment, segments, main, names, guests = 0, {}, set(), "", False
    slashes = any("/" in join for _, _, join in parts) and any(join.strip() and "/" not in join for _, _, join in parts)
    for artist, name, join in parts:
        segments[artist] = segment
        if not guests:
            main.add(artist)
            names += name
        if slashes and "/" in join:
            segment += 1
        if FEATURED.search(join):
            guests = True
        elif not guests:
            names += join
    # “A & B / C & D” names the two sides of a single.
    if segments[a] != segments[b]:
        return None
    if a in main and b in main:
        return "together", None, names
    if a in main or b in main:
        return "featured", a if a in main else b, names
    return "guests", None, names


def project_shared_songs(con) -> list[tuple]:
    """Songs that credit two heard artists. Separates a joint record, a guest spot, and two guests on someone else's song."""
    # Mashups, bootlegs, concerts and mixes also credit two artists. Keep songs made for an official release.
    # Classical and tribute releases credit a composer who died before the performer began. That is no collaboration.
    rows = con.execute("""
        SELECT h.aid, i.aid, h.mbid, i.mbid, x.artist_credit, r.name, r.id, list(DISTINCT g.id ORDER BY g.id)
        FROM cat.mb_core.artist_credit_name x
        JOIN cat.mb_core.artist_credit_name y ON x.artist_credit = y.artist_credit AND x.artist < y.artist
        JOIN cat.mb_core.artist_credit c ON c.id = x.artist_credit AND c.artist_count BETWEEN 2 AND 4
        JOIN cat.mb_core.recording r ON r.artist_credit = c.id
        JOIN heard h ON h.aid = x.artist JOIN heard i ON i.aid = y.artist
        JOIN cat.mb_core.artist p1 ON p1.id = x.artist JOIN cat.mb_core.artist p2 ON p2.id = y.artist
        JOIN cat.mb_core.track t ON t.recording = r.id JOIN cat.mb_core.medium m ON m.id = t.medium
        JOIN cat.mb_core.release rl ON rl.id = m.release AND rl.status = 1
        JOIN cat.mb_core.release_group g ON g.id = rl.release_group
        JOIN cat.mb_core.release_group_primary_type p ON p.id = g.type AND p.name IN ('Album','EP','Single')
        WHERE NOT EXISTS (SELECT 1 FROM cat.mb_core.release_group_secondary_type_join s WHERE s.release_group = g.id)
          AND NOT regexp_matches(r.name, 'mash.?up|\\bvs\\.? |interview|\\blive\\b|\\bdemo\\b|\\bsessions?\\b|outtake|rehearsal|\\bvideo\\b', 'i')
          AND NOT regexp_matches(r.name, 'christmas|xmas|jingle bell|drummer boy|silent night|santa claus|winter wonderland', 'i')
          AND NOT coalesce(p1.end_date_year < p2.begin_date_year, false) AND NOT coalesce(p2.end_date_year < p1.begin_date_year, false)
        GROUP BY ALL ORDER BY ALL
    """).fetchall()
    if not rows:
        return []
    credits, groups = {row[4] for row in rows}, {g for row in rows for g in row[7]}
    parts: dict[int, list] = defaultdict(list)
    info = con.execute("""
        SELECT g.id, g.name, p.name, c.name, g.artist_credit, d.first_year FROM cat.mb_core.release_group g
        JOIN cat.mb_core.release_group_primary_type p ON p.id = g.type JOIN cat.mb_core.artist_credit c ON c.id = g.artist_credit
        LEFT JOIN cat.ref.release_group_first_dates_cc0 d ON d.release_group_id = g.id WHERE g.id IN (SELECT unnest(?))
    """, [list(groups)]).fetchall()
    releases = {row[0]: row[1:] for row in info}
    for credit, *part in con.execute("""
        SELECT artist_credit, artist, name, coalesce(join_phrase, '') FROM cat.mb_core.artist_credit_name
        WHERE artist_credit IN (SELECT unnest(?)) ORDER BY artist_credit, position
    """, [list(credits | {row[3] for row in releases.values()})]).fetchall():
        parts[credit].append(tuple(part))
    songs: dict[tuple, dict[str, list]] = defaultdict(lambda: defaultdict(list))
    for a, b, x, y, credit, title, _, found in rows:
        role = _role(parts[credit], a, b)
        if role is None:
            continue
        kind, lead, main = role
        owned = [releases[g] for g in found if releases[g][2] != VARIOUS]
        holders = [{part[0] for part in parts[r[3]]} for r in owned]
        if owned and not any(h & {a, b} for h in holders):
            credited = {part[0] for part in parts[credit]}
            host = next((r[2] for r, h in zip(owned, holders) if h & credited), None)
            # Somebody else's remix or mashup is no meeting of these two.
            if host:
                kind, lead, main = "guests", None, host
            elif REMIX.search(title):
                continue
        full = "".join(name + join for _, name, join in parts[credit])
        songs[a, b, x, y][_song(title)].append((kind, lead, main, title, full, found))
    order = ("guests", "featured", "together")
    result = []
    for (a, _, x, y), titles in songs.items():
        kinds = {}
        for song, versions in titles.items():
            counts = Counter(v[0] for v in versions)
            kinds[song] = min(counts, key=lambda k: (-counts[k], order.index(k)))
        best = max(kinds.values(), key=order.index)
        count = sum(k == best or best != "guests" and k != "guests" for k in kinds.values())
        song = min((k for k in titles if kinds[k] == best), key=lambda k: (-len(titles[k]), k))
        versions = [v for v in titles[song] if v[0] == best]
        _, lead, main, title, full, _ = min(versions, key=lambda v: (bool(REMIX.search(v[3])), len(v[3]), v[3], v[4]))
        # The album or EP the song first came out on, when it has one.
        found = [releases[g] for g in {g for v in versions for g in v[5]} if releases[g][1] != "Single"]
        album = min(found, key=lambda r: (r[2] == VARIOUS, r[4] or 9999, r[0]))[0] if found else None
        detail = {"credit": full, "main": main, "albums": [album, None]}
        if best == "featured" and lead != a:
            x, y = y, x
        result.append((best, x, y, None, 1, count, count, _title(title), None, None, None, None, True, detail))
    return sorted(result, key=lambda r: r[:3])


def project_links(con, song_albums: dict[str, str] | None = None) -> list[tuple]:
    """Rows of kind, from, to, via, reach, songs, examples, roles, begin, end, early and detail.

    `from` and `to` are heard artists. `via` names a connecting person who need not be heard.
    `reach` counts the distinct heard artists linked to that person in the same way.
    `early` is false when a connecting member joined long after the band began or stayed a year at most.
    `detail` holds what a reader needs to judge the link: the full credit, the albums and the years.
    """
    names = "(SELECT name FROM known_as WHERE person = {})"
    # “Tame Impala of Pond” misleads. Give the person's own name beside the stage name.
    member = "(SELECT CASE WHEN name = legal THEN name ELSE legal || ' (' || name || ')' END FROM known_as WHERE person = {})"
    direct = f"""
        SELECT k.kind, x.mbid a, y.mbid b, NULL via, 1 reach, 0 na, 0 nb, NULL ea, NULL eb, NULL roles,
               min(l.begin_date_year) begin_year, max(l.end_date_year) end_year, true early, NULL fa, NULL fb, NULL::INTEGER[] stints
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
        SELECT 'shared-member', x.mbid, y.mbid, {member.format('m.person')},
               (SELECT count(*) FROM close_members c WHERE c.person = m.person), 0, 0, NULL, NULL, NULL,
               n.begin_year, n.end_year, m.early AND n.early, NULL, NULL, [m.begin_year, m.end_year, n.begin_year, n.end_year]
        FROM close_members m JOIN close_members n ON n.person = m.person AND m.band < n.band
        JOIN heard x ON x.aid = m.band JOIN heard y ON y.aid = n.band
    """
    # A heard artist, or a member of a heard band, contributed to songs actually in a library.
    contributed = f"""
        WITH source AS (
            SELECT aid, person, NULL::INTEGER via, true early FROM who
            UNION SELECT h.aid, m.person, m.person, m.early FROM close_members m JOIN heard h ON h.aid = m.band
        )
        SELECT c.kind, h.mbid, i.mbid, {member.format('any_value(s.via)')}, 1, 0, count(DISTINCT c.family),
               NULL, first(c.title ORDER BY c.weight DESC, c.family, c.title),
               first(c.roles ORDER BY c.weight DESC, c.family, c.title, c.roles), NULL, NULL, bool_or(s.early),
               NULL, first(c.family ORDER BY c.weight DESC, c.family, c.title), NULL
        FROM credits c JOIN source s ON s.person = c.person JOIN heard h ON h.aid = s.aid JOIN heard i ON i.aid = c.aid
        WHERE s.aid <> c.aid
          -- Skip self-evident credits on a musician's own band or on their other performance name.
          AND NOT EXISTS (SELECT 1 FROM members m WHERE m.band = c.aid AND m.person = c.person)
          AND NOT EXISTS (SELECT 1 FROM who w WHERE w.aid = c.aid AND w.person = c.person)
        GROUP BY c.kind, h.mbid, i.mbid, s.via
    """
    shared_credit = f"""
        WITH counted AS (
            SELECT person, kind, aid, count(DISTINCT family) n, first(c.title ORDER BY c.weight DESC, c.family, c.title) example,
                   first(c.family ORDER BY c.weight DESC, c.family, c.title) family,
                   first(c.roles ORDER BY c.weight DESC, c.family, c.title, c.roles) roles
            FROM credits c WHERE kind IN ('produced','wrote','played')
              AND NOT EXISTS (SELECT 1 FROM members m WHERE m.band = c.aid AND m.person = c.person)
              AND NOT EXISTS (SELECT 1 FROM who w WHERE w.aid = c.aid AND w.person = c.person)
            GROUP BY ALL
        ), reach AS (SELECT person, kind, count(*) reach FROM counted GROUP BY ALL)
        SELECT 'shared-' || x.kind, h.mbid, i.mbid, {names.format('x.person')}, r.reach, x.n, y.n, x.example, y.example,
               x.roles, NULL, NULL, true, x.family, y.family, NULL
        FROM counted x JOIN counted y ON x.person = y.person AND x.kind = y.kind AND x.aid < y.aid
        JOIN reach r ON r.person = x.person AND r.kind = x.kind JOIN heard h ON h.aid = x.aid JOIN heard i ON i.aid = y.aid
        WHERE r.reach <= {MAX_SHARED_CREDIT_ARTISTS} AND least(x.n, y.n) >= {MIN_SHARED_CREDIT_SONGS}
    """
    # Joining credits repeats instruments. Keep a short, distinct list.
    def brief(roles: str | None) -> str | None:
        return ", ".join(list(dict.fromkeys(roles.split(", ")))[:3]) if roles else None
    albums = song_albums or {}
    rows: list[tuple] = []
    for query in (direct, shared_member, contributed, shared_credit):
        for *row, x, y, years in con.execute(f"SELECT * FROM ({query}) ORDER BY ALL").fetchall():
            found = [albums.get(x), albums.get(y)]
            detail = {**({"albums": found} if any(found) else {}), **({"years": years} if years and any(years) else {})}
            rows.append((*row[:9], brief(row[9]), *row[10:], detail or None))
    return rows + project_shared_songs(con)


def build_albums(con) -> None:
    """Official studio albums and EPs credited to a heard artist, with public prominence and their own genres."""
    con.execute(f"""
        CREATE TEMP TABLE albums AS
        WITH own AS (
            SELECT DISTINCT n.artist aid, g.id, g.gid::VARCHAR gid, g.name, c.name credit, p.name kind
            FROM cat.mb_core.artist_credit_name n JOIN cat.mb_core.release_group g ON g.artist_credit = n.artist_credit
            JOIN cat.mb_core.release_group_primary_type p ON p.id = g.type AND p.name IN ('Album','EP')
            JOIN cat.mb_core.artist_credit c ON c.id = g.artist_credit
            WHERE n.artist IN (SELECT aid FROM heard)
              AND NOT EXISTS (SELECT 1 FROM cat.mb_core.release_group_secondary_type_join s WHERE s.release_group = g.id)
              AND EXISTS (SELECT 1 FROM cat.mb_core.release r WHERE r.release_group = g.id AND r.status = 1)
        ), tagged AS (
            SELECT release_group_id id, list(genre_name ORDER BY vote_count DESC, genre_name)[1:4] genres
            FROM cat.ref.release_group_genres WHERE vote_count > 0 AND release_group_id IN (SELECT id FROM own) GROUP BY 1
        ), seasonal AS (
            SELECT DISTINCT r.release_group id FROM cat.mb_derived.release_group_tag r JOIN cat.mb_derived.tag t ON t.id = r.tag
            WHERE r.count > 0 AND t.name IN ({', '.join(f"'{x}'" for x in SEASONAL_TAGS)})
        )
        SELECT o.*, d.first_year, coalesce(m.rating_count, 0) votes, coalesce(m.release_count, 0) editions, t.genres,
               s.id IS NOT NULL OR regexp_matches(o.name, 'christmas|xmas|no[eë]l\\b|holiday album', 'i') seasonal
        FROM own o LEFT JOIN cat.ref.release_group_first_dates_cc0 d ON d.release_group_id = o.id
        LEFT JOIN cat.mb_derived.release_group_meta m ON m.id = o.id LEFT JOIN tagged t ON t.id = o.id LEFT JOIN seasonal s ON s.id = o.id
    """)


def project_song_albums(con) -> list[tuple[str, list]]:
    """Official studio albums and EPs containing a matched song, earliest first. No playback is implied."""
    return con.execute("""
        WITH versions AS (
            SELECT DISTINCT family, rid, aid FROM songs
            UNION SELECT DISTINCT s.family, r.id, s.aid FROM (SELECT DISTINCT family, aid FROM songs) s
                  JOIN cat.mb_core.recording r ON r.gid::VARCHAR = s.family
        ), appearances AS (
            SELECT DISTINCT v.family, v.aid, rl.release_group rg FROM versions v
            JOIN cat.mb_core.track t ON t.recording = v.rid JOIN cat.mb_core.medium m ON m.id = t.medium
            JOIN cat.mb_core.release rl ON rl.id = m.release WHERE rl.status = 1
        )
        SELECT family, list(gid ORDER BY kind = 'EP', first_year NULLS LAST, gid)[1:4]
        FROM (SELECT DISTINCT a.family, g.gid, g.kind, g.first_year FROM appearances a JOIN albums g ON g.id = a.rg AND g.aid = a.aid)
        GROUP BY 1 ORDER BY 1
    """).fetchall()


def project_artist_albums(con) -> list[tuple[str, list[str]]]:
    """Each artist's most prominent studio records, by public ratings and then by number of editions."""
    return con.execute(f"""
        SELECT h.mbid, list(a.gid ORDER BY a.votes DESC, a.kind = 'EP', a.editions DESC, a.first_year NULLS LAST, a.gid)[1:{ALBUMS_PER_ARTIST}]
        FROM albums a JOIN heard h USING (aid) WHERE h.plays >= 5 GROUP BY 1 ORDER BY 1
    """).fetchall()


def project_albums(con, wanted: set[str]) -> list[tuple]:
    return [row for row in con.execute("""
        SELECT gid, any_value(name), any_value(credit), any_value(first_year), any_value(kind), any_value(votes), any_value(editions),
               any_value(genres), any_value(seasonal) FROM albums GROUP BY 1 ORDER BY 1
    """).fetchall() if row[0] in wanted]


def project_song_flags(con) -> list[tuple[str, str]]:
    """Songs that rarely make a good introduction. s is seasonal, c is a cover, t is mostly talking."""
    return con.execute(f"""
        WITH seasonal AS (
            SELECT DISTINCT s.family FROM songs s JOIN cat.mb_derived.recording_tag r ON r.recording = s.rid
            JOIN cat.mb_derived.tag t ON t.id = r.tag
            WHERE r.count > 0 AND t.name IN ({', '.join(f"'{x}'" for x in SEASONAL_TAGS)})
        ), covers AS (
            SELECT DISTINCT s.family FROM songs s JOIN cat.mb_core.l_recording_work l ON l.entity0 = s.rid
            WHERE l.link IN (SELECT link FROM cover_links)
        ), groups AS (
            SELECT DISTINCT s.family, rl.release_group rg FROM songs s JOIN cat.mb_core.track t ON t.recording = s.rid
            JOIN cat.mb_core.medium m ON m.id = t.medium JOIN cat.mb_core.release rl ON rl.id = m.release
        ), spoken AS (
            SELECT family FROM groups g LEFT JOIN (
                SELECT DISTINCT j.release_group rg FROM cat.mb_core.release_group_secondary_type_join j
                JOIN cat.mb_core.release_group_secondary_type t ON t.id = j.secondary_type
                WHERE t.name IN ({', '.join(f"'{x}'" for x in SPOKEN_TYPES)})) x USING (rg)
            GROUP BY 1 HAVING bool_and(x.rg IS NOT NULL)
        )
        SELECT family, string_agg(flag, '' ORDER BY flag) FROM (
            SELECT family, 's' flag FROM seasonal UNION SELECT family, 'c' FROM covers UNION SELECT family, 't' FROM spoken
        ) GROUP BY 1 ORDER BY 1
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
    build_albums(con)
    song_albums, artist_albums = project_song_albums(con), project_artist_albums(con)
    wanted = {key for _, keys in [*song_albums, *artist_albums] for key in keys}
    albums = project_albums(con, wanted)
    titles = {row[0]: row[1] for row in albums}
    first = {family: titles[keys[0]] for family, keys in song_albums if keys}
    return dict(links=project_links(con, first), songAlbums=song_albums, artistAlbums=artist_albums, albums=albums,
                songFlags=project_song_flags(con), artists=project_artists(con), tagReach=project_tag_reach(con))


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
    except (OSError, ValueError, KeyError, TypeError, EOFError):
        return None
