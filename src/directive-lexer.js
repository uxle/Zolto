/**
 * Zolto Directive Lexer — High-Performance Attribute & Block Scanner
 *
 * Handles the universal @directive … @/directive block syntax.
 */

// ─── Known directives ─────────────────────────────────────────────────────────

export const KNOWN_DIRECTIVES = new Set([
  'embed','collapse','tabs','tab','card','card-group',
  'steps','step','columns','column','badge','tag',
  'alert','timeline','event','progress','avatar','icon',
]);

/**
 * Directives that contain named child directives (not free-form Markdown).
 * Maps container → expected child directive name.
 */
export const CHILD_MAP = Object.freeze({
  'tabs':       'tab',
  'steps':      'step',
  'columns':    'column',
  'card-group': 'card',
  'timeline':   'event',
});

const RE_WORD_ARG = /^[a-z][a-z0-9-]*$/i;

function firstNonWS(line) {
  const len = line.length;
  for (let k = 0; k < len; k++) {
    const c = line.charCodeAt(k);
    if (c !== 32 && c !== 9) return k;
  }
  return -1;
}

function isBoundaryChar(ch) {
  if (ch === undefined) return true;
  const c = ch.charCodeAt(0);
  return c === 32 || c === 9 || c === 47; // space, tab, '/'
}

// ─── Attribute string parser ───────────────────────────────────────────────────

/**
 * Parse a directive attribute string into a structured object.
 *
 * @param {string} str
 * @returns {{ _first: string|null, [key: string]: any }}
 */
export function parseAttrStr(str) {
  const attrs = { _first: null };
  if (!str) return attrs;

  const src = str.trim();
  const len = src.length;
  if (len === 0) return attrs;

  let i = 0;
  let firstSeen = false;

  while (i < len) {
    // skip spaces & tabs
    while (i < len) {
      const c = src.charCodeAt(i);
      if (c === 32 || c === 9) i++;
      else break;
    }
    if (i >= len) break;

    // read key token until space, tab, or '='
    const keyStart = i;
    while (i < len) {
      const c = src.charCodeAt(i);
      if (c === 32 || c === 9 || c === 61) break; // ' ', '\t', '='
      i++;
    }
    if (i === keyStart) break;
    const key = src.slice(keyStart, i);

    // skip spaces & tabs
    while (i < len) {
      const c = src.charCodeAt(i);
      if (c === 32 || c === 9) i++;
      else break;
    }

    if (i >= len || src.charCodeAt(i) !== 61) { // !== '='
      if (!firstSeen && key.indexOf('-') === -1 && attrs._first === null) {
        if (RE_WORD_ARG.test(key)) {
          attrs._first = key;
          firstSeen = true;
          continue;
        }
      }
      attrs[key] = true;
    } else {
      i++; // skip '='
      firstSeen = true;
      let val;
      const q = i < len ? src.charCodeAt(i) : 0;
      if (q === 34 || q === 39) { // '"' or "'"
        i++; // skip opening quote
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
        if (i < len) i++; // skip closing quote
      } else {
        const valStart = i;
        while (i < len) {
          const c = src.charCodeAt(i);
          if (c === 32 || c === 9) break;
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
  }

  return attrs;
}

// ─── Child directive extractor ─────────────────────────────────────────────────

const CHILD_RE_CACHE = new Map();
function getChildRegexes(childName) {
  let entry = CHILD_RE_CACHE.get(childName);
  if (!entry) {
    entry = {
      openRe:  new RegExp(`^\\s*@${childName}(?:\\s+(.*))?\\s*$`),
      closeRe: new RegExp(`^\\s*@\\/${childName}\\s*$`),
    };
    CHILD_RE_CACHE.set(childName, entry);
  }
  return entry;
}

/**
 * Extract named child directive blocks from a body string.
 *
 * @param {string} bodyStr
 * @param {string} childName
 * @returns {Array<{ attrStr: string, body: string }>}
 */
export function extractChildren(bodyStr, childName) {
  const lines = bodyStr.split('\n');
  const len = lines.length;
  const { openRe, closeRe } = getChildRegexes(childName);
  const tagPrefix = '@' + childName;
  const closePrefix = '@/' + childName;
  const results = [];
  let i = 0;

  while (i < len) {
    const l = lines[i];
    const fn = firstNonWS(l);
    if (fn !== -1 && l.charCodeAt(fn) === 64 && l.startsWith(tagPrefix, fn)) {
      const m = openRe.exec(l);
      if (m) {
        const attrStr = (m[1] ?? '').trim();
        const bodyStart = i + 1;
        let depth = 1;
        i = bodyStart;
        while (i < len && depth > 0) {
          const cur = lines[i];
          const cfn = firstNonWS(cur);
          if (cfn !== -1 && cur.charCodeAt(cfn) === 64) {
            if (cur.startsWith(closePrefix, cfn) && closeRe.test(cur)) {
              depth--;
              if (depth === 0) break;
            } else if (cur.startsWith(tagPrefix, cfn) && openRe.test(cur)) {
              depth++;
            }
          }
          i++;
        }
        const bodyEnd = i;
        if (depth === 0) i++;
        results.push({ attrStr, body: lines.slice(bodyStart, bodyEnd).join('\n') });
        continue;
      }
    }
    i++;
  }

  return results;
}

// ─── Block lexer ──────────────────────────────────────────────────────────────

/**
 * Lex a single directive block starting at `lines[startI]`.
 *
 * @param {string[]} lines
 * @param {number}   startI
 * @param {string}   name
 * @param {string}   attrStr
 * @returns {{ tok: DirectiveToken, nextI: number }}
 */
export function lexDirective(lines, startI, name, attrStr) {
  const closeTag = '@/' + name;
  const openTag  = '@' + name;
  const openLen  = openTag.length;
  const closeLen = closeTag.length;
  const len      = lines.length;
  const bodyStart = startI + 1;
  let i     = bodyStart;
  let depth = 1;
  let closed = false;

  while (i < len) {
    const l = lines[i];
    const fn = firstNonWS(l);
    if (fn !== -1 && l.charCodeAt(fn) === 64) {
      if (l.startsWith(openTag, fn) && isBoundaryChar(l[fn + openLen])) {
        depth++;
      } else if (l.startsWith(closeTag, fn)) {
        const after = l[fn + closeLen];
        if (after === undefined || after === ' ') {
          depth--;
          if (depth === 0) { closed = true; break; }
        }
      }
    }
    i++;
  }

  const bodyEnd = i;
  if (closed) i++;

  return {
    tok: {
      type:    'directive',
      name,
      attrStr: attrStr.trim(),
      body:    lines.slice(bodyStart, bodyEnd).join('\n'),
      raw:     lines.slice(startI, i).join('\n'),
    },
    nextI: i,
  };
}
