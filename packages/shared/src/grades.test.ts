import { AUCA_GRADING } from './constants';
import {
  buildTranscript,
  componentKey,
  courseStanding,
  defaultComponentFor,
  formatMark,
  gradingProblems,
  neededFor,
  semesterProgress,
  weightedAverage,
} from './grades';

const g = AUCA_GRADING;
const mark = (courseId: string, component: string, score: number, outOf: number, id = `${courseId}-${component}-${score}-${outOf}`) => ({
  id,
  courseId,
  component,
  score,
  outOf,
  deletedAt: null,
});
const course = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  gradingComponents: null,
  finalMark: null,
  semesterId: 's1',
  shortName: id,
  code: '',
  title: id,
  color: '#2563EB',
  credits: 3,
  category: 'major' as const,
  retakeOfId: null,
  deletedAt: null,
  ...extra,
});

describe('courseStanding', () => {
  test('AUCA: midterm 30 + CAT 30 + final 40, out of 20', () => {
    const s = courseStanding(course('c'), [mark('c', 'midterm', 24, 30), mark('c', 'cat', 13, 15), mark('c', 'cat', 14, 15), mark('c', 'final', 34, 40)], g);
    expect(s.computed).toBeCloseTo(17, 6);
    expect(s.mark).toBeCloseTo(17, 6);
    expect(s.components.find((x) => x.key === 'cat')).toMatchObject({ score: 27, outOf: 30, count: 2 });
    expect(s.official).toBe(false);
  });

  test('marks out of any total are scaled to the part weight', () => {
    // CAT marked out of 50: 40/50 = 80% of 30 points.
    const s = courseStanding(course('c'), [mark('c', 'cat', 40, 50)], g);
    expect(s.components.find((x) => x.key === 'cat')!.points).toBeCloseTo(24, 6);
    expect(s.soFar).toBeCloseTo(16, 6);
    expect(s.banked).toBeCloseTo(4.8, 6);
    expect(s.computed).toBeNull();
  });

  test('official mark wins; pass mark decides passed', () => {
    const s = courseStanding(course('c', { finalMark: 11.5 }), [mark('c', 'midterm', 30, 30)], { ...g, passMark: 12 });
    expect(s.mark).toBe(11.5);
    expect(s.official).toBe(true);
    expect(s.passed).toBe(false);
    expect(courseStanding(course('c', { finalMark: 15 }), [], g).passed).toBeNull();
  });

  test('ignores deleted marks, other courses and counts stray parts', () => {
    const s = courseStanding(course('c'), [{ ...mark('c', 'midterm', 30, 30), deletedAt: 1 }, mark('x', 'midterm', 30, 30), mark('c', 'lab', 5, 5)], g);
    expect(s.coveredWeight).toBe(0);
    expect(s.stray).toBe(1);
  });

  test('course-specific mark plan', () => {
    const own = [
      { key: 'project', label: 'Project', weight: 60 },
      { key: 'final', label: 'Final exam', weight: 40 },
    ];
    const s = courseStanding(course('c', { gradingComponents: own }), [mark('c', 'project', 60, 60), mark('c', 'final', 30, 40)], g);
    expect(s.computed).toBeCloseTo(18, 6);
  });
});

describe('sum or average', () => {
  const avg = { ...g, components: g.components.map((x) => (x.key === 'cat' ? { ...x, combine: 'average' as const } : x)) };
  test('sum adds scores and totals; average averages percentages', () => {
    const ms = [mark('c', 'cat', 10, 10), mark('c', 'cat', 10, 30)];
    // Sum: 20/40 = 50% of 30. Average: (100% + 33.3%) / 2 = 66.7% of 30.
    expect(courseStanding(course('c'), ms, g).components.find((x) => x.key === 'cat')!.points).toBeCloseTo(15, 6);
    expect(courseStanding(course('c'), ms, avg).components.find((x) => x.key === 'cat')!.points).toBeCloseTo(20, 6);
  });
});

describe('semesterProgress', () => {
  test('mixes final and so-far marks by credits, with how much is in', () => {
    const semesters = [{ id: 's1', name: 'Fall', startsOn: '2026-09-01', endsOn: '2026-12-20', status: 'active' as const, deletedAt: null }];
    const courses = [course('a', { credits: 4, finalMark: 18 }), course('b', { credits: 2 }), course('c', { credits: 2 })];
    const marks = [mark('b', 'midterm', 24, 30)];
    const t = buildTranscript({ semesters, courses, marks, grading: g });
    const p = semesterProgress(t.semesters[0]!, marks);
    // a = 18 (4 cr), b = 16 so far (2 cr), c nothing yet.
    expect(p.average).toBeCloseTo((18 * 4 + 16 * 2) / 6, 6);
    // a fully in (4), b 30% in (0.6), c none, of 8 credits.
    expect(p.covered).toBeCloseTo(4.6 / 8, 6);
    expect(p.marks).toBe(1);
    expect(p.courses.find((x) => x.id === 'c')!.value).toBeNull();
  });
  test('equal weights before credits are set', () => {
    const semesters = [{ id: 's1', name: 'Fall', startsOn: '2026-09-01', endsOn: '2026-12-20', status: 'active' as const, deletedAt: null }];
    const courses = [course('a', { credits: null, finalMark: 18 }), course('b', { credits: null, finalMark: 14 })];
    const t = buildTranscript({ semesters, courses, marks: [], grading: g });
    expect(semesterProgress(t.semesters[0]!, []).average).toBe(16);
  });
});

describe('neededFor', () => {
  test('final exam needed for a target', () => {
    const s = courseStanding(course('c'), [mark('c', 'midterm', 24, 30), mark('c', 'cat', 27, 30)], g);
    const n = neededFor(s, 17, g)!;
    // 17/20 of 100 = 85 points; banked 51; need 34 of the final's 40.
    expect(n.remainingWeight).toBe(40);
    expect(n.points).toBeCloseTo(34, 6);
    expect(n.share).toBeCloseTo(0.85, 6);
    expect(n.possible).toBe(true);
    expect(n.alreadyMet).toBe(false);
  });

  test('out of reach and already met', () => {
    const low = courseStanding(course('c'), [mark('c', 'midterm', 10, 30), mark('c', 'cat', 10, 30)], g);
    expect(neededFor(low, 19, g)!.possible).toBe(false);
    const high = courseStanding(course('c'), [mark('c', 'midterm', 30, 30), mark('c', 'cat', 30, 30)], g);
    expect(neededFor(high, 10, g)!.alreadyMet).toBe(true);
  });

  test('null once complete or official', () => {
    const done = courseStanding(course('c'), [mark('c', 'midterm', 1, 1), mark('c', 'cat', 1, 1), mark('c', 'final', 1, 1)], g);
    expect(neededFor(done, 17, g)).toBeNull();
    expect(neededFor(courseStanding(course('c', { finalMark: 16 }), [], g), 17, g)).toBeNull();
  });
});

describe('averages and transcript', () => {
  test("credit-weighted semester average (owner's Fall 2026 example)", () => {
    const rows = [
      { mark: 19, credits: 2 },
      { mark: 18, credits: 4 },
      { mark: 18, credits: 4 },
      { mark: 15.9, credits: 3 },
      { mark: 15.7, credits: 4 },
      { mark: null, credits: 2 },
    ];
    const a = weightedAverage(rows);
    expect(a.credits).toBe(17);
    expect(formatMark(a.average)).toBe('17.21');
  });

  test('major average, retakes and credits earned', () => {
    const semesters = [
      { id: 's0', name: 'Summer', startsOn: '2026-05-01', endsOn: '2026-08-01', status: 'archived' as const, deletedAt: null },
      { id: 's1', name: 'Fall', startsOn: '2026-09-01', endsOn: '2026-12-20', status: 'active' as const, deletedAt: null },
    ];
    const courses = [
      course('stats', { semesterId: 's0', finalMark: 10, credits: 3 }),
      course('eng', { semesterId: 's0', finalMark: 16, credits: 2, category: 'general' }),
      course('stats2', { semesterId: 's1', finalMark: 15, credits: 3, retakeOfId: 'stats' }),
      course('net', { semesterId: 's1', finalMark: 18, credits: 4 }),
      course('open', { semesterId: 's1', credits: 4 }),
    ];
    const t = buildTranscript({ semesters, courses, marks: [], grading: { ...g, passMark: 12 } });
    expect(t.semesters.map((s) => s.semester.id)).toEqual(['s0', 's1']);
    const summer = t.semesters[0]!;
    expect(summer.rows.find((r) => r.course.id === 'stats')!.replaced).toBe(true);
    // The retaken course leaves summer's average: only English (general) counts.
    expect(summer.average).toBe(16);
    expect(summer.majorAverage).toBeNull();
    expect(t.average).toBeCloseTo((16 * 2 + 15 * 3 + 18 * 4) / 9, 6);
    expect(t.majorAverage).toBeCloseTo((15 * 3 + 18 * 4) / 7, 6);
    expect(t.creditsEarned).toBe(9);
    expect(t.semesters[1]!.creditsTaken).toBe(11);
  });

  test('a failed retake does not replace the first try', () => {
    const t = buildTranscript({
      semesters: [{ id: 's1', name: 'Fall', startsOn: '2026-09-01', endsOn: '2026-12-20', status: 'active', deletedAt: null }],
      courses: [course('a', { finalMark: 10 }), course('b', { finalMark: 11, retakeOfId: 'a' })],
      marks: [],
      grading: { ...g, passMark: 12 },
    });
    expect(t.semesters[0]!.rows.every((r) => !r.replaced)).toBe(true);
  });
});

describe('mark plan helpers', () => {
  test('problems', () => {
    expect(gradingProblems(g.components)).toEqual([]);
    expect(gradingProblems([{ key: 'a', label: 'A', weight: 50 }])).toEqual(['The parts add up to 50, not 100.']);
  });
  test('keys', () => {
    expect(componentKey('Lab work', [])).toBe('lab_work');
    expect(componentKey('CAT', ['cat'])).toBe('cat_2');
  });
  test('default part for an exam', () => {
    expect(defaultComponentFor('midterm', g.components)).toBe('midterm');
    expect(defaultComponentFor('quiz', g.components)).toBe('cat');
    expect(defaultComponentFor('final', g.components)).toBe('final');
    expect(defaultComponentFor('assignment', g.components)).toBe('cat');
  });
});
