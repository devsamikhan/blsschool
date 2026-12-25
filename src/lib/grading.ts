/**
 * grading.ts
 * Centralized grading rules for BLS Isakhel.
 * Used by PrincipalExamResults to auto-calculate grades from marks.
 */

function sanitizeFiniteNonNegative(val: number): number {
  return Number.isFinite(val) && val >= 0 ? val : 0;
}

function clampPercentage(pct: number): number {
  if (!Number.isFinite(pct) || pct < 0) return 0;
  return Math.min(100, pct);
}

/**
 * Single rounding step used across grades, GPA, standing, display, and class ranking
 * so boundary scores (e.g., 89.95% -> 90.0%) never contradict their assigned grade or rank.
 */
export function roundPercentage(pct: number): number {
  const clamped = clampPercentage(sanitizeFiniteNonNegative(pct));
  return Math.round(clamped * 10) / 10;
}

export function autoGrade(obtained: number, total: number): string {
  if (!Number.isFinite(obtained) || !Number.isFinite(total) || total <= 0 || obtained < 0) {
    return 'N/A';
  }
  const pct = roundPercentage((obtained / total) * 100);
  if (!Number.isFinite(pct)) return 'N/A';
  if (pct >= 90) return 'A+';
  if (pct >= 80) return 'A';
  if (pct >= 70) return 'B+';
  if (pct >= 60) return 'B';
  if (pct >= 50) return 'C';
  if (pct >= 40) return 'D';
  return 'F';
}

export function autoStanding(percentage: number): 'PROMOTED' | 'HELD' | 'PROBATION' {
  const pct = roundPercentage(percentage);
  if (pct >= 50) return 'PROMOTED';
  if (pct >= 33) return 'PROBATION';
  return 'HELD';
}

export function calculateGPA(percentage: number): number {
  const pct = roundPercentage(percentage);
  if (pct >= 90) return 4.0;
  if (pct >= 80) return 3.7;
  if (pct >= 70) return 3.3;
  if (pct >= 60) return 2.7;
  if (pct >= 50) return 2.0;
  if (pct >= 40) return 1.0;
  return 0.0;
}

export function getGradeColor(grade: string): string {
  switch (grade) {
    case 'A+': return 'bg-emerald-500/10 text-emerald-400 border-emerald-500/30';
    case 'A': return 'bg-teal-500/10 text-teal-400 border-teal-500/30';
    case 'B+': return 'bg-indigo-500/10 text-indigo-400 border-indigo-500/30';
    case 'B': return 'bg-blue-500/10 text-blue-400 border-blue-500/30';
    case 'C': return 'bg-amber-500/10 text-amber-400 border-amber-500/30';
    case 'D': return 'bg-orange-500/10 text-orange-400 border-orange-500/30';
    default: return 'bg-red-500/10 text-red-400 border-red-500/30';
  }
}

export function calculateExamSummary(exams: { totalMarks: number; obtainedMarks: number }[]) {
  let total = 0;
  let obtained = 0;
  for (const e of exams) {
    const safeTotal = Number.isFinite(e.totalMarks) && e.totalMarks > 0 ? e.totalMarks : 0;
    const safeObtained = sanitizeFiniteNonNegative(e.obtainedMarks);
    total += safeTotal;
    obtained += safeObtained;
  }
  const percentage = total > 0 ? roundPercentage((obtained / total) * 100) : 0;
  const gpa = calculateGPA(percentage);
  return { total, obtained, percentage, gpa };
}

export function calculateClassRanks(results: Array<{ id: string; percentage: number }>): Map<string, number> {
  const normalized = results.map((item) => ({
    id: item.id,
    percentage: roundPercentage(item.percentage),
  }));
  const sorted = [...normalized].sort((a, b) => b.percentage - a.percentage);
  const rankMap = new Map<string, number>();
  let currentRank = 1;
  sorted.forEach((item, index) => {
    if (index > 0 && item.percentage < sorted[index - 1].percentage) {
      currentRank = index + 1;
    }
    rankMap.set(item.id, currentRank);
  });
  return rankMap;
}
