/**
 * Zolto Vector Graphics Tokenizer — Phase 7 (Zero-Slice Sticky-Regex Engine)
 *
 * Optimization notes:
 *   - Eliminates `line.slice(i)` allocation on every single token.
 *   - Uses sticky regexes (`y` flag) and charCode dispatch so 5,000+ shape
 *     scenes tokenize with minimal GC pressure.
 *   - Pre-compiled regexes replace inline literals inside loops.
 */

export const VectorTokenType = {
  OPEN_VECTOR: 'OPEN_VECTOR',
  CLOSE_VECTOR: 'CLOSE_VECTOR',
  KEYWORD: 'KEYWORD',
  IDENTIFIER: 'IDENTIFIER',
  STRING: 'STRING',
  NUMBER: 'NUMBER',
  BOOLEAN: 'BOOLEAN',
  EQUALS: 'EQUALS',
  COLON: 'COLON',
  NEWLINE: 'NEWLINE',
  TEXT_CONTENT: 'TEXT_CONTENT',
  EOF: 'EOF',
};

const RE_NUM_Y  = /-?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/y;
const RE_WORD_Y = /#?[@a-zA-Z0-9_\-.\/:]+/y;
const RE_OPEN_Y  = /@vector\b/iy;
const RE_CLOSE_Y = /@\/vector\b/iy;

function isNumBoundary(code) {
  // space, tab, '=', '[', ',', '{'
  return code === 32 || code === 9 || code === 61 || code === 91 || code === 44 || code === 123;
}

export function tokenizeVector(sourceText) {
  const tokens = [];
  const src = sourceText.indexOf('\r') === -1 ? sourceText : sourceText.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const lines = src.split('\n');
  const lineCount = lines.length;

  for (let lineIdx = 0; lineIdx < lineCount; lineIdx++) {
    const lineNum = lineIdx + 1;
    const line = lines[lineIdx];
    const lineLen = line.length;
    let i = 0;

    // Skip leading whitespace to check for line comments fast
    while (i < lineLen) {
      const ws = line.charCodeAt(i);
      if (ws === 32 || ws === 9) i++;
      else break;
    }

    if (i >= lineLen) {
      tokens.push({ type: VectorTokenType.NEWLINE, line: lineNum, column: i + 1 });
      continue;
    }

    const firstCode = line.charCodeAt(i);
    if (firstCode === 35 && (i + 1 >= lineLen || line.charCodeAt(i + 1) === 32 || line.charCodeAt(i + 1) === 9 || line.charCodeAt(i + 1) === 35)) {
      // Check full comment rule: trimmed line starts with '#' or '//'
      tokens.push({ type: VectorTokenType.NEWLINE, line: lineNum, column: 1 });
      continue;
    }
    if (firstCode === 35 || (firstCode === 47 && line.charCodeAt(i + 1) === 47)) {
      tokens.push({ type: VectorTokenType.NEWLINE, line: lineNum, column: 1 });
      continue;
    }

    while (i < lineLen) {
      const code = line.charCodeAt(i);

      // Whitespace
      if (code === 32 || code === 9) { i++; continue; }

      const col = i + 1;

      // @vector / @/vector
      if (code === 64) { // '@'
        if (line.charCodeAt(i + 1) === 47) { // '/'
          RE_CLOSE_Y.lastIndex = i;
          if (RE_CLOSE_Y.test(line)) {
            tokens.push({ type: VectorTokenType.CLOSE_VECTOR, value: '@/vector', line: lineNum, column: col });
            i = RE_CLOSE_Y.lastIndex;
            continue;
          }
        } else {
          RE_OPEN_Y.lastIndex = i;
          if (RE_OPEN_Y.test(line)) {
            tokens.push({ type: VectorTokenType.OPEN_VECTOR, value: '@vector', line: lineNum, column: col });
            i = RE_OPEN_Y.lastIndex;
            continue;
          }
        }
      }

      // Quoted strings
      if (code === 34 || code === 39) { // '"' or "'"
        const quote = code;
        i++;
        const strStart = i;
        let hasEscape = false;
        while (i < lineLen) {
          const qc = line.charCodeAt(i);
          if (qc === 92 && i + 1 < lineLen) {
            hasEscape = true;
            i += 2;
            continue;
          }
          if (qc === quote) break;
          i++;
        }
        let strVal;
        if (!hasEscape) {
          strVal = line.slice(strStart, i);
        } else {
          strVal = '';
          let k = strStart;
          while (k < i) {
            if (line.charCodeAt(k) === 92 && k + 1 < i) {
              strVal += line[k + 1];
              k += 2;
            } else {
              strVal += line[k++];
            }
          }
        }
        if (i < lineLen && line.charCodeAt(i) === quote) i++;
        tokens.push({ type: VectorTokenType.STRING, value: strVal, line: lineNum, column: col });
        continue;
      }

      // Punctuation
      if (code === 61) { // '='
        tokens.push({ type: VectorTokenType.EQUALS, value: '=', line: lineNum, column: col });
        i++;
        continue;
      }
      if (code === 58) { // ':'
        tokens.push({ type: VectorTokenType.COLON, value: ':', line: lineNum, column: col });
        i++;
        continue;
      }

      // Numbers (only checked when first char can start a number)
      if (((code >= 48 && code <= 57) || code === 45 || code === 46) &&
          (i === 0 || isNumBoundary(line.charCodeAt(i - 1)))) {
        RE_NUM_Y.lastIndex = i;
        const numMatch = RE_NUM_Y.exec(line);
        if (numMatch) {
          const numStr = numMatch[0];
          tokens.push({ type: VectorTokenType.NUMBER, value: Number(numStr), raw: numStr, line: lineNum, column: col });
          i = RE_NUM_Y.lastIndex;
          continue;
        }
      }

      // Identifiers / Keywords / Colors / References
      RE_WORD_Y.lastIndex = i;
      const wordMatch = RE_WORD_Y.exec(line);
      if (wordMatch) {
        const word = wordMatch[0];
        if (word === 'true' || word === 'false') {
          tokens.push({ type: VectorTokenType.BOOLEAN, value: word === 'true', line: lineNum, column: col });
        } else {
          tokens.push({ type: VectorTokenType.IDENTIFIER, value: word, raw: word, line: lineNum, column: col });
        }
        i = RE_WORD_Y.lastIndex;
        continue;
      }

      // Fallback single character
      const ch = line[i];
      tokens.push({ type: VectorTokenType.IDENTIFIER, value: ch, raw: ch, line: lineNum, column: col });
      i++;
    }

    tokens.push({ type: VectorTokenType.NEWLINE, line: lineNum, column: i + 1 });
  }

  tokens.push({ type: VectorTokenType.EOF, line: lineCount + 1, column: 1 });
  return tokens;
}
