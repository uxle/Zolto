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

const RE_DIRECTIVE  = /^@([\w-]+)(.*)?$/;
const RE_PERCENT    = /^(\d{1,3})%\s*\{(.*)$/;
const RE_PROP_ANIM  = /^([\w-]+)\s*:\s*(.+?)\s*->\s*(.+)$/;
const RE_ATTR       = /([\w-]+)=(?:"([^"]*)"|'([^']*)'|(\S+))/g;
const RE_QUOTED_DQ  = /^"([^"]*)"/;
const RE_QUOTED_SQ  = /^'([^']*)'/;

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
      const dm = RE_DIRECTIVE.exec(line);
      if (dm) {
        const name  = dm[1].toLowerCase();
        const rest  = (dm[2] || '').trim();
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
      const am = RE_PROP_ANIM.exec(line);
      if (am) {
        tokens.push({ type: ATK.PROP_LINE, prop: am[1], from: am[2].trim(), to: am[3].trim() });
        continue;
      }
    }

    tokens.push({ type: ATK.TEXT_LINE, value: line });
  }

  tokens.push({ type: ATK.EOF, value: null });
  return tokens;
}
