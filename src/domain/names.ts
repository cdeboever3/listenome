// Keep credits, edition qualifiers, diacritics and punctuation boundaries.
export function fold(text = '') {
  return text
    .normalize('NFC')
    .toLowerCase()
    .replace(/[‘’]/g, "'")
    .replace(/[‐‑–—]/g, '-')
    .trim()
    .replace(/\s+/gu, ' ')
}
