"""Find local cover evidence for public release groups. Offline.

Reads a JSON list of release-group MBIDs from stdin and writes hints to a pipe.
"""

from __future__ import annotations

import json
import re
import sys
from pathlib import Path

from .artwork_hints import caa_hint, official_fronts

MBID = re.compile(r"[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}")


def release_group_covers(con, snapshot_id: str, groups: list[str]) -> dict[str, dict]:
    """Map each known release group to the evidence the artwork tool needs. Unknown groups are left out."""
    if not isinstance(groups, list) or len(groups) > 10_000 or not all(isinstance(g, str) and MBID.fullmatch(g) for g in groups):
        raise ValueError("Expected up to 10,000 release-group MBIDs")
    con.execute("USE cat;")
    ids = dict(con.execute(
        "SELECT id, CAST(gid AS VARCHAR) FROM mb_core.release_group WHERE CAST(gid AS VARCHAR) IN (SELECT unnest(?))", [groups]
    ).fetchall())
    fronts = official_fronts(con, "SELECT unnest(?)", [list(ids)]) if ids else {}
    return {gid: caa_hint(snapshot_id, fronts.get(key, [])) for key, gid in ids.items()}


if __name__ == "__main__":
    import os
    import stat

    from .compare import catalog_connection, verified_inputs
    mode = os.fstat(sys.stdout.fileno()).st_mode
    if not stat.S_ISFIFO(mode) and not stat.S_ISSOCK(mode):
        sys.exit("Private cover hints require a pipe")
    wanted = json.load(sys.stdin)
    store, private, _generation, manifest = verified_inputs(Path(__file__).resolve().parents[2], (
        "release", "release_group", "release_status", "release_country", "release_unknown_country",
        "cover_art_archive.cover_art", "cover_art_archive.cover_art_type", "cover_art_archive.art_type",
        "cover_art_archive.release_group_cover_art",
    ))
    with catalog_connection(store, private, manifest) as con:
        json.dump(release_group_covers(con, manifest["snapshot_id"], wanted), sys.stdout, separators=(",", ":"))
