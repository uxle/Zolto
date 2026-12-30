/**
 * Zolto Block Lexer — High-Performance Dispatch Engine
 *
 * Phase 1: frontmatter · fenced_code · heading · hr · blockquote
 *           list · table · comment · html_block · import ·
 *           variable_def · footnote_def · blank · paragraph
 * Phase 2: admonition · reference_def · definition_list · table.caption
 * Phase 3: @directive universal syntax
 * Phase 4: @math raw block
 * Phase 5–12: @diagram · @chart · @vector · @layout · @interactive ·
 *             @animation · @plugin raw blocks
 *
 * Optimization notes:
 *   - First-non-whitespace charCode dispatch eliminates ~85% of regex calls per line.
 *   - All block/directive regexes are pre-compiled at module scope.
 *   - Raw block bodies are sliced once from `lines` instead of pushing into temp arrays.
 *   - Zero-allocation whitespace / blank checks avoid regex overhead on ASCII input.
 */

import { KNOWN_DIRECTIVES, lexDirective } from './directive-lexer.js';

// ─── Token type constants ─────────────────────────────────────────────────────
export const T = Object.freeze({
  FRONTMATTER:       'frontmatter',
  FENCED_CODE:       'fenced_code',
  HEADING:           'heading',
  HR:                'hr',
  BLOCKQUOTE:        'blockquote',
  LIST:              'list',
  TABLE:             'table',
  COMMENT:           'comment',
  HTML_BLOCK:        'html_block',
  IMPORT:            'import',
  VARIABLE_DEF:      'variable_def',
  FOOTNOTE_DEF:      'footnote_def',
  ADMONITION:        'admonition',        // Phase 2
  REFERENCE_DEF:     'reference_def',     // Phase 2
  DEFINITION_LIST:   'definition_list',   // Phase 2
  DIRECTIVE:         'directive',         // Phase 3
  MATH_BLOCK:        'math_block',        // Phase 4
  DIAGRAM_BLOCK:     'diagram_block',     // Phase 5
  CHART_BLOCK:       'chart_block',       // Phase 6
  VECTOR_BLOCK:      'vector_block',      // Phase 7
  LAYOUT_BLOCK:      'layout_block',      // Phase 8
  COMPONENT_BLOCK:   'component_block',   // Phase 9
  INTERACTIVE_BLOCK: 'interactive_block', // Phase 10
  ANIMATION_BLOCK:   'animation_block',   // Phase 11
  PLUGIN_BLOCK:      'plugin_block',      // Phase 12
  BLANK:             'blank',
  PARAGRAPH:         'paragraph',
});

// ─── Admonition types (kept in sync with ast.js) ─────────────────────────────
const ADMON_TYPES = new Set([
  'info','warning','tip','success','danger','note',
  'definition','theorem','proof','caution','important',
  'example','question','bug','quote','abstract','todo',
  'failure','seealso','summary','hint','check','attention',
]);

// ─── Pre-compiled block regex patterns ────────────────────────────────────────
const RE = {
  BLANK:        /^\s*$/,
  HEADING:      /^[ \t]*(#{1,6})(?:[ \t]+|$)(.*)/,
  HR:           /^(?:[-*_=~][ \t]*){3,}[ \t]*$/,
  FENCE_OPEN:   /^(`{3,}|~{3,})([ \t]*\S.*)?$/,
  BLOCKQUOTE:   /^(>+)[ \t]?(.*)/,
  UL_ITEM:      /^([ \t]*)[*+-][ \t]+(.*)/,
  OL_ITEM:      /^([ \t]*)(\d{1,9})([.)])[ \t]+(.*)/,
  TABLE_SEP:    /^\|?[ \t]*:?-{1,}:?[ \t]*(?:\|[ \t]*:?-{1,}:?[ \t]*)*\|?[ \t]*$/,
  HTML_TAG:     /^<([A-Za-z][A-Za-z0-9-]*)(?:[ \t>\/]|$)/,
  IMPORT:       /^@import[ \t]+['"]([^'"]+)['"][ \t]*$/,
  VAR_DEF:      /^@var[ \t]+([\w$][\w$-]*)[ \t]*=[ \t]*(.+)$/,
  FOOTNOTE_DEF: /^\[\^([^\]]+)\]:[ \t]*(.*)/,
  // Phase 2
  ADMON_OPEN:   /^\[([a-zA-Z]+)(?:[ \t]+title=["']([^"']+)["'])?\][ \t]*$/,
  ADMON_CLOSE:  /^\[\/([a-zA-Z]+)\][ \t]*$/,
  REF_DEF:      /^\[([^\]^/\s][^\]]*)\]:[ \t]+(\S+)(?:[ \t]+"([^"]*)")?[ \t]*$/,
  DEFLIST_ITEM: /^:[ \t]+(.+)/,
  CAPTION:      /^(?:Table|Caption|Figure):[ \t]+(.+)$/i,
  // Pre-compiled @block openers & closers
  MATH_OPEN:       /^[ \t]*@math(?:\s+(.*))?\s*$/,
  MATH_CLOSE:      /^[ \t]*@\/math\s*$/,
  DIAGRAM_OPEN:    /^[ \t]*@diagram(?:\s+(.*))?\s*$/,
  DIAGRAM_CLOSE:   /^[ \t]*@\/diagram\s*$/,
  CHART_OPEN:      /^[ \t]*@chart(?:\s+(.*))?\s*$/,
  CHART_CLOSE:     /^[ \t]*@\/chart\s*$/,
  VECTOR_OPEN:     /^[ \t]*@vector(?:\s+(.*))?\s*$/,
  VECTOR_CLOSE:    /^[ \t]*@\/vector\s*$/,
  PLUGIN_OPEN:     /^[ \t]*@plugin(?:\s+.*)?\s*$/,
  PLUGIN_CLOSE:    /^[ \t]*@\/plugin\s*$/,
  LAYOUT_OPEN:     /^[ \t]*@(layout|grid|flex|stack|canvas|pages|presentation)(?:\s+(.*))?\s*$/,
  INTERACT_OPEN:   /^[ \t]*@(interactive|form|quiz|deck|poll|tasks|state|shared)(?:[\s{].*)?\s*$/,
  ANIM_OPEN:       /^[ \t]*@(animate|keyframes|slides|anim-timeline)(?:\s+.*)?\s*$/,
  GENERIC_DIR:     /^[ \t]*@([a-z][a-z0-9-]*)(.*)$/,
  PARA_MATH_INT:   /^@math(?:\s|$)/,
  PARA_DIR_INT:    /^@([a-z][a-z0-9-]*)(?:\s|$)/,
  INDENT_STRIP_4:  /^[ \t]{1,4}/,
  BQ_STRIP:        /^>+[ \t]?/,
  DEF_STRIP:       /^:[ \t]+/,
  COMMENT_HEAD:    /^<!--\s?/,
  COMMENT_TAIL:    /\s?-->$/,
};

const BLOCK_TAGS = new Set([
  'address','article','aside','base','basefont','blockquote','body','caption',
  'center','col','colgroup','dd','details','dialog','dir','div','dl','dt',
  'fieldset','figcaption','figure','footer','form','frame','frameset',
  'h1','h2','h3','h4','h5','h6','head','header','hr','html','iframe',
  'legend','li','link','main','menu','menuitem','meta','nav','noframes',
  'ol','optgroup','option','p','param','section','summary','table',
  'tbody','td','tfoot','th','thead','title','tr','track','ul',
]);

// Pre-allocated closing tag regex cache for HTML blocks
const CLOSE_TAG_RE_CACHE = new Map();
function getCloseTagRe(tag) {
  let re = CLOSE_TAG_RE_CACHE.get(tag);
  if (!re) {
    re = new RegExp(`</${tag}\\s*>`, 'i');
    CLOSE_TAG_RE_CACHE.set(tag, re);
  }
  return re;
}

// ─── Fast zero-allocation helpers ─────────────────────────────────────────────

/**
 * Index of first non-space/tab character in `line`, or -1 if blank.
 * Falls back to regex only if a non-ASCII whitespace char (>= 128) is encountered.
 */
function firstNonSpace(line) {
  const len = line.length;
  for (let k = 0; k < len; k++) {
    const c = line.charCodeAt(k);
    if (c !== 32 && c !== 9) {
      if (c >= 128 && RE.BLANK.test(line)) return -1;
      return k;
    }
  }
  return -1;
}

function isBlank(line) {
  const len = line.length;
  for (let k = 0; k < len; k++) {
    const c = line.charCodeAt(k);
    if (c !== 32 && c !== 9) {
      return c >= 128 ? RE.BLANK.test(line) : false;
    }
  }
  return true;
}

function isListStart(line) {
  const fn = firstNonSpace(line);
  if (fn === -1) return false;
  const c = line.charCodeAt(fn);
  if (c === 42 || c === 43 || c === 45) return RE.UL_ITEM.test(line); // * + -
  if (c >= 48 && c <= 57) return RE.OL_ITEM.test(line);               // 0-9
  return false;
}

function getIndent(line) {
  let k = 0;
  const len = line.length;
  while (k < len) {
    const c = line.charCodeAt(k);
    if (c === 32 || c === 9) k++;
    else break;
  }
  return k;
}

function lastRealIndex(tokens) {
  for (let i = tokens.length - 1; i >= 0; i--) {
    if (tokens[i].type !== T.BLANK) return i;
  }
  return -1;
}

function countQuotes(str) {
  let n = 0;
  for (let k = 0; k < str.length; k++) {
    const c = str.charCodeAt(k);
    if (c === 34 || c === 39) n++;
  }
  return n;
}

function isNestedBoundaryChar(ch) {
  if (ch === undefined) return true;
  const c = ch.charCodeAt(0);
  return c === 32 || c === 9 || c === 47; // space, tab, '/'
}

function isNestedInteractiveBoundaryChar(ch) {
  if (ch === undefined) return true;
  const c = ch.charCodeAt(0);
  return c === 32 || c === 9 || c === 47 || c === 123; // space, tab, '/', '{'
}

/**
 * Scan a non-nested raw block (@math, @diagram, @chart, @vector, @plugin).
 * Returns { bodyStart, bodyEnd, nextI, closed }.
 */
function scanRawBlock(lines, startLine, closeRe) {
  const len = lines.length;
  const bodyStart = startLine + 1;
  let i = bodyStart;
  while (i < len) {
    if (closeRe.test(lines[i])) {
      return { bodyStart, bodyEnd: i, nextI: i + 1, closed: true };
    }
    i++;
  }
  return { bodyStart, bodyEnd: len, nextI: len, closed: false };
}

/**
 * Scan a nested raw block (@layout/@grid/..., @interactive/..., @animate/...).
 * Returns { bodyStart, bodyEnd, nextI, closed }.
 */
function scanNestedBlock(lines, startLine, tag, allowBraceOpen) {
  const len = lines.length;
  const openTag = '@' + tag;
  const closeTag = '@/' + tag;
  const openLen = openTag.length;
  const closeLen = closeTag.length;
  const bodyStart = startLine + 1;
  let i = bodyStart;
  let depth = 1;

  while (i < len) {
    const l = lines[i];
    const fn = firstNonSpace(l);
    if (fn !== -1 && l.charCodeAt(fn) === 64) { // '@'
      const stripped = fn === 0 ? l : l.slice(fn);
      if (stripped.startsWith(closeTag)) {
        const after = stripped[closeLen];
        if (after === undefined || after === ' ' || after === '\t') {
          depth--;
          if (depth === 0) {
            return { bodyStart, bodyEnd: i, nextI: i + 1, closed: true };
          }
        }
      } else if (stripped.startsWith(openTag)) {
        const after = stripped[openLen];
        const ok = allowBraceOpen
          ? isNestedInteractiveBoundaryChar(after)
          : isNestedBoundaryChar(after);
        if (ok) depth++;
      }
    }
    i++;
  }
  return { bodyStart, bodyEnd: len, nextI: len, closed: false };
}

/**
 * Fast check whether a line interrupts an open paragraph.
 */
function canInterruptParagraph(l, hasLines) {
  const fn = firstNonSpace(l);
  if (fn === -1) return true; // blank line

  const c0 = l.charCodeAt(0);
  if (hasLines && l.indexOf('<!--') !== -1) return true;

  switch (c0) {
    case 35: // #
      return RE.HEADING.test(l);
    case 45: // -
    case 42: // *
    case 95: // _
    case 61: // =
      if (RE.HR.test(l.trim())) return true;
      if (hasLines && (c0 === 45 || c0 === 42) && RE.UL_ITEM.test(l)) return true;
      return false;
    case 43: // +
      return hasLines && RE.UL_ITEM.test(l);
    case 96: // `
      return RE.FENCE_OPEN.test(l);
    case 126: // ~
      return RE.HR.test(l.trim()) || RE.FENCE_OPEN.test(l);
    case 64: { // @
      if (RE.IMPORT.test(l) || RE.VAR_DEF.test(l)) return true;
      if (hasLines) {
        if (RE.PARA_MATH_INT.test(l)) return true;
        const dm = RE.PARA_DIR_INT.exec(l);
        if (dm && KNOWN_DIRECTIVES.has(dm[1])) return true;
      }
      return false;
    }
    case 91: { // [
      if (l.charCodeAt(1) === 94 && RE.FOOTNOTE_DEF.test(l)) return true; // [^
      const am = RE.ADMON_OPEN.exec(l);
      if (am && ADMON_TYPES.has(am[1].toLowerCase())) return true;
      if (RE.REF_DEF.test(l)) return true;
      return false;
    }
    case 62: // >
      return hasLines && RE.BLOCKQUOTE.test(l);
    case 58: // :
      return hasLines && RE.DEFLIST_ITEM.test(l);
    case 32: // leading space/tab
    case 9: {
      const cf = l.charCodeAt(fn);
      if (cf === 35) return RE.HEADING.test(l); // indented ATX heading
      if (cf === 45 || cf === 42 || cf === 95 || cf === 61 || cf === 126) {
        if (RE.HR.test(l.trim())) return true;
      }
      if (hasLines && (cf === 45 || cf === 42 || cf === 43) && RE.UL_ITEM.test(l)) return true;
      if (hasLines && cf >= 48 && cf <= 57 && RE.OL_ITEM.test(l)) return true;
      return false;
    }
    default:
      if (hasLines && c0 >= 48 && c0 <= 57 && RE.OL_ITEM.test(l)) return true;
      return false;
  }
}

// ─── Main tokenizer ───────────────────────────────────────────────────────────

/**
 * @param {string} src
 * @param {object} [options]
 * @returns {{ tokens: BlockToken[], errors: LexError[] }}
 */
export function tokenize(src, options = {}) {
  const normalized = src.indexOf('\r') === -1 ? src : src.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const lines  = normalized.split('\n');
  const len    = lines.length;
  const tokens = [];
  const errors = [];
  let i = 0;

  const err = msg => errors.push({ message: msg, line: i + 1 });

  // ── Front-matter (only at document start, requires closing ---) ──────────
  if (lines[0] === '---') {
    let fmClose = -1;
    for (let j = 1; j < len; j++) {
      if (lines[j] === '---') { fmClose = j; break; }
    }
    if (fmClose !== -1) {
      tokens.push({
        type:  T.FRONTMATTER,
        raw:   lines.slice(0, fmClose + 1).join('\n'),
        value: lines.slice(1, fmClose).join('\n'),
      });
      i = fmClose + 1;
    } else {
      err('Unclosed frontmatter block (no closing --- found)');
    }
  }

  // ── Main scan ────────────────────────────────────────────────────────────
  while (i < len) {
    const line = lines[i];
    const fn = firstNonSpace(line);

    // · Blank ─────────────────────────────────────────────────────────────
    if (fn === -1) {
      tokens.push({ type: T.BLANK, raw: line });
      i++;
      continue;
    }

    // · HTML comment (can start anywhere on line) ─────────────────────────
    if (line.indexOf('<!--') !== -1) {
      const start = i;
      let raw = '';
      let closed = false;
      while (i < len) {
        raw += (i > start ? '\n' : '') + lines[i];
        if (raw.indexOf('-->') !== -1) { closed = true; i++; break; }
        i++;
      }
      if (!closed) err('Unclosed comment');
      tokens.push({
        type:  T.COMMENT,
        raw,
        value: raw.replace(RE.COMMENT_HEAD, '').replace(RE.COMMENT_TAIL, '').trim(),
      });
      continue;
    }

    const c = line.charCodeAt(fn);

    // · '@' blocks: @import, @var, @math, @diagram, @chart, @vector,
    //   @layout/@grid/..., @interactive/..., @animate/..., @plugin, @directive
    if (c === 64) {
      if (fn === 0) {
        const imp = RE.IMPORT.exec(line);
        if (imp) { tokens.push({ type: T.IMPORT, raw: line, path: imp[1] }); i++; continue; }

        const vdef = RE.VAR_DEF.exec(line);
        if (vdef) { tokens.push({ type: T.VARIABLE_DEF, raw: line, name: vdef[1], value: vdef[2].trim() }); i++; continue; }
      }

      const c1 = line.charCodeAt(fn + 1);

      // @math
      if (c1 === 109) { // 'm'
        const mm = RE.MATH_OPEN.exec(line);
        if (mm) {
          const startLine = i;
          const scan = scanRawBlock(lines, i, RE.MATH_CLOSE);
          i = scan.nextI;
          if (!scan.closed) err('Unclosed @math block (missing @/math)');
          tokens.push({
            type:    T.MATH_BLOCK,
            raw:     lines.slice(startLine, i).join('\n'),
            config:  (mm[1] ?? '').trim(),
            content: lines.slice(scan.bodyStart, scan.bodyEnd).join('\n'),
          });
          continue;
        }
      }

      // @diagram
      if (c1 === 100) { // 'd'
        const dm = RE.DIAGRAM_OPEN.exec(line);
        if (dm) {
          const startLine = i;
          const scan = scanRawBlock(lines, i, RE.DIAGRAM_CLOSE);
          i = scan.nextI;
          if (!scan.closed) err('Unclosed @diagram block (missing @/diagram)');
          tokens.push({
            type:    T.DIAGRAM_BLOCK,
            raw:     lines.slice(startLine, i).join('\n'),
            header:  (dm[1] ?? '').trim(),
            content: lines.slice(scan.bodyStart, scan.bodyEnd).join('\n'),
          });
          continue;
        }
      }

      // @chart
      if (c1 === 99) { // 'c'
        const dm = RE.CHART_OPEN.exec(line);
        if (dm) {
          const startLine = i;
          const scan = scanRawBlock(lines, i, RE.CHART_CLOSE);
          i = scan.nextI;
          if (!scan.closed) err('Unclosed @chart block (missing @/chart)');
          tokens.push({
            type:    T.CHART_BLOCK,
            raw:     lines.slice(startLine, i).join('\n'),
            header:  (dm[1] ?? '').trim(),
            content: lines.slice(scan.bodyStart, scan.bodyEnd).join('\n'),
          });
          continue;
        }
      }

      // @vector
      if (c1 === 118) { // 'v'
        const dm = RE.VECTOR_OPEN.exec(line);
        if (dm) {
          const startLine = i;
          const scan = scanRawBlock(lines, i, RE.VECTOR_CLOSE);
          i = scan.nextI;
          if (!scan.closed) err('Unclosed @vector block (missing @/vector)');
          tokens.push({
            type:    T.VECTOR_BLOCK,
            raw:     lines.slice(startLine, i).join('\n'),
            header:  (dm[1] ?? '').trim(),
            content: lines.slice(scan.bodyStart, scan.bodyEnd).join('\n'),
          });
          continue;
        }
      }

      // @layout / @grid / @flex / @stack / @canvas / @pages / @presentation
      {
        const dm = RE.LAYOUT_OPEN.exec(line);
        if (dm) {
          const tag = dm[1].toLowerCase();
          let configStr = (dm[2] ?? '').trim();
          const startLine = i;
          let qCount = countQuotes(configStr);
          while (qCount % 2 !== 0 && i + 1 < len) {
            i++;
            const nextTrim = lines[i].trim();
            configStr += '\n' + nextTrim;
            qCount += countQuotes(nextTrim);
          }
          const scan = scanNestedBlock(lines, i, tag, false);
          i = scan.nextI;
          if (!scan.closed) err(`Unclosed @${tag} block (missing @/${tag})`);
          tokens.push({
            type:    T.LAYOUT_BLOCK,
            tag,
            raw:     lines.slice(startLine, i).join('\n'),
            header:  `@${tag} ${configStr}`,
            content: lines.slice(scan.bodyStart, scan.bodyEnd).join('\n'),
          });
          continue;
        }
      }

      // @interactive / @form / @quiz / @deck / @poll / @tasks / @state / @shared
      {
        const dm = RE.INTERACT_OPEN.exec(line);
        if (dm) {
          const tag = dm[1].toLowerCase();
          const startLine = i;
          const scan = scanNestedBlock(lines, i, tag, true);
          i = scan.nextI;
          if (!scan.closed) err(`Unclosed @${tag} block (missing @/${tag})`);
          tokens.push({
            type:    T.INTERACTIVE_BLOCK,
            tag,
            raw:     lines.slice(startLine, i).join('\n'),
            header:  `@${tag}`,
            content: lines.slice(scan.bodyStart, scan.bodyEnd).join('\n'),
          });
          continue;
        }
      }

      // @animate / @keyframes / @slides / @anim-timeline
      if (c1 === 97 || c1 === 107 || c1 === 115) { // 'a', 'k', 's'
        const dm = RE.ANIM_OPEN.exec(line);
        if (dm) {
          const tag = dm[1].toLowerCase();
          const startLine = i;
          const headerLine = line;
          const scan = scanNestedBlock(lines, i, tag, false);
          i = scan.nextI;
          if (!scan.closed) err(`Unclosed @${tag} block (missing @/${tag})`);
          tokens.push({
            type:    T.ANIMATION_BLOCK,
            tag,
            raw:     lines.slice(startLine, i).join('\n'),
            header:  headerLine,
            content: lines.slice(scan.bodyStart, scan.bodyEnd).join('\n'),
          });
          continue;
        }
      }

      // @plugin
      if (c1 === 112) { // 'p'
        const dm = RE.PLUGIN_OPEN.exec(line);
        if (dm) {
          const startLine = i;
          const scan = scanRawBlock(lines, i, RE.PLUGIN_CLOSE);
          i = scan.nextI;
          if (!scan.closed) err('Unclosed @plugin block (missing @/plugin)');
          tokens.push({
            type:    T.PLUGIN_BLOCK,
            raw:     lines.slice(startLine, i).join('\n'),
            content: lines.slice(scan.bodyStart, scan.bodyEnd).join('\n'),
          });
          continue;
        }
      }

      // Generic Phase 3 / plugin directive
      {
        const dm = RE.GENERIC_DIR.exec(line);
        if (dm && (KNOWN_DIRECTIVES.has(dm[1]) || options?.registry?.directives?.hasDirective(dm[1]))) {
          const { tok, nextI } = lexDirective(lines, i, dm[1], dm[2].trim());
          tokens.push(tok);
          i = nextI;
          continue;
        }
      }
    }

    // · ATX Heading ───────────────────────────────────────────────────────
    if (c === 35) { // '#'
      const m = RE.HEADING.exec(line);
      if (m) {
        tokens.push({ type: T.HEADING, raw: line, level: m[1].length, text: m[2].trim() });
        i++;
        continue;
      }
    }

    // · '[' blocks: admonition, reference link def, footnote def ──────────
    if (fn === 0 && c === 91) {
      // Admonition block [info]…[/info]
      const am = RE.ADMON_OPEN.exec(line);
      if (am && ADMON_TYPES.has(am[1].toLowerCase())) {
        const admonType = am[1].toLowerCase();
        const title     = am[2] ?? null;
        const startLine = i;
        const bodyStart = i + 1;
        let closed = false;
        i++;
        while (i < len) {
          if (lines[i].indexOf('[/') !== -1) {
            const cm = RE.ADMON_CLOSE.exec(lines[i]);
            if (cm && cm[1].toLowerCase() === admonType) { closed = true; break; }
          }
          i++;
        }
        const bodyEnd = i;
        if (closed) i++;
        else err(`Unclosed admonition [${admonType}]`);
        tokens.push({
          type:    T.ADMONITION,
          raw:     lines.slice(startLine, i).join('\n'),
          admonType,
          title,
          content: lines.slice(bodyStart, bodyEnd).join('\n'),
        });
        continue;
      }

      // Reference link definition [id]: url "title"
      const rm = RE.REF_DEF.exec(line);
      if (rm) {
        tokens.push({ type: T.REFERENCE_DEF, raw: line, id: rm[1].toLowerCase(), href: rm[2], title: rm[3] ?? null });
        i++;
        continue;
      }

      // Footnote definition [^id]: …
      if (line.charCodeAt(1) === 94) {
        const fm = RE.FOOTNOTE_DEF.exec(line);
        if (fm) {
          const startLine = i;
          let content = fm[2];
          i++;
          while (i < len && !isBlank(lines[i]) && RE.INDENT_STRIP_4.test(lines[i])) {
            content += '\n' + lines[i].replace(RE.INDENT_STRIP_4, '');
            i++;
          }
          tokens.push({ type: T.FOOTNOTE_DEF, raw: lines.slice(startLine, i).join('\n'), id: fm[1], content: content.trim() });
          continue;
        }
      }
    }

    // · Fenced code block (` or ~) ─────────────────────────────────────────
    if (fn === 0 && (c === 96 || c === 126)) {
      const m = RE.FENCE_OPEN.exec(line);
      if (m) {
        const fence     = m[1];
        const fenceChar = fence[0];
        const fenceLen  = fence.length;
        const closeSeq  = fenceChar.repeat(fenceLen);
        const info      = m[2] ? m[2].trim() : '';
        const spaceIdx  = info.search(/\s/);
        const lang      = spaceIdx > 0 ? info.slice(0, spaceIdx) : (info || null);
        const meta      = spaceIdx > 0 ? info.slice(spaceIdx + 1).trim() || null : null;
        const startLine = i;
        const bodyStart = i + 1;
        let closed = false;
        i++;
        while (i < len) {
          const l = lines[i];
          const lfn = firstNonSpace(l);
          if (lfn !== -1 && l.charCodeAt(lfn) === fenceChar.charCodeAt(0)) {
            const stripped = lfn === 0 ? l : l.slice(lfn);
            if (stripped.startsWith(closeSeq) && !stripped.slice(fenceLen).trim().includes(fenceChar)) {
              closed = true;
              break;
            }
          }
          i++;
        }
        const bodyEnd = i;
        if (closed) i++;
        else err(`Unclosed code fence (${fence})`);
        tokens.push({
          type:  T.FENCED_CODE,
          raw:   lines.slice(startLine, i).join('\n'),
          lang,
          meta,
          value: lines.slice(bodyStart, bodyEnd).join('\n'),
        });
        continue;
      }
    }

    // · Horizontal rule (- * _ = ~) ───────────────────────────────────────
    if ((c === 45 || c === 42 || c === 95 || c === 61 || c === 126) && RE.HR.test(line.trim())) {
      tokens.push({ type: T.HR, raw: line });
      i++;
      continue;
    }

    // · Blockquote (>) ────────────────────────────────────────────────────
    if (fn === 0 && c === 62) {
      const startLine = i;
      const contentLines = [];
      while (i < len) {
        const cur = lines[i];
        if (isBlank(cur)) break;
        contentLines.push(cur.replace(RE.BQ_STRIP, ''));
        i++;
        const next = lines[i];
        if (next === undefined) break;
        if (!RE.BLOCKQUOTE.test(next) &&
            !isBlank(next) &&
            !RE.HEADING.test(next) &&
            !RE.HR.test(next.trim()) &&
            !RE.FENCE_OPEN.test(next)) break;
      }
      tokens.push({
        type:    T.BLOCKQUOTE,
        raw:     lines.slice(startLine, i).join('\n'),
        content: contentLines.join('\n'),
      });
      continue;
    }

    // · List (* + - or 0-9) ───────────────────────────────────────────────
    if ((c === 42 || c === 43 || c === 45 || (c >= 48 && c <= 57)) && isListStart(line)) {
      const startLine  = i;
      const baseIndent = fn;
      const ordered    = c >= 48 && c <= 57;
      i++;
      while (i < len) {
        const l = lines[i];
        if (isBlank(l)) {
          let k = i + 1;
          while (k < len && isBlank(lines[k])) k++;
          if (k < len) {
            const next = lines[k];
            const nextIndent = getIndent(next);
            if ((isListStart(next) && nextIndent >= baseIndent) || nextIndent > 0) {
              i++;
              continue;
            }
          }
          break;
        }
        if (isListStart(l) || l.charCodeAt(0) === 32 || l.charCodeAt(0) === 9) {
          i++;
          continue;
        }
        break;
      }
      tokens.push({ type: T.LIST, raw: lines.slice(startLine, i).join('\n'), ordered });
      continue;
    }

    // · Definition list (Phase 2) — `: definition` after a paragraph ──────
    if (fn === 0 && c === 58) {
      const m = RE.DEFLIST_ITEM.exec(line);
      if (m) {
        const prevIdx = lastRealIndex(tokens);
        const prev    = prevIdx !== -1 ? tokens[prevIdx] : null;
        if (prev && prev.type === T.PARAGRAPH) {
          const terms = prev.raw.split('\n').map(l => l.trim()).filter(Boolean);
          tokens.splice(prevIdx, 1);
          const defs = [];
          while (i < len) {
            const cur = lines[i];
            if (cur.charCodeAt(0) === 58 && RE.DEFLIST_ITEM.test(cur)) {
              defs.push(cur.replace(RE.DEF_STRIP, '').trim());
              i++;
            } else {
              break;
            }
          }
          tokens.push({ type: T.DEFINITION_LIST, raw: prev.raw, terms, defs });
          continue;
        }
      }
    }

    // · Table (|) ─────────────────────────────────────────────────────────
    if (fn === 0 && c === 124) {
      const startLine = i;
      i++;
      while (i < len && (lines[i].charCodeAt(0) === 124 || RE.TABLE_SEP.test(lines[i]))) {
        i++;
      }
      const rawLines = lines.slice(startLine, i);
      const hasSep = rawLines.length >= 2 && rawLines.some(r => RE.TABLE_SEP.test(r));
      if (hasSep) {
        let caption = null;
        const prevIdx = lastRealIndex(tokens);
        const prev    = prevIdx !== -1 ? tokens[prevIdx] : null;
        if (prev && prev.type === T.PARAGRAPH) {
          const cm = RE.CAPTION.exec(prev.raw.trim());
          if (cm) { caption = cm[1].trim(); tokens.splice(prevIdx, 1); }
        }
        tokens.push({ type: T.TABLE, raw: rawLines.join('\n'), rows: rawLines, caption });
      } else {
        tokens.push({ type: T.PARAGRAPH, raw: rawLines.join('\n') });
      }
      continue;
    }

    // · HTML block (<) ────────────────────────────────────────────────────
    if (fn === 0 && c === 60) {
      const m = RE.HTML_TAG.exec(line);
      if (m && BLOCK_TAGS.has(m[1].toLowerCase())) {
        const closeRe = getCloseTagRe(m[1].toLowerCase());
        const startLine = i;
        i++;
        while (i < len && !isBlank(lines[i])) {
          if (closeRe.test(lines[i])) { i++; break; }
          i++;
        }
        const raw = lines.slice(startLine, i).join('\n');
        tokens.push({ type: T.HTML_BLOCK, raw, value: raw });
        continue;
      }
    }

    // · Paragraph ─────────────────────────────────────────────────────────
    {
      const startLine = i;
      while (i < len) {
        if (canInterruptParagraph(lines[i], i > startLine)) break;
        i++;
      }
      if (i > startLine) {
        tokens.push({ type: T.PARAGRAPH, raw: lines.slice(startLine, i).join('\n') });
      }
    }
  }

  return { tokens, errors };
}
