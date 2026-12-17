import { useEffect, useState } from 'react';
import type { User } from '@/types';

const CYRILLIC_TO_LATIN_MAP: Record<string, string> = {
  '\u0410': 'a', '\u0430': 'a', // А, а
  '\u0412': 'b', '\u0432': 'b', // В, в
  '\u0415': 'e', '\u0435': 'e', // Е, е
  '\u0401': 'e', '\u0451': 'e', // Ё, ё
  '\u041a': 'k', '\u043a': 'k', // К, к
  '\u041c': 'm', '\u043c': 'm', // М, м
  '\u041d': 'h', '\u043d': 'h', // Н, н
  '\u041e': 'o', '\u043e': 'o', // О, о
  '\u0420': 'p', '\u0440': 'p', // Р, р
  '\u0421': 'c', '\u0441': 'c', // С, с
  '\u0422': 't', '\u0442': 't', // Т, т
  '\u0425': 'x', '\u0445': 'x', // Х, х
  '\u0406': 'i', '\u0456': 'i', // І, і
};

function foldHomoglyphs(text: string): string {
  let out = '';
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    out += CYRILLIC_TO_LATIN_MAP[ch] ?? ch;
  }
  return out;
}

/**
 * Normalizes free text for forgiving search:
 * NFKC compatibility -> Cyrillic confusable folding -> NFD diacritic stripping -> lowercase + trimmed single spaces.
 */
export function normalizeSearchText(input: unknown): string {
  if (input === null || input === undefined) return '';
  if (typeof input === 'object') return '';
  const str = String(input);
  if (!str) return '';
  const folded = foldHomoglyphs(str.normalize('NFKC'));
  return folded
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Strips separators (`-`, `_`, `/`, `.`, spaces) so hyphenated RegNos (`BLS-2026-0001`)
 * and CNICs (`38302-1111111-1`) match unseparated queries (`BLS20260001`, `3830211111111`).
 */
export function normalizeCompactId(input: unknown): string {
  const norm = normalizeSearchText(input);
  if (!norm) return '';
  return norm.replace(/[\s\-_/.()]+/g, '');
}

/**
 * Extracts canonical Pakistani mobile stems even for partial typing:
 * e.g. `+92 300-1234567`, `00923001234567`, `923001234567`, `0300-123`, `300123`
 * all emit the shared `3...` stem (e.g. `3001234567` / `300123`) alongside raw digits.
 */
export function extractPhoneSearchStems(raw: unknown): string[] {
  if (raw === null || raw === undefined) return [];
  const str = String(raw).trim();
  if (!str || /[a-zA-Z@]/.test(str)) return [];
  const digits = str.replace(/\D/g, '');
  if (digits.length < 3) return [];

  const stems = new Set<string>([digits]);
  if (digits.startsWith('009203')) {
    const stem = digits.slice(5);
    if (stem.length >= 2) stems.add(stem);
  } else if (digits.startsWith('00923')) {
    const stem = digits.slice(4);
    if (stem.length >= 2) stems.add(stem);
  } else if (digits.startsWith('9203')) {
    const stem = digits.slice(3);
    if (stem.length >= 2) stems.add(stem);
  } else if (digits.startsWith('923')) {
    const stem = digits.slice(2);
    if (stem.length >= 2) stems.add(stem);
  } else if (digits.startsWith('03')) {
    const stem = digits.slice(1);
    if (stem.length >= 2) stems.add(stem);
  } else if (digits.startsWith('3')) {
    stems.add(digits);
  }
  return Array.from(stems);
}

export function tokenizeSearchQuery(query: string): string[] {
  const normalized = normalizeSearchText(query);
  if (!normalized) return [];
  return normalized.split(' ').filter(Boolean);
}

/** Bounded Damerau-Levenshtein check for max distance = 1 (typo tolerance on tokens >= 4 chars). */
function isWithinEditDistanceOne(a: string, b: string): boolean {
  const la = a.length;
  const lb = b.length;
  if (Math.abs(la - lb) > 1) return false;
  if (a === b) return true;

  let i = 0;
  let j = 0;
  let edits = 0;
  while (i < la && j < lb) {
    if (a[i] === b[j]) {
      i += 1;
      j += 1;
      continue;
    }
    edits += 1;
    if (edits > 1) return false;
    // Transposition check
    if (i + 1 < la && j + 1 < lb && a[i] === b[j + 1] && a[i + 1] === b[j]) {
      i += 2;
      j += 2;
      continue;
    }
    if (la > lb) {
      i += 1;
    } else if (lb > la) {
      j += 1;
    } else {
      i += 1;
      j += 1;
    }
  }
  if (i < la || j < lb) edits += 1;
  return edits <= 1;
}

export type SmartSearchField =
  | string
  | null
  | undefined
  | { value: unknown; weight?: number; isPhone?: boolean; isId?: boolean };

interface NormalizedFieldEntry {
  text: string;
  compact: string;
  words: string[];
  phoneStems: string[];
  weight: number;
}

function buildFieldEntries(fields: SmartSearchField[]): NormalizedFieldEntry[] {
  const entries: NormalizedFieldEntry[] = [];
  for (const field of fields) {
    if (field === null || field === undefined) continue;
    const raw = typeof field === 'object' && 'value' in field ? field.value : field;
    if (raw === null || raw === undefined || typeof raw === 'object') continue;
    const text = normalizeSearchText(raw);
    if (!text) continue;
    const weight = typeof field === 'object' && typeof field.weight === 'number' ? field.weight : 1;
    const isPhone = typeof field === 'object' ? Boolean(field.isPhone) : false;
    entries.push({
      text,
      compact: normalizeCompactId(raw),
      words: text.split(/[\s\-_/.()]+/).filter(Boolean),
      phoneStems: isPhone || /^[\s+\d\-()]+$/.test(String(raw)) ? extractPhoneSearchStems(raw) : [],
      weight,
    });
  }
  return entries;
}

function scoreSingleToken(
  token: string,
  tokenCompact: string,
  tokenPhoneStems: string[],
  entries: NormalizedFieldEntry[],
  allowFuzzy: boolean
): number {
  let best = 0;

  for (const entry of entries) {
    // 1. Exact full-field or compact-ID match
    if (entry.text === token || (tokenCompact && entry.compact === tokenCompact)) {
      best = Math.max(best, 100 * entry.weight);
      continue;
    }

    // 2. Pakistani phone stem matching (handles 0300-123 vs +923001234567)
    if (tokenPhoneStems.length > 0 && entry.phoneStems.length > 0) {
      let phoneScore = 0;
      for (const qStem of tokenPhoneStems) {
        for (const fStem of entry.phoneStems) {
          if (fStem === qStem) phoneScore = Math.max(phoneScore, 95);
          else if (fStem.startsWith(qStem)) phoneScore = Math.max(phoneScore, 80);
          else if (fStem.includes(qStem)) phoneScore = Math.max(phoneScore, 60);
        }
      }
      if (phoneScore > 0) {
        best = Math.max(best, phoneScore * entry.weight);
      }
    }

    // 3. Word-prefix & substring matching
    if (entry.text.startsWith(token) || (tokenCompact && entry.compact.startsWith(tokenCompact))) {
      best = Math.max(best, 75 * entry.weight);
      continue;
    }
    if (entry.words.some((w) => w.startsWith(token))) {
      best = Math.max(best, 70 * entry.weight);
      continue;
    }
    if (entry.text.includes(token) || (tokenCompact.length >= 2 && entry.compact.includes(tokenCompact))) {
      best = Math.max(best, 45 * entry.weight);
      continue;
    }

    // 4. Optional fuzzy 1-edit match on individual words (length >= 4)
    if (allowFuzzy && token.length >= 4) {
      if (entry.words.some((w) => w.length >= 4 && isWithinEditDistanceOne(token, w))) {
        best = Math.max(best, 22 * entry.weight);
      }
    }
  }

  return best;
}

export interface SmartSearchOptions {
  /** Allow 1-edit typo tolerance on words of length >= 4 (default true). */
  fuzzy?: boolean;
  /** Sort matched items by descending relevance score (default true). */
  sortByScore?: boolean;
}

/**
 * Computes relevance score (> 0 when ALL query tokens match across the item's fields, 0 otherwise).
 * Returns `1` when query is empty.
 */
export function scoreSmartSearch(
  fields: SmartSearchField[],
  query: string,
  options: SmartSearchOptions = {}
): number {
  const tokens = tokenizeSearchQuery(query);
  if (tokens.length === 0) return 1;

  const entries = buildFieldEntries(fields);
  if (entries.length === 0) return 0;

  const allowFuzzy = options.fuzzy ?? true;
  const fullNormalized = tokens.join(' ');
  const fullCompact = normalizeCompactId(query);
  const fullPhoneStems = extractPhoneSearchStems(query);

  let totalScore = 0;

  // Full-phrase bonus when full query directly matches phone/ID/prefix
  for (const entry of entries) {
    if (entry.text === fullNormalized || (fullCompact && entry.compact === fullCompact)) {
      totalScore += 120 * entry.weight;
      break;
    }
    if (fullPhoneStems.length > 0 && entry.phoneStems.length > 0) {
      if (fullPhoneStems.some((q) => entry.phoneStems.some((f) => f === q || f.startsWith(q)))) {
        totalScore += 85 * entry.weight;
        break;
      }
    }
  }

  // AND-across-tokens, OR-across-fields
  for (const token of tokens) {
    const tokenCompact = normalizeCompactId(token);
    const tokenStems = extractPhoneSearchStems(token);
    const tokenScore = scoreSingleToken(token, tokenCompact, tokenStems, entries, allowFuzzy);
    if (tokenScore <= 0) {
      return 0;
    }
    totalScore += tokenScore;
  }

  return totalScore;
}

/** Boolean convenience helper for in-place `.filter()` predicates. */
export function matchesSmartSearch(
  fields: SmartSearchField[],
  query: string,
  options?: SmartSearchOptions
): boolean {
  return scoreSmartSearch(fields, query, options) > 0;
}

/** Filters and optionally ranks `items` using smart multi-token, phone-stem & compact-ID matching. */
export function smartSearchFilter<T>(
  items: T[],
  query: string,
  getFields: (item: T) => SmartSearchField[],
  options: SmartSearchOptions = {}
): T[] {
  const tokens = tokenizeSearchQuery(query);
  if (tokens.length === 0) return items;

  const sortByScore = options.sortByScore ?? true;
  const scored: Array<{ item: T; score: number; index: number }> = [];

  for (let i = 0; i < items.length; i += 1) {
    const item = items[i];
    const score = scoreSmartSearch(getFields(item), query, options);
    if (score > 0) {
      scored.push({ item, score, index: i });
    }
  }

  if (sortByScore) {
    scored.sort((a, b) => (b.score !== a.score ? b.score - a.score : a.index - b.index));
  }

  return scored.map((entry) => entry.item);
}

/** Canonical weighted field extractor for User records (Students, Parents, Teachers, Staff, Admins). */
export function buildUserSearchFields(
  user: Partial<User>,
  classLabel?: string
): SmartSearchField[] {
  return [
    { value: user.regNo, weight: 1.5, isId: true },
    { value: user.schoolId, weight: 1.4, isId: true },
    { value: user.name, weight: 1.35 },
    { value: user.fatherName, weight: 1.1 },
    { value: classLabel, weight: 1.05 },
    { value: user.phone, weight: 1.25, isPhone: true },
    { value: user.whatsappPhone, weight: 1.25, isPhone: true },
    { value: user.fatherCnic, weight: 1.15, isId: true },
    { value: user.cnic, weight: 1.15, isId: true },
    { value: user.bFormNumber, weight: 1.15, isId: true },
    { value: user.email, weight: 1.0 },
    { value: user.designation, weight: 0.9 },
    { value: Array.isArray(user.subjects) ? user.subjects.join(' ') : '', weight: 0.9 },
    { value: user.role, weight: 0.8 },
  ];
}

/** React hook returning a debounced value while preserving instant input state in the caller. */
export function useDebouncedValue<T>(value: T, delayMs = 150): T {
  const [debounced, setDebounced] = useState<T>(value);

  useEffect(() => {
    if (delayMs <= 0) {
      setDebounced(value);
      return;
    }
    const timer = window.setTimeout(() => setDebounced(value), delayMs);
    return () => window.clearTimeout(timer);
  }, [value, delayMs]);

  return debounced;
}
