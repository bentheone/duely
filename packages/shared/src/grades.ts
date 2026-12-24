import { AUCA_GRADING, type CourseCategory, type GradeComponent, type GradingSettings } from './constants';
import type { Course, Exam, Mark, Semester } from './types';

/**
 * Grades (pure): a course mark is built from parts (AUCA: midterm 30 + CAT 30 + final 40 = 100),
 * shown on the user's scale (AUCA: out of 20). Averages are credit-weighted.
 */

export function gradingOf(settings?: { grading?: GradingSettings | null } | null): GradingSettings {
  return settings?.grading ?? AUCA_GRADING;
}

export function componentsFor(course: Pick<Course, 'gradingComponents'> | null | undefined, grading: GradingSettings): GradeComponent[] {
  return course?.gradingComponents?.length ? course.gradingComponents : grading.components;
}

/** Which part an exam's mark goes to by default. */
export function defaultComponentFor(examType: Exam['type'] | 'assignment', components: GradeComponent[]): string {
  const has = (k: string) => components.some((c) => c.key === k);
  const want: Record<string, string[]> = {
    midterm: ['midterm'],
    final: ['final', 'exam'],
    cat: ['cat', 'quiz', 'assignment'],
    quiz: ['quiz', 'cat'],
    assignment: ['assignment', 'cat', 'coursework'],
    other: ['cat', 'other'],
  };
  for (const k of want[examType] ?? []) if (has(k)) return k;
  return (components.find((c) => c.key !== 'final') ?? components[0])!.key;
}

export const roundMark = (n: number, places = 2) => Math.round(n * 10 ** places) / 10 ** places;

/** 17.2058 → "17.21", 17 → "17". */
export function formatMark(n: number | null | undefined, places = 2): string {
  if (n == null || !Number.isFinite(n)) return '–';
  return String(roundMark(n, places));
}

type MarkLite = Pick<Mark, 'id' | 'courseId' | 'component' | 'score' | 'outOf' | 'deletedAt'>;
type CourseLite = Pick<Course, 'id' | 'gradingComponents' | 'finalMark'>;

export interface ComponentStanding extends GradeComponent {
  score: number;
  outOf: number;
  count: number;
  /** score / outOf, null when no mark yet. */
  share: number | null;
  /** share × weight (points of 100), null when no mark yet. */
  points: number | null;
}

export interface CourseStanding {
  components: ComponentStanding[];
  /** Marks whose part no longer exists in the course's mark plan (not counted). */
  stray: number;
  totalWeight: number;
  coveredWeight: number;
  earnedPoints: number;
  /** Mark so far on the parts that have marks, on the outOf scale. */
  soFar: number | null;
  /** Points already banked toward the whole course, on the outOf scale. */
  banked: number;
  /** Every part has a mark: the course mark it adds up to. */
  computed: number | null;
  /** The course mark: the official one when entered, otherwise the computed one. */
  mark: number | null;
  official: boolean;
  /** null when no pass mark is set or there is no mark yet. */
  passed: boolean | null;
}

export function courseStanding(course: CourseLite, marks: MarkLite[], grading: GradingSettings): CourseStanding {
  const parts = componentsFor(course, grading);
  const live = marks.filter((m) => m.courseId === course.id && !m.deletedAt);
  const keys = new Set(parts.map((p) => p.key));
  const components: ComponentStanding[] = parts.map((p) => {
    const ms = live.filter((m) => m.component === p.key && m.outOf > 0);
    const score = ms.reduce((a, m) => a + m.score, 0);
    const outOf = ms.reduce((a, m) => a + m.outOf, 0);
    const share = !ms.length
      ? null
      : p.combine === 'average'
        ? ms.reduce((a, m) => a + m.score / m.outOf, 0) / ms.length
        : score / outOf;
    return { ...p, score, outOf, count: ms.length, share, points: share == null ? null : share * p.weight };
  });
  const totalWeight = parts.reduce((a, p) => a + p.weight, 0);
  const coveredWeight = components.reduce((a, p) => a + (p.share == null ? 0 : p.weight), 0);
  const earnedPoints = components.reduce((a, p) => a + (p.points ?? 0), 0);
  const scale = (points: number, of: number) => (of > 0 ? (points / of) * grading.outOf : 0);
  const soFar = coveredWeight > 0 ? scale(earnedPoints, coveredWeight) : null;
  const banked = scale(earnedPoints, totalWeight);
  const complete = totalWeight > 0 && components.every((p) => p.weight === 0 || p.share != null);
  const computed = complete ? banked : null;
  const official = course.finalMark != null;
  const mark = official ? course.finalMark! : computed;
  return {
    components,
    stray: live.filter((m) => !keys.has(m.component)).length,
    totalWeight,
    coveredWeight,
    earnedPoints,
    soFar,
    banked,
    computed,
    mark,
    official,
    passed: mark == null || grading.passMark == null ? null : mark >= grading.passMark,
  };
}

export interface TargetNeed {
  /** Weight (of 100) still without marks. */
  remainingWeight: number;
  /** Share needed on the remaining parts (0.85 = 85%). */
  share: number;
  /** Points needed out of remainingWeight. */
  points: number;
  alreadyMet: boolean;
  possible: boolean;
}

/** What the student still needs on the parts without marks to finish the course on `target`. */
export function neededFor(standing: CourseStanding, target: number, grading: GradingSettings): TargetNeed | null {
  if (standing.official || standing.totalWeight <= 0) return null;
  const remainingWeight = standing.totalWeight - standing.coveredWeight;
  const requiredPoints = (target / grading.outOf) * standing.totalWeight - standing.earnedPoints;
  if (remainingWeight <= 0) return null;
  const share = Math.max(0, requiredPoints / remainingWeight);
  return { remainingWeight, share, points: Math.max(0, requiredPoints), alreadyMet: requiredPoints <= 0, possible: share <= 1 + 1e-9 };
}

/** Credit-weighted mean of the rows that have a mark and credits. */
export function weightedAverage(rows: { mark: number | null; credits: number | null | undefined }[]): { average: number | null; credits: number } {
  let pts = 0;
  let cr = 0;
  for (const r of rows) {
    if (r.mark == null || !r.credits || r.credits <= 0) continue;
    pts += r.mark * r.credits;
    cr += r.credits;
  }
  return { average: cr > 0 ? pts / cr : null, credits: cr };
}

type TranscriptCourse = CourseLite & Pick<Course, 'semesterId' | 'shortName' | 'code' | 'title' | 'color' | 'credits' | 'category' | 'retakeOfId' | 'deletedAt'>;

export interface TranscriptRow {
  course: TranscriptCourse;
  credits: number | null;
  category: CourseCategory | null;
  standing: CourseStanding;
  mark: number | null;
  passed: boolean | null;
  /** A later retake replaced this course in the averages. */
  replaced: boolean;
}

export interface TranscriptSemester {
  semester: Pick<Semester, 'id' | 'name' | 'startsOn' | 'endsOn' | 'status'>;
  rows: TranscriptRow[];
  average: number | null;
  majorAverage: number | null;
  /** Credits of courses with a mark. */
  creditsGraded: number;
  creditsTaken: number;
}

export interface Transcript {
  semesters: TranscriptSemester[];
  average: number | null;
  majorAverage: number | null;
  creditsGraded: number;
  /** Credits of courses passed (or with a mark when no pass mark is set), retaken ones counted once. */
  creditsEarned: number;
}

export function buildTranscript(input: {
  semesters: Pick<Semester, 'id' | 'name' | 'startsOn' | 'endsOn' | 'status' | 'deletedAt'>[];
  courses: TranscriptCourse[];
  marks: MarkLite[];
  grading: GradingSettings;
}): Transcript {
  const { grading } = input;
  const courses = input.courses.filter((c) => !c.deletedAt);
  const standings = new Map(courses.map((c) => [c.id, courseStanding(c, input.marks, grading)]));
  const replaced = new Set<string>();
  for (const c of courses) {
    const s = standings.get(c.id)!;
    if (c.retakeOfId && s.mark != null && s.passed !== false) replaced.add(c.retakeOfId);
  }
  const rowFor = (c: TranscriptCourse): TranscriptRow => {
    const standing = standings.get(c.id)!;
    return {
      course: c,
      credits: c.credits ?? null,
      category: c.category ?? null,
      standing,
      mark: standing.mark,
      passed: standing.passed,
      replaced: replaced.has(c.id),
    };
  };
  const counted = (rows: TranscriptRow[]) => rows.filter((r) => !r.replaced);
  const major = (rows: TranscriptRow[]) => rows.filter((r) => r.category === 'major');
  const semesters = [...input.semesters]
    .filter((s) => !s.deletedAt)
    .sort((a, b) => a.startsOn.localeCompare(b.startsOn))
    .map((semester): TranscriptSemester => {
      const rows = courses
        .filter((c) => c.semesterId === semester.id)
        .sort((a, b) => a.shortName.localeCompare(b.shortName))
        .map(rowFor);
      const avg = weightedAverage(counted(rows));
      return {
        semester,
        rows,
        average: avg.average,
        majorAverage: weightedAverage(major(counted(rows))).average,
        creditsGraded: avg.credits,
        creditsTaken: rows.reduce((a, r) => a + (r.credits ?? 0), 0),
      };
    });
  const all = semesters.flatMap((s) => s.rows);
  const overall = weightedAverage(counted(all));
  const creditsEarned = counted(all).reduce((a, r) => a + (r.mark != null && r.passed !== false ? (r.credits ?? 0) : 0), 0);
  return {
    semesters,
    average: overall.average,
    majorAverage: weightedAverage(major(counted(all))).average,
    creditsGraded: overall.credits,
    creditsEarned,
  };
}

export interface SemesterProgress {
  /** Credit-weighted average of every course's mark, or its mark so far (null when nothing is marked). */
  average: number | null;
  /** How much of the semester's marks are in, 0–1, weighted like the average. */
  covered: number;
  courses: { id: string; value: number | null; covered: number; official: boolean }[];
  /** How many marks were recorded. */
  marks: number;
}

/**
 * A semester as it goes: each course counts with its official or complete mark, otherwise its mark so
 * far, weighted by credits (equally when no course has credits yet).
 */
export function semesterProgress(sem: Pick<TranscriptSemester, 'rows'>, marks: MarkLite[]): SemesterProgress {
  const rows = sem.rows.filter((r) => !r.replaced);
  const anyCredits = rows.some((r) => (r.credits ?? 0) > 0);
  const weightOf = (r: TranscriptRow) => (anyCredits ? (r.credits ?? 0) : 1);
  let pts = 0;
  let w = 0;
  let cov = 0;
  let wAll = 0;
  const courses = rows.map((r) => {
    const s = r.standing;
    const value = s.mark ?? s.soFar;
    const covered = s.mark != null ? 1 : s.totalWeight > 0 ? s.coveredWeight / s.totalWeight : 0;
    const weight = weightOf(r);
    if (value != null && weight > 0) {
      pts += value * weight;
      w += weight;
    }
    cov += covered * weight;
    wAll += weight;
    return { id: r.course.id, value, covered, official: s.official };
  });
  const ids = new Set(rows.map((r) => r.course.id));
  return {
    average: w > 0 ? pts / w : null,
    covered: wAll > 0 ? cov / wAll : 0,
    courses,
    marks: marks.filter((m) => !m.deletedAt && ids.has(m.courseId)).length,
  };
}

/** Problems with a mark plan, in words (empty = fine). Parts should add up to 100. */
export function gradingProblems(components: GradeComponent[]): string[] {
  const out: string[] = [];
  const total = components.reduce((a, c) => a + c.weight, 0);
  if (!components.length) out.push('Add at least one part.');
  if (Math.abs(total - 100) > 1e-6) out.push(`The parts add up to ${roundMark(total)}, not 100.`);
  if (components.some((c) => !c.label.trim())) out.push('Every part needs a name.');
  if (new Set(components.map((c) => c.label.trim().toLowerCase())).size !== components.length) out.push('Two parts have the same name.');
  return out;
}

/** A stable key for a new part from its name ("Lab work" → "lab_work"), unique among `taken`. */
export function componentKey(label: string, taken: string[]): string {
  const base =
    label
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 30) || 'part';
  let k = base;
  for (let i = 2; taken.includes(k); i++) k = `${base}_${i}`;
  return k;
}
