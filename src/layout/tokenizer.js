/**
 * Zolto Layout Engine — Tokenizer (Phase 8, Optimized)
 *
 * Scans layout directives and attribute strings with zero regex overhead.
 */

export const KNOWN_LAYOUT_DIRECTIVES = new Set([
  'layout', 'header', 'main', 'footer', 'sidebar', 'navigation', 'section',
  'container', 'spacer', 'box', 'grid', 'cell', 'flex', 'item', 'stack',
  'canvas', 'layer', 'pages', 'page', 'presentation', 'slide', 'title', 'subtitle',
  'notes', 'responsive', 'breakpoint', 'text', 'image', 'line', 'shape', 'rect',
]);

/**
 * Parse a layout block directive attribute string.
 *
 * @param {string} str
 * @returns {Record<string, any>}
 */
export function parseLayoutAttrStr(str) {
  const attrs = {};
  if (!str) return attrs;

  const src = str.trim();
  const len = src.length;
  if (len === 0) return attrs;

  let i = 0;

  while (i < len) {
    while (i < len) {
      const c = src.charCodeAt(i);
      if (c === 32 || c === 9) i++;
      else break;
    }
    if (i >= len) break;

    const keyStart = i;
    while (i < len) {
      const c = src.charCodeAt(i);
      if (c === 32 || c === 9 || c === 61) break;
      i++;
    }
    if (i === keyStart) break;
    const key = src.slice(keyStart, i);

    while (i < len) {
      const c = src.charCodeAt(i);
      if (c === 32 || c === 9) i++;
      else break;
    }

    if (i >= len || src.charCodeAt(i) !== 61) {
      attrs[key] = true;
      continue;
    }

    i++; // skip '='
    while (i < len) {
      const c = src.charCodeAt(i);
      if (c === 32 || c === 9) i++;
      else break;
    }
    if (i >= len) break;

    let val;
    const q = src.charCodeAt(i);
    if (q === 34 || q === 39) { // '"' or "'"
      i++;
      const qStart = i;
      let hasEscape = false;
      while (i < len) {
        const c = src.charCodeAt(i);
        if (c === 92 && i + 1 < len && src.charCodeAt(i + 1) === q) {
          hasEscape = true;
          i += 2;
          continue;
        }
        if (c === q) break;
        i++;
      }
      if (!hasEscape) {
        val = src.slice(qStart, i);
      } else {
        const qChar = String.fromCharCode(q);
        val = '';
        let k = qStart;
        while (k < i) {
          if (src.charCodeAt(k) === 92 && k + 1 < i && src.charCodeAt(k + 1) === q) {
            val += qChar;
            k += 2;
          } else {
            val += src[k++];
          }
        }
      }
      if (i < len) i++;
    } else {
      const valStart = i;
      let depth = 0;
      while (i < len) {
        const c = src.charCodeAt(i);
        if (c === 40) depth++;      // '('
        else if (c === 41) depth--; // ')'
        else if (depth === 0 && (c === 32 || c === 9)) break;
        i++;
      }
      const raw = src.slice(valStart, i);
      if (raw === 'true') val = true;
      else if (raw === 'false') val = false;
      else if (raw !== '' && !isNaN(Number(raw))) val = Number(raw);
      else val = raw;
    }

    attrs[key] = val;
  }

  return attrs;
}
