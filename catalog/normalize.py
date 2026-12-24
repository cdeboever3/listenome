"""Deterministic normalization utilities matching Listenome and upstream MetaBrainz semantics."""

from __future__ import annotations

import re
import unicodedata
from unidecode import unidecode

UUID_RE = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$", re.IGNORECASE)
SPOTIFY_TRACK_URI_RE = re.compile(r"^spotify:track:([A-Za-z0-9]{22})$")
SPOTIFY_URL_TRACK_RE = re.compile(r"open\.spotify\.com/track/([A-Za-z0-9]{22})")
SPOTIFY_URL_ARTIST_RE = re.compile(r"open\.spotify\.com/artist/([A-Za-z0-9]{22})")
SPOTIFY_URL_ALBUM_RE = re.compile(r"open\.spotify\.com/album/([A-Za-z0-9]{22})")

_APOSTROPHES_RE = re.compile(r"[\u2018\u2019\u02bc\u2032`]")
_DASHES_RE = re.compile(r"[\u2010\u2011\u2012\u2013\u2014\u2015\u2212]")
_WHITESPACE_RE = re.compile(r"\s+")
_NON_WORD_UNICODE_RE = re.compile(r"[^\w]+", re.UNICODE)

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


def canonical_token(text: str | None) -> str:
    """Match upstream MetaBrainz canonical_musicbrainz_data normalization exactly.

    Uses Unicode word-character filtering followed by Unidecode transliteration:
    `unidecode(re.sub(r'[^\\w]+', '', text).lower())`
    (with whitespace stripped from unidecode's CJK spacing output for consistent field comparison).
    """
    if not text:
        return ""
    stripped = _NON_WORD_UNICODE_RE.sub("", text).lower()
    return _WHITESPACE_RE.sub("", unidecode(stripped)).lower()


def combined_canonical_lookup(artist_credit_name: str, recording_name: str) -> str:
    """Build exact upstream MetaBrainz `combined_lookup` key.

    Matches `listenbrainz-server/mbid_mapping/mapping/canonical_musicbrainz_data.py`:
    `unidecode(re.sub(r'[^\\w]+', '', artist_credit_name + recording_name).lower())`
    """
    raw = _NON_WORD_UNICODE_RE.sub("", (artist_credit_name or "") + (recording_name or "")).lower()
    return unidecode(raw)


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
    return frozenset(_WHITESPACE_RE.sub("", m.group(1).lower()) for m in DISTINCT_VERSION_RE.finditer(title))


def script_bucket(text: str | None) -> str:
    """Classify text script for stratified evaluation ('latin_ascii', 'latin_diacritics', 'non_latin')."""
    if not text or not text.strip():
        return "latin_ascii"
    has_non_latin = False
    has_diacritics = False
    for ch in text:
        if ord(ch) < 128:
            continue
        cat = unicodedata.category(ch)
        if cat.startswith("L"):
            name = unicodedata.name(ch, "")
            if "LATIN" in name:
                has_diacritics = True
            else:
                has_non_latin = True
                break
    if has_non_latin:
        return "non_latin"
    if has_diacritics:
        return "latin_diacritics"
    return "latin_ascii"
