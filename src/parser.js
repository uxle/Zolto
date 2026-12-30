/**
 * Zolto Block Parser — Optimized Engine
 *
 * Converts block tokens from the lexer into a Document AST.
 *
 * Optimization notes:
 *   - Reuses a single directive `repCtx` per document instead of allocating a
 *     new closure object for every directive token.
 *   - Fast charCode guards skip regexes on ordinary headings, paragraphs,
 *     blockquotes, and list items.
 *   - Zero-intermediate-array loops replace .filter().map() chains in lists,
 *     tables, blockquotes, and admonitions.
 *   - splitCells() fast-paths rows that contain no escaped pipe (`\|`).
 */

import { parseDirective } from './directives.js';
import * as AST            from './ast.js';
import { CALLOUT_TYPES }   from './ast.js';
import { tokenize, T, isTableSep } from './lexer.js';
import { parseInline }     from './inline-parser.js';
import { parseSimpleYaml, parseCodeMeta } from './tokenizer.js';
import { parseAttrStr }    from './directive-lexer.js';
import { parseMath, parseMathRows } from './math-parser.js';
import { parseDiagram }      from './diagram/parser.js';
import { parseChart }        from './chart/parser.js';
import { parseVector }       from './vector/parser.js';
import { parseLayout }       from './layout/parser.js';
import { parseInteractiveSource } from './interactive/parser.js';
import { parseAnimationSource }   from './animation/parser.js';
import { parsePluginManifestBlock } from './plugin/manifest.js';

// Pre-compiled regexes
const RE_ATTR_ID      = /#([\w-]+)/;
const RE_ATTR_CLASS   = /\.([\w-]+)/g;
const STANDALONE_IMG  = /^!\[([^\]]*)\]\((\S+?)(?:\s+"([^"]+)")?\)\s*$/;
const RE_TASK_ITEM    = /^\[([xX ])\][ \t]+(.*)/;
const RE_UL           = /^([ \t]*)[*+-][ \t]+(.*)/;
const RE_OL           = /^([ \t]*)(\d{1,9})([.)])[ \t]+(.*)/;

const MULTI_LINE_ENVS = new Set(['align', 'gather']);

function parseInnerBlocks(src, ctx) {
  if (!src) return [];
  const { tokens: inner } = tokenize(src);
  const children = [];
  for (let i = 0; i < inner.length; i++) {
    const t = inner[i];
    if (t.type === T.BLANK) continue;
    const node = parseBlockToken(t, ctx);
    if (node) children.push(node);
  }
  return children;
}

// ─── Public API ───────────────────────────────────────────────────────────────

/**
 * @param {BlockToken[]} tokens
 * @param {object} [opts]
 * @returns {DocumentNode}
 */
export function parseTokens(tokens, opts = {}) {
  const blocks     = [];
  const metadata   = {};
  const vars       = {};
  const references = new Map();
  const eqCounter  = { value: 0 };
  const labels     = new Map();
  const registry   = opts?.registry ?? null;

  const ctx = { vars, refs: references, eqCounter, labels, registry };
  let repCtx = null;

  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    if (tok.type === T.BLANK) continue;

    if (tok.type === T.REFERENCE_DEF) {
      references.set(tok.id, { href: tok.href, title: tok.title });
      blocks.push(AST.referenceDef(tok.id, tok.href, tok.title));
      continue;
    }

    let node;
    if (tok.type === 'directive') {
      if (!repCtx) {
        repCtx = {
          vars,
          refs: references,
          eqCounter,
          labels,
          registry,
          reparse(src) {
            if (!src || !src.trim()) return [];
            return parseInnerBlocks(src, repCtx);
          },
        };
      }
      node = parseDirective(tok, repCtx);
    } else {
      node = parseBlockToken(tok, ctx);
    }

    if (!node) continue;
    if (node.type === 'frontmatter') Object.assign(metadata, node.data);
    if (node.type === 'variable_def') vars[node.name] = node.value;

    blocks.push(node);
  }

  if (Object.keys(vars).length) metadata.variables = vars;
  if (references.size)          metadata.references = references;
  if (labels.size)              metadata.mathLabels = labels;

  return AST.document(blocks, metadata);
}

// ─── Block token → AST node ───────────────────────────────────────────────────

function parseBlockToken(tok, ctx = {}) {
  switch (tok.type) {
    case T.FRONTMATTER:     return AST.frontmatter(tok.value, parseSimpleYaml(tok.value));
    case T.HEADING:         return parseHeading(tok, ctx);
    case T.HR:              return AST.horizontalRule();
    case T.BLOCKQUOTE:      return parseBlockquote(tok, ctx);
    case T.LIST:            return parseList(tok, ctx);
    case T.FENCED_CODE:     return parseFencedCode(tok);
    case T.TABLE:           return parseTable(tok, ctx);
    case T.COMMENT:         return AST.comment(tok.value);
    case T.HTML_BLOCK:      return AST.htmlBlock(tok.value);
    case T.IMPORT:          return AST.importNode(tok.path);
    case T.VARIABLE_DEF:    return AST.variableDef(tok.name, tok.value);
    case T.FOOTNOTE_DEF:    return AST.footnoteDef(tok.id, parseInline(tok.content, ctx));
    case T.ADMONITION:      return parseAdmonition(tok, ctx);
    case T.DEFINITION_LIST: return parseDefinitionList(tok);
    case T.MATH_BLOCK:      return parseMathBlock(tok, ctx);
    case T.DIAGRAM_BLOCK:   return parseDiagram(tok.content, tok.header).ast;
    case T.CHART_BLOCK:     return parseChart(tok.content, tok.header).ast;
    case T.VECTOR_BLOCK:    return parseVector(tok.content, tok.header).ast;
    case T.LAYOUT_BLOCK:    return parseLayout(tok.content, tok.header).ast;
    case T.INTERACTIVE_BLOCK: {
      const nodes = parseInteractiveSource(tok.content);
      return nodes.length === 1 ? nodes[0] : { type: 'interactive', id: null, classes: [], children: nodes };
    }
    case T.ANIMATION_BLOCK: {
      const animNodes = parseAnimationSource(tok.content, tok.tag, tok.header);
      if (!animNodes || animNodes.length === 0) return null;
      return animNodes.length === 1 ? animNodes[0] : { type: 'animation_group', children: animNodes };
    }
    case T.PLUGIN_BLOCK:
      return parsePluginManifestBlock(tok.content);
    case T.PARAGRAPH:       return parseParagraph(tok, ctx);
    case 'directive': {
      const repCtx = {
        ...ctx,
        reparse(src) {
          if (!src || !src.trim()) return [];
          return parseInnerBlocks(src, repCtx);
        },
      };
      return parseDirective(tok, repCtx);
    }
    default:                return null;
  }
}

// ─── Headings ─────────────────────────────────────────────────────────────────

function parseHeading(tok, ctx) {
  const { text, id, classes } = extractHeadingAttrs(tok.text);
  return AST.heading(tok.level, parseInline(text, ctx), { id, classes });
}

function extractHeadingAttrs(rawText) {
  const trimmed = rawText.trim();
  if (trimmed.length < 3 || trimmed.charCodeAt(trimmed.length - 1) !== 125) {
    return { text: trimmed, id: null, classes: [] };
  }
  const openIdx = trimmed.lastIndexOf('{');
  if (openIdx === -1 || openIdx === trimmed.length - 2) {
    return { text: trimmed, id: null, classes: [] };
  }
  const attrStr = trimmed.slice(openIdx + 1, -1);
  const idMatch = RE_ATTR_ID.exec(attrStr);
  const id = idMatch ? idMatch[1] : null;
  const classes = [];
  RE_ATTR_CLASS.lastIndex = 0;
  let cm;
  while ((cm = RE_ATTR_CLASS.exec(attrStr)) !== null) classes.push(cm[1]);
  return { text: trimmed.slice(0, openIdx).trim(), id, classes };
}

// ─── Paragraph (Phase 2: figure detection) ────────────────────────────────────

function parseParagraph(tok, ctx) {
  const raw = tok.raw.trim();
  if (raw.charCodeAt(0) === 33 && raw.charCodeAt(1) === 91) { // '!['
    const img = STANDALONE_IMG.exec(raw);
    if (img) {
      return AST.figure(img[2], img[1] ?? '', {
        title:   img[3] ?? null,
        caption: img[3] ?? null,
      });
    }
  }
  return AST.paragraph(parseInline(raw, ctx));
}

// ─── Fenced code block (Phase 2: metadata) ────────────────────────────────────

function parseFencedCode(tok) {
  const meta = parseCodeMeta(tok.meta);
  const isDiffLang = (tok.lang ?? '').toLowerCase() === 'diff';
  return AST.codeBlock(tok.value, {
    lang:           tok.lang,
    meta:           tok.meta,
    title:          meta.title,
    highlightLines: meta.highlightLines,
    lineNumbers:    meta.lineNumbers,
    diff:           meta.diff || isDiffLang,
  });
}

// ─── Blockquote (Phase 2: callout detection) ──────────────────────────────────

function parseBlockquote(tok, ctx) {
  const content = tok.content;
  const firstNL = content.indexOf('\n');
  const firstLine = (firstNL === -1 ? content : content.slice(0, firstNL)).trim();

  if (firstLine.charCodeAt(0) === 91 && firstLine.charCodeAt(1) === 33) { // '[!'
    const closeIdx = firstLine.indexOf(']', 2);
    if (closeIdx > 2) {
      let validWord = true;
      for (let k = 2; k < closeIdx; k++) {
        const ch = firstLine.charCodeAt(k);
        if (!((ch >= 65 && ch <= 90) || (ch >= 97 && ch <= 122) || (ch >= 48 && ch <= 57) || ch === 95)) {
          validWord = false;
          break;
        }
      }
      if (validWord) {
        let afterIdx = closeIdx + 1;
        const afterOk = afterIdx >= firstLine.length || firstLine.charCodeAt(afterIdx) === 32 || firstLine.charCodeAt(afterIdx) === 9;
        if (afterOk) {
          const cType = firstLine.slice(2, closeIdx).toLowerCase();
          if (CALLOUT_TYPES.has(cType)) {
            while (afterIdx < firstLine.length && (firstLine.charCodeAt(afterIdx) === 32 || firstLine.charCodeAt(afterIdx) === 9)) afterIdx++;
            const title = afterIdx < firstLine.length ? firstLine.slice(afterIdx) : null;
            const innerSrc = firstNL === -1 ? '' : content.slice(firstNL + 1).trim();
            return AST.callout(cType, parseInnerBlocks(innerSrc, ctx), { title });
          }
        }
      }
    }
  }

  return AST.blockquote(parseInnerBlocks(content, ctx));
}

// ─── Admonition [info]…[/info] (Phase 2) ─────────────────────────────────────

function parseAdmonition(tok, ctx) {
  return AST.admonition(tok.admonType, parseInnerBlocks(tok.content, ctx), { title: tok.title });
}

// ─── @math block (Phase 4) ────────────────────────────────────────────────────

function parseMathBlock(tok, ctx) {
  const config   = parseAttrStr(tok.config);
  const label    = config.label ? String(config.label) : null;
  const title    = config.name ? String(config.name) : (config.title ? String(config.title) : null);
  const env      = String(config.env || 'equation');
  const numbered = config.numbered !== false;

  let mathAst, parseErrors;
  if (MULTI_LINE_ENVS.has(env)) {
    const { equations, errors } = parseMathRows(tok.content);
    mathAst     = { type: 'EquationGroup', env, children: equations };
    parseErrors = errors;
  } else {
    const { ast, errors } = parseMath(tok.content);
    mathAst     = ast;
    parseErrors = errors;
  }

  let number = 0;
  if (numbered) { ctx.eqCounter.value++; number = ctx.eqCounter.value; }
  if (label && ctx.labels) ctx.labels.set(label, number);

  return AST.mathBlock(tok.content, mathAst, { env, numbered, label, number, title, parseErrors });
}

// ─── Definition list (Phase 2) ────────────────────────────────────────────────

function parseDefinitionList(tok) {
  const terms = tok.terms;
  const items = new Array(terms.length);
  for (let i = 0; i < terms.length; i++) {
    items[i] = AST.definitionItem(terms[i], tok.defs);
  }
  return AST.definitionList(items);
}

// ─── List ─────────────────────────────────────────────────────────────────────

function parseList(tok, ctx) {
  const lines      = tok.raw.split('\n');
  const ordered    = tok.ordered;
  const RE         = ordered ? RE_OL : RE_UL;
  const firstM     = RE.exec(lines[0]);
  const baseIndent = firstM ? firstM[1].length : 0;

  const groups = [];
  let cur = null;
  let hasBlank = false;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const m = RE.exec(line);
    if (m && m[1].length === baseIndent) {
      if (cur) groups.push(cur);
      cur = {
        text: ordered ? m[4] : m[2],
        startNum: ordered ? parseInt(m[2], 10) : null,
        cont: [],
        hasBlank: false,
      };
    } else if (cur) {
      if (!line.trim()) { hasBlank = true; cur.hasBlank = true; cur.cont.push(''); }
      else cur.cont.push(line);
    }
  }
  if (cur) groups.push(cur);

  const loose = hasBlank;
  const start = ordered && groups.length ? groups[0].startNum : null;
  const items = new Array(groups.length);
  for (let i = 0; i < groups.length; i++) {
    items[i] = buildListItem(groups[i], loose, ctx);
  }
  return AST.list(ordered, items, { start, tight: !loose });
}

function buildListItem(group, loose, ctx) {
  let text = group.text;
  let checked = null;
  if (text.charCodeAt(0) === 91) { // '['
    const tm = RE_TASK_ITEM.exec(text);
    if (tm) { checked = tm[1].toLowerCase() === 'x'; text = tm[2]; }
  }

  const cont = group.cont;
  const contLen = cont.length;
  if (contLen === 0) {
    return AST.listItem([AST.paragraph(parseInline(text, ctx))], { checked });
  }

  let minI = Infinity;
  let hasNonBlank = false;
  for (let i = 0; i < contLen; i++) {
    const l = cont[i];
    if (!l.trim()) continue;
    hasNonBlank = true;
    let indent = 0;
    while (indent < l.length) {
      const c = l.charCodeAt(indent);
      if (c === 32 || c === 9) indent++;
      else break;
    }
    if (indent < minI) minI = indent;
  }

  if (!hasNonBlank) {
    return AST.listItem([AST.paragraph(parseInline(text, ctx))], { checked });
  }

  let innerSrc = text;
  for (let i = 0; i < contLen; i++) {
    const l = cont[i];
    innerSrc += '\n' + (l.trim() === '' ? '' : l.slice(minI < l.length ? minI : l.length));
  }

  return AST.listItem(parseInnerBlocks(innerSrc, ctx), { checked });
}

// ─── Table (Phase 2: caption) ─────────────────────────────────────────────────

function parseTable(tok, ctx) {
  const rows = tok.rows;
  let sepIdx = -1;
  for (let i = 0; i < rows.length; i++) {
    if (isTableSep(rows[i])) { sepIdx = i; break; }
  }
  if (sepIdx < 1) return AST.paragraph(parseInline(rows.join(' '), ctx));

  const align = parseSepRow(rows[sepIdx]);
  const head = new Array(sepIdx);
  for (let i = 0; i < sepIdx; i++) head[i] = parseTableRow(rows[i], align, ctx);

  const bodyLen = rows.length - sepIdx - 1;
  const body = new Array(bodyLen);
  for (let i = 0; i < bodyLen; i++) body[i] = parseTableRow(rows[sepIdx + 1 + i], align, ctx);

  return AST.table(head, body, align, { caption: tok.caption ?? null });
}

function parseSepRow(row) {
  const cells = splitCells(row);
  const align = new Array(cells.length);
  for (let i = 0; i < cells.length; i++) {
    const t = cells[i].trim();
    const s = t.charCodeAt(0) === 58;              // starts with ':'
    const e = t.charCodeAt(t.length - 1) === 58;   // ends with ':'
    align[i] = s && e ? 'center' : e ? 'right' : s ? 'left' : null;
  }
  return align;
}

function parseTableRow(raw, align, ctx) {
  const rawCells = splitCells(raw);
  const cells = new Array(rawCells.length);
  for (let i = 0; i < rawCells.length; i++) {
    cells[i] = AST.tableCell(parseInline(rawCells[i].trim(), ctx), align[i] ?? null);
  }
  return AST.tableRow(cells);
}

function splitCells(row) {
  let s = row.trim();
  if (s.charCodeAt(0) === 124) s = s.slice(1);
  if (s.length > 0 && s.charCodeAt(s.length - 1) === 124) s = s.slice(0, -1);
  if (s.indexOf('\\|') === -1) return s.split('|');

  const cells = [];
  let cur = '';
  for (let j = 0; j < s.length; j++) {
    if (s.charCodeAt(j) === 92 && s.charCodeAt(j + 1) === 124) {
      cur += '|';
      j++;
    } else if (s.charCodeAt(j) === 124) {
      cells.push(cur);
      cur = '';
    } else {
      cur += s[j];
    }
  }
  cells.push(cur);
  return cells;
}
