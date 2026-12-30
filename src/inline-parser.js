/**
 * Zolto Inline Parser — High-Performance Plain-Text Batching Engine
 *
 * Phase 1: bold · italic · bold-italic · inline-code · strikethrough
 *           links · images · auto-links · backslash-escapes · hard/soft breaks
 *           variable refs · footnote refs
 * Phase 2: ^superscript^ · ~subscript~ · ==highlight== · [[kbd]] · &entity;
 *          smart dashes/ellipsis · [text][id] / [id][] reference links
 * Phase 4: $expr$ currency-safe inline math · @ref(label) cross-reference
 *
 * Optimization notes:
 *   - Uint8Array(128) SPECIAL lookup table batches normal prose runs in one slice()
 *     instead of advancing 1 char at a time through Tokenizer getters/setters.
 *   - Fast-path returns immediately when input contains no special triggers.
 *   - Sticky regexes (flag 'y') parse HTML entities with zero substring allocations.
 *   - Inline math blank-line check avoids allocating src.slice(pos, ci).
 *   - applySmart() short-circuits when no '-' or '.' is present.
 */

import * as AST from './ast.js';
import { HTML_ENTITIES } from './tokenizer.js';
import { parseMath } from './math-parser.js';

const ESCAPABLE = /[!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~]/;
const XML_ENTITIES = new Set(['amp', 'lt', 'gt', 'quot', 'apos']);

// Sticky regexes for zero-allocation HTML entity matching at arbitrary offsets
const RE_ENT_NAME = /([a-zA-Z][a-zA-Z0-9]{0,31});/y;
const RE_ENT_DEC  = /#(\d{1,7});/y;
const RE_ENT_HEX  = /#[xX]([0-9A-Fa-f]{1,6});/y;

const RE_VAR_NAME = /^[\w$][\w$-]*$/;
const RE_AUTO_URL = /^[A-Za-z][A-Za-z\d+.-]{1,31}:/;
const RE_AUTO_EM  = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

// 128-byte ASCII trigger table: 1 = syntax trigger char that may start an inline construct
const SPECIAL = new Uint8Array(128);
SPECIAL[10]  = 1; // \n
SPECIAL[33]  = 1; // !
SPECIAL[36]  = 1; // $
SPECIAL[38]  = 1; // &
SPECIAL[42]  = 1; // *
SPECIAL[60]  = 1; // <
SPECIAL[61]  = 1; // =
SPECIAL[64]  = 1; // @
SPECIAL[91]  = 1; // [
SPECIAL[92]  = 1; // \
SPECIAL[94]  = 1; // ^
SPECIAL[95]  = 1; // _
SPECIAL[96]  = 1; // `
SPECIAL[123] = 1; // {
SPECIAL[126] = 1; // ~

// ─── Public API ───────────────────────────────────────────────────────────────

/**
 * @param {string}  src
 * @param {object}  [opts]
 * @param {Map}     [opts.refs]     id → {href, title} for reference links
 * @param {Map}     [opts.variables] name → value
 * @param {boolean} [opts.smartPunctuation=true]
 * @returns {AST.Node[]}
 */
export function parseInline(src, opts = {}) {
  if (!src) return [];
  const smart = opts.smartPunctuation !== false;

  // Fast path: scan for any trigger character. If none exist, skip allocating
  // InlineParser altogether and return a single text node directly.
  const len = src.length;
  for (let k = 0; k < len; k++) {
    const code = src.charCodeAt(k);
    if (code < 128 && SPECIAL[code] === 1) {
      return new InlineParser(src, opts, smart, k).parse();
    }
  }
  return [AST.text(applySmart(src, smart))];
}

// ─── Smart punctuation ────────────────────────────────────────────────────────

function applySmart(str, enabled) {
  if (!enabled || (str.indexOf('--') === -1 && str.indexOf('...') === -1)) {
    return str;
  }
  return str
    .replace(/---/g, '\u2014')    // em dash
    .replace(/--/g,  '\u2013')    // en dash
    .replace(/\.\.\./g, '\u2026'); // ellipsis
}

// ─── InlineParser ─────────────────────────────────────────────────────────────

class InlineParser {
  constructor(src, opts, smart, firstSpecial = 0) {
    this.src   = src;
    this.len   = src.length;
    this.pos   = firstSpecial;
    this.opts  = opts;
    this.nodes = [];
    this.buf   = firstSpecial > 0 ? src.slice(0, firstSpecial) : '';
    this.smart = smart;
  }

  flush() {
    if (this.buf) {
      this.nodes.push(AST.text(applySmart(this.buf, this.smart)));
      this.buf = '';
    }
  }

  push(node) {
    this.flush();
    this.nodes.push(node);
  }

  // ── Main loop (batches plain text runs between triggers) ───────────────

  parse() {
    const src = this.src;
    const len = this.len;

    while (this.pos < len) {
      const start = this.pos;
      // Fast-forward over plain characters in a tight integer loop
      let p = start;
      while (p < len) {
        const code = src.charCodeAt(p);
        if (code < 128 && SPECIAL[code] === 1) break;
        p++;
      }
      if (p > start) {
        this.buf += src.slice(start, p);
        this.pos = p;
        if (p >= len) break;
      }
      this.step(src.charCodeAt(this.pos));
    }

    this.flush();
    return this.nodes;
  }

  step(code) {
    const src = this.src;
    const pos = this.pos;

    switch (code) {
      case 92: { // '\'
        const n = pos + 1 < this.len ? src[pos + 1] : '';
        if (n && ESCAPABLE.test(n)) { this.pos = pos + 2; this.buf += n; return; }
        if (n === '\n') { this.pos = pos + 2; this.push(AST.linebreak()); return; }
        break;
      }
      case 38: // '&'
        if (this.tryHtmlEntity()) return;
        break;
      case 96: // '`'
        if (this.tryCode()) return;
        break;
      case 42: // '*'
      case 95: { // '_'
        let run = 0;
        while (pos + run < this.len && src.charCodeAt(pos + run) === code) run++;
        const ch = src[pos];
        for (let n = run < 3 ? run : 3; n >= 1; n--) {
          if (this.tryEmphasis(ch, n)) return;
        }
        this.buf += ch;
        this.pos = pos + 1;
        return;
      }
      case 126: // '~'
        if (src.charCodeAt(pos + 1) === 126 && this.tryStrike()) return;
        if (this.trySubscript()) return;
        break;
      case 94: // '^'
        if (this.trySuperscript()) return;
        break;
      case 61: // '='
        if (src.charCodeAt(pos + 1) === 61 && this.tryHighlight()) return;
        break;
      case 91: // '['
        if (src.charCodeAt(pos + 1) === 91 && this.tryKbd()) return;
        if (src.charCodeAt(pos + 1) === 94 && this.tryFootnoteRef()) return;
        if (this.tryLink()) return;
        break;
      case 123: // '{'
        if (src.charCodeAt(pos + 1) === 123 && this.tryVarRef()) return;
        break;
      case 33: // '!'
        if (src.charCodeAt(pos + 1) === 91 && this.tryImage()) return;
        break;
      case 36: // '$'
        if (this.tryInlineMath()) return;
        break;
      case 64: // '@'
        if (src.startsWith('@ref(', pos) && this.tryMathRef()) return;
        break;
      case 60: // '<'
        if (this.tryAutoLink()) return;
        break;
      case 10: { // '\n'
        const hard = this.buf.endsWith('  ') || this.buf.endsWith('\t');
        if (hard) this.buf = this.buf.replace(/[ \t]+$/, '');
        this.push(hard ? AST.linebreak() : AST.softbreak());
        this.pos = pos + 1;
        return;
      }
    }

    this.buf += src[pos];
    this.pos = pos + 1;
  }

  // ── HTML entity (Phase 2) — sticky regex, zero substring allocation ────

  tryHtmlEntity() {
    const start = this.pos + 1;
    const src = this.src;
    const c1 = src.charCodeAt(start);

    if (c1 === 35) { // '#'
      RE_ENT_DEC.lastIndex = start;
      const decM = RE_ENT_DEC.exec(src);
      if (decM) {
        this.pos = RE_ENT_DEC.lastIndex;
        this.push(AST.htmlEntity(`#${decM[1]}`));
        return true;
      }
      RE_ENT_HEX.lastIndex = start;
      const hexM = RE_ENT_HEX.exec(src);
      if (hexM) {
        this.pos = RE_ENT_HEX.lastIndex;
        this.push(AST.htmlEntity(`#x${hexM[1]}`));
        return true;
      }
      return false;
    }

    RE_ENT_NAME.lastIndex = start;
    const nameM = RE_ENT_NAME.exec(src);
    if (nameM) {
      const name = nameM[1];
      if (name in HTML_ENTITIES || XML_ENTITIES.has(name)) {
        this.pos = RE_ENT_NAME.lastIndex;
        this.push(AST.htmlEntity(name));
        return true;
      }
    }
    return false;
  }

  // ── Inline code ────────────────────────────────────────────────────────

  tryCode() {
    const saved = this.pos;
    const src = this.src;
    const len = this.len;
    let ticks = 0;
    while (this.pos + ticks < len && src.charCodeAt(this.pos + ticks) === 96) ticks++;
    this.pos += ticks;
    const closeRel = this.findTicks(ticks);
    if (closeRel === -1) { this.pos = saved; return false; }
    let content = src.slice(this.pos, this.pos + closeRel);
    this.pos += closeRel + ticks;
    if (content.length > 2 && content.charCodeAt(0) === 32 && content.charCodeAt(content.length - 1) === 32) {
      content = content.slice(1, -1);
    }
    this.push(AST.inlineCode(content));
    return true;
  }

  findTicks(tl) {
    const src = this.src;
    const len = this.len;
    const base = this.pos;
    let j = 0;
    while (base + j < len) {
      if (src.charCodeAt(base + j) === 96) {
        let run = 0;
        while (base + j + run < len && src.charCodeAt(base + j + run) === 96) run++;
        if (run === tl) return j;
        j += run;
      } else {
        j++;
      }
    }
    return -1;
  }

  // ── Emphasis ───────────────────────────────────────────────────────────

  tryEmphasis(ch, dl) {
    const saved = this.pos;
    const src = this.src;
    const nextCh = src[saved + dl];
    if (!nextCh || /\s/.test(nextCh)) return false;
    if (ch === '_') {
      const prev = saved > 0 ? src[saved - 1] : '\0';
      if (/[a-zA-Z0-9]/.test(prev)) return false;
    }
    this.pos = saved + dl;
    const closeRel = this.findClosingDelim(ch, dl);
    if (closeRel === -1) { this.pos = saved; return false; }
    const inner = src.slice(this.pos, this.pos + closeRel);
    this.pos += closeRel + dl;
    const children = parseInline(inner, this.opts);
    this.push(dl === 1 ? AST.italic(children) : dl === 2 ? AST.bold(children) : AST.bold([AST.italic(children)]));
    return true;
  }

  findClosingDelim(ch, dl) {
    const src = this.src;
    const len = this.len;
    const base = this.pos;
    const chCode = ch.charCodeAt(0);
    let j = 0;
    while (base + j < len) {
      const c = src.charCodeAt(base + j);
      if (c === 92) { j += 2; continue; } // '\'
      if (c === 96) { // '`'
        let ticks = 0;
        while (base + j + ticks < len && src.charCodeAt(base + j + ticks) === 96) ticks++;
        j += ticks;
        while (base + j < len) {
          if (src.charCodeAt(base + j) === 96) {
            let run = 0;
            while (base + j + run < len && src.charCodeAt(base + j + run) === 96) run++;
            j += run;
            if (run === ticks) break;
          } else {
            j++;
          }
        }
        continue;
      }
      if (c === chCode) {
        let run = 0;
        while (base + j + run < len && src.charCodeAt(base + j + run) === chCode) run++;
        if (run === dl) {
          if (chCode === 95) { // '_'
            const after = src[base + j + run] ?? '';
            if (/[a-zA-Z0-9]/.test(after)) { j += run; continue; }
          }
          return j;
        }
        j += run;
        continue;
      }
      j++;
    }
    return -1;
  }

  // ── Strikethrough ──────────────────────────────────────────────────────

  tryStrike() {
    const start = this.pos + 2;
    const ci = this.src.indexOf('~~', start);
    if (ci === -1 || ci === start) return false;
    const inner = this.src.slice(start, ci);
    this.pos = ci + 2;
    this.push(AST.strikethrough(parseInline(inner, this.opts)));
    return true;
  }

  // ── Subscript ~text~ (Phase 2) ─────────────────────────────────────────

  trySubscript() {
    const start = this.pos + 1;
    if (start >= this.len) return false;
    const first = this.src[start];
    if (first === '~' || /\s/.test(first)) return false;
    const ci = this.src.indexOf('~', start);
    if (ci === -1 || ci === start || /\s/.test(this.src[ci - 1])) return false;
    const inner = this.src.slice(start, ci);
    this.pos = ci + 1;
    this.push(AST.subscript(parseInline(inner, this.opts)));
    return true;
  }

  // ── Superscript ^text^ (Phase 2) ───────────────────────────────────────

  trySuperscript() {
    const start = this.pos + 1;
    if (start >= this.len || /\s/.test(this.src[start])) return false;
    const ci = this.src.indexOf('^', start);
    if (ci === -1 || ci === start) return false;
    const inner = this.src.slice(start, ci);
    this.pos = ci + 1;
    this.push(AST.superscript(parseInline(inner, this.opts)));
    return true;
  }

  // ── Highlight ==text== (Phase 2) ───────────────────────────────────────

  tryHighlight() {
    const start = this.pos + 2;
    const ci = this.src.indexOf('==', start);
    if (ci === -1 || ci === start) return false;
    const inner = this.src.slice(start, ci);
    this.pos = ci + 2;
    this.push(AST.highlight(parseInline(inner, this.opts)));
    return true;
  }

  // ── Keyboard key [[key]] (Phase 2) ─────────────────────────────────────

  tryKbd() {
    const start = this.pos + 2;
    const ci = this.src.indexOf(']]', start);
    if (ci === -1 || ci === start) return false;
    const inner = this.src.slice(start, ci).trim();
    if (!inner) return false;
    this.pos = ci + 2;
    this.push(AST.kbd(inner));
    return true;
  }

  // ── Variable reference {{name}} ────────────────────────────────────────

  tryVarRef() {
    const start = this.pos + 2;
    const ci = this.src.indexOf('}}', start);
    if (ci === -1) return false;
    const name = this.src.slice(start, ci).trim();
    if (!RE_VAR_NAME.test(name)) return false;
    this.pos = ci + 2;
    this.push(AST.variableRef(name));
    return true;
  }

  // ── Footnote reference [^id] ───────────────────────────────────────────

  tryFootnoteRef() {
    const start = this.pos + 2;
    const ci = this.src.indexOf(']', start);
    if (ci === -1) return false;
    const id = this.src.slice(start, ci).trim();
    if (!id) return false;
    this.pos = ci + 1;
    this.push(AST.footnoteRef(id, 0));
    return true;
  }

  // ── Inline math $expr$ (Phase 4) — currency-safe delimiter matching ────

  tryInlineMath() {
    const start = this.pos + 1;
    const src = this.src;
    if (start >= this.len || /\s/.test(src[start])) return false;

    const nextBlankLine = src.indexOf('\n\n', start);
    let searchFrom = start;
    for (;;) {
      const ci = src.indexOf('$', searchFrom);
      if (ci === -1) return false;
      if (nextBlankLine !== -1 && nextBlankLine < ci) return false;
      const before = src[ci - 1];
      const after  = src[ci + 1] ?? '';
      if (/\s/.test(before) || (after >= '0' && after <= '9')) {
        searchFrom = ci + 1;
        continue;
      }
      const content = src.slice(start, ci);
      this.pos = ci + 1;
      const { ast, errors } = parseMath(content);
      this.push(AST.mathInline(content, ast, { parseErrors: errors }));
      return true;
    }
  }

  // ── Equation cross-reference @ref(label) (Phase 4) ─────────────────────

  tryMathRef() {
    const start = this.pos + 5; // '@ref('
    const ci = this.src.indexOf(')', start);
    if (ci === -1) return false;
    const id = this.src.slice(start, ci).trim();
    if (!id) return false;
    this.pos = ci + 1;
    this.push(AST.mathRef(id));
    return true;
  }

  // ── Image ![alt](src "title") ──────────────────────────────────────────

  tryImage() {
    const saved = this.pos;
    const src = this.src;
    this.pos = saved + 2;
    const ae = this.matchBracket();
    if (ae === -1) { this.pos = saved; return false; }
    const alt = src.slice(this.pos, this.pos + ae);
    this.pos += ae + 1;
    if (src.charCodeAt(this.pos) !== 40) { this.pos = saved; return false; } // '('
    this.pos++;
    const de = this.matchParen();
    if (de === -1) { this.pos = saved; return false; }
    const dest = src.slice(this.pos, this.pos + de).trim();
    this.pos += de + 1;
    const { href: src2, title } = parseLinkDest(dest);
    this.push(AST.image(src2, alt, { title, lazy: true }));
    return true;
  }

  // ── Link [text](url) or [text][id] or [id][] (Phase 2) ─────────────────

  tryLink() {
    const saved = this.pos;
    const src = this.src;
    this.pos = saved + 1;
    const te = this.matchBracket();
    if (te === -1) { this.pos = saved; return false; }
    const textSrc = src.slice(this.pos, this.pos + te);
    this.pos += te + 1;

    // Inline link [text](url)
    if (src.charCodeAt(this.pos) === 40) { // '('
      this.pos++;
      const de = this.matchParen();
      if (de === -1) { this.pos = saved; return false; }
      const dest = src.slice(this.pos, this.pos + de).trim();
      this.pos += de + 1;
      const { href, title } = parseLinkDest(dest);
      this.push(AST.link(href, parseInline(textSrc, this.opts), title));
      return true;
    }

    // Reference link [text][id] or [id][] (Phase 2)
    if (src.charCodeAt(this.pos) === 91) { // '['
      const rSaved = this.pos;
      this.pos++;
      const re = this.matchBracket();
      if (re !== -1) {
        const refId = src.slice(this.pos, this.pos + re).trim().toLowerCase();
        this.pos += re + 1;
        const lookupId = refId || textSrc.toLowerCase();
        const refs = this.opts.refs;
        if (refs && refs.has(lookupId)) {
          const ref = refs.get(lookupId);
          this.push(AST.link(ref.href, parseInline(textSrc, this.opts), ref.title));
          return true;
        }
        this.push(AST.refLink(lookupId, parseInline(textSrc, this.opts)));
        return true;
      }
      this.pos = rSaved;
    }

    this.pos = saved;
    return false;
  }

  // ── Auto-link ──────────────────────────────────────────────────────────

  tryAutoLink() {
    const start = this.pos + 1;
    const ci = this.src.indexOf('>', start);
    if (ci === -1) return false;
    const content = this.src.slice(start, ci);
    if (!content || /\s/.test(content)) return false;
    const isUrl   = RE_AUTO_URL.test(content);
    const isEmail = !isUrl && RE_AUTO_EM.test(content);
    if (!isUrl && !isEmail) return false;
    this.pos = ci + 1;
    const href = isEmail && !content.startsWith('mailto:') ? `mailto:${content}` : content;
    this.push(AST.link(href, [AST.text(content)]));
    return true;
  }

  // ── Bracket / paren helpers ────────────────────────────────────────────

  matchBracket() {
    const src = this.src;
    const len = this.len;
    const base = this.pos;
    let depth = 0;
    let j = 0;
    while (base + j < len) {
      const c = src.charCodeAt(base + j);
      if (c === 92) { j += 2; continue; } // '\'
      if (c === 91) depth++;              // '['
      else if (c === 93) {                // ']'
        if (depth === 0) return j;
        depth--;
      }
      j++;
    }
    return -1;
  }

  matchParen() {
    const src = this.src;
    const len = this.len;
    const base = this.pos;
    let depth = 0;
    let j = 0;
    while (base + j < len) {
      const c = src.charCodeAt(base + j);
      if (c === 92) { j += 2; continue; } // '\'
      if (c === 40) depth++;              // '('
      else if (c === 41) {                // ')'
        if (depth === 0) return j;
        depth--;
      }
      j++;
    }
    return -1;
  }
}

// ─── Link destination parser ──────────────────────────────────────────────────

function parseLinkDest(inner) {
  if (!inner) return { href: '', title: null };
  if (inner.charCodeAt(0) === 60) { // '<'
    const close = inner.indexOf('>');
    if (close !== -1) {
      return { href: inner.slice(1, close), title: parseLinkTitle(inner.slice(close + 1).trim()) };
    }
  }
  let depth = 0;
  let i = 0;
  while (i < inner.length) {
    const c = inner.charCodeAt(i);
    if (c === 40) depth++;
    else if (c === 41) depth--;
    else if (c === 32 && depth === 0) break;
    i++;
  }
  return { href: inner.slice(0, i), title: parseLinkTitle(inner.slice(i).trim()) };
}

function parseLinkTitle(str) {
  if (!str) return null;
  const first = str[0];
  const last  = str[str.length - 1];
  if ((first === '"' && last === '"') ||
      (first === "'" && last === "'") ||
      (first === '(' && last === ')')) {
    return str.slice(1, -1);
  }
  return null;
}
