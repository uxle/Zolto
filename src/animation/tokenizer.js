/**
 * Zolto Animation Tokenizer — Phase 11 (Optimized)
 *
 * Line-based scanner for @animate, @keyframes, @timeline, @presentation
 * directive content with charCode dispatch and single-pass declaration parsing.
 */

export const ATK = Object.freeze({
  DIRECTIVE:  'directive',
  PERCENT:    'percent',
  PROP_LINE:  'prop_line',
  TEXT_LINE:  'text_line',
  OPEN_BRACE: 'open_brace',
  CLOSE_BRACE:'close_brace',
  NEWLINE:    'newline',
  EOF:        'eof',
});

const RE_PERCENT    = /^(\d{1,3})%\s*\{(.*)$/;
const RE_ATTR       = /(?:^|\s)([\w-]+)=(?:"([^"]*)"|'([^']*)'|(\S+))/g;
const RE_QUOTED_DQ  = /^"([^"]*)"/;
const RE_QUOTED_SQ  = /^'([^']*)'/;

function isIdentChar(c) {
  return (c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95 || c === 45;
}

function parseDirectiveLine(line) {
  let end = 1;
  while (end < line.length && isIdentChar(line.charCodeAt(end))) end++;
  if (end === 1) return null;
  return { name: line.slice(1, end).toLowerCase(), rest: line.slice(end).trim() };
}

function parsePropAnimLine(line) {
  const colonIdx = line.indexOf(':');
  if (colonIdx <= 0) return null;
  const prop = line.slice(0, colonIdx).trimEnd();
  if (!prop) return null;
  for (let k = 0; k < prop.length; k++) {
    if (!isIdentChar(prop.charCodeAt(k))) return null;
  }
  const arrowIdx = line.indexOf('->', colonIdx + 1);
  if (arrowIdx === -1) return null;
  const from = line.slice(colonIdx + 1, arrowIdx).trim();
  const to = line.slice(arrowIdx + 2).trim();
  if (!from || !to) return null;
  return { prop, from, to };
}

/**
 * Parse a key=value attribute string into an object.
 * @param {string} str
 * @returns {Record<string, string>}
 */
export function parseAttrs(str) {
  const result = {};
  if (!str || str.indexOf('=') === -1) return result;
  let m;
  RE_ATTR.lastIndex = 0;
  while ((m = RE_ATTR.exec(str)) !== null) {
    result[m[1]] = m[2] ?? m[3] ?? m[4] ?? '';
  }
  return result;
}

/**
 * Tokenize animation block content into a flat token array.
 * @param {string} src
 * @returns {object[]}
 */
export function tokenizeAnimation(src) {
  const lines = String(src || '').split('\n');
  const len = lines.length;
  const tokens = [];

  for (let i = 0; i < len; i++) {
    const line = lines[i].trimStart();
    if (!line) {
      tokens.push({ type: ATK.NEWLINE, value: '' });
      continue;
    }

    const c0 = line.charCodeAt(0);
    if (line.length === 1) {
      if (c0 === 123) { tokens.push({ type: ATK.OPEN_BRACE, value: '{' }); continue; }
      if (c0 === 125) { tokens.push({ type: ATK.CLOSE_BRACE, value: '}' }); continue; }
    }

    // @directive ...
    if (c0 === 64) {
      const dm = parseDirectiveLine(line);
      if (dm) {
        const { name, rest } = dm;
        const attrs = parseAttrs(rest);
        let quoted = null;
        if (rest) {
          const rq = rest.charCodeAt(0);
          if (rq === 34) quoted = RE_QUOTED_DQ.exec(rest)?.[1] ?? null;
          else if (rq === 39) quoted = RE_QUOTED_SQ.exec(rest)?.[1] ?? null;
        }
        tokens.push({ type: ATK.DIRECTIVE, name, rest, attrs, quoted });
        continue;
      }
    }

    // 0% { ... } or 60% { ... }
    if (c0 >= 48 && c0 <= 57 && line.indexOf('%') !== -1) {
      const pm = RE_PERCENT.exec(line);
      if (pm) {
        const pct = parseInt(pm[1], 10);
        let body = pm[2];
        if (body.endsWith('}')) body = body.slice(0, -1);
        const decls = [];
        let start = 0;
        const bLen = body.length;
        while (start < bLen) {
          let semi = body.indexOf(';', start);
          if (semi === -1) semi = bLen;
          const part = body.slice(start, semi).trim();
          if (part) {
            const ci = part.indexOf(':');
            if (ci !== -1) {
              decls.push([part.slice(0, ci).trim(), part.slice(ci + 1).trim()]);
            }
          }
          start = semi + 1;
        }
        tokens.push({ type: ATK.PERCENT, percent: pct, declarations: decls });
        continue;
      }
    }

    // prop: from -> to
    if (line.indexOf('->') !== -1) {
      const am = parsePropAnimLine(line);
      if (am) {
        tokens.push({ type: ATK.PROP_LINE, prop: am.prop, from: am.from, to: am.to });
        continue;
      }
    }

    tokens.push({ type: ATK.TEXT_LINE, value: line });
  }

  tokens.push({ type: ATK.EOF, value: null });
  return tokens;
}
