/**
 * Canonical Pakistani Call & WhatsApp phone formatting utilities.
 * Converts local `03xxxxxxxxx`, `0300-1234567`, `00923...`, `923...`, or `3xxxxxxxxx`
 * into `+923xxxxxxxxx` (E.164), and provides `923xxxxxxxxx` for `https://wa.me/...`.
 */

/**
 * Normalizes a Pakistani mobile number into strict canonical `+923xxxxxxxxx` format.
 * - Strips spaces, dashes, and parentheses.
 * - Empty input returns `''`.
 * - `03xxxxxxxxx` (11 digits) -> `+923xxxxxxxxx`
 * - `00923xxxxxxxxx` (starts with `00923`) -> `+923xxxxxxxxx`
 * - `923xxxxxxxxx` (12 digits) -> `+923xxxxxxxxx`
 * - `3xxxxxxxxx` (10 digits) -> `+923xxxxxxxxx`
 * - Handles accidental `+9203xxxxxxxxx` / `009203xxxxxxxxx` typos -> `+923xxxxxxxxx`
 */
export function formatPkPhone(raw?: string | null): string {
  if (!raw) return '';
  const trimmed = raw.trim();
  if (!trimmed) return '';

  const cleaned = trimmed.replace(/[\s\-()]+/g, '');
  if (!cleaned) return '';

  const digits = cleaned.replace(/\D/g, '');
  if (!digits) return trimmed;

  if (digits.startsWith('03') && digits.length === 11) {
    return `+92${digits.slice(1)}`;
  }
  if (digits.startsWith('009203') && digits.length === 15) {
    return `+92${digits.slice(5)}`;
  }
  if (digits.startsWith('00923') && digits.length >= 13) {
    return `+92${digits.slice(4)}`;
  }
  if (digits.startsWith('9203') && digits.length === 13) {
    return `+92${digits.slice(3)}`;
  }
  if (digits.startsWith('923') && digits.length === 12) {
    return `+${digits}`;
  }
  if (digits.startsWith('3') && digits.length === 10) {
    return `+92${digits}`;
  }

  return cleaned;
}

/**
 * Smooth live-input helper for `onChange` handlers.
 * Auto-converts complete or pasted Pakistani mobile formats (`03xxxxxxxxx`, `00923xxxxxxxxx`,
 * `923xxxxxxxxx`, `+92 3xx xxxxxxx`, `0300-1234567`) into `+923xxxxxxxxx` without
 * interrupting partial typing or backspacing.
 */
export function formatPkPhoneInput(raw: string): string {
  if (!raw) return '';
  const digits = raw.replace(/\D/g, '');
  if (
    (digits.startsWith('03') && digits.length === 11) ||
    (digits.startsWith('00923') && digits.length === 14) ||
    (digits.startsWith('009203') && digits.length === 15) ||
    (digits.startsWith('923') && digits.length === 12) ||
    (digits.startsWith('9203') && digits.length === 13)
  ) {
    return formatPkPhone(raw);
  }
  return raw;
}

/**
 * Returns `923...` digits without `+` for `https://wa.me/<digits>` URLs.
 * Requires valid 11-digit `03xxxxxxxxx` -> `923xxxxxxxxx`, 10-digit `3xxxxxxxxx` -> `923xxxxxxxxx`,
 * or full 12-digit `923xxxxxxxxx` (returning `''` for malformed prefixes like 10-digit `0300123456`).
 */
export function normalizeWaDigits(raw?: string | null): string {
  const formatted = formatPkPhone(raw);
  if (!formatted) return '';
  const digits = formatted.replace(/\D/g, '');
  if (digits.length < 10) return '';
  if (digits.startsWith('923')) {
    return digits.length === 12 ? digits : '';
  }
  if (digits.startsWith('92')) {
    return digits.length >= 12 ? digits : '';
  }
  if (digits.startsWith('0')) {
    return digits.length === 11 && digits.startsWith('03') ? `92${digits.slice(1)}` : '';
  }
  if (formatted.startsWith('+')) return digits;
  return digits.length === 10 && digits.startsWith('3') ? `92${digits}` : '';
}

/**
 * Validates whether a phone number normalizes to canonical `+923xxxxxxxxx` format.
 */
export function isValidPkPhone(raw?: string | null): boolean {
  return /^\+923\d{9}$/.test(formatPkPhone(raw));
}
