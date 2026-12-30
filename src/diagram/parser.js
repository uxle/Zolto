/**
 * Zolto Diagram Parser — Phase 5 (Optimized)
 *
 * Dedicated parser for Zolto `@diagram` domain language, producing Diagram AST.
 *
 * Optimization notes:
 *   - Replaces per-token keyword array allocation with O(1) lookup table.
 *   - Converts nodeMap.values() to an array once instead of twice.
 *   - Eliminates redundant string checks and temporary array churn.
 */

import { parseAttrStr } from '../directive-lexer.js';
import {
  diagramNode, graphNode, diagramNodeItem, diagramEdgeNode,
  groupNode, clusterNode, referenceNode,
} from './ast.js';
import { DiagramDiagnostics } from './diagnostics.js';
import { tokenizeDiagram, TokenType } from './tokenizer.js';
import { validateDiagram } from './validator.js';

const KEYWORD_SHAPES = Object.freeze({
  [TokenType.ACTOR_KW]:     'actor',
  [TokenType.ENTITY_KW]:    'rectangle',
  [TokenType.PACKAGE_KW]:   'package',
  [TokenType.COMPONENT_KW]: 'component',
});

function stripTrailingDiagramClose(str) {
  const lastNL = str.lastIndexOf('\n');
  const lastLine = lastNL === -1 ? str : str.slice(lastNL + 1);
  if (lastLine.trim() === '@/diagram') {
    return lastNL === -1 ? '' : str.slice(0, lastNL);
  }
  return str;
}

/**
 * Parses directive header line: e.g. "flowchart id=\"auth-flow\" theme=\"dark\" layout=\"hierarchical\""
 */
export function parseDiagramHeader(headerStr) {
  const trimmed = headerStr.trim();
  const spaceIdx = trimmed.search(/\s/);
  const typeStr = spaceIdx > 0 ? trimmed.slice(0, spaceIdx) : trimmed;
  const attrStr = spaceIdx > 0 ? trimmed.slice(spaceIdx + 1) : '';

  const attrs = parseAttrStr(attrStr);
  return {
    diagramType: (typeStr || 'flowchart').toLowerCase(),
    id: attrs.id ?? null,
    theme: attrs.theme ?? 'light',
    layout: attrs.layout ?? 'hierarchical',
    aria: attrs.aria ?? null,
    title: attrs.title ?? attrs.label ?? null,
    attributes: attrs,
  };
}

/**
 * Main parse function for raw diagram body content.
 */
export function parseDiagram(bodyStr, headerStr = 'flowchart') {
  let cleanBody = bodyStr.trim();
  let effectiveHeader = headerStr;

  if (cleanBody.startsWith('@diagram')) {
    const firstNL = cleanBody.indexOf('\n');
    if (firstNL !== -1) {
      effectiveHeader = cleanBody.slice(8, firstNL).trim();
      cleanBody = cleanBody.slice(firstNL + 1);
    } else {
      effectiveHeader = cleanBody.slice(8).trim();
      cleanBody = '';
    }
  }

  if (cleanBody.indexOf('@/diagram') !== -1) {
    cleanBody = stripTrailingDiagramClose(cleanBody);
  }

  const diagnostics = new DiagramDiagnostics();
  const header = parseDiagramHeader(effectiveHeader);

  const tokens = tokenizeDiagram(cleanBody);
  const tokLen = tokens.length;
  let pos = 0;

  const nodeMap = new Map();
  const edgeList = [];
  const groupList = [];
  const clusterList = [];
  const refList = [];

  const EOF_TOK = { type: TokenType.EOF };
  function peek() { return pos < tokLen ? tokens[pos] : EOF_TOK; }
  function advance() { return tokens[pos++]; }
  function match(type) {
    if (pos < tokLen && tokens[pos].type === type) return tokens[pos++];
    return null;
  }

  function getOrCreateNode(id, label = null, shape = 'rect', opts = null) {
    const existing = nodeMap.get(id);
    if (existing !== undefined) {
      if (label && existing.label === existing.id) existing.label = label;
      if (shape && shape !== 'rect') existing.shape = shape;
      if (opts) {
        if (opts.style) existing.style = opts.style;
        if (opts.fill) existing.fill = opts.fill;
        if (opts.stroke) existing.stroke = opts.stroke;
        if (opts.color) existing.color = opts.color;
        if (opts.radius !== undefined) existing.radius = opts.radius;
        if (opts.shadow !== undefined) existing.shadow = opts.shadow;
        if (opts.animate) existing.animate = opts.animate;
        if (opts.attributes) Object.assign(existing.attributes, opts.attributes);
      }
      return existing;
    }
    const newNode = diagramNodeItem(id, label ?? id, shape, opts ?? {});
    nodeMap.set(id, newNode);
    return newNode;
  }

  function parseAttributesInline() {
    if (!match(TokenType.LBRACKET)) return {};
    const attrs = {};
    while (pos < tokLen && tokens[pos].type !== TokenType.RBRACKET && tokens[pos].type !== TokenType.EOF) {
      if (match(TokenType.COMMA)) continue;
      const keyTok = advance();
      if (!keyTok || keyTok.type === TokenType.NEWLINE || keyTok.type === TokenType.COMMA) continue;
      const key = String(keyTok.value);
      if (key === ',') continue;

      if (match(TokenType.EQUALS)) {
        const valTok = advance();
        attrs[key] = valTok ? valTok.value : true;
      } else {
        attrs[key] = true;
      }
    }
    match(TokenType.RBRACKET);
    return attrs;
  }

  while (pos < tokLen && tokens[pos].type !== TokenType.EOF) {
    const tok = tokens[pos];
    const tType = tok.type;

    if (tType === TokenType.NEWLINE || tType === TokenType.CLOSE_DIAGRAM) {
      pos++;
      continue;
    }

    // `ref DB as database.main`
    if (tType === TokenType.REF_KW) {
      pos++;
      const origTok = advance();
      if (match(TokenType.AS_KW)) {
        const aliasTok = advance();
        if (origTok && aliasTok) {
          refList.push(referenceNode(String(origTok.value), String(aliasTok.value)));
        }
      }
      continue;
    }

    // `node pay.start [label="Start", shape="circle"]`
    if (tType === TokenType.NODE_KW) {
      pos++;
      const idTok = advance();
      if (idTok) {
        const nodeId = String(idTok.value);
        const attrs = parseAttributesInline();
        getOrCreateNode(nodeId, attrs.label ?? nodeId, attrs.shape ?? 'rect', {
          style: attrs.style,
          fill: attrs.fill,
          stroke: attrs.stroke,
          color: attrs.color,
          radius: attrs.radius,
          shadow: attrs.shadow,
          animate: attrs.animate,
          attributes: attrs,
        });
      }
      continue;
    }

    // `actor User` / `entity User` / `package Core` / `component Renderer`
    const shapeName = KEYWORD_SHAPES[tType];
    if (shapeName !== undefined) {
      pos++;
      const nameTok = advance();
      if (nameTok) {
        const name = String(nameTok.value);
        getOrCreateNode(name, name, shapeName);
      }
      continue;
    }

    // `class User { ... }`
    if (tType === TokenType.CLASS_KW) {
      pos++;
      const classNameTok = advance();
      const className = classNameTok ? String(classNameTok.value) : 'Class';
      const classNode = getOrCreateNode(className, className, 'rect');
      classNode.metadata.isClass = true;
      const members = [];
      classNode.metadata.members = members;
      if (match(TokenType.LBRACE)) {
        while (pos < tokLen && tokens[pos].type !== TokenType.RBRACE && tokens[pos].type !== TokenType.EOF) {
          const t = advance();
          if (t.type === TokenType.STRING || t.type === TokenType.IDENTIFIER) {
            members.push(String(t.value));
          }
        }
        match(TokenType.RBRACE);
      }
      continue;
    }

    // `object user1 : User { ... }`
    if (tType === TokenType.OBJECT_KW) {
      pos++;
      const objNameTok = advance();
      const objName = objNameTok ? String(objNameTok.value) : 'Object';
      let typeName = '';
      if (match(TokenType.COLON)) {
        const typeTok = advance();
        if (typeTok) typeName = String(typeTok.value);
      }
      const labelStr = typeName ? `${objName} : ${typeName}` : objName;
      const objNode = getOrCreateNode(objName, labelStr, 'round-rect');
      objNode.metadata.isObject = true;
      const props = {};
      objNode.metadata.props = props;
      if (match(TokenType.LBRACE)) {
        while (pos < tokLen && tokens[pos].type !== TokenType.RBRACE && tokens[pos].type !== TokenType.EOF) {
          const keyTok = advance();
          if (keyTok && keyTok.type === TokenType.IDENTIFIER && match(TokenType.EQUALS)) {
            const valTok = advance();
            if (valTok) props[String(keyTok.value)] = String(valTok.value);
          }
        }
        match(TokenType.RBRACE);
      }
      continue;
    }

    // `group payment.group [label="Payment Stage"] ... @/group`
    if (tType === TokenType.GROUP_OPEN) {
      pos++;
      const groupIdTok = advance();
      const groupId = groupIdTok ? String(groupIdTok.value) : `group_${groupList.length + 1}`;
      const attrs = parseAttributesInline();
      const nodeIds = [];
      while (pos < tokLen && tokens[pos].type !== TokenType.GROUP_CLOSE && tokens[pos].type !== TokenType.EOF) {
        const childTok = advance();
        if (childTok.type === TokenType.IDENTIFIER || childTok.type === TokenType.STRING) {
          const cid = String(childTok.value);
          nodeIds.push(cid);
          getOrCreateNode(cid);
        }
      }
      match(TokenType.GROUP_CLOSE);
      groupList.push(groupNode(groupId, attrs.label ?? groupId, nodeIds, { attributes: attrs }));
      continue;
    }

    // `cluster backend.cluster [label="Backend"] ... @/cluster`
    if (tType === TokenType.CLUSTER_OPEN) {
      pos++;
      const clusterIdTok = advance();
      const clusterId = clusterIdTok ? String(clusterIdTok.value) : `cluster_${clusterList.length + 1}`;
      const attrs = parseAttributesInline();
      const nodeIds = [];
      while (pos < tokLen && tokens[pos].type !== TokenType.CLUSTER_CLOSE && tokens[pos].type !== TokenType.EOF) {
        const childTok = advance();
        if (childTok.type === TokenType.NODE_KW) {
          const idTok = advance();
          if (idTok) {
            const nodeId = String(idTok.value);
            const nAttrs = parseAttributesInline();
            getOrCreateNode(nodeId, nAttrs.label ?? nodeId, nAttrs.shape ?? 'rect');
            nodeIds.push(nodeId);
          }
        } else if (childTok.type === TokenType.IDENTIFIER || childTok.type === TokenType.STRING) {
          const cid = String(childTok.value);
          nodeIds.push(cid);
          getOrCreateNode(cid);
        }
      }
      match(TokenType.CLUSTER_CLOSE);
      clusterList.push(clusterNode(clusterId, attrs.label ?? clusterId, nodeIds, [], { attributes: attrs }));
      continue;
    }

    // `edge A -> B`
    if (tType === TokenType.EDGE_KW) {
      pos++;
      const fromTok = advance();
      if (match(TokenType.ARROW)) {
        const toTok = advance();
        if (fromTok && toTok) {
          const fromId = String(fromTok.value);
          const toId = String(toTok.value);
          const attrs = parseAttributesInline();
          getOrCreateNode(fromId);
          getOrCreateNode(toId);
          edgeList.push(diagramEdgeNode(fromId, toId, attrs.label ?? null, {
            style: attrs.style,
            color: attrs.color,
            arrow: attrs.arrow,
            animate: attrs.animate,
            value: attrs.value,
            attributes: attrs,
          }));
        }
      }
      continue;
    }

    // Shorthand statements
    const sourceTok = advance();
    if (!sourceTok || (sourceTok.type !== TokenType.IDENTIFIER && sourceTok.type !== TokenType.STRING)) {
      continue;
    }

    const sourceId = String(sourceTok.value);
    const nextType = peek().type;

    // Single node declaration with inline brackets
    if (nextType === TokenType.LBRACKET) {
      const attrs = parseAttributesInline();
      getOrCreateNode(sourceId, attrs.label ?? sourceId, attrs.shape ?? 'rect', {
        style: attrs.style,
        fill: attrs.fill,
        stroke: attrs.stroke,
        color: attrs.color,
        radius: attrs.radius,
        shadow: attrs.shadow,
        animate: attrs.animate,
        attributes: attrs,
      });
      continue;
    }

    // Arrow edge statement
    if (nextType === TokenType.ARROW) {
      const arrowTok = advance();
      const targetTok = advance();
      if (targetTok) {
        const targetId = String(targetTok.value);
        let labelStr = null;

        if (match(TokenType.COLON)) {
          let msg = '';
          while (pos < tokLen && tokens[pos].type !== TokenType.NEWLINE && tokens[pos].type !== TokenType.LBRACKET && tokens[pos].type !== TokenType.EOF) {
            const val = advance().value;
            msg = msg ? msg + ' ' + val : String(val);
          }
          labelStr = msg;
        }

        const attrs = parseAttributesInline();
        if (attrs.label) labelStr = attrs.label;

        const arrowVal = arrowTok.value;
        const isDashed = arrowVal.indexOf('--') !== -1;
        getOrCreateNode(sourceId);
        getOrCreateNode(targetId);
        edgeList.push(diagramEdgeNode(sourceId, targetId, labelStr, {
          arrow: attrs.arrow ?? (isDashed ? 'dashed' : 'filled'),
          style: attrs.style ?? (isDashed ? 'dashed' : 'solid'),
          color: attrs.color,
          value: attrs.value,
          animate: attrs.animate,
          cardinality: (arrowVal.indexOf('{') !== -1 || arrowVal.indexOf('}') !== -1) ? arrowVal : null,
          attributes: attrs,
        }));
      }
      continue;
    }

    getOrCreateNode(sourceId);
  }

  // Convert nodeMap values once and reuse
  const allNodes = Array.from(nodeMap.values());
  const graph = graphNode(allNodes, {
    nodes: allNodes,
    edges: edgeList,
    groups: groupList,
    clusters: clusterList,
    references: refList,
  });

  const ast = diagramNode(header.diagramType, [graph], {
    id: header.id,
    theme: header.theme,
    layout: header.layout,
    aria: header.aria,
    title: header.title,
    attributes: header.attributes,
  });

  diagnostics.merge(validateDiagram(ast));
  return { ast, diagnostics };
}
