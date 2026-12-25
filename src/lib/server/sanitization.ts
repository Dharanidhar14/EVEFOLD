const BIDI_AND_INVISIBLE_RE =
  /[\u202A-\u202E\u2066-\u2069\u200E\u200F\u061C\u200B-\u200D\uFEFF]/g;

const SINGLE_LINE_SEPARATOR_RE = /[\t\n\v\f\r\u0085\u2028\u2029]/g;
const SINGLE_LINE_CONTROL_RE = /[\u0000-\u001F\u007F-\u009F]/g;

const WISH_NEWLINE_RE = /\r\n|\r|\u2028|\u2029/g;
const WISH_CONTROL_RE = /[\u0000-\u0009\u000B-\u001F\u007F-\u009F]/g;

const COMBINING_RUN_RE = /\p{M}{3,}/gu;

function clampCombiningMarks(value: string): string {
  return value.replace(COMBINING_RUN_RE, (run) =>
    Array.from(run).slice(0, 2).join(""),
  );
}

/**
 * Normalizes and sanitizes single-line user text (titles, sender names).
 * - Applies Unicode NFC normalization
 * - Converts line breaks/tabs to spaces before stripping remaining control chars
 * - Strips Bidi/RTL overrides, zero-width chars, and ASCII/C1 control chars
 * - Clamps runs of 3+ combining marks to 2
 * - Collapses whitespace runs to a single space and trims
 */
export function sanitizeSingleLineText(raw: string): string {
  const nfc = raw.normalize("NFC");
  const normalizedSeparators = nfc.replace(SINGLE_LINE_SEPARATOR_RE, " ");
  const stripped = normalizedSeparators
    .replace(BIDI_AND_INVISIBLE_RE, "")
    .replace(SINGLE_LINE_CONTROL_RE, "");
  return clampCombiningMarks(stripped).replace(/\s+/g, " ").trim();
}

/**
 * Normalizes and sanitizes multi-line wish text.
 * - Applies Unicode NFC normalization
 * - Normalizes CRLF/CR/Unicode line separators to LF (\n)
 * - Strips Bidi/RTL overrides, zero-width chars, and control chars except \n
 * - Clamps runs of 3+ combining marks to 2
 * - Trims leading and trailing whitespace
 */
export function sanitizeWishText(raw: string): string {
  const nfc = raw.normalize("NFC");
  const normalizedNewlines = nfc.replace(WISH_NEWLINE_RE, "\n");
  const stripped = normalizedNewlines
    .replace(BIDI_AND_INVISIBLE_RE, "")
    .replace(WISH_CONTROL_RE, "");
  return clampCombiningMarks(stripped).trim();
}
