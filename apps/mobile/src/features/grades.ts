import { formatMark, type CourseStanding, type GradingSettings } from '@duely/shared';

/** "15,9" or "15.9" → 15.9; empty or invalid → null. */
export function parseNumber(text: string): number | null {
  const t = text.trim().replace(',', '.');
  if (!t) return null;
  const n = Number(t);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

export const numText = (n: number | null | undefined) => (n == null ? '' : String(n));

/** What a course row shows on the right, and the word under the big number. */
export function markSummary(s: CourseStanding, grading: GradingSettings): { value: string; label: string } {
  if (s.official) return { value: formatMark(s.mark), label: 'Official mark' };
  if (s.computed != null) return { value: formatMark(s.computed), label: 'Course mark' };
  if (s.soFar != null) return { value: formatMark(s.soFar, 1), label: `So far, on ${s.coveredWeight} of ${s.totalWeight}` };
  return { value: '–', label: `Out of ${grading.outOf}` };
}

export function componentsText(grading: Pick<GradingSettings, 'components'>): string {
  return grading.components.map((c) => `${c.label} ${c.weight}`).join(' · ');
}
