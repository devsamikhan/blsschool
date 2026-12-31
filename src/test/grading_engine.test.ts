import { describe, expect, it } from 'vitest';
import {
  autoGrade,
  autoStanding,
  calculateClassRanks,
  calculateExamSummary,
  calculateGPA,
  getGradeColor,
  roundPercentage,
} from '@/lib/grading';

describe('grading engine (src/lib/grading.ts)', () => {
  describe('roundPercentage', () => {
    it('rounds to one decimal place and clamps out-of-range values', () => {
      expect(roundPercentage(89.95)).toBe(90.0);
      expect(roundPercentage(89.94)).toBe(89.9);
      expect(roundPercentage(105)).toBe(100);
      expect(roundPercentage(-12)).toBe(0);
      expect(roundPercentage(NaN)).toBe(0);
      expect(roundPercentage(Infinity)).toBe(0);
    });
  });

  describe('autoGrade', () => {
    it('maps exact boundary values accurately including rounding edge cases', () => {
      expect(autoGrade(90, 100)).toBe('A+');
      expect(autoGrade(89.95, 100)).toBe('A+'); // rounds to 90.0
      expect(autoGrade(89.94, 100)).toBe('A');
      expect(autoGrade(80, 100)).toBe('A');
      expect(autoGrade(79.94, 100)).toBe('B+');
      expect(autoGrade(70, 100)).toBe('B+');
      expect(autoGrade(60, 100)).toBe('B');
      expect(autoGrade(50, 100)).toBe('C');
      expect(autoGrade(40, 100)).toBe('D');
      expect(autoGrade(39.94, 100)).toBe('F');
      expect(autoGrade(0, 100)).toBe('F');
    });

    it('handles absent/invalid inputs (NaN, negative, zero total) as N/A', () => {
      expect(autoGrade(NaN, 100)).toBe('N/A');
      expect(autoGrade(Number('AB'), 100)).toBe('N/A');
      expect(autoGrade(-5, 100)).toBe('N/A');
      expect(autoGrade(50, 0)).toBe('N/A');
      expect(autoGrade(50, -100)).toBe('N/A');
      expect(autoGrade(50, NaN)).toBe('N/A');
    });
  });

  describe('autoStanding', () => {
    it('classifies PROMOTED, PROBATION, and HELD at exact thresholds', () => {
      expect(autoStanding(50)).toBe('PROMOTED');
      expect(autoStanding(49.95)).toBe('PROMOTED'); // rounds to 50.0
      expect(autoStanding(49.94)).toBe('PROBATION');
      expect(autoStanding(33)).toBe('PROBATION');
      expect(autoStanding(32.95)).toBe('PROBATION'); // rounds to 33.0
      expect(autoStanding(32.94)).toBe('HELD');
      expect(autoStanding(0)).toBe('HELD');
      expect(autoStanding(NaN)).toBe('HELD');
    });
  });

  describe('calculateGPA', () => {
    it('maps percentage thresholds consistently with grade brackets', () => {
      expect(calculateGPA(95)).toBe(4.0);
      expect(calculateGPA(89.95)).toBe(4.0);
      expect(calculateGPA(80)).toBe(3.7);
      expect(calculateGPA(70)).toBe(3.3);
      expect(calculateGPA(60)).toBe(2.7);
      expect(calculateGPA(50)).toBe(2.0);
      expect(calculateGPA(40)).toBe(1.0);
      expect(calculateGPA(39.9)).toBe(0.0);
      expect(calculateGPA(0)).toBe(0.0);
      expect(calculateGPA(NaN)).toBe(0.0);
    });
  });

  describe('calculateExamSummary', () => {
    it('aggregates totals and treats absent/invalid obtained marks (NaN, negative) as 0', () => {
      const summary = calculateExamSummary([
        { totalMarks: 100, obtainedMarks: 80 },
        { totalMarks: 100, obtainedMarks: Number('AB') }, // NaN -> 0
        { totalMarks: 100, obtainedMarks: -10 }, // negative -> 0
      ]);
      expect(summary).toEqual({
        total: 300,
        obtained: 80,
        percentage: 26.7,
        gpa: 0.0,
      });

      // Current implementation sanitizes invalid totalMarks to 0 while still summing finite non-negative obtainedMarks
      const zeroTotalSummary = calculateExamSummary([
        { totalMarks: 0, obtainedMarks: 50 },
        { totalMarks: 100, obtainedMarks: 50 },
      ]);
      expect(zeroTotalSummary).toEqual({
        total: 100,
        obtained: 100,
        percentage: 100,
        gpa: 4.0,
      });

      expect(calculateExamSummary([])).toEqual({
        total: 0,
        obtained: 0,
        percentage: 0,
        gpa: 0,
      });
    });
  });

  describe('calculateClassRanks', () => {
    it('uses standard competition ranking (1, 1, 3) and single rounding step', () => {
      const ranks = calculateClassRanks([
        { id: 's-1', percentage: 89.95 }, // rounds to 90.0 -> rank 1
        { id: 's-2', percentage: 90.0 }, // rounds to 90.0 -> rank 1
        { id: 's-3', percentage: 85.0 }, // rank 3
        { id: 's-4', percentage: 70.0 }, // rank 4
        { id: 's-5', percentage: 70.04 }, // rounds to 70.0 -> rank 4
        { id: 's-6', percentage: 60.0 }, // rank 6
      ]);

      expect(ranks.get('s-1')).toBe(1);
      expect(ranks.get('s-2')).toBe(1);
      expect(ranks.get('s-3')).toBe(3);
      expect(ranks.get('s-4')).toBe(4);
      expect(ranks.get('s-5')).toBe(4);
      expect(ranks.get('s-6')).toBe(6);
    });

    it('returns an empty map for empty input', () => {
      expect(calculateClassRanks([]).size).toBe(0);
    });
  });

  describe('getGradeColor', () => {
    it('returns expected tailwind badge classes and fallback for F / N/A', () => {
      expect(getGradeColor('A+')).toContain('emerald');
      expect(getGradeColor('F')).toContain('red');
      expect(getGradeColor('N/A')).toContain('red');
    });
  });
});
