/**
 * grading.ts
 * Centralized grading rules for BLS Isakhel.
 * Used by PrincipalExamResults to auto-calculate grades from marks.
 */

export function autoGrade(obtained: number, total: number): string {
  if (total <= 0) return 'N/A';
  const pct = (obtained / total) * 100;
  if (pct >= 90) return 'A+';
  if (pct >= 80) return 'A';
  if (pct >= 70) return 'B+';
  if (pct >= 60) return 'B';
  if (pct >= 50) return 'C';
  if (pct >= 40) return 'D';
  return 'F';
}

export function autoStanding(percentage: number): 'PROMOTED' | 'HELD' | 'PROBATION' {
  if (percentage >= 50) return 'PROMOTED';
  if (percentage >= 33) return 'PROBATION';
  return 'HELD';
}

export function calculateGPA(percentage: number): number {
  if (percentage >= 90) return 4.0;
  if (percentage >= 80) return 3.7;
  if (percentage >= 70) return 3.3;
  if (percentage >= 60) return 2.7;
  if (percentage >= 50) return 2.0;
  if (percentage >= 40) return 1.0;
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
  const total = exams.reduce((s, e) => s + e.totalMarks, 0);
  const obtained = exams.reduce((s, e) => s + e.obtainedMarks, 0);
  const percentage = total > 0 ? (obtained / total) * 100 : 0;
  const gpa = calculateGPA(percentage);
  return { total, obtained, percentage: parseFloat(percentage.toFixed(1)), gpa };
}

export function calculateClassRanks(results: Array<{ id: string; percentage: number }>): Map<string, number> {
  const sorted = [...results].sort((a, b) => b.percentage - a.percentage);
  const rankMap = new Map<string, number>();
  sorted.forEach((item, index) => {
    rankMap.set(item.id, index + 1);
  });
  return rankMap;
}
