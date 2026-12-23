import { attendanceHistory, notAttendedClassIds, summarizeAttendance } from './attendance';
import { guessEventKind } from './calendarScan';
import { planNotifications } from './reminders';
import { DEFAULT_SETTINGS } from './constants';
import { HOUR } from './time';

const NOW = Date.UTC(2026, 10, 10, 12, 0);
const cls = (id: string, hoursAgo: number, courseId = 'c1') => ({
  id,
  courseId,
  start: NOW - hoursAgo * HOUR,
  end: NOW - (hoursAgo - 1) * HOUR,
  deletedAt: null,
});
const mark = (
  classSessionId: string,
  status: 'attended' | 'missed' | 'cancelled',
  updatedAt = 1,
) => ({
  id: `m-${classSessionId}-${updatedAt}`,
  classSessionId,
  courseId: 'c1',
  status,
  at: 0,
  updatedAt,
  deletedAt: null,
});

describe('attendance', () => {
  test('unmarked past classes count as attended; future ones are left out', () => {
    const h = attendanceHistory({
      classSessions: [cls('a', 30), cls('b', 5), cls('future', -3)],
      lectures: [],
      marks: [],
      now: NOW,
    });
    expect(h.map((e) => [e.classSessionId, e.status, e.marked])).toEqual([
      ['b', 'attended', false],
      ['a', 'attended', false],
    ]);
  });

  test('marks win, newest edit first, and link the logged lecture', () => {
    const h = attendanceHistory({
      classSessions: [cls('a', 30), cls('b', 5)],
      lectures: [{ id: 'L', classSessionId: 'b', deletedAt: null }],
      marks: [mark('a', 'missed', 1), mark('a', 'cancelled', 2)],
      now: NOW,
    });
    expect(h.find((e) => e.classSessionId === 'a')!.status).toBe('cancelled');
    expect(h.find((e) => e.classSessionId === 'b')!.lectureId).toBe('L');
  });

  test('a mark whose class is gone still counts', () => {
    const h = attendanceHistory({
      classSessions: [],
      lectures: [],
      marks: [{ ...mark('gone', 'missed'), at: NOW - 50 * HOUR }],
      now: NOW,
    });
    expect(h).toHaveLength(1);
    expect(h[0]!.status).toBe('missed');
  });

  test('summary rate leaves cancelled classes out', () => {
    expect(
      summarizeAttendance([
        { status: 'attended' },
        { status: 'attended' },
        { status: 'attended' },
        { status: 'missed' },
        { status: 'cancelled' },
      ]),
    ).toEqual({
      attended: 3,
      missed: 1,
      cancelled: 1,
      rate: 75,
    });
    expect(summarizeAttendance([]).rate).toBeNull();
  });

  test('not-attended ids ignore deleted and re-attended marks', () => {
    const ids = notAttendedClassIds([
      mark('a', 'missed'),
      { ...mark('b', 'missed'), deletedAt: 5 },
      mark('c', 'missed', 1),
      mark('c', 'attended', 2),
    ]);
    expect([...ids]).toEqual(['a']);
  });

  test('no lecture or class-end prompt for a class marked missed', () => {
    const future = {
      id: 'f',
      courseId: 'c1',
      start: NOW + HOUR,
      end: NOW + 2 * HOUR,
      deletedAt: null,
    };
    const base = {
      now: NOW,
      tz: 'Africa/Kigali',
      settings: DEFAULT_SETTINGS,
      courses: [{ id: 'c1', shortName: 'C', status: 'active' as const, deletedAt: null }],
      assignments: [],
      exams: [],
      sessions: [],
      classSessions: [future],
      lectures: [],
    };
    const kinds = (p: ReturnType<typeof planNotifications>) => p.map((n) => n.kind).sort();
    expect(kinds(planNotifications(base))).toEqual(['classEnd', 'lectureLog']);
    expect(planNotifications({ ...base, attendance: [mark('f', 'missed')] })).toEqual([]);
  });
});

describe('calendar scan guesses', () => {
  test.each([
    ['PL/SQL Midterm', true, 'exam', 'midterm'],
    ['Networks CAT 1', true, 'exam', 'cat'],
    ['Final exam - Health', false, 'exam', 'final'],
    ['Quiz 2', false, 'exam', 'quiz'],
    ['Philosophy test', false, 'exam', 'other'],
    ['Study C pointers', false, 'study', null],
    ['Revision: Soft Eng', true, 'study', null],
    ['Soft Eng project deadline', true, 'assignment', null],
    ['INSY 8311', true, 'class', null],
    ['Networks lab', false, 'class', null],
    ['Dentist', false, 'ignore', null],
  ])('%s', (title, matched, kind, examType) => {
    expect(guessEventKind({ title }, matched)).toEqual({ kind, examType });
  });

  test('"category" is not a CAT', () =>
    expect(guessEventKind({ title: 'category theory' }, false).kind).toBe('ignore'));
});
