/**
 * Zolto Component Tokenizer — Phase 9 (Lookup-Table Accelerated)
 *
 * Scans component, template, macro, slot, conditional, loop definitions
 * and invocation blocks in both keyword and directive syntax.
 */

export const ComponentTokenType = Object.freeze({
  KEYWORD:     'keyword',
  IDENTIFIER:  'identifier',
  STRING:      'string',
  NUMBER:      'number',
  EQUALS:      'equals',
  COLON:       'colon',
  BANG:        'bang',
  OPEN_PAREN:  'open_paren',
  CLOSE_PAREN: 'close_paren',
  OPEN_BRACE:  'open_brace',
  CLOSE_BRACE: 'close_brace',
  OPEN_TAG:    'open_tag',
  CLOSE_TAG:   'close_tag',
  SLASH:       'slash',
  NEWLINE:     'newline',
  EXPR:        'expr',
  EOF:         'eof',
});

const KEYWORDS = new Set([
  'component', 'template', 'macro', 'slot', 'fill', 'extends',
  'if', 'elseif', 'else', 'each', 'as', 'key', 'end', 'import', 'registry',
]);

// ASCII character class bit flags
const CC_DIGIT = 1;
const CC_ALPHA = 2;
const CC_DIR   = 4; // [a-zA-Z0-9_/]
const CC_IDENT = 8; // [a-zA-Z0-9_\-!]

const CHAR_CLASS = new Uint8Array(128);
for (let c = 48; c <= 57; c++) CHAR_CLASS[c] |= CC_DIGIT | CC_DIR | CC_IDENT;
for (let c = 65; c <= 90; c++) CHAR_CLASS[c] |= CC_ALPHA | CC_DIR | CC_IDENT;
for (let c = 97; c <= 122; c++) CHAR_CLASS[c] |= CC_ALPHA | CC_DIR | CC_IDENT;
CHAR_CLASS[95] |= CC_ALPHA | CC_DIR | CC_IDENT; // '_'
CHAR_CLASS[47] |= CC_DIR;                       // '/'
CHAR_CLASS[45] |= CC_IDENT;                     // '-'
CHAR_CLASS[33] |= CC_IDENT;                     // '!'

export function tokenizeComponentSource(source) {
  const tokens = [];
  const len = source.length;
  let pos = 0;
  let line = 1;
  let col = 1;

  while (pos < len) {
    const code = source.charCodeAt(pos);

    if (code === 10) { // '\n'
      tokens.push({ type: ComponentTokenType.NEWLINE, value: '\n', line, column: col });
      pos++; line++; col = 1;
      continue;
    }

    if (code === 32 || code === 9 || code === 13) { // ' ', '\t', '\r'
      pos++; col++;
      continue;
    }

    // Single-line comment //
    if (code === 47 && pos + 1 < len && source.charCodeAt(pos + 1) === 47) {
      const nl = source.indexOf('\n', pos + 2);
      pos = nl === -1 ? len : nl;
      continue;
    }

    // Directives @component, @slot, etc.
    if (code === 64) { // '@'
      const startCol = col;
      pos++;
      const start = pos;
      while (pos < len) {
        const dc = source.charCodeAt(pos);
        if (dc < 128 && (CHAR_CLASS[dc] & CC_DIR)) pos++;
        else break;
      }
      const dirName = source.slice(start, pos);
      tokens.push({ type: ComponentTokenType.KEYWORD, value: dirName, line, column: startCol });
      col += dirName.length + 1;
      continue;
    }

    // Single-character punctuation
    switch (code) {
      case 61: tokens.push({ type: ComponentTokenType.EQUALS, value: '=', line, column: col++ }); pos++; continue;
      case 58: tokens.push({ type: ComponentTokenType.COLON, value: ':', line, column: col++ }); pos++; continue;
      case 33: tokens.push({ type: ComponentTokenType.BANG, value: '!', line, column: col++ }); pos++; continue;
      case 40: tokens.push({ type: ComponentTokenType.OPEN_PAREN, value: '(', line, column: col++ }); pos++; continue;
      case 41: tokens.push({ type: ComponentTokenType.CLOSE_PAREN, value: ')', line, column: col++ }); pos++; continue;
      case 60: tokens.push({ type: ComponentTokenType.OPEN_TAG, value: '<', line, column: col++ }); pos++; continue;
      case 62: tokens.push({ type: ComponentTokenType.CLOSE_TAG, value: '>', line, column: col++ }); pos++; continue;
      case 47: tokens.push({ type: ComponentTokenType.SLASH, value: '/', line, column: col++ }); pos++; continue;
    }

    // String literals
    if (code === 34 || code === 39) {
      const quote = code;
      pos++; col++;
      const start = pos;
      let hasEscape = false;
      while (pos < len) {
        const sc = source.charCodeAt(pos);
        if (sc === 92 && pos + 1 < len) {
          hasEscape = true;
          pos += 2; col += 2;
          continue;
        }
        if (sc === quote) break;
        pos++; col++;
      }
      let strVal;
      if (!hasEscape) {
        strVal = source.slice(start, pos);
      } else {
        strVal = '';
        let k = start;
        while (k < pos) {
          if (source.charCodeAt(k) === 92 && k + 1 < pos) {
            strVal += source[k + 1];
            k += 2;
          } else {
            strVal += source[k++];
          }
        }
      }
      if (pos < len) { pos++; col++; }
      tokens.push({ type: ComponentTokenType.STRING, value: strVal, line, column: col });
      continue;
    }

    // Expressions {title}
    if (code === 123) { // '{'
      const startCol = col;
      let depth = 1;
      pos++; col++;
      const start = pos;
      while (pos < len && depth > 0) {
        const ec = source.charCodeAt(pos);
        if (ec === 123) depth++;
        else if (ec === 125) {
          depth--;
          if (depth === 0) break;
        }
        pos++; col++;
      }
      const exprVal = source.slice(start, pos).trim();
      if (pos < len && depth === 0) { pos++; col++; }
      tokens.push({ type: ComponentTokenType.EXPR, value: `{${exprVal}}`, line, column: startCol });
      continue;
    }

    const cls = code < 128 ? CHAR_CLASS[code] : 0;

    // Numbers
    if (cls & CC_DIGIT) {
      const start = pos;
      while (pos < len) {
        const nc = source.charCodeAt(pos);
        if ((nc >= 48 && nc <= 57) || nc === 46) { pos++; col++; }
        else break;
      }
      tokens.push({ type: ComponentTokenType.NUMBER, value: Number(source.slice(start, pos)), line, column: col });
      continue;
    }

    // Identifiers & Keywords
    if (cls & CC_ALPHA) {
      const start = pos;
      while (pos < len) {
        const ic = source.charCodeAt(pos);
        if (ic < 128 && (CHAR_CLASS[ic] & CC_IDENT)) { pos++; col++; }
        else break;
      }
      const idStr = source.slice(start, pos);
      const type = KEYWORDS.has(idStr.toLowerCase()) ? ComponentTokenType.KEYWORD : ComponentTokenType.IDENTIFIER;
      tokens.push({ type, value: idStr, line, column: col });
      continue;
    }

    // Unknown char
    pos++; col++;
  }

  tokens.push({ type: ComponentTokenType.EOF, value: '', line, column: col });
  return tokens;
}
