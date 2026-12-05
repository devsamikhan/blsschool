import { describe, it, expect } from 'vitest';
import {
  formatPkPhone,
  formatPkPhoneInput,
  normalizeWaDigits,
  isValidPkPhone,
} from '@/lib/phoneUtils';

describe('phoneUtils — Pakistani Call & WhatsApp +923... formatting', () => {
  it('converts 03xxxxxxxxx and dashed/spaced local variants to +923xxxxxxxxx', () => {
    expect(formatPkPhone('03001234567')).toBe('+923001234567');
    expect(formatPkPhone('0300-1234567')).toBe('+923001234567');
    expect(formatPkPhone('(0300) 123-4567')).toBe('+923001234567');
    expect(formatPkPhone(' 0321 777 8899 ')).toBe('+923217778899');
  });

  it('converts 00923..., 923..., +92 3..., and 10-digit 3... numbers to +923xxxxxxxxx', () => {
    expect(formatPkPhone('00923001234567')).toBe('+923001234567');
    expect(formatPkPhone('923001234567')).toBe('+923001234567');
    expect(formatPkPhone('+92 300 1234567')).toBe('+923001234567');
    expect(formatPkPhone('+92-300-1234567')).toBe('+923001234567');
    expect(formatPkPhone('3001234567')).toBe('+923001234567');
    expect(formatPkPhone('+9203001234567')).toBe('+923001234567');
  });

  it('returns empty string for empty or undefined inputs', () => {
    expect(formatPkPhone(undefined)).toBe('');
    expect(formatPkPhone('')).toBe('');
    expect(formatPkPhone('   ')).toBe('');
  });

  it('smoothly converts complete numbers in formatPkPhoneInput without breaking partial typing', () => {
    expect(formatPkPhoneInput('0300')).toBe('0300');
    expect(formatPkPhoneInput('0300-123')).toBe('0300-123');
    expect(formatPkPhoneInput('03001234567')).toBe('+923001234567');
    expect(formatPkPhoneInput('0300-1234567')).toBe('+923001234567');
    expect(formatPkPhoneInput('00923001234567')).toBe('+923001234567');
  });

  it('normalizes wa.me digits without leading plus', () => {
    expect(normalizeWaDigits('0300-1234567')).toBe('923001234567');
    expect(normalizeWaDigits('+92 300 1234567')).toBe('923001234567');
    expect(normalizeWaDigits('00923211112233')).toBe('923211112233');
    expect(normalizeWaDigits('3001234567')).toBe('923001234567');
    expect(normalizeWaDigits('12345')).toBe('');
    expect(normalizeWaDigits('')).toBe('');
  });

  it('validates canonical +923xxxxxxxxx numbers', () => {
    expect(isValidPkPhone('0300-1234567')).toBe(true);
    expect(isValidPkPhone('+923001234567')).toBe(true);
    expect(isValidPkPhone('0300123')).toBe(false);
  });
});
