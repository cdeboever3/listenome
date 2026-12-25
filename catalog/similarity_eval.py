"""Offline checks of the published similarity dataset.

`calibrate` reads public data alone and compares popularity adjustments. `coverage` joins the dataset to the
prepared libraries. It writes a private report and returns aggregates without names or listeners.
"""
from __future__ import annotations

import json
from pathlib import Path

import duckdb

from .compare import PROVENANCE, catalog_connection, verified_inputs
from .context import _write_private
from .similarity import MAX_RANK, POPULARITY_ADJUSTMENT, SUPPORT, current_dataset, public_universe, score_pairs
from .storage import LocalCatalogStore

ADJUSTMENTS = (0.0, 0.25, 0.4, 0.5)


def _round(rows) -> list:
    return [round(x, 4) if isinstance(x, float) else x for x in rows]


def calibrate(store: LocalCatalogStore, adjustments=ADJUSTMENTS, top: int = 10) -> dict:
    """How plausible is each artist's nearest list, judged only by public MusicBrainz facts?

    Neither yardstick is truth. Tags and links favor well-documented artists, so read them beside popularity.
    """
    found = current_dataset(store.root)
    if not found:
        raise ValueError("No similarity dataset is published")
    base, manifest = found
    database = store.root / "duckdb" / manifest["snapshot_id"] / "catalog.duckdb"
    results = {}
    with duckdb.connect() as con:
        con.execute(f"ATTACH '{str(database).replace(chr(39), chr(39) * 2)}' AS cat (READ_ONLY)")
        con.execute("""
            CREATE TEMP TABLE tags AS SELECT a.gid::VARCHAR key, t.genre_name tag,
                count(*) OVER (PARTITION BY genre_name) / (SELECT count(DISTINCT artist_id)::DOUBLE FROM cat.ref.artist_genres WHERE vote_count > 0) reach
            FROM cat.ref.artist_genres t JOIN cat.mb_core.artist a ON a.id = t.artist_id WHERE vote_count > 0;
            CREATE TEMP TABLE specific AS SELECT key, tag, -ln(reach) w FROM tags WHERE reach <= .01;
            CREATE TEMP TABLE membership AS SELECT x.gid::VARCHAR person, y.gid::VARCHAR band FROM cat.mb_core.l_artist_artist l
                JOIN cat.mb_core.link k ON k.id = l.link JOIN cat.mb_core.link_type t ON t.id = k.link_type AND t.name IN ('member of band','collaboration','subgroup')
                JOIN cat.mb_core.artist x ON x.id = l.entity0 JOIN cat.mb_core.artist y ON y.id = l.entity1;
            CREATE TEMP TABLE linked AS SELECT DISTINCT least(a, b) a, greatest(a, b) b FROM (
                SELECT person a, band b FROM membership
                UNION SELECT x.band, y.band FROM membership x JOIN membership y ON x.person = y.person AND x.band < y.band
                      WHERE x.person IN (SELECT person FROM membership GROUP BY 1 HAVING count(*) <= 25));
        """)
        for adjustment in adjustments:
            score_pairs(con, base, adjustment)
            con.execute(f"""
                CREATE OR REPLACE TEMP TABLE near AS
                SELECT a source, b other, rank_a place FROM pairs WHERE rank_a <= {top}
                UNION ALL SELECT b, a, rank_b FROM pairs WHERE rank_b <= {top};
                CREATE OR REPLACE TEMP TABLE fame AS SELECT key, row_number() OVER (ORDER BY total DESC, key) place FROM reach;
            """)
            row = con.execute("""
                WITH shared AS (
                    SELECT n.source, n.other, count(y.tag) n FROM near n JOIN specific x ON x.key = n.source
                    LEFT JOIN specific y ON y.key = n.other AND y.tag = x.tag
                    WHERE n.other IN (SELECT key FROM specific) GROUP BY 1, 2
                ), slots AS (SELECT other, count(*) n FROM near GROUP BY 1)
                SELECT (SELECT avg((n > 0)::INT) FROM shared), (SELECT avg((n > 1)::INT) FROM shared),
                       (SELECT avg((l.a IS NOT NULL)::INT) FROM near n LEFT JOIN linked l ON l.a = least(n.source, n.other) AND l.b = greatest(n.source, n.other)),
                       (SELECT avg((f.place <= 200)::INT) FROM near n JOIN fame f ON f.key = n.other),
                       (SELECT median(f.place) FROM near n JOIN fame f ON f.key = n.other),
                       (SELECT max(n) FROM slots), (SELECT count(*) FROM slots), (SELECT count(DISTINCT source) FROM near)
            """).fetchone()
            recall = con.execute(f"""
                SELECT avg((least(coalesce(p.rank_a, 9e9), coalesce(p.rank_b, 9e9)) <= {top})::INT), count(*) FROM pairs p JOIN linked l USING (a, b)
            """).fetchone()
            bands = con.execute("""
                SELECT CASE WHEN s.place <= 1000 THEN 'top 1,000' WHEN s.place <= 5000 THEN '1,001-5,000' ELSE 'beyond 5,000' END band,
                       avg((o.place <= 200)::INT), median(o.place) FROM near n JOIN fame s ON s.key = n.source JOIN fame o ON o.key = n.other GROUP BY 1 ORDER BY 1
            """).fetchall()
            results[str(adjustment)] = {
                **dict(zip(("share_a_specific_tag", "share_two_specific_tags", "documented_link", "among_200_widest_audiences",
                            "median_audience_place", "most_lists_one_artist_enters", "distinct_neighbors", "artists"), _round(row))),
                "observed_linked_pairs_in_top": _round(recall), "by_seed_audience": [_round(b) for b in bands],
            }
    return {"dataset_id": manifest["dataset_id"], "top": top, "support": SUPPORT, "in_use": POPULARITY_ADJUSTMENT, "adjustments": results}


def coverage(root: Path) -> dict:
    """Separate three claims that are easy to confuse: an artist was asked about, an artist appears, and a useful pair was observed."""
    store, private, generation, manifest = verified_inputs(root, ("artist_tag", "genre", "tag"))
    found = current_dataset(store.root)
    if not found:
        raise ValueError("No similarity dataset is published")
    base, dataset = found
    with catalog_connection(store, private, manifest) as con:
        for table in ("artists", "tracks"):
            con.read_parquet(str(generation / f"resolved_{table}.parquet")).create_view(f"cov_{table}")
        with duckdb.connect(str(store.root / "duckdb" / manifest["snapshot_id"] / "catalog.duckdb"), read_only=True) as public:
            universe = public_universe(public, 100_000)
        con.execute("CREATE TEMP TABLE universe AS SELECT unnest(?::VARCHAR[]) key, unnest(range(1, ?)) place", [universe, len(universe) + 1])
        score_pairs(con, base)
        lookups = str(base / "lookups.parquet").replace("'", "''")
        con.execute(f"""
            CREATE TEMP TABLE asked AS SELECT source_mbid key, status FROM read_parquet('{lookups}');
            CREATE TEMP TABLE near AS SELECT a x, b y, least(coalesce(rank_a, 999999), coalesce(rank_b, 999999)) place FROM pairs
                UNION ALL SELECT b, a, least(coalesce(rank_a, 999999), coalesce(rank_b, 999999)) FROM pairs;
            CREATE TEMP TABLE everyone AS SELECT listener_id l, sum(qualifying_plays) plays FROM cov_tracks GROUP BY 1;
            CREATE TEMP TABLE library AS
                SELECT t.listener_id l, a.resolved_artist_mbid::VARCHAR key, any_value(a.resolved_artist_name) name, sum(t.qualifying_plays) plays
                FROM cov_tracks t JOIN cov_artists a USING (local_artist_id)
                WHERE a.match_scope = 'exact_artist' AND a.status IN ('verified','probable') AND t.qualifying_plays > 0 GROUP BY 1, 2;
            CREATE TEMP TABLE owned AS
                SELECT b.*, b.plays / e.plays share, row_number() OVER (PARTITION BY l ORDER BY b.plays DESC, key) place, u.place fame,
                       k.key IS NOT NULL asked, coalesce(k.status = 'ok', false) answered, r.key IS NOT NULL present
                FROM library b JOIN everyone e USING (l) LEFT JOIN asked k USING (key) LEFT JOIN reach r USING (key) LEFT JOIN universe u USING (key);
        """)
        measures = "count(*), avg(asked::INT), avg(present::INT), sum(plays * asked::INT) / sum(plays), sum(plays * present::INT) / sum(plays)"
        names = ("artists", "asked", "present", "asked_by_plays", "present_by_plays")
        table = lambda sql: [_round(row) for row in con.execute(sql).fetchall()]
        listeners = table(f"SELECT dense_rank() OVER (ORDER BY l), {measures} FROM owned GROUP BY l ORDER BY 1")
        top = table(f"SELECT dense_rank() OVER (ORDER BY l), {measures} FROM owned WHERE place <= 100 GROUP BY l ORDER BY 1")
        played = table(f"SELECT dense_rank() OVER (ORDER BY l), {measures} FROM owned WHERE plays >= 5 GROUP BY l ORDER BY 1")
        fame = table(f"""SELECT CASE WHEN fame <= 2000 THEN '1. top 2,000' WHEN fame <= 8000 THEN '2. 2,001-8,000' WHEN fame <= 20000 THEN '3. 8,001-20,000'
            WHEN fame <= 100000 THEN '4. 20,001-100,000' ELSE '5. beyond 100,000' END, {measures} FROM owned WHERE plays >= 5 GROUP BY 1 ORDER BY 1""")
        pairs = table("""
            SELECT x.l, y.l, count(*), avg(x.present::INT) FROM owned x JOIN owned y ON x.key = y.key AND x.l < y.l
            WHERE x.share >= .001 AND y.share >= .001 GROUP BY 1, 2 ORDER BY 1, 2""")
        con.execute("""
            CREATE TEMP TABLE anchors AS SELECT l, key FROM owned WHERE plays >= 5 AND share >= .0005;
            CREATE TEMP TABLE wanted AS SELECT r.l recipient, f.l friend, f.key, f.plays, f.asked, f.present FROM owned f JOIN everyone r ON r.l <> f.l
                LEFT JOIN owned h ON h.l = r.l AND h.key = f.key WHERE f.plays >= 8 AND f.share >= .0005 AND coalesce(h.plays, 0) <= 2;
            CREATE TEMP TABLE supported AS SELECT w.recipient, w.friend, w.key, count(n.y) edges, count(n.y) FILTER (n.place <= 100) close, count(n.y) FILTER (n.place <= 20) nearest
                FROM wanted w LEFT JOIN (SELECT n.x, n.y, n.place, a.l FROM near n JOIN anchors a ON a.key = n.y) n ON n.x = w.key AND n.l = w.recipient GROUP BY 1, 2, 3;
        """)
        directions = table("""
            SELECT recipient, friend, count(*), avg(asked::INT), avg(present::INT), avg((edges > 0)::INT), avg((close > 0)::INT), avg((nearest > 0)::INT),
                   sum(plays * (close > 0)::INT) / sum(plays) FROM wanted JOIN supported USING (recipient, friend, key) GROUP BY 1, 2 ORDER BY 1, 2""")
        # The planning figure counted a pair as answered when either artist had been asked about, whether or not the pair was returned.
        planning = con.execute("""
            SELECT avg((w.asked OR k.key IS NOT NULL)::INT), avg((n.x IS NOT NULL)::INT), count(*) FROM wanted w JOIN anchors a ON a.l = w.recipient
            LEFT JOIN asked k ON k.key = a.key LEFT JOIN near n ON n.x = w.key AND n.y = a.key""").fetchone()
        missing = con.execute("""SELECT l, name, plays, fame FROM owned WHERE NOT present AND plays >= 25 ORDER BY plays DESC LIMIT 60""").fetchall()
    direction_names = ("candidates", "asked", "present", "any_edge", "edge_within_100", "edge_within_20", "edge_within_100_by_plays")
    spread = lambda rows, at: [min(r[at] for r in rows), sorted(r[at] for r in rows)[len(rows) // 2], max(r[at] for r in rows)]
    summary = {
        "dataset_id": dataset["dataset_id"], "counts": dataset["counts"], "max_rank": MAX_RANK,
        "listeners": {label: {name: spread(rows, i + 1) for i, name in enumerate(names)}
                      for label, rows in (("all", listeners), ("at_least_5_plays", played), ("top_100", top))},
        "by_public_popularity_at_least_5_plays": {row[0]: dict(zip(names, row[1:])) for row in fame},
        "shared_favorites": {"pairs": len(pairs), "count": spread(pairs, 2), "present": spread(pairs, 3)},
        "directions": {"directions": len(directions), **{name: spread(directions, i + 2) for i, name in enumerate(direction_names)}},
        "anchor_candidate_pairs": dict(zip(("either_side_asked", "observed_edge", "pairs"), _round(planning))),
    }
    report = {**summary, "provenance": {k: manifest[k] for k in PROVENANCE}, "each_listener": listeners, "each_listener_top_100": top,
              "each_pair": pairs, "each_direction": directions, "often_played_but_absent": missing}
    _write_private(private / "similarity-coverage.json", json.dumps(report, indent=1, ensure_ascii=False).encode())
    return summary
