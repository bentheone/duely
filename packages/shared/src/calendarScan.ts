import { z } from 'zod';
import type { Exam } from './types';

/** What a calendar event found by "Find events in Google Calendar" should become in Duely. */
export const SCAN_KINDS = ['exam', 'study', 'assignment', 'class', 'ignore'] as const;
export type ScanKind = (typeof SCAN_KINDS)[number];

export interface CalendarScanItem {
  /** recurringEventId for a repeating event, else the event id: one decision covers every repeat. */
  key: string;
  /** Occurrences in the scanned window, soonest first. */
  occurrences: { eventId: string; start: number; end: number }[];
  calendarId: string;
  calendarName: string;
  /** The "Duely" calendar (events the user added there by hand). */
  fromDuelyCalendar: boolean;
  title: string;
  location: string | null;
  courseId: string | null;
  guess: ScanKind;
  examType: Exam['type'] | null;
}

export interface CalendarScanResult {
  items: CalendarScanItem[];
  from: number;
  to: number;
}

export const CalendarDecisionSchema = z.object({
  key: z.string().min(1).max(1024),
  as: z.enum(SCAN_KINDS),
  courseId: z.string().max(64).nullable().optional(),
});
export type CalendarDecision = z.infer<typeof CalendarDecisionSchema>;
export const CalendarDecisionsBodySchema = z.object({
  decisions: z.array(CalendarDecisionSchema).min(1).max(500),
});

const has = (text: string, words: string[]) =>
  words.some((w) => new RegExp(`(?<![a-z0-9])${w}(?![a-z0-9])`, 'i').test(text));

const EXAM_TYPES: [Exam['type'], string[]][] = [
  ['midterm', ['mid-?term', 'mid-?sem', 'mid semester']],
  ['final', ['finals?', 'final exam', 'end of semester exam']],
  ['quiz', ['quiz', 'quizzes']],
  ['cat', ['cat', 'cats', 'continuous assessment']],
];
const EXAM_WORDS = ['exams?', 'examination', 'tests?', 'assessment'];
const STUDY_WORDS = [
  'study',
  'studying',
  'revision',
  'revise',
  'review',
  'prep',
  'practice',
  'reading',
  'read',
];
const ASSIGNMENT_WORDS = [
  'assignments?',
  'homework',
  'hw',
  'due',
  'deadline',
  'submit',
  'submission',
  'project',
  'report',
];
const CLASS_WORDS = ['class', 'lecture', 'lab', 'tutorial', 'seminar', 'session'];

/** Best guess from the event's words. A course match alone suggests a class. */
export function guessEventKind(
  text: { title?: string | null; description?: string | null },
  matchedCourse: boolean,
): { kind: ScanKind; examType: Exam['type'] | null } {
  const t = `${text.title ?? ''} ${text.description ?? ''}`;
  for (const [type, words] of EXAM_TYPES)
    if (has(t, words)) return { kind: 'exam', examType: type };
  if (has(t, EXAM_WORDS)) return { kind: 'exam', examType: 'other' };
  if (has(t, STUDY_WORDS)) return { kind: 'study', examType: null };
  if (has(t, ASSIGNMENT_WORDS)) return { kind: 'assignment', examType: null };
  if (matchedCourse || has(t, CLASS_WORDS)) return { kind: 'class', examType: null };
  return { kind: 'ignore', examType: null };
}
