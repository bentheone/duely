import type { Attendance, AttendanceStatus, ClassSession, Lecture } from './types';

export interface AttendanceEntry {
  classSessionId: string;
  courseId: string;
  start: number;
  end: number | null;
  status: AttendanceStatus;
  /** true when the user said so; false = counted as attended because nothing else was said. */
  marked: boolean;
  lectureId: string | null;
}

export interface AttendanceSummary {
  attended: number;
  missed: number;
  cancelled: number;
  /** attended / (attended + missed), 0–100; null before any class has happened. */
  rate: number | null;
}

type ClassLite = Pick<ClassSession, 'id' | 'courseId' | 'start' | 'end' | 'deletedAt'>;
type LectureLite = Pick<Lecture, 'id' | 'classSessionId' | 'deletedAt'>;
type MarkLite = Pick<
  Attendance,
  'id' | 'classSessionId' | 'courseId' | 'status' | 'at' | 'updatedAt' | 'deletedAt'
>;

/** The live mark per class (newest edit wins, so two devices marking the same class agree). */
export function attendanceMarks<T extends MarkLite>(marks: T[]): Map<string, T> {
  const out = new Map<string, T>();
  for (const m of marks) {
    if (m.deletedAt) continue;
    const prev = out.get(m.classSessionId);
    if (!prev || m.updatedAt > prev.updatedAt) out.set(m.classSessionId, m);
  }
  return out;
}

/**
 * Attendance history, newest first: every class that has ended counts as attended unless the user
 * marked it missed or cancelled. Marks whose class is no longer cached still count.
 */
export function attendanceHistory(input: {
  classSessions: ClassLite[];
  lectures: LectureLite[];
  marks: MarkLite[];
  now: number;
  courseId?: string;
}): AttendanceEntry[] {
  const { now, courseId } = input;
  const marks = attendanceMarks(input.marks);
  const lectureBy = new Map<string, string>();
  for (const l of input.lectures)
    if (!l.deletedAt && l.classSessionId) lectureBy.set(l.classSessionId, l.id);
  const out: AttendanceEntry[] = [];
  const seen = new Set<string>();
  for (const cs of input.classSessions) {
    if (cs.deletedAt || cs.end > now || (courseId && cs.courseId !== courseId) || seen.has(cs.id))
      continue;
    seen.add(cs.id);
    const m = marks.get(cs.id);
    out.push({
      classSessionId: cs.id,
      courseId: cs.courseId,
      start: cs.start,
      end: cs.end,
      status: m?.status ?? 'attended',
      marked: !!m,
      lectureId: lectureBy.get(cs.id) ?? null,
    });
  }
  for (const m of marks.values()) {
    if (seen.has(m.classSessionId) || (courseId && m.courseId !== courseId) || m.at > now) continue;
    out.push({
      classSessionId: m.classSessionId,
      courseId: m.courseId,
      start: m.at,
      end: null,
      status: m.status,
      marked: true,
      lectureId: lectureBy.get(m.classSessionId) ?? null,
    });
  }
  return out.sort((a, b) => b.start - a.start);
}

export function summarizeAttendance(entries: Pick<AttendanceEntry, 'status'>[]): AttendanceSummary {
  const s = { attended: 0, missed: 0, cancelled: 0 };
  for (const e of entries) s[e.status]++;
  const held = s.attended + s.missed;
  return { ...s, rate: held ? Math.round((s.attended / held) * 100) : null };
}

/** Class ids the user said they did not attend (missed or cancelled). */
export function notAttendedClassIds(marks: MarkLite[]): Set<string> {
  const out = new Set<string>();
  for (const [id, m] of attendanceMarks(marks)) if (m.status !== 'attended') out.add(id);
  return out;
}
