/**
 * Grades screens render with realistic data: semester average, a course's parts and what's left
 * for the aim, the transcript with averages, and the grading rules editor.
 */
import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react-native';
import type { Course, Mark, Semester } from '@duely/shared';

const base = { userId: 'u', createdAt: 0, updatedAt: 0, deletedAt: null, rev: 0 };
const mockSemesters: Semester[] = [
  { ...base, id: 'old', name: 'Summer 2026', startsOn: '2026-05-01', endsOn: '2026-08-20', status: 'archived' },
  { ...base, id: 'sem', name: 'Fall 2026', startsOn: '2026-09-01', endsOn: '2026-12-20', status: 'active' },
];
const mockCourses: Course[] = [
  { ...base, id: 'net', semesterId: 'sem', code: 'INSY 8211', title: 'Computer Networks', shortName: 'Networks', color: '#2563EB', status: 'active', matchRules: [], credits: 4, category: 'major' },
  { ...base, id: 'plsql', semesterId: 'sem', code: 'INSY 8311', title: 'PL/SQL', shortName: 'PL/SQL', color: '#EA580C', status: 'active', matchRules: [], credits: 4, category: 'major', finalMark: 18 },
  { ...base, id: 'eng', semesterId: 'old', code: 'ENGL 1101', title: 'English', shortName: 'English', color: '#D97706', status: 'finished', matchRules: [], credits: 2, category: 'general', finalMark: 16 },
];
const mark = (id: string, component: string, score: number, outOf: number): Mark => ({ ...base, id, courseId: 'net', semesterId: 'sem', component, title: id, score, outOf, at: null });
const mockMarks: Mark[] = [mark('Midterm', 'midterm', 24, 30), mark('CAT 1', 'cat', 27, 30)];

jest.mock('expo-router', () => ({
  router: { push: jest.fn(), back: jest.fn(), canGoBack: () => true, replace: jest.fn() },
  useLocalSearchParams: () => mockParams,
}));
let mockParams: Record<string, string> = {};
jest.mock('@/lib/db/queries', () => ({
  useSemesters: () => mockSemesters,
  useActiveSemester: () => mockSemesters[1],
  useAllCourses: () => mockCourses,
  useMarks: () => mockMarks,
  useExams: () => [],
}));
const mockSaveMark = jest.fn();
const mockSetCourseGrades = jest.fn();
jest.mock('@/features/actions', () => ({
  saveMark: (...a: unknown[]) => mockSaveMark(...a),
  deleteMark: jest.fn(),
  setCourseGrades: (...a: unknown[]) => mockSetCourseGrades(...a),
}));
jest.mock('@/lib/db/repo', () => ({ getRecord: (_t: string, id: string) => mockCourses.find((c) => c.id === id) ?? null }));
const mockUpdate = jest.fn();
jest.mock('@/lib/store', () => {
  const { DEFAULT_SETTINGS } = jest.requireActual('@duely/shared');
  const settings = { ...DEFAULT_SETTINGS, grading: { ...DEFAULT_SETTINGS.grading, target: 17 } };
  const state = { user: { name: 'Ben', timezone: 'Africa/Kigali', settings }, updateSettings: (...a: unknown[]) => mockUpdate(...a) };
  return {
    useApp: (sel: (s: typeof state) => unknown) => sel(state),
    useTz: () => 'Africa/Kigali',
    useSettings: () => settings,
  };
});

import Grades from '@/app/grades';
import CourseGrades from '@/app/course-grades/[id]';
import Transcript from '@/app/transcript';
import Grading from '@/app/grading';
import { GradeProgressCard } from '@/features/GradeProgressCard';

beforeEach(() => {
  mockParams = {};
  jest.clearAllMocks();
});

describe('grades screens', () => {
  test('Grades: semester average, overall, aim and course rows', async () => {
    await render(<Grades />);
    expect(screen.getByText('Grades')).toBeTruthy();
    // Only PL/SQL (18) has a full mark this semester: it is the average and its own row.
    expect(screen.getAllByText('18')).toHaveLength(2);
    expect(screen.getByText('Overall 17.33')).toBeTruthy();
    expect(screen.getByText('Networks')).toBeTruthy();
    // Networks: 24/30 + 27/30 on 60 of 100 → 17 so far.
    expect(screen.getByText('so far')).toBeTruthy();
    expect(screen.getByText("You're at or above your aim of 17.")).toBeTruthy();
  });

  test('Course: parts, what the final needs, adding a mark', async () => {
    mockParams = { id: 'net' };
    await render(<CourseGrades />);
    expect(screen.getByText('Add midterm mark')).toBeTruthy();
    // The midterm part (24 of its 30 points) and the mark itself (24 out of 30).
    expect(screen.getAllByText('24 / 30')).toHaveLength(2);
    expect(screen.getAllByText('27 / 30')).toHaveLength(2);
    // 85 points for 17; 51 banked → 34 of the final's 40.
    expect(screen.getByText('For 17, you need 85% in the final exam (34 of 40).')).toBeTruthy();
    await fireEvent.press(screen.getByText('Add final exam mark'));
    await fireEvent.changeText(screen.getByLabelText('Score'), '33,5');
    await fireEvent.changeText(screen.getByLabelText('Out of'), '40');
    await fireEvent.press(screen.getByText('Save'));
    expect(mockSaveMark).toHaveBeenCalledWith(expect.objectContaining({ courseId: 'net', component: 'final', score: 33.5, outOf: 40 }));
  });

  test('Transcript: every semester with averages, and a bulletin for one', async () => {
    await render(<Transcript />);
    expect(screen.getByText('Transcript')).toBeTruthy();
    expect(screen.getByText('Summer 2026')).toBeTruthy();
    expect(screen.getByText('Fall 2026')).toBeTruthy();
    expect(screen.getByText('Computer Networks')).toBeTruthy();
    mockParams = { semester: 'sem' };
    await render(<Transcript />);
    expect(screen.getByText('Fall 2026 bulletin')).toBeTruthy();
    expect(screen.getByText(/Midterm 24\/30 · CAT 27\/30 · Final exam –\/40/)).toBeTruthy();
  });

  test('Grading rules: parts must add up to 100 before saving', async () => {
    await render(<Grading />);
    expect(screen.getByText('Grading rules')).toBeTruthy();
    await fireEvent.changeText(screen.getByLabelText('Part 3 share'), '30');
    expect(screen.getByText('The parts add up to 90, not 100.')).toBeTruthy();
    await fireEvent.changeText(screen.getByLabelText('Part 3 share'), '40');
    await fireEvent.press(screen.getByText('Save'));
    expect(mockUpdate).toHaveBeenCalledWith({
      grading: expect.objectContaining({ name: 'AUCA', outOf: 20, target: 17, components: expect.arrayContaining([expect.objectContaining({ key: 'final', weight: 40 })]) }),
    });
  });

  test('Grading rules: a part can average its marks', async () => {
    await render(<Grading />);
    await fireEvent.press(screen.getByLabelText('CAT: marks added up. Change'));
    expect(screen.getByText('Several marks: averaged (each mark counts the same)')).toBeTruthy();
    await fireEvent.press(screen.getByText('Save'));
    expect(mockUpdate).toHaveBeenCalledWith({
      grading: expect.objectContaining({ components: expect.arrayContaining([{ key: 'cat', label: 'CAT', weight: 30, combine: 'average' }]) }),
    });
  });

  test('Today card: average so far against the aim, a bar per course', async () => {
    const onPress = jest.fn();
    await render(
      <GradeProgressCard
        g={{
          semesterName: 'Fall 2026',
          average: 16.8,
          outOf: 20,
          target: 17,
          covered: 0.4,
          marks: 5,
          courses: [
            { id: 'net', name: 'Networks', color: '#2563EB', value: 17 },
            { id: 'c', name: 'C', color: '#0D9488', value: null },
          ],
        }}
        onPress={onPress}
      />,
    );
    expect(screen.getByText('Fall 2026 so far')).toBeTruthy();
    expect(screen.getByText('Nearly there: 0.2 below your aim of 17.')).toBeTruthy();
    expect(screen.getByText("5 marks in · 40% of the semester's marks")).toBeTruthy();
    expect(screen.getByText('Networks')).toBeTruthy();
    await fireEvent.press(screen.getByText('Fall 2026 so far'));
    expect(onPress).toHaveBeenCalled();
  });
});
