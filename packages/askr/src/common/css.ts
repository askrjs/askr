/**
 * Style object value policy.
 *
 * A style object value is rejected when it can load a resource or run code:
 * a URI scheme, a resource-loading function (`url()`, `image()`,
 * `image-set()`, `src()`, `element()`), or the legacy `expression()`.
 * Everything else is ordinary CSS and passes through. Braces and angle
 * brackets are removed so a value cannot close a rule or the attribute it is
 * written into.
 *
 * A value must also stay inside its own declaration: a `;` outside quotes,
 * brackets and comments rejects it, as does an unfinished quote, bracket or
 * comment, which would absorb the declarations written after it.
 *
 * CSS escapes (`\75 rl(`) are decoded before the check so they cannot smuggle
 * a blocked function past it, but the written value keeps its escapes, so
 * `content: "\201C"` renders the intended character.
 */

const CSS_UNSAFE_RE = /[{}<>]/g;
const CSS_URI_SCHEME_RE = /(?:^|[\s(,])([a-z][a-z0-9+.-]*):/i;
const CSS_FUNCTION_NAME_RE = /([a-z-][a-z0-9-]*)\s*\(/gi;
// A hex escape consumes one following whitespace; CSS preprocessing folds
// CRLF into one newline, so it consumes the pair.
const CSS_ESCAPE_RE = /\\(?:([0-9a-f]{1,6})(?:\r\n|[ \t\n\f\r])?|([\s\S]))/gi;

// Escapes, comment starts and the characters that open, close or end a value.
const CSS_STRUCTURE_RE =
  /\\(?:[0-9a-f]{1,6}(?:\r\n|[ \t\n\f\r])?|\r\n|[\s\S])|\\|\/\*|["'()[\];\n\r\f]/gi;
const CSS_STRUCTURE_HINT_RE = /[\\"'()[\];/]/;

const CSS_PROPERTY_NAME_RE = /^-?[a-z_][a-z0-9_-]*$/i;
// eslint-disable-next-line no-control-regex -- control characters are refused in names.
const CSS_CONTROL_RE = /[\u0000-\u001f\u007f]/;
// eslint-disable-next-line no-control-regex -- every ASCII character outside a name.
const CSS_NAME_ESCAPE_RE =
  /[\u0000-\u002c\u002e\u002f\u003a-\u0040\u005b-\u005e\u0060\u007b-\u007f]/g;

const CSS_BLOCKED_FUNCTIONS = new Set([
  'expression',
  'url',
  'src',
  'image',
  'image-set',
  '-webkit-image-set',
  'element',
  '-moz-element',
]);

function decodeCssEscapes(value: string): string {
  if (!value.includes('\\')) return value;
  return value.replace(CSS_ESCAPE_RE, (_match, hex: string, char: string) => {
    if (hex === undefined) return char;
    const code = Number.parseInt(hex, 16);
    return code === 0 || code > 0x10ffff
      ? '\uFFFD'
      : String.fromCodePoint(code);
  });
}

function blockedCssFunction(value: string): string | null {
  for (const match of value.matchAll(CSS_FUNCTION_NAME_RE)) {
    const name = match[1].toLowerCase();
    if (CSS_BLOCKED_FUNCTIONS.has(name)) return name;
  }
  return null;
}

/** Whether `value` can be written as one declaration's value. */
function isContainedCssValue(value: string): boolean {
  if (!CSS_STRUCTURE_HINT_RE.test(value)) return true;
  const closers: string[] = [];
  let quote = '';
  CSS_STRUCTURE_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = CSS_STRUCTURE_RE.exec(value)) !== null) {
    const token = match[0];
    if (token === '\\') return false;
    if (token[0] === '\\') continue;
    if (quote) {
      if (token === quote) quote = '';
      else if (token === '\n' || token === '\r' || token === '\f') return false;
    } else if (token === '/*') {
      const end = value.indexOf('*/', CSS_STRUCTURE_RE.lastIndex);
      if (end < 0) return false;
      CSS_STRUCTURE_RE.lastIndex = end + 2;
    } else if (token === '"' || token === "'") {
      quote = token;
    } else if (token === '(') {
      closers.push(')');
    } else if (token === '[') {
      closers.push(']');
    } else if (token === ')' || token === ']') {
      if (closers.pop() !== token) return false;
    } else if (token === ';' && closers.length === 0) {
      return false;
    }
  }
  return !quote && closers.length === 0;
}

/**
 * The property name to write into CSS text, or `''` when the name is rejected.
 * A custom property may use any printable character; punctuation is escaped so
 * the written name is the one the DOM's `setProperty` receives.
 */
export function cssPropertyName(name: string): string {
  if (!name.startsWith('--')) {
    return CSS_PROPERTY_NAME_RE.test(name) ? name : '';
  }
  if (name.length === 2 || CSS_CONTROL_RE.test(name)) return '';
  return `--${name.slice(2).replace(CSS_NAME_ESCAPE_RE, '\\$&')}`;
}

/**
 * The style value to write, or `''` when the value is rejected. The written
 * form (braces and angle brackets removed) is what is checked, so a
 * character removed after the check cannot rebuild a blocked name.
 */
export function sanitizeCssValue(value: string): string {
  const str = String(value).replace(CSS_UNSAFE_RE, '');
  if (!isContainedCssValue(str)) return '';
  const decoded = decodeCssEscapes(str);
  if (CSS_URI_SCHEME_RE.test(decoded)) return '';
  if (decoded.includes('(') && blockedCssFunction(decoded) !== null) return '';
  return str;
}
