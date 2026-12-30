/**
 * Zolto HTML Renderer — Single-Pass Optimized Engine
 *
 * Pure function: render(ast, opts) → HTML string
 * No DOM access. No mutable module-level state.
 *
 * Optimization notes:
 *   - Replaces 5 separate full-AST walks for style injection with a single-pass
 *     scanAstFlags(doc.children).
 *   - Uses direct string accumulation loops instead of .map().filter().join()
 *     to minimize intermediate array allocations and GC pressure.
 *   - Fast-paths single text nodes in renderInline() and avoids Set allocation
 *     in renderCodeBlock() when highlightLines is empty.
 */

import { escapeHtml, escapeAttr, slugify, uniqueSlug } from './tokenizer.js';
import { renderDirective, PHASE3_CSS } from './directive-renderer.js';
import { PHASE3_NODE_TYPES, PHASE8_NODE_TYPES, PHASE9_NODE_TYPES, PHASE10_NODE_TYPES, PHASE11_NODE_TYPES, PHASE12_NODE_TYPES } from './ast.js';
import { parseInline } from './inline-parser.js';
import { renderMathHTML, mathToPlainText, MATH_CSS } from './math-renderer.js';
import { renderMathML } from './math-mathml.js';
import { renderDiagram } from './diagram/renderer.js';
import { renderChart }   from './chart/renderer.js';
import { renderVector }  from './vector/renderer.js';
import { renderLayout, isLayoutNode, LAYOUT_BASE_CSS } from './layout/index.js';
import { renderComponent, isComponentNode } from './component/index.js';
import { renderInteractiveNode } from './interactive/index.js';
import { INTERACTIVE_CSS } from './interactive/styles.js';
import { renderAnimationNode } from './animation/index.js';
import { ANIMATION_CSS } from './animation/styles.js';
import { renderPluginNode } from './plugin/index.js';

// ─── Icon / title maps ────────────────────────────────────────────────────────

const ICON = {
  note:'📝',tip:'💡',warning:'⚠️',important:'❗',caution:'🔶',danger:'🚫',
  info:'ℹ️', success:'✅',check:'✔️',bug:'🐛',example:'📋',question:'❓',
  abstract:'📄',todo:'☑️',failure:'✖️',seealso:'👁️',summary:'📑',hint:'🔍',
  definition:'📖',theorem:'📐',proof:'✏️',quote:'💬',attention:'⚡',
};

const LABEL = {
  note:'Note',tip:'Tip',warning:'Warning',important:'Important',caution:'Caution',
  danger:'Danger',info:'Info',success:'Success',check:'Check',bug:'Bug',
  example:'Example',question:'Question',abstract:'Abstract',todo:'To Do',
  failure:'Failure',seealso:'See Also',summary:'Summary',hint:'Hint',
  definition:'Definition',theorem:'Theorem',proof:'Proof',quote:'Quote',attention:'Attention',
};

// ─── Single-pass AST feature scanner ──────────────────────────────────────────

function scanAstFlags(children) {
  const flags = {
    hasP3: false,
    hasMath: false,
    hasLayout: false,
    hasInteractive: false,
    hasAnimation: false,
  };
  if (!Array.isArray(children) || children.length === 0) return flags;

  const stack = [];
  for (let i = children.length - 1; i >= 0; i--) stack.push(children[i]);

  while (stack.length > 0) {
    const n = stack.pop();
    if (!n) continue;
    const t = n.type;

    if (!flags.hasP3 && PHASE3_NODE_TYPES.has(t)) flags.hasP3 = true;
    if (!flags.hasMath && (t === 'math_block' || t === 'math_inline' || t === 'math_ref')) flags.hasMath = true;
    if (!flags.hasLayout && (PHASE8_NODE_TYPES.has(t) || isLayoutNode(n))) flags.hasLayout = true;
    if (!flags.hasInteractive && PHASE10_NODE_TYPES.has(t)) flags.hasInteractive = true;
    if (!flags.hasAnimation && PHASE11_NODE_TYPES.has(t)) flags.hasAnimation = true;

    if (flags.hasP3 && flags.hasMath && flags.hasLayout && flags.hasInteractive && flags.hasAnimation) {
      break;
    }

    const kids = n.children;
    if (Array.isArray(kids)) {
      for (let i = kids.length - 1; i >= 0; i--) stack.push(kids[i]);
    }
    const items = n.items;
    if (Array.isArray(items)) {
      for (let i = items.length - 1; i >= 0; i--) {
        const item = items[i];
        if (item && Array.isArray(item.children)) {
          for (let j = item.children.length - 1; j >= 0; j--) stack.push(item.children[j]);
        }
      }
    }
    const head = n.head;
    if (Array.isArray(head)) {
      for (let i = head.length - 1; i >= 0; i--) {
        const cells = head[i]?.cells;
        if (Array.isArray(cells)) {
          for (let j = cells.length - 1; j >= 0; j--) {
            const cc = cells[j]?.children;
            if (Array.isArray(cc)) {
              for (let k = cc.length - 1; k >= 0; k--) stack.push(cc[k]);
            }
          }
        }
      }
    }
    const rows = n.rows;
    if (Array.isArray(rows)) {
      for (let i = rows.length - 1; i >= 0; i--) {
        const cells = rows[i]?.cells;
        if (Array.isArray(cells)) {
          for (let j = cells.length - 1; j >= 0; j--) {
            const cc = cells[j]?.children;
            if (Array.isArray(cc)) {
              for (let k = cc.length - 1; k >= 0; k--) stack.push(cc[k]);
            }
          }
        }
      }
    }
  }
  return flags;
}

// ─── Public API ───────────────────────────────────────────────────────────────

/**
 * Render a Document AST to an HTML string.
 * @param {DocumentNode} doc
 * @param {object}  [opts]
 * @param {boolean} [opts.xhtml=false]            Self-close void elements
 * @param {boolean} [opts.footnoteSection=true]   Append footnotes section
 * @returns {string}
 */
export function render(doc, opts = {}) {
  const ctx = buildContext(doc, opts);
  const children = doc.children ?? [];
  const flags = scanAstFlags(children);

  let out = '';
  const append = (chunk) => {
    if (!chunk) return;
    out = out ? out + '\n' + chunk : chunk;
  };

  if (flags.hasP3)          append('<style id="zl-p3-styles">' + PHASE3_CSS + '</style>');
  if (flags.hasMath)        append('<style id="zl-math-styles">' + MATH_CSS + '</style>');
  if (flags.hasLayout)      append('<style id="zl-layout-styles">' + LAYOUT_BASE_CSS + '</style>');
  if (flags.hasInteractive) append('<style id="zl-interactive-styles">' + INTERACTIVE_CSS + '</style>');
  if (flags.hasAnimation)   append('<style id="zl-animation-styles">' + ANIMATION_CSS + '</style>');

  for (let i = 0; i < children.length; i++) {
    const rendered = renderBlock(children[i], ctx);
    if (rendered) append(rendered);
  }

  if (opts.footnoteSection !== false) {
    const fn = renderFootnotes(ctx);
    if (fn) append(fn);
  }
  return out;
}

// ─── Render context ───────────────────────────────────────────────────────────

function buildContext(doc, opts) {
  const meta      = doc.metadata ?? {};
  const variables = new Map(Object.entries(meta.variables ?? {}));
  const fnDefs    = new Map();
  let   fnCounter = 0;

  const children = doc.children ?? [];
  const references = new Map();
  if (meta.references instanceof Map) {
    for (const [k, v] of meta.references) references.set(k, v);
  }

  // Single pass over top-level children for footnotes and reference defs
  for (let i = 0; i < children.length; i++) {
    const node = children[i];
    if (!node) continue;
    if (node.type === 'footnote_def') {
      fnDefs.set(node.id, { ...node, index: ++fnCounter });
    } else if (node.type === 'reference_def' && !references.has(node.id)) {
      references.set(node.id, { href: node.href, title: node.title });
    }
  }

  const usedIds    = new Set();
  const fnRefNums  = new Map();   // id → display number (assigned on first ref)
  let   fnRefCount = 0;

  // Phase 4: label -> equation number, for @ref() resolution
  const mathLabels = meta.mathLabels instanceof Map ? meta.mathLabels : new Map();

  return {
    opts,
    variables,
    fnDefs,
    fnRefNums,
    getFnNum(id) {
      let num = fnRefNums.get(id);
      if (num === undefined) {
        num = ++fnRefCount;
        fnRefNums.set(id, num);
      }
      return num;
    },
    references,  // Phase 2
    mathLabels,  // Phase 4
    usedIds,
    xhtml:        !!opts.xhtml,
    voidClose() { return this.xhtml ? ' /' : ''; },
  };
}

// ─── Block dispatch ───────────────────────────────────────────────────────────

const SKIP = new Set(['frontmatter','comment','import','variable_def','footnote_def','blank','reference_def']);

function renderChildrenJoined(children, ctx) {
  let out = '';
  for (let i = 0; i < children.length; i++) {
    const r = renderBlock(children[i], ctx);
    if (r) out = out ? out + '\n' + r : r;
  }
  return out;
}

function renderBlock(node, ctx) {
  if (!node || SKIP.has(node.type)) return '';
  // Phase 3 directive dispatch
  if (PHASE3_NODE_TYPES.has(node.type)) return renderDirective(node, ctx, { renderBlock, renderInline });
  switch (node.type) {
    case 'heading':         return renderHeading(node, ctx);
    case 'paragraph':       return renderParagraph(node, ctx);
    case 'horizontal_rule': return `<hr${ctx.voidClose()}>`;
    case 'blockquote':      return renderBlockquote(node, ctx);
    case 'callout':         return renderCallout(node, ctx);     // Phase 2
    case 'admonition':      return renderAdmonition(node, ctx);  // Phase 2
    case 'list':            return renderList(node, ctx);
    case 'code_block':      return renderCodeBlock(node, ctx);
    case 'table':           return renderTable(node, ctx);
    case 'html_block':      return node.value;
    case 'figure':          return renderFigure(node, ctx);      // Phase 2
    case 'definition_list': return renderDefinitionList(node, ctx); // Phase 2
    case 'math_block':      return renderMathBlock(node, ctx);   // Phase 4
    case 'diagram':         return renderDiagram(node, ctx.opts); // Phase 5
    case 'chart':           return renderChart(node, ctx.opts);   // Phase 6
    case 'vector':          return renderVector(node, ctx.opts);  // Phase 7
    default:
      if (ctx.opts?.registry?.renderers?.hasRenderer('html', node.type)) {
        const customHtml = ctx.opts.registry.renderers.renderNode('html', node, ctx.opts);
        if (customHtml !== null) return customHtml;
      }
      if (PHASE12_NODE_TYPES.has(node.type)) {                             // Phase 12
        return renderPluginNode(node);
      }
      if (PHASE11_NODE_TYPES.has(node.type)) {                             // Phase 11
        return renderAnimationNode(node, ctx.opts);
      }
      if (PHASE10_NODE_TYPES.has(node.type)) {                             // Phase 10
        return renderInteractiveNode(node, ctx.opts);
      }
      if (PHASE9_NODE_TYPES.has(node.type) || isComponentNode(node)) {
        return renderComponent(node, ctx.variables || {}, ctx.registry, n => renderBlock(n, ctx));
      }
      if (PHASE8_NODE_TYPES.has(node.type) || isLayoutNode(node)) {
        const isDark = ctx.inDarkTheme || node.theme === 'dark' || node.theme === 'pitch-dark' || node.type === 'presentation' || node.type === 'slide';
        const layoutCtx = isDark ? { ...ctx, inDarkTheme: true } : ctx;
        return renderLayout(node, n => renderBlock(n, layoutCtx));
      }
      return '';
  }
}

// ─── Headings ─────────────────────────────────────────────────────────────────

function renderHeading(node, ctx) {
  const tag   = `h${node.level}`;
  const rawId = node.id ?? slugify(inlineToText(node.children));
  const id    = uniqueSlug(rawId, ctx.usedIds);
  const cls   = node.classes?.length ? ` class="${node.classes.map(escapeAttr).join(' ')}"` : '';
  const style = ctx.inDarkTheme ? ' style="color: #ffffff !important;"' : '';
  return `<${tag} id="${escapeAttr(id)}"${cls}${style}>${renderInline(node.children, ctx)}</${tag}>`;
}

// ─── Paragraph ────────────────────────────────────────────────────────────────

function renderParagraph(node, ctx) {
  const style = ctx.inDarkTheme ? ' style="color: #e2e8f0 !important;"' : '';
  return `<p${style}>${renderInline(node.children, ctx)}</p>`;
}

// ─── Blockquote ───────────────────────────────────────────────────────────────

function renderBlockquote(node, ctx) {
  return `<blockquote>\n${renderChildrenJoined(node.children, ctx)}\n</blockquote>`;
}

// ─── Callout > [!NOTE] (Phase 2) ──────────────────────────────────────────────

function renderCallout(node, ctx) {
  const t     = node.calloutType;
  const icon  = ICON[t]  ?? '📌';
  const title = node.title ?? (LABEL[t] ?? t.charAt(0).toUpperCase() + t.slice(1));
  const inner = renderChildrenJoined(node.children, ctx);
  return `<div class="zl-callout zl-callout-${escapeAttr(t)}" role="note">\n<p class="zl-callout-title"><span aria-hidden="true">${icon}</span> ${escapeHtml(title)}</p>\n<div class="zl-callout-body">${inner}</div>\n</div>`;
}

// ─── Admonition [info]…[/info] (Phase 2) ──────────────────────────────────────

function renderAdmonition(node, ctx) {
  const t     = node.admonType;
  const icon  = ICON[t]  ?? '📌';
  const title = node.title ?? (LABEL[t] ?? t.charAt(0).toUpperCase() + t.slice(1));
  const inner = renderChildrenJoined(node.children, ctx);
  return `<div class="zl-admonition zl-admonition-${escapeAttr(t)}" role="note" aria-label="${escapeAttr(title)}">\n  <div class="zl-admonition-header">\n    <span class="zl-admonition-icon" aria-hidden="true">${icon}</span>\n    <span class="zl-admonition-title">${escapeHtml(title)}</span>\n  </div>\n  <div class="zl-admonition-body">${inner}</div>\n</div>`;
}

// ─── Figure (Phase 2) ─────────────────────────────────────────────────────────

function renderFigure(node, ctx) {
  const src     = escapeAttr(node.src);
  const alt     = escapeAttr(node.alt ?? '');
  const title   = node.title  ? ` title="${escapeAttr(node.title)}"` : '';
  const loading = node.lazy   ? ` loading="lazy"` : '';
  const width   = node.width  ? ` width="${escapeAttr(node.width)}"` : '';
  const height  = node.height ? ` height="${escapeAttr(node.height)}"` : '';
  const img     = `<img src="${src}" alt="${alt}"${title}${loading}${width}${height}${ctx.voidClose()}>`;
  const cap     = node.caption ? `\n<figcaption class="zl-caption">${escapeHtml(node.caption)}</figcaption>` : '';
  return `<figure class="zl-figure">\n${img}${cap}\n</figure>`;
}

// ─── Definition list (Phase 2) ────────────────────────────────────────────────

function renderDefinitionList(node, ctx) {
  const inlineOpts = { refs: ctx.references };
  let out = '';
  for (let i = 0; i < node.items.length; i++) {
    const item = node.items[i];
    const dt = `<dt class="zl-dt">${renderInline(parseInline(item.term, inlineOpts), ctx)}</dt>`;
    out = out ? out + '\n' + dt : dt;
    const defs = item.defs;
    if (defs) {
      for (let j = 0; j < defs.length; j++) {
        out += `\n<dd class="zl-dd">${renderInline(parseInline(defs[j], inlineOpts), ctx)}</dd>`;
      }
    }
  }
  return `<dl class="zl-dl">\n${out}\n</dl>`;
}

// ─── List ─────────────────────────────────────────────────────────────────────

function renderList(node, ctx) {
  const tag   = node.ordered ? 'ol' : 'ul';
  const start = node.ordered && node.start && node.start !== 1 ? ` start="${node.start}"` : '';
  const children = node.children;
  let items = '';
  for (let i = 0; i < children.length; i++) {
    const li = renderListItem(children[i], node.tight, ctx);
    items = i === 0 ? li : items + '\n' + li;
  }
  return `<${tag}${start}>\n${items}\n</${tag}>`;
}

function renderListItem(node, tight, ctx) {
  const cls = node.checked !== null ? ' class="zl-task' + (node.checked ? ' zl-done' : '') + '"' : '';
  const checkbox = node.checked !== null
    ? `<input type="checkbox"${node.checked ? ' checked' : ''} disabled${ctx.voidClose()}> `
    : '';

  const children = node.children;
  let inner = '';
  if (tight) {
    if (children.length === 1 && children[0].type === 'paragraph') {
      inner = checkbox + renderInline(children[0].children, ctx);
    } else {
      for (let i = 0; i < children.length; i++) {
        const c = children[i];
        const r = (i === 0 && c.type === 'paragraph')
          ? checkbox + renderInline(c.children, ctx)
          : renderBlock(c, ctx);
        if (r) inner = inner ? inner + '\n' + r : r;
      }
    }
  } else {
    for (let i = 0; i < children.length; i++) {
      const c = children[i];
      const r = (i === 0 && c.type === 'paragraph' && checkbox)
        ? `<p>${checkbox}${renderInline(c.children, ctx)}</p>`
        : renderBlock(c, ctx);
      if (r) inner = inner ? inner + '\n' + r : r;
    }
  }

  return `<li${cls}>${inner}</li>`;
}

// ─── Code block (Phase 2: title / line-numbers / highlights / diff / copy) ───

const COPY_JS = `(t=>{var l=[...t.closest('.zl-cb').querySelectorAll('.zl-ln')].map(n=>n.textContent).join('\\n');navigator.clipboard.writeText(l);t.textContent='✓';setTimeout(()=>t.textContent='Copy',1500)})(this)`;
const COPY_JS_ESCAPED = escapeAttr(COPY_JS);

function renderCodeBlock(node, _ctx) {
  const lang    = node.lang;
  const title   = node.title;
  const hlLines = node.highlightLines;
  const hlSet   = hlLines && hlLines.length > 0 ? new Set(hlLines) : null;
  const hasNums = node.lineNumbers;
  const isDiff  = node.diff;
  const showHdr = !!(title || lang);

  let hdr = '';
  if (showHdr) {
    const ls = lang  ? `<span class="zl-code-lang">${escapeHtml(lang)}</span>` : '';
    const ts = title ? `<span class="zl-code-title">${escapeHtml(title)}</span>` : '';
    const cp = `<button class="zl-copy" onclick="${COPY_JS_ESCAPED}" aria-label="Copy code">Copy</button>`;
    hdr = `<div class="zl-code-header">${ls}${ts}${cp}</div>`;
  }

  const rawLines = node.value.split('\n');
  const lineCount = rawLines.length > 0 && rawLines[rawLines.length - 1] === ''
    ? rawLines.length - 1
    : rawLines.length;

  let rendered = '';
  for (let i = 0; i < lineCount; i++) {
    const line = rawLines[i];
    const n = i + 1;
    let cls = 'zl-ln';
    if (hlSet && hlSet.has(n)) cls += ' zl-hl';
    if (isDiff) {
      const c0 = line.charCodeAt(0);
      if (c0 === 43) cls += ' zl-diff-add';      // '+'
      else if (c0 === 45) cls += ' zl-diff-rem'; // '-'
    }
    const dataN = hasNums ? ` data-n="${n}"` : '';
    const span = `<span class="${cls}"${dataN}>${escapeHtml(line)}</span>`;
    rendered = i === 0 ? span : rendered + '\n' + span;
  }

  let preCls = 'zl-pre';
  if (hasNums) preCls += ' zl-has-nums';
  if (isDiff)  preCls += ' zl-diff';
  const codeCls = lang ? ` class="language-${escapeAttr(lang)}"` : '';
  const blk     = lang ? ` data-lang="${escapeAttr(lang)}"` : '';

  return `<div class="zl-cb"${blk}>${hdr}<pre class="${preCls}"><code${codeCls}>${rendered}\n</code></pre></div>`;
}

// ─── Table (Phase 2: caption + responsive wrapper) ────────────────────────────

function renderTable(node, ctx) {
  const cap = node.caption ? `<caption class="zl-caption">${escapeHtml(node.caption)}</caption>` : '';
  let thead = '';
  if (node.head.length) {
    let rows = '';
    for (let i = 0; i < node.head.length; i++) {
      const r = renderTableRow(node.head[i], ctx, true);
      rows = i === 0 ? r : rows + '\n' + r;
    }
    thead = `<thead>\n${rows}\n</thead>`;
  }
  let tbody = '';
  if (node.rows.length) {
    let rows = '';
    for (let i = 0; i < node.rows.length; i++) {
      const r = renderTableRow(node.rows[i], ctx, false);
      rows = i === 0 ? r : rows + '\n' + r;
    }
    tbody = `<tbody>\n${rows}\n</tbody>`;
  }
  return `<div class="zl-table-wrap" role="region" aria-label="Data table" tabindex="0"><table class="zl-table">${cap}${thead}${tbody}</table></div>`;
}

function renderTableRow(row, ctx, isHead) {
  const tag = isHead ? 'th' : 'td';
  const cells = row.cells;
  if (!cells || !cells.length) return '<tr></tr>';
  let out = '';
  for (let i = 0; i < cells.length; i++) {
    const cell = cells[i];
    const align = cell.align ? ` style="text-align:${cell.align}"` : '';
    out += `<${tag}${align}>${renderInline(cell.children, ctx)}</${tag}>`;
  }
  return `<tr>${out}</tr>`;
}

// ─── Footnotes section ────────────────────────────────────────────────────────

function renderFootnotes(ctx) {
  if (!ctx.fnRefNums.size) return '';
  let items = '';
  for (const [id, num] of ctx.fnRefNums) {
    const def  = ctx.fnDefs.get(id);
    const body = def ? renderInline(def.children, ctx) : `[^${escapeHtml(id)}]`;
    const eId  = escapeAttr(id);
    const li   = `<li id="fn-${eId}" value="${num}">${body} <a href="#fnref-${eId}" class="zl-fn-back" aria-label="Back to reference">↩</a></li>`;
    items = items ? items + '\n' + li : li;
  }
  return `<section class="zl-footnotes" aria-label="Footnotes"><hr>\n<ol>\n${items}\n</ol></section>`;
}

// ─── Inline rendering ─────────────────────────────────────────────────────────

export function renderInline(nodes, ctx) {
  const len = nodes?.length ?? 0;
  if (len === 0) return '';
  if (len === 1) {
    const n = nodes[0];
    if (n && n.type === 'text') return escapeHtml(n.value);
    return renderInlineNode(n, ctx);
  }
  let out = '';
  for (let i = 0; i < len; i++) {
    out += renderInlineNode(nodes[i], ctx);
  }
  return out;
}

function renderInlineNode(node, ctx) {
  if (!node) return '';
  switch (node.type) {
    case 'text':         return escapeHtml(node.value);
    case 'softbreak':    return ' ';
    case 'linebreak':    return `<br${ctx.voidClose()}>\n`;
    case 'bold':         return `<strong>${renderInline(node.children, ctx)}</strong>`;
    case 'italic':       return `<em>${renderInline(node.children, ctx)}</em>`;
    case 'strikethrough':return `<del>${renderInline(node.children, ctx)}</del>`;
    case 'inline_code':  return `<code>${escapeHtml(node.value)}</code>`;
    case 'image':        return renderInlineImage(node, ctx);
    case 'link':         return renderLink(node, ctx);
    case 'footnote_ref': return renderFootnoteRef(node, ctx);
    case 'variable_ref': {
      const v = ctx.variables.get(node.name);
      return v !== null && v !== undefined ? escapeHtml(String(v)) : escapeHtml(`{{${node.name}}}`);
    }
    // Phase 2 inline nodes
    case 'superscript':  return `<sup>${renderInline(node.children, ctx)}</sup>`;
    case 'subscript':    return `<sub>${renderInline(node.children, ctx)}</sub>`;
    case 'highlight':    return `<mark>${renderInline(node.children, ctx)}</mark>`;
    case 'kbd':          return `<kbd>${escapeHtml(node.value)}</kbd>`;
    case 'html_entity':  return renderEntity(node);
    case 'ref_link':     return renderRefLink(node, ctx);
    // Phase 4 inline nodes
    case 'math_inline':  return renderMathInlineNode(node, ctx);
    case 'math_ref':     return renderMathRef(node, ctx);
    default:             return '';
  }
}

function renderInlineImage(node, ctx) {
  const src   = escapeAttr(node.src);
  const alt   = escapeAttr(node.alt ?? '');
  const title = node.title ? ` title="${escapeAttr(node.title)}"` : '';
  const lazy  = node.lazy  ? ` loading="lazy"` : '';
  return `<img src="${src}" alt="${alt}"${title}${lazy}${ctx.voidClose()}>`;
}

function renderLink(node, ctx) {
  const href  = escapeAttr(node.href);
  const title = node.title ? ` title="${escapeAttr(node.title)}"` : '';
  return `<a href="${href}"${title}>${renderInline(node.children, ctx)}</a>`;
}

function renderFootnoteRef(node, ctx) {
  const n    = ctx.getFnNum(node.id);
  const eId  = escapeAttr(node.id);
  return `<sup class="zl-fn-ref"><a href="#fn-${eId}" id="fnref-${eId}" aria-describedby="footnote-label">[${n}]</a></sup>`;
}

function renderEntity(node) {
  const r = node.raw;
  if (r.startsWith('#x') || r.startsWith('#X')) {
    const cp = parseInt(r.slice(2), 16);
    if (cp > 0 && cp <= 0x10FFFF) return escapeHtml(String.fromCodePoint(cp));
  }
  if (r.startsWith('#')) {
    const cp = parseInt(r.slice(1), 10);
    if (cp > 0 && cp <= 0x10FFFF) return escapeHtml(String.fromCodePoint(cp));
  }
  return `&${r};`;
}

function renderRefLink(node, ctx) {
  const ref = ctx.references?.get(node.id);
  const inner = renderInline(node.children, ctx);
  if (!ref) return `<span class="zl-broken-ref" title="Undefined reference: ${escapeAttr(node.id)}">${inner}</span>`;
  const href  = escapeAttr(ref.href);
  const title = ref.title ? ` title="${escapeAttr(ref.title)}"` : '';
  return `<a href="${href}"${title}>${inner}</a>`;
}

// ─── Math (Phase 4) ───────────────────────────────────────────────────────────

function anchorIdFor(label, fallbackPrefix, ctx) {
  const seed = label ? `eq-${label}` : `${fallbackPrefix}-equation`;
  return uniqueSlug(seed, ctx.usedIds);
}

function renderMathBlock(node, ctx) {
  if (!node.ast) {
    return `<div class="zl-merror">Math parse error${node.parseErrors?.[0] ? ': ' + escapeHtml(node.parseErrors[0].message) : ''}</div>`;
  }

  const id       = anchorIdFor(node.label, 'mb', ctx);
  const visual   = node.ast.type === 'EquationGroup'
    ? node.ast.children.map(eq => renderMathHTML(eq)).join('<br>')
    : renderMathHTML(node.ast);
  const mathml   = renderMathML(node.ast, 'block');
  const ariaText = mathToPlainText(node.ast);

  const title  = node.title ? `\n<div class="zl-math-title">${escapeHtml(node.title)}</div>` : '';
  const number = node.numbered ? `\n<span class="zl-math-number">(${node.number})</span>` : '';
  const labelA = node.label ? ` data-label="${escapeAttr(node.label)}"` : '';

  return `<div class="zl-math-block-wrap" id="${escapeAttr(id)}"${labelA}>${title}\n<div class="zl-math zl-math-display" role="img" aria-label="${escapeAttr(ariaText)}">${visual}</div>\n<span class="sr-only" style="position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap">${mathml}</span>${number}\n</div>`;
}

function renderMathInlineNode(node, _ctx) {
  if (!node.ast) {
    return `<span class="zl-merror" title="Math parse error">${escapeHtml(node.content)}</span>`;
  }
  const visual   = renderMathHTML(node.ast);
  const mathml   = renderMathML(node.ast, 'inline');
  const ariaText = mathToPlainText(node.ast);
  return `<span class="zl-math zl-math-inline" role="img" aria-label="${escapeAttr(ariaText)}">${visual}<span class="sr-only" style="position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap">${mathml}</span></span>`;
}

function renderMathRef(node, ctx) {
  const num = ctx.mathLabels?.get(node.refId);
  if (num === null || num === undefined) {
    return `<span class="zl-math-ref-broken" title="Undefined equation reference: ${escapeAttr(node.refId)}">(?)</span>`;
  }
  return `<a class="zl-math-ref" href="#${escapeAttr('eq-' + slugify(node.refId))}">(${num})</a>`;
}

// ─── Plain text extraction ────────────────────────────────────────────────────

export function inlineToText(nodes) {
  const len = nodes?.length ?? 0;
  if (len === 0) return '';
  let out = '';
  for (let i = 0; i < len; i++) {
    const n = nodes[i];
    if (!n) continue;
    if (n.type === 'text' || n.type === 'inline_code') out += n.value;
    else if (n.type === 'variable_ref') out += `{{${n.name}}}`;
    else if (n.children?.length) out += inlineToText(n.children);
  }
  return out;
}
