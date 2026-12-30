/**
 * Zolto Math Tokenizer — Phase 4 (Lookup-Table Accelerated)
 *
 * Converts a raw math source string (the content between `$…$` or inside
 * `@math … @/math`) into a flat token stream consumed by math-parser.js.
 *
 * Optimization notes:
 *   - 128-byte ASCII classification table replaces 5+ regex calls per char.
 *   - Commands and numbers are sliced in one operation instead of char-by-char
 *     string concatenation.
 */

// ─── Token types ──────────────────────────────────────────────────────────────

export const MT = Object.freeze({
  NUMBER:     'number',
  IDENT:      'ident',
  COMMAND:    'command',
  LBRACE:     'lbrace',
  RBRACE:     'rbrace',
  LBRACKET:   'lbracket',
  RBRACKET:   'rbracket',
  CARET:      'caret',
  UNDERSCORE: 'underscore',
  AMP:        'amp',
  NEWLINE:    'newline',
  OP:         'op',
  TEXT:       'text',
  EOF:        'eof',
});

// Character class bit flags (ASCII 0..127)
const CC_WS      = 1;
const CC_DIGIT   = 2;
const CC_ALPHA   = 4;
const CC_OP      = 8;
const CC_ESC_CMD = 16;

const CHAR_CLASS = new Uint8Array(128);
for (const code of [9, 10, 11, 12, 13, 32]) CHAR_CLASS[code] |= CC_WS;
for (let c = 48; c <= 57; c++) CHAR_CLASS[c] |= CC_DIGIT;
for (let c = 65; c <= 90; c++) CHAR_CLASS[c] |= CC_ALPHA;
for (let c = 97; c <= 122; c++) CHAR_CLASS[c] |= CC_ALPHA;
for (const ch of '+-=<>!,;:\'|/*()') CHAR_CLASS[ch.charCodeAt(0)] |= CC_OP;
for (const ch of '{}$%#&_,;:! ') CHAR_CLASS[ch.charCodeAt(0)] |= CC_ESC_CMD;

// ─── Tokenizer ────────────────────────────────────────────────────────────────

/**
 * @param {string} src
 * @returns {{ tokens: MathToken[], errors: {message:string}[] }}
 */
export function tokenizeMath(src) {
  const tokens = [];
  const errors = [];
  let i = 0;
  const len = src.length;

  while (i < len) {
    const code = src.charCodeAt(i);
    const cls = code < 128 ? CHAR_CLASS[code] : 0;

    // Whitespace — insignificant, skip
    if (cls & CC_WS) { i++; continue; }

    // Comment — % to end of line
    if (code === 37) { // '%'
      const nl = src.indexOf('\n', i + 1);
      i = nl === -1 ? len : nl + 1;
      continue;
    }

    // Backslash command
    if (code === 92) { // '\'
      i++;
      if (i >= len) {
        errors.push({ message: `Stray backslash at position ${i}` });
        continue;
      }
      const nCode = src.charCodeAt(i);
      // \\ → row separator
      if (nCode === 92) {
        tokens.push({ type: MT.NEWLINE, value: '\\\\', pos: i });
        i++;
        continue;
      }
      // Escaped literal command
      if (nCode < 128 && (CHAR_CLASS[nCode] & CC_ESC_CMD)) {
        tokens.push({ type: MT.COMMAND, value: src[i], pos: i });
        i++;
        continue;
      }
      // \command (ASCII letters)
      const nameStart = i;
      while (i < len) {
        const ac = src.charCodeAt(i);
        if (ac < 128 && (CHAR_CLASS[ac] & CC_ALPHA)) i++;
        else break;
      }
      if (i === nameStart) {
        errors.push({ message: `Stray backslash at position ${i}` });
        continue;
      }
      const name = src.slice(nameStart, i);

      // \text{...} \mathrm{...} \operatorname{...}
      if (name === 'text' || name === 'mathrm' || name === 'operatorname') {
        tokens.push({ type: MT.COMMAND, value: name, pos: i });
        let j = i;
        while (j < len) {
          const wc = src.charCodeAt(j);
          if (wc < 128 && (CHAR_CLASS[wc] & CC_WS)) j++;
          else break;
        }
        if (j < len && src.charCodeAt(j) === 123) { // '{'
          let depth = 1;
          let k = j + 1;
          const textStart = k;
          let hasEscape = false;
          while (k < len && depth > 0) {
            const kc = src.charCodeAt(k);
            if (kc === 92 && k + 1 < len) {
              const kn = src.charCodeAt(k + 1);
              if (kn === 123 || kn === 125) {
                hasEscape = true;
                k += 2;
                continue;
              }
            }
            if (kc === 123) depth++;
            else if (kc === 125) {
              depth--;
              if (depth === 0) break;
            }
            k++;
          }
          let text;
          if (!hasEscape) {
            text = src.slice(textStart, k);
          } else {
            text = '';
            let m = textStart;
            while (m < k) {
              if (src.charCodeAt(m) === 92 && m + 1 < k) {
                const mn = src.charCodeAt(m + 1);
                if (mn === 123 || mn === 125) {
                  text += src[m + 1];
                  m += 2;
                  continue;
                }
              }
              text += src[m++];
            }
          }
          if (depth === 0) k++; // skip closing '}'
          tokens.push({ type: MT.LBRACE, value: '{', pos: k });
          tokens.push({ type: MT.TEXT, value: text, pos: k });
          tokens.push({ type: MT.RBRACE, value: '}', pos: k });
          i = k;
        }
        continue;
      }
      tokens.push({ type: MT.COMMAND, value: name, pos: i });
      continue;
    }

    // Numbers (integer or decimal, optionally starting with '.')
    if ((cls & CC_DIGIT) || (code === 46 && i + 1 < len && src.charCodeAt(i + 1) >= 48 && src.charCodeAt(i + 1) <= 57)) {
      const numStart = i;
      while (i < len) {
        const dc = src.charCodeAt(i);
        if (dc >= 48 && dc <= 57) i++;
        else break;
      }
      if (i + 1 < len && src.charCodeAt(i) === 46 && src.charCodeAt(i + 1) >= 48 && src.charCodeAt(i + 1) <= 57) {
        i++; // skip '.'
        while (i < len) {
          const dc = src.charCodeAt(i);
          if (dc >= 48 && dc <= 57) i++;
          else break;
        }
      }
      tokens.push({ type: MT.NUMBER, value: src.slice(numStart, i), pos: i });
      continue;
    }

    // Single-letter identifier
    if (cls & CC_ALPHA) {
      tokens.push({ type: MT.IDENT, value: src[i], pos: i });
      i++;
      continue;
    }

    // Single-char operators & parens
    if (cls & CC_OP) {
      tokens.push({ type: MT.OP, value: src[i], pos: i });
      i++;
      continue;
    }

    // Structural punctuation
    switch (code) {
      case 123: tokens.push({ type: MT.LBRACE, value: '{', pos: i }); i++; continue;
      case 125: tokens.push({ type: MT.RBRACE, value: '}', pos: i }); i++; continue;
      case 91:  tokens.push({ type: MT.LBRACKET, value: '[', pos: i }); i++; continue;
      case 93:  tokens.push({ type: MT.RBRACKET, value: ']', pos: i }); i++; continue;
      case 94:  tokens.push({ type: MT.CARET, value: '^', pos: i }); i++; continue;
      case 95:  tokens.push({ type: MT.UNDERSCORE, value: '_', pos: i }); i++; continue;
      case 38:  tokens.push({ type: MT.AMP, value: '&', pos: i }); i++; continue;
    }

    // Unicode passthrough
    if (code > 127) {
      tokens.push({ type: MT.IDENT, value: src[i], pos: i });
      i++;
      continue;
    }

    // Unknown character — error recovery
    errors.push({ message: `Unexpected character '${src[i]}' at position ${i}` });
    i++;
  }

  tokens.push({ type: MT.EOF, value: null, pos: i });
  return { tokens, errors };
}
