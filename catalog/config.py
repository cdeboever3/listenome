"""Configuration, paths, official MetaBrainz endpoints, and licensing metadata."""

from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path

METABRAINZ_BASE_URL = "https://data.metabrainz.org/pub/musicbrainz"
MB_FULLEXPORT_BASE_URL = f"{METABRAINZ_BASE_URL}/data/fullexport"
MB_CANONICAL_BASE_URL = f"{METABRAINZ_BASE_URL}/canonical_data"
MB_JSON_DUMPS_BASE_URL = f"{METABRAINZ_BASE_URL}/data/json-dumps"
LB_FULLEXPORT_BASE_URL = f"{METABRAINZ_BASE_URL}/listenbrainz/fullexport"

USER_AGENT = "ListenomeCatalog/0.1.0 (https://github.com/cdeboever3/listenome)"

# Supported MusicBrainz PostgreSQL DB_SCHEMA_SEQUENCE values matching catalog/schema.py
SUPPORTED_MB_SCHEMA_SEQUENCES: frozenset[int] = frozenset({29, 30, 31})

# Version stamped onto every extracted Parquet table inventory entry
EXTRACTION_SCHEMA_VERSION = 2

# Archive filenames to download from MusicBrainz fullexport
FULLEXPORT_ARCHIVES = (
    "mbdump.tar.bz2",
    "mbdump-derived.tar.bz2",
    "mbdump-cover-art-archive.tar.bz2",
)

# Minimum free disk space safety floor (GiB) before starting downloads or extraction
MIN_FREE_DISK_GIB = 30.0

LICENSE_TIERS: dict[str, dict[str, str]] = {
    "cc0": {
        "spdx": "CC0-1.0",
        "name": "Creative Commons Zero 1.0 Universal (Public Domain)",
        "url": "https://creativecommons.org/publicdomain/zero/1.0/",
        "source_policy_url": "https://musicbrainz.org/doc/About/Data_License",
        "attribution_required": "no",
        "commercial_use": "permitted_by_license_metabrainz_requests_commercial_support",
        "notes": (
            "Core MusicBrainz relational facts (mbdump.tar.bz2) and MusicBrainz Canonical Data "
            "Dumps are published under CC0 1.0. MetaBrainz requests financial support from "
            "commercial users via Live Data Feed / sponsorship."
        ),
    },
    "supplementary_cc_by_nc_sa": {
        "spdx": "CC-BY-NC-SA-3.0",
        "name": "Creative Commons Attribution-NonCommercial-ShareAlike 3.0 Unported",
        "url": "https://creativecommons.org/licenses/by-nc-sa/3.0/",
        "source_policy_url": "https://musicbrainz.org/doc/About/Data_License",
        "attribution_required": "yes",
        "commercial_use": "non_commercial_without_separate_license",
        "notes": (
            "Derived MusicBrainz tables (mbdump-derived.tar.bz2: community tags, ratings, "
            "derived metadata) and Cover Art Archive database metadata dump "
            "(mbdump-cover-art-archive.tar.bz2, shipped with COPYING-CCShareAlike) are kept "
            "strictly separate from CC0 core reference facts. Actual cover art images are NOT "
            "contained in these dumps and remain copyrighted by their respective rights holders."
        ),
    },
}


@dataclass(frozen=True)
class CatalogPaths:
    """Resolved local paths for the public catalog and optional private sibling directory."""

    catalog_dir: Path
    private_dir: Path

    @classmethod
    def from_args(
        cls,
        catalog_dir: str | Path | None = None,
        private_dir: str | Path | None = None,
    ) -> CatalogPaths:
        from .storage import ensure_not_inside_repo, validate_disjoint_roots

        repo_root = Path(__file__).resolve().parent.parent
        default_catalog = repo_root.parent / "listenome-catalog"
        default_private = repo_root.parent / "listenome-private"
        c_raw = Path(catalog_dir or os.environ.get("LISTENOME_CATALOG_DIR") or default_catalog).expanduser()
        p_raw = Path(private_dir or os.environ.get("LISTENOME_PRIVATE_DIR") or default_private).expanduser()
        c_resolved, p_resolved = validate_disjoint_roots(c_raw, p_raw)
        ensure_not_inside_repo(c_resolved)
        ensure_not_inside_repo(p_resolved)
        return cls(catalog_dir=c_resolved, private_dir=p_resolved)

    @property
    def manifests_dir(self) -> Path:
        return self.catalog_dir / "manifests"

    @property
    def snapshots_dir(self) -> Path:
        return self.catalog_dir / "snapshots"

    @property
    def parquet_dir(self) -> Path:
        return self.catalog_dir / "parquet"

    @property
    def duckdb_dir(self) -> Path:
        return self.catalog_dir / "duckdb"

    def snapshot_manifest_dir(self, snapshot_id: str) -> Path:
        return self.manifests_dir / "snapshots" / snapshot_id

    def snapshot_parquet_dir(self, snapshot_id: str) -> Path:
        return self.parquet_dir / snapshot_id

    def snapshot_duckdb_path(self, snapshot_id: str) -> Path:
        return self.duckdb_dir / snapshot_id / "catalog.duckdb"

    @property
    def resolution_dir(self) -> Path:
        return self.private_dir / "catalog-resolution"
