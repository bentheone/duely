import {
  DEFAULT_TIMEZONE,
  EXAM_TYPE_LABELS,
  WEEKDAY_LONG,
  buildTranscript,
  componentsFor,
  courseStanding,
  dayKey,
  formatHHMM,
  gradingOf,
  neededFor,
  startOfZonedDay,
  zonedParts,
  zonedTime,
  type Course,
  type GradingSettings,
  type LectureBlock,
  type Mark,
  type Semester,
} from '@duely/shared';
import {
  AssignmentModel,
  AttendanceModel,
  ClassSessionModel,
  CourseModel,
  ExamModel,
  LectureModel,
  MarkModel,
  SemesterModel,
  SessionModel,
  UserModel,
} from '../db/models';

/**
 * Read-only tools the student's AI can call (Duely MCP server). Everything is scoped to the signed-in
 * student; times are given in their own time zone.
 */
type Args = Record<string, unknown>;
type Lean = Record<string, unknown> & { _id: string };

interface Ctx {
  userId: string;
  tz: string;
  activeSemesterId: string | null;
  grading: GradingSettings;
  semesters: (Semester & { _id: string })[];
  courses: (Course & { _id: string })[];
}

const DAY = 24 * 3600 * 1000;
const live = (userId: string) => ({ userId, deletedAt: null });

async function context(userId: string): Promise<Ctx> {
  const [user, semesters, courses] = await Promise.all([
    UserModel.findById(userId).lean(),
    SemesterModel.find(live(userId)).lean(),
    CourseModel.find(live(userId)).lean(),
  ]);
  const settings = (user?.settings ?? {}) as { activeSemesterId?: string | null; grading?: GradingSettings };
  const sems = (semesters as unknown as (Semester & { _id: string })[]).map((s) => ({ ...s, id: s._id }));
  return {
    userId,
    tz: user?.timezone ?? DEFAULT_TIMEZONE,
    activeSemesterId:
      settings.activeSemesterId ?? sems.find((s) => s.status === 'active')?.id ?? sems.sort((a, b) => b.startsOn.localeCompare(a.startsOn))[0]?.id ?? null,
    grading: gradingOf(settings),
    semesters: sems,
    courses: (courses as unknown as (Course & { _id: string })[]).map((c) => ({ ...c, id: c._id })),
  };
}

function when(t: number | null | undefined, tz: string): string | null {
  if (t == null) return null;
  return `${WEEKDAY_LONG[zonedParts(t, tz).weekday]} ${dayKey(t, tz)} ${formatHHMM(t, tz)}`;
}

const courseName = (ctx: Ctx, id: unknown) => {
  const c = ctx.courses.find((x) => x.id === id);
  return c ? (c.code ? `${c.shortName} (${c.code})` : c.shortName) : 'Unknown course';
};

/** Finds a course by its short name, code or title (any case, part of it is enough). */
function findCourse(ctx: Ctx, q: unknown): (Course & { _id: string }) | null | 'none' {
  if (typeof q !== 'string' || !q.trim()) return null;
  const s = q.trim().toLowerCase();
  const pool = ctx.courses;
  const exact = pool.filter((c) => [c.id, c.shortName, c.code, c.title].some((v) => (v ?? '').toLowerCase() === s));
  const part = exact.length ? exact : pool.filter((c) => [c.shortName, c.code, c.title].some((v) => (v ?? '').toLowerCase().includes(s)));
  const inSem = part.filter((c) => c.semesterId === ctx.activeSemesterId);
  return (inSem[0] ?? part[0]) ?? 'none';
}

function semesterOf(ctx: Ctx, q: unknown) {
  if (typeof q === 'string' && q.trim() && q !== 'current') {
    const s = q.trim().toLowerCase();
    return ctx.semesters.find((x) => x.id === q || x.name.toLowerCase() === s) ?? ctx.semesters.find((x) => x.name.toLowerCase().includes(s)) ?? null;
  }
  return ctx.semesters.find((x) => x.id === ctx.activeSemesterId) ?? null;
}

/** "YYYY-MM-DD" in the student's zone, or today. */
function dayStart(ctx: Ctx, q: unknown): number {
  if (typeof q === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(q)) {
    const [y, m, d] = q.split('-').map(Number);
    return zonedTime(ctx.tz, y!, m!, d!);
  }
  return startOfZonedDay(Date.now(), ctx.tz);
}

const clampInt = (v: unknown, min: number, max: number, dflt: number) => {
  const n = typeof v === 'number' ? Math.floor(v) : typeof v === 'string' ? parseInt(v, 10) : NaN;
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : dflt;
};

function blocksText(blocks: LectureBlock[] | undefined): string {
  return (blocks ?? [])
    .map((b) => {
      const pad = '  '.repeat(b.indent ?? 0);
      switch (b.type) {
        case 'h1':
          return `# ${b.text}`;
        case 'h2':
          return `## ${b.text}`;
        case 'bullet':
          return `${pad}- ${b.text}`;
        case 'number':
          return `${pad}1. ${b.text}`;
        case 'check':
          return `${pad}[${b.done ? 'x' : ' '}] ${b.text}`;
        case 'quote':
          return `> ${b.text}`;
        case 'research':
          return `${pad}To look up: ${b.text}`;
        case 'image':
          return '[photo]';
        case 'audio':
          return '[voice note]';
        case 'file':
          return `[file${b.text ? `: ${b.text}` : ''}]`;
        default:
          return `${pad}${b.text}`;
      }
    })
    .filter((l) => l.trim())
    .join('\n');
}

export interface ToolDef {
  name: string;
  title: string;
  description: string;
  inputSchema: { type: 'object'; properties: Record<string, unknown>; additionalProperties: false };
  run(ctx: Ctx, args: Args): Promise<unknown>;
}

const str = (description: string) => ({ type: 'string', description });

export const TOOLS: ToolDef[] = [
  {
    name: 'get_schedule',
    title: 'Schedule',
    description:
      "The student's classes, planned study and work sessions, exams and assignment deadlines for a day or a few days, in their time zone. Use for questions like 'what do I have tomorrow' or 'this week'.",
    inputSchema: {
      type: 'object',
      properties: { from: str('First day, YYYY-MM-DD in the student\'s time zone. Default: today.'), days: { type: 'integer', minimum: 1, maximum: 14, description: 'How many days (1-14). Default 1.' } },
      additionalProperties: false,
    },
    async run(ctx, a) {
      const start = dayStart(ctx, a.from);
      const days = clampInt(a.days, 1, 14, 1);
      const end = start + days * DAY + 3 * 3600 * 1000; // a time-zone change can make a day longer
      const range = { $gte: start, $lt: end };
      const [classes, sessions, exams, assignments, attendance] = await Promise.all([
        ClassSessionModel.find({ ...live(ctx.userId), start: range }).sort({ start: 1 }).lean(),
        SessionModel.find({ ...live(ctx.userId), start: range, status: { $ne: 'skipped' } }).sort({ start: 1 }).lean(),
        ExamModel.find({ ...live(ctx.userId), startsAt: range }).sort({ startsAt: 1 }).lean(),
        AssignmentModel.find({ ...live(ctx.userId), dueAt: range }).sort({ dueAt: 1 }).lean(),
        AttendanceModel.find({ ...live(ctx.userId), at: range }).lean(),
      ]);
      const att = new Map((attendance as Lean[]).map((x) => [x.classSessionId, x.status]));
      const items = [
        ...(classes as Lean[]).map((c) => ({
          at: c.start as number,
          kind: 'class',
          course: courseName(ctx, c.courseId),
          start: when(c.start as number, ctx.tz),
          end: formatHHMM(c.end as number, ctx.tz),
          room: c.room ?? ctx.courses.find((x) => x.id === c.courseId)?.room ?? null,
          ...(att.get(c._id) ? { attendance: att.get(c._id) } : {}),
        })),
        ...(sessions as Lean[]).map((s) => ({ at: s.start as number, kind: `${s.kind} session`, title: s.title, start: when(s.start as number, ctx.tz), end: formatHHMM(s.end as number, ctx.tz), status: s.status })),
        ...(exams as Lean[]).map((e) => ({ at: e.startsAt as number, kind: 'exam', type: EXAM_TYPE_LABELS[e.type as keyof typeof EXAM_TYPE_LABELS] ?? e.type, course: courseName(ctx, e.courseId), start: when(e.startsAt as number, ctx.tz), room: e.room ?? null })),
        ...(assignments as Lean[]).map((x) => ({ at: x.dueAt as number, kind: 'assignment due', title: x.title, course: courseName(ctx, x.courseId), due: when(x.dueAt as number, ctx.tz), status: x.status })),
      ].sort((p, q) => p.at - q.at);
      return { timeZone: ctx.tz, from: dayKey(start, ctx.tz), days, items: items.map(({ at: _at, ...rest }) => rest) };
    },
  },
  {
    name: 'list_courses',
    title: 'Courses',
    description: "The student's courses for a semester (default: the current one) with code, lecturer, room, weekly class times, credits and type.",
    inputSchema: { type: 'object', properties: { semester: str('Semester name, or "current" (default), or "all".') }, additionalProperties: false },
    async run(ctx, a) {
      const all = a.semester === 'all';
      const sem = all ? null : semesterOf(ctx, a.semester);
      const list = ctx.courses.filter((c) => all || c.semesterId === sem?.id);
      return {
        semester: all ? 'all' : (sem?.name ?? null),
        courses: list.map((c) => ({
          name: c.shortName,
          code: c.code || null,
          title: c.title || null,
          semester: ctx.semesters.find((s) => s.id === c.semesterId)?.name ?? null,
          status: c.status,
          lecturer: c.lecturer ?? null,
          room: c.room ?? null,
          group: c.group ?? null,
          credits: c.credits ?? null,
          type: c.category ?? null,
          weeklyClasses: (c.schedule ?? []).map((s) => ({ day: WEEKDAY_LONG[s.weekday], start: s.start, end: s.end, room: s.room ?? null })),
        })),
      };
    },
  },
  {
    name: 'list_assignments',
    title: 'Assignments',
    description: 'Assignments with course, due time, status and notes. Default: the ones still to do, soonest first.',
    inputSchema: {
      type: 'object',
      properties: {
        status: { type: 'string', enum: ['open', 'done', 'all'], description: 'open (default): not started or in progress; done: done, submitted or graded.' },
        course: str('Only this course (short name, code or title).'),
        limit: { type: 'integer', minimum: 1, maximum: 50, description: 'Default 20.' },
      },
      additionalProperties: false,
    },
    async run(ctx, a) {
      const course = findCourse(ctx, a.course);
      if (course === 'none') return { error: `No course matches "${String(a.course)}".` };
      const status = a.status === 'done' ? { $in: ['done', 'submitted', 'graded'] } : a.status === 'all' ? undefined : { $in: ['not_started', 'in_progress'] };
      const q: Record<string, unknown> = { ...live(ctx.userId), ...(status ? { status } : {}), ...(course ? { courseId: course.id } : {}) };
      const rows = (await AssignmentModel.find(q).sort({ dueAt: a.status === 'done' ? -1 : 1 }).limit(clampInt(a.limit, 1, 50, 20)).lean()) as Lean[];
      return {
        timeZone: ctx.tz,
        assignments: rows.map((x) => ({
          title: x.title,
          course: courseName(ctx, x.courseId),
          due: when(x.dueAt as number | null, ctx.tz),
          status: x.status,
          kind: x.kind,
          submission: x.submission,
          grade: x.grade ?? null,
          notes: typeof x.notes === 'string' && x.notes ? (x.notes as string).slice(0, 1500) : null,
          links: ((x.links as { title: string; url: string }[] | undefined) ?? []).slice(0, 10),
        })),
      };
    },
  },
  {
    name: 'list_exams',
    title: 'Exams',
    description: 'Exams (quizzes, CATs, midterms, finals) with date, room and topics to revise. Default: upcoming only.',
    inputSchema: {
      type: 'object',
      properties: { include_past: { type: 'boolean', description: 'Also list past exams. Default false.' }, course: str('Only this course.') },
      additionalProperties: false,
    },
    async run(ctx, a) {
      const course = findCourse(ctx, a.course);
      if (course === 'none') return { error: `No course matches "${String(a.course)}".` };
      const q: Record<string, unknown> = { ...live(ctx.userId), ...(a.include_past === true ? {} : { startsAt: { $gte: startOfZonedDay(Date.now(), ctx.tz) } }), ...(course ? { courseId: course.id } : {}) };
      const rows = (await ExamModel.find(q).sort({ startsAt: 1 }).limit(50).lean()) as Lean[];
      return {
        timeZone: ctx.tz,
        exams: rows.map((e) => ({
          type: EXAM_TYPE_LABELS[e.type as keyof typeof EXAM_TYPE_LABELS] ?? e.type,
          course: courseName(ctx, e.courseId),
          starts: when(e.startsAt as number, ctx.tz),
          durationMinutes: e.durationMin ?? null,
          room: e.room ?? null,
          topics: ((e.topics as { title: string; done: boolean }[] | undefined) ?? []).map((t) => ({ topic: t.title, revised: t.done })),
          notes: typeof e.notes === 'string' && e.notes ? (e.notes as string).slice(0, 1500) : null,
        })),
      };
    },
  },
  {
    name: 'get_grades',
    title: 'Grades',
    description:
      "The student's marks for a semester (default: current): each course's parts (e.g. midterm, CAT, final) with points, the mark so far, the course mark, what the final still needs for their aim, and the semester and overall averages.",
    inputSchema: { type: 'object', properties: { semester: str('Semester name, or "current" (default).'), course: str('Only this course.') }, additionalProperties: false },
    async run(ctx, a) {
      const marks = (await MarkModel.find(live(ctx.userId)).lean()) as unknown as (Mark & { _id: string })[];
      const ms = marks.map((m) => ({ ...m, id: m._id }));
      const t = buildTranscript({ semesters: ctx.semesters, courses: ctx.courses, marks: ms, grading: ctx.grading });
      const course = findCourse(ctx, a.course);
      if (course === 'none') return { error: `No course matches "${String(a.course)}".` };
      const sem = course ? ctx.semesters.find((s) => s.id === course.semesterId) : semesterOf(ctx, a.semester);
      const ts = t.semesters.find((s) => s.semester.id === sem?.id);
      const g = ctx.grading;
      const rows = (ts?.rows ?? []).filter((r) => !course || r.course.id === course.id);
      return {
        scale: `out of ${g.outOf}`,
        passMark: g.passMark,
        aim: g.target,
        semester: sem?.name ?? null,
        semesterAverage: ts?.average ?? null,
        overallAverage: t.average,
        majorAverage: t.majorAverage,
        creditsEarned: t.creditsEarned,
        courses: rows.map((r) => {
          const parts = componentsFor(r.course, g);
          const st = courseStanding(r.course, ms, g);
          const need = g.target != null ? neededFor(st, g.target, g) : null;
          return {
            course: courseName(ctx, r.course.id),
            credits: r.credits,
            mark: r.mark,
            official: st.official,
            markSoFar: st.soFar,
            passed: r.passed,
            parts: st.components.map((c) => ({
              part: c.label,
              weight: c.weight,
              counted: c.combine === 'average' ? 'averaged' : 'added up',
              marks: c.count,
              points: c.points == null ? null : Math.round(c.points * 100) / 100,
            })),
            marks: ms
              .filter((m) => m.courseId === r.course.id && !m.deletedAt)
              .map((m) => ({ title: m.title, part: parts.find((p) => p.key === m.component)?.label ?? m.component, score: m.score, outOf: m.outOf })),
            ...(need ? { forAim: need } : {}),
          };
        }),
      };
    },
  },
  {
    name: 'get_transcript',
    title: 'Transcript',
    description: 'Every semester with its courses, credits and marks, the averages per semester and overall, and credits earned. Like a school transcript or bulletin.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    async run(ctx) {
      const marks = ((await MarkModel.find(live(ctx.userId)).lean()) as unknown as (Mark & { _id: string })[]).map((m) => ({ ...m, id: m._id }));
      const t = buildTranscript({ semesters: ctx.semesters, courses: ctx.courses, marks, grading: ctx.grading });
      return {
        scale: `out of ${ctx.grading.outOf}`,
        overallAverage: t.average,
        majorAverage: t.majorAverage,
        creditsEarned: t.creditsEarned,
        semesters: t.semesters.map((s) => ({
          semester: s.semester.name,
          average: s.average,
          majorAverage: s.majorAverage,
          creditsTaken: s.creditsTaken,
          courses: s.rows.map((r) => ({ course: courseName(ctx, r.course.id), credits: r.credits, type: r.category, mark: r.mark, passed: r.passed, replacedByRetake: r.replaced })),
        })),
      };
    },
  },
  {
    name: 'search_notes',
    title: 'Lecture notes',
    description:
      "Finds the student's lecture notes by words in the title, topics or notes, or lists a course's latest lectures. Returns each lecture's notes as text (cut at about 4000 characters each).",
    inputSchema: {
      type: 'object',
      properties: { query: str('Words to look for. Leave out to list the latest lectures.'), course: str('Only this course.'), limit: { type: 'integer', minimum: 1, maximum: 10, description: 'Default 5.' } },
      additionalProperties: false,
    },
    async run(ctx, a) {
      const course = findCourse(ctx, a.course);
      if (course === 'none') return { error: `No course matches "${String(a.course)}".` };
      const limit = clampInt(a.limit, 1, 10, 5);
      const rows = (await LectureModel.find({ ...live(ctx.userId), ...(course ? { courseId: course.id } : {}) }).sort({ at: -1 }).limit(400).lean()) as Lean[];
      const words = typeof a.query === 'string' ? a.query.toLowerCase().split(/\s+/).filter((w) => w.length > 1) : [];
      const scored = rows
        .map((l) => {
          const text = blocksText(l.blocks as LectureBlock[]);
          const hay = `${l.title} ${((l.topics as string[]) ?? []).join(' ')} ${text}`.toLowerCase();
          const score = words.length ? words.reduce((n, w) => n + (hay.includes(w) ? 1 : 0), 0) : 1;
          return { l, text, score };
        })
        .filter((x) => x.score > 0)
        .sort((p, q) => q.score - p.score || (q.l.at as number) - (p.l.at as number))
        .slice(0, limit);
      return {
        timeZone: ctx.tz,
        lectures: scored.map(({ l, text }) => ({
          title: l.title || 'Lecture',
          course: courseName(ctx, l.courseId),
          date: when(l.at as number, ctx.tz),
          topics: l.topics ?? [],
          notes: text.length > 4000 ? `${text.slice(0, 4000)}…` : text,
        })),
      };
    },
  },
  {
    name: 'get_attendance',
    title: 'Attendance',
    description: 'How many classes the student attended, missed, or that were cancelled, per course this semester (past classes count as attended unless marked otherwise).',
    inputSchema: { type: 'object', properties: { course: str('Only this course.') }, additionalProperties: false },
    async run(ctx, a) {
      const course = findCourse(ctx, a.course);
      if (course === 'none') return { error: `No course matches "${String(a.course)}".` };
      const list = course ? [course] : ctx.courses.filter((c) => c.semesterId === ctx.activeSemesterId);
      const ids = list.map((c) => c.id);
      const [classes, marks] = await Promise.all([
        ClassSessionModel.find({ ...live(ctx.userId), courseId: { $in: ids }, start: { $lt: Date.now() } }).lean(),
        AttendanceModel.find({ ...live(ctx.userId), courseId: { $in: ids } }).lean(),
      ]);
      const status = new Map((marks as Lean[]).map((m) => [m.classSessionId, m.status as string]));
      return {
        courses: list.map((c) => {
          const past = (classes as Lean[]).filter((x) => x.courseId === c.id);
          const n = (s: string) => past.filter((x) => (status.get(x._id) ?? 'attended') === s).length;
          return { course: courseName(ctx, c.id), classesSoFar: past.length, attended: n('attended'), missed: n('missed'), cancelled: n('cancelled') };
        }),
      };
    },
  },
];

export async function runTool(userId: string, name: string, args: Args): Promise<unknown> {
  const tool = TOOLS.find((t) => t.name === name);
  if (!tool) throw new Error(`Unknown tool: ${name}`);
  return tool.run(await context(userId), args ?? {});
}
