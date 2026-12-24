"""Deterministic normalization utilities for conservative music entity matching."""

from __future__ import annotations

import re
import unicodedata

UUID_RE = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$", re.IGNORECASE)
SPOTIFY_TRACK_URI_RE = re.compile(r"^spotify:track:([A-Za-z0-9]{22})$")
SPOTIFY_URL_TRACK_RE = re.compile(r"open\.spotify\.com/track/([A-Za-z0-9]{22})")
SPOTIFY_URL_ARTIST_RE = re.compile(r"open\.spotify\.com/artist/([A-Za-z0-9]{22})")
SPOTIFY_URL_ALBUM_RE = re.compile(r"open\.spotify\.com/album/([A-Za-z0-9]{22})")

_APOSTROPHES_RE = re.compile(r"[\u2018\u2019\u02bc\u2032`]")
_DASHES_RE = re.compile(r"[\u2010\u2011\u2012\u2013\u2014\u2015\u2212]")
_WHITESPACE_RE = re.compile(r"\s+")
_NON_ALNUM_RE = re.compile(r"[^a-z0-9]+")

# Conservative edition/remaster qualifier patterns (never strip live/remix/acoustic/demo/instrumental!)
_EDITION_SUFFIX_RE = re.compile(
    r"""
    \s*(?:
        -\s*(?:
            (?:\d{4}\s+)?remaster(?:ed)?(?:\s+\d{4})?
            |(?:\d{4}\s+)?digital\s+remaster
            |(?:stereo|mono)\s+remaster
            |album\s+version
            |single\s+version
            |explicit
        )
        |[\(\[]\s*(?:
            (?:\d{4}\s+)?remaster(?:ed)?(?:\s+\d{4})?
            |(?:\d{4}\s+)?digital\s+remaster
            |(?:deluxe|expanded|special|anniversary|collector'?s|bonus\s+track|standard)\s+(?:edition|version)
            |album\s+version
            |explicit
        )\s*[\)\]]
    )\s*$
    """,
    re.IGNORECASE | re.VERBOSE,
)

# Qualifiers that represent genuinely distinct musical versions and must NEVER be silently merged
DISTINCT_VERSION_RE = re.compile(
    r"\b(live|remix|acoustic|unplugged|demo|instrumental|karaoke|a\s*cappella|acapella|radio\s+edit|dub|extended\s+mix|club\s+mix|reprise|commentary)\b",
    re.IGNORECASE,
)


def valid_mbid(value: str | None) -> str | None:
    """Return canonical lowercase UUID if valid, else None."""
    if not value or not isinstance(value, str):
        return None
    cleaned = value.strip().lower()
    return cleaned if UUID_RE.match(cleaned) else None


def extract_spotify_track_id(uri: str | None) -> str | None:
    """Extract 22-char Spotify track ID from spotify:track:<id> URI."""
    if not uri or not isinstance(uri, str):
        return None
    m = SPOTIFY_TRACK_URI_RE.match(uri.strip())
    return m.group(1) if m else None


def fold_text(text: str | None) -> str:
    """Match Listenome's src/domain/names.ts fold() semantics exactly.

    Preserves diacritics, feature credits, and live/remaster qualifiers.
    """
    if not text:
        return ""
    s = unicodedata.normalize("NFC", text).lower()
    s = _APOSTROPHES_RE.sub("'", s)
    s = _DASHES_RE.sub("-", s)
    return _WHITESPACE_RE.sub(" ", s).strip()


def unaccent_alnum(text: str | None) -> str:
    """Produce MetaBrainz canonical_musicbrainz_data combined_lookup normalization.

    Matches MetaBrainz's `unaccent(lower(regexp_replace(..., '[^[:alnum:]]+', '', 'g')))`
    behavior: NFKD accent stripping + ASCII lowercase alphanumeric concatenation.
    """
    if not text:
        return ""
    decomposed = unicodedata.normalize("NFKD", text)
    stripped = "".join(ch for ch in decomposed if not unicodedata.combining(ch))
    return _NON_ALNUM_RE.sub("", stripped.lower())


def combined_canonical_lookup(artist_credit_name: str, recording_name: str) -> str:
    """Build the MetaBrainz canonical_musicbrainz_data combined_lookup key."""
    return unaccent_alnum(artist_credit_name) + unaccent_alnum(recording_name)


def strip_benign_remaster_suffix(title: str | None) -> str:
    """Strip only conservative remaster/edition suffixes for secondary candidate search.

    Returns folded text. Preserves live/remix/acoustic/demo/instrumental qualifiers.
    """
    base = fold_text(title)
    if not base:
        return ""
    prev = None
    cur = base
    while cur != prev:
        prev = cur
        cur = _EDITION_SUFFIX_RE.sub("", cur).strip()
    return cur


def version_qualifiers(title: str | None) -> frozenset[str]:
    """Return distinct musical version qualifiers present in a title (live, remix, acoustic, etc.)."""
    if not title:
        return frozenset()
    return frozenset(m.group(1).lower().replace(" ", "") for m in DISTINCT_VERSION_RE.finditer(title))
