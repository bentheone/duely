import {
  DAY,
  EXAM_TYPE_LABELS,
  ExamType,
  componentsFor,
  dayKey,
  pushSchemaFor,
  startOfZonedDay,
  uuidv7,
  zonedDayAt,
  zonedTime,
  type Course,
  type Exam,
  type LectureBlock,
  type LectureBlockType,
} from '@duely/shared';
import { randomToken, sha256 } from '../common/crypto';
import {
  AiPendingChangeModel,
  AssignmentModel,
  ClassSessionModel,
  CourseModel,
  ExamModel,
  LectureModel,
  MarkModel,
  toRecord,
  type AiPendingChangeDoc,
} from '../db/models';
import type { SyncService } from '../sync/sync.service';
import { courseName, live, str, when, type Args, type Ctx, type Lean, type ToolDef } from './tools';

/**
 * Changes a student's AI can make, in two steps so the student is asked every time:
 *  1. a prepare_* tool checks the change and returns a one-line summary and a one-time code; nothing
 *     in the student's Duely changes;
 *  2. save_change takes the code and that same summary and saves it. It is the only tool not marked
 *     read-only, so the AI app's own approval box appears there, showing the summary.
 * Both steps need "can add things" turned on for that AI in Settings (off for every new connection).
 * Saving goes through SyncService.push, the one write path.
 */
const PENDING_TTL_MS = 30 * 60 * 1000;

export const WRITES_OFF =
  'Adding to Duely is turned off for this AI. The student can turn it on in Duely: Settings → Connect your AI → Connected.';

export interface AiCaller {
  userId: string;
  connectionId: string;
  canWrite: boolean;
}

/** A problem the AI can fix or tell the student about (sent back as a tool error). */
class Problem extends Error {}

interface Prepared {
  table: AiPendingChangeDoc['table'];
  /** null = a new record. */
  recordId: string | null;
  courseId: string;
  fields: Record<string, unknown>;
  summary: string;
  details?: Record<string, unknown>;
  warning?: string | null;
}

export interface PrepareTool extends Omit<ToolDef, 'run'> {
  prepare(ctx: Ctx, args: Args): Promise<Prepared>;
}

const text = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
const oneLine = (v: unknown) => text(v).replace(/\s+/g, ' ');

function required(v: unknown, what: string): string {
  const s = oneLine(v);
  if (!s) throw new Problem(`${what} is missing.`);
  return s;
}

/** Like the read tools' course search, but never guesses between two courses. */
function courseForWrite(ctx: Ctx, q: unknown): Course {
  const s = required(q, 'The course').toLowerCase();
  const names = (c: Course) => [c.shortName, c.code, c.title].map((v) => (v ?? '').toLowerCase());
  const exact = ctx.courses.filter((c) => c.id === s || names(c).includes(s));
  const found = exact.length
    ? exact
    : ctx.courses.filter((c) => names(c).some((v) => v.includes(s)));
  const current = found.filter((c) => c.semesterId === ctx.activeSemesterId);
  const pool = current.length ? current : found;
  if (!pool.length) throw new Problem(`No course matches "${oneLine(q)}". Use list_courses.`);
  if (pool.length > 1)
    throw new Problem(
      `"${oneLine(q)}" matches several courses: ${pool.map((c) => courseName(ctx, c.id)).join(', ')}. Ask which one.`,
    );
  return pool[0]!;
}

/** "YYYY-MM-DD" or "YYYY-MM-DD HH:MM" in the student's time zone. */
function parseWhen(ctx: Ctx, v: unknown, what: string): { day: number; at: number | null } {
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2}))?$/.exec(text(v));
  const [y, mo, d, h, mi] = m ? m.slice(1).map((x) => (x === undefined ? 0 : Number(x))) : [];
  const real =
    m && new Date(Date.UTC(y!, mo! - 1, d!)).getUTCDate() === d && mo! >= 1 && mo! <= 12;
  if (!m || !real || h! > 23 || mi! > 59)
    throw new Problem(`${what} must be a real date, YYYY-MM-DD or YYYY-MM-DD HH:MM.`);
  return {
    day: zonedTime(ctx.tz, y!, mo!, d!),
    at: m[4] === undefined ? null : zonedTime(ctx.tz, y!, mo!, d!, h, mi),
  };
}

function numberArg(v: unknown, what: string): number {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() ? Number(v) : NaN;
  if (!Number.isFinite(n)) throw new Problem(`${what} must be a number.`);
  return n;
}

const strings = (v: unknown): string[] =>
  Array.isArray(v) ? v.map(oneLine).filter(Boolean) : [];

const LINE_TYPES: [RegExp, LectureBlockType][] = [
  [/^#\s+/, 'h1'],
  [/^#{2,6}\s+/, 'h2'],
  [/^(?:[-*•]\s+)?\[[ xX]?\]\s+/, 'check'],
  [/^[-*•]\s+/, 'bullet'],
  [/^\d+[.)]\s+/, 'number'],
  [/^>\s+/, 'quote'],
  [/^(?:\?\?\s+|to look up:\s*)/i, 'research'],
];

/** Markdown-style text → the lecture editor's blocks (exported for tests). */
export function textToBlocks(src: string): LectureBlock[] {
  const out: LectureBlock[] = [];
  for (const raw of src.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || /^(```|-{3,}$|\*{3,}$)/.test(line)) continue;
    const hit = LINE_TYPES.find(([re]) => re.test(line));
    const type = hit?.[1] ?? 'p';
    const mark = hit ? hit[0].exec(line)![0] : '';
    const lead = /^\s*/.exec(raw)![0].replace(/\t/g, '  ').length;
    const listed = ['bullet', 'number', 'check', 'research'].includes(type);
    out.push({
      id: uuidv7(),
      type,
      text: line.slice(mark.length).replace(/\*\*(.+?)\*\*/g, '$1'),
      ...(type === 'check' ? { done: /\[x\]/i.test(mark) } : {}),
      ...(type === 'research' ? { done: false } : {}),
      ...(listed && lead >= 2 ? { indent: Math.min(3, Math.floor(lead / 2)) } : {}),
    });
  }
  return out;
}

const COURSE = str('The course: short name, code or title.');

export const PREPARE_TOOLS: PrepareTool[] = [
  {
    name: 'prepare_assignment',
    title: 'Prepare a new assignment',
    description:
      'Step 1 of adding an assignment. Checks it and returns a summary to show the student and a code for save_change. Nothing is saved yet.',
    inputSchema: {
      type: 'object',
      properties: {
        course: COURSE,
        title: str('What the assignment is called.'),
        due: str("When it is due, in the student's time zone: YYYY-MM-DD or YYYY-MM-DD HH:MM. A date alone means 23:59. Leave out if unknown; don't guess."),
        notes: str('Instructions or notes.'),
        kind: { type: 'string', enum: ['individual', 'group'], description: 'Default individual.' },
        submission: { type: 'string', enum: ['moodle', 'email', 'printed', 'in_class', 'other'], description: 'How it is handed in. Default moodle.' },
      },
      required: ['course', 'title'],
      additionalProperties: false,
    },
    async prepare(ctx, a) {
      const course = courseForWrite(ctx, a.course);
      const title = required(a.title, 'The title');
      const w = text(a.due) ? parseWhen(ctx, a.due, 'The due date') : null;
      // 23:59 is what quick add uses when no time is typed.
      const dueAt = w ? (w.at ?? zonedDayAt(w.day, ctx.tz, 0, '23:59')) : null;
      const notes = text(a.notes);
      const kind = a.kind ?? 'individual';
      const submission = a.submission ?? 'moodle';
      const same = (
        (await AssignmentModel.find({ ...live(ctx.userId), courseId: course.id }).lean()) as Lean[]
      ).some((x) => oneLine(x.title).toLowerCase() === title.toLowerCase());
      return {
        table: 'assignments',
        recordId: null,
        courseId: course.id,
        fields: {
          courseId: course.id,
          semesterId: course.semesterId,
          title,
          notes,
          links: [],
          dueAt,
          kind,
          submission,
          status: 'not_started',
          progressMode: 'auto',
          progressManual: null,
          group: null,
          reminderOffsets: null,
          keepOffline: null,
          googleTaskId: null,
          marks: null,
          grade: null,
        },
        summary: `Add assignment "${title}" to ${courseName(ctx, course.id)}, ${dueAt ? `due ${when(dueAt, ctx.tz)}` : 'no due date'}`,
        details: { kind, submission, notes: notes || null },
        warning: same
          ? 'This course already has an assignment with this title.'
          : dueAt && dueAt < Date.now()
            ? 'The due date is in the past.'
            : null,
      };
    },
  },
  {
    name: 'prepare_exam',
    title: 'Prepare a new exam',
    description:
      'Step 1 of adding an exam, quiz or CAT. Checks it and returns a summary to show the student and a code for save_change. Nothing is saved yet.',
    inputSchema: {
      type: 'object',
      properties: {
        course: COURSE,
        type: { type: 'string', enum: ExamType.options },
        starts: str("Start, YYYY-MM-DD HH:MM in the student's time zone. The time is required; ask if unknown."),
        duration_minutes: { type: 'integer', minimum: 1 },
        room: str('Where it is.'),
        topics: { type: 'array', items: { type: 'string' }, description: 'Topics to revise.' },
        notes: str('Notes.'),
      },
      required: ['course', 'type', 'starts'],
      additionalProperties: false,
    },
    async prepare(ctx, a) {
      const course = courseForWrite(ctx, a.course);
      const type = ExamType.safeParse(a.type);
      if (!type.success) throw new Problem(`type must be one of ${ExamType.options.join(', ')}.`);
      const startsAt = parseWhen(ctx, a.starts, 'The start').at;
      if (startsAt == null) throw new Problem('The start time is missing. Ask the student for it.');
      const durationMin = a.duration_minutes == null ? null : numberArg(a.duration_minutes, 'duration_minutes');
      const room = oneLine(a.room) || null;
      const topics = strings(a.topics);
      const notes = text(a.notes);
      const same = await ExamModel.exists({ ...live(ctx.userId), courseId: course.id, startsAt });
      return {
        table: 'exams',
        recordId: null,
        courseId: course.id,
        fields: {
          courseId: course.id,
          semesterId: course.semesterId,
          type: type.data,
          startsAt,
          durationMin,
          room,
          topics: topics.map((title) => ({ id: uuidv7(), title, done: false })),
          notes,
        },
        summary: `Add exam: ${EXAM_TYPE_LABELS[type.data as Exam['type']]} for ${courseName(ctx, course.id)}, ${when(startsAt, ctx.tz)}${durationMin ? `, ${durationMin} minutes` : ''}${room ? `, room ${room}` : ''}`,
        details: { topics, notes: notes || null },
        warning: same
          ? 'This course already has an exam at this time.'
          : startsAt < Date.now()
            ? 'The start is in the past.'
            : null,
      };
    },
  },
  {
    name: 'prepare_mark',
    title: 'Prepare a new mark',
    description:
      'Step 1 of adding a mark the student got. Checks it and returns a summary to show the student and a code for save_change. Nothing is saved yet.',
    inputSchema: {
      type: 'object',
      properties: {
        course: COURSE,
        part: str('Which part of the course mark it counts toward, as named by get_grades (e.g. Midterm, CAT, Final exam).'),
        title: str('What the mark is for, e.g. "CAT 2".'),
        score: { type: 'number', minimum: 0 },
        out_of: { type: 'number', description: 'The total the score is out of, e.g. 30.' },
        date: str('When, YYYY-MM-DD. Default: today.'),
      },
      required: ['course', 'part', 'score', 'out_of'],
      additionalProperties: false,
    },
    async prepare(ctx, a) {
      const course = courseForWrite(ctx, a.course);
      const parts = componentsFor(course, ctx.grading);
      const q = required(a.part, 'The part').toLowerCase();
      const exact = parts.filter((p) => p.key.toLowerCase() === q || p.label.toLowerCase() === q);
      const near = exact.length ? exact : parts.filter((p) => p.label.toLowerCase().includes(q));
      if (near.length !== 1)
        throw new Problem(`This course's parts are: ${parts.map((p) => p.label).join(', ')}. Ask which one it counts toward.`);
      const part = near[0]!;
      const score = numberArg(a.score, 'score');
      const outOf = numberArg(a.out_of, 'out_of');
      if (outOf <= 0 || score < 0 || score > outOf)
        throw new Problem('The score must be between 0 and out_of.');
      const title = oneLine(a.title);
      const w = text(a.date) ? parseWhen(ctx, a.date, 'The date') : null;
      const same = await MarkModel.exists({ ...live(ctx.userId), courseId: course.id, component: part.key, title, score, outOf });
      return {
        table: 'marks',
        recordId: null,
        courseId: course.id,
        fields: {
          courseId: course.id,
          semesterId: course.semesterId,
          component: part.key,
          title,
          score,
          outOf,
          at: w ? (w.at ?? w.day) : Date.now(),
          examId: null,
          assignmentId: null,
          notes: null,
        },
        summary: `Add mark ${score}/${outOf}${title ? ` for "${title}"` : ''} to ${courseName(ctx, course.id)}, counted in ${part.label}${w ? `, ${dayKey(w.day, ctx.tz)}` : ''}`,
        warning: same ? 'The same mark is already in Duely.' : null,
      };
    },
  },
  {
    name: 'prepare_lecture_notes',
    title: 'Prepare new lecture notes',
    description:
      'Step 1 of adding lecture notes as a new lecture. Checks them and returns a summary to show the student and a code for save_change. Nothing is saved yet.',
    inputSchema: {
      type: 'object',
      properties: {
        course: COURSE,
        title: str('What the lecture was about.'),
        notes: str('The notes, one line each. "# " and "## " make headings, "- " bullets, "1. " numbers, "[ ] " to-dos, "> " quotes, "?? " something to look up later.'),
        topics: { type: 'array', items: { type: 'string' }, description: 'Main topics, a few words each.' },
        date: str("The lecture's day, YYYY-MM-DD (or YYYY-MM-DD HH:MM). Default: today."),
      },
      required: ['course', 'title', 'notes'],
      additionalProperties: false,
    },
    async prepare(ctx, a) {
      const course = courseForWrite(ctx, a.course);
      const title = required(a.title, 'The title');
      const blocks = textToBlocks(text(a.notes));
      if (!blocks.length) throw new Problem('The notes are empty.');
      const now = Date.now();
      const w = text(a.date) ? parseWhen(ctx, a.date, 'The date') : { day: startOfZonedDay(now, ctx.tz), at: null };
      const isToday = dayKey(w.day, ctx.tz) === dayKey(now, ctx.tz);
      const next = zonedDayAt(w.day, ctx.tz, 1, '00:00');
      const [classes, lectures] = await Promise.all([
        ClassSessionModel.find({ ...live(ctx.userId), courseId: course.id, start: { $gte: w.day, $lt: Math.min(next, now) } }).lean(),
        LectureModel.find({ ...live(ctx.userId), courseId: course.id }, { classSessionId: 1, at: 1 }).lean(),
      ]);
      const logged = new Set((lectures as Lean[]).map((l) => l.classSessionId));
      const open = (classes as Lean[]).filter(
        (c) => !logged.has(c._id) && (w.at == null || ((c.start as number) <= w.at && w.at <= (c.end as number))),
      );
      // Tied to the class when there is no doubt which one, so Duely stops asking to log it.
      const cls = open.length === 1 ? open[0]! : null;
      const at = cls ? (cls.start as number) : (w.at ?? (isToday ? now : w.day + DAY / 2));
      const topics = strings(a.topics);
      return {
        table: 'lectures',
        recordId: null,
        courseId: course.id,
        fields: {
          courseId: course.id,
          semesterId: course.semesterId,
          classSessionId: cls?._id ?? null,
          at,
          title,
          topics,
          blocks,
          recappedAt: null,
        },
        summary: `Add lecture notes "${title}" to ${courseName(ctx, course.id)}, ${when(at, ctx.tz)}, ${blocks.length} ${blocks.length === 1 ? 'line' : 'lines'}`,
        details: { topics },
        warning: (lectures as Lean[]).some((l) => (l.at as number) >= w.day && (l.at as number) < next)
          ? 'This course already has lecture notes for that day. This adds a separate lecture.'
          : null,
      };
    },
  },
  {
    name: 'prepare_assignment_done',
    title: 'Prepare marking an assignment done',
    description:
      'Step 1 of marking an assignment as done. Finds it and returns a summary to show the student and a code for save_change. Nothing is saved yet.',
    inputSchema: {
      type: 'object',
      properties: { assignment: str("The assignment's id from list_assignments, or its title."), course: str('Only look in this course.') },
      required: ['assignment'],
      additionalProperties: false,
    },
    async prepare(ctx, a) {
      const q = required(a.assignment, 'The assignment');
      const course = text(a.course) ? courseForWrite(ctx, a.course) : null;
      const rows = (await AssignmentModel.find({ ...live(ctx.userId), ...(course ? { courseId: course.id } : {}) }).lean()) as Lean[];
      const title = (x: Lean) => oneLine(x.title).toLowerCase();
      const s = q.toLowerCase();
      const isOpen = (x: Lean) => x.status === 'not_started' || x.status === 'in_progress';
      const byId = rows.filter((x) => x._id === q);
      const exact = byId.length ? byId : rows.filter((x) => title(x) === s);
      const all = exact.length ? exact : rows.filter((x) => title(x).includes(s));
      const open = all.filter(isOpen);
      if (!all.length) throw new Problem(`No assignment matches "${q}". Use list_assignments.`);
      if (!open.length) throw new Problem(`"${oneLine(all[0]!.title)}" is already ${String(all[0]!.status)}.`);
      if (open.length > 1)
        throw new Problem(
          `Several assignments match. Ask which one, then use its id: ${open
            .slice(0, 10)
            .map((x) => `"${oneLine(x.title)}" in ${courseName(ctx, x.courseId)}, due ${when(x.dueAt as number | null, ctx.tz) ?? 'no date'} (id ${x._id})`)
            .join('; ')}`,
        );
      const x = open[0]!;
      return {
        table: 'assignments',
        recordId: x._id,
        courseId: String(x.courseId),
        fields: { status: 'done' },
        summary: `Mark assignment "${oneLine(x.title)}" in ${courseName(ctx, x.courseId)} as done`,
      };
    },
  },
];

export const SAVE_TOOL: Omit<ToolDef, 'run'> = {
  name: 'save_change',
  title: 'Save to Duely',
  description:
    'Step 2: saves one prepared change to the student\'s Duely. Only call it after showing the student the summary and getting a clear yes to that change in their own message. Each change needs its own yes.',
  inputSchema: {
    type: 'object',
    properties: {
      summary: str('The summary from the prepare tool, word for word. The student sees it when approving.'),
      code: str('The code from the prepare tool.'),
    },
    required: ['summary', 'code'],
    additionalProperties: false,
  },
};

/** Problems with a record, checked before the student is asked. */
function invalid(table: AiPendingChangeDoc['table'], fields: Record<string, unknown>): string | null {
  const r = pushSchemaFor(table).safeParse({ id: 'new', createdAt: 0, updatedAt: 0, deletedAt: null, ...fields });
  return r.success ? null : r.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
}

export async function prepareChange(who: AiCaller, tool: PrepareTool, ctx: Ctx, args: Args): Promise<unknown> {
  if (!who.canWrite) return { error: WRITES_OFF };
  let p: Prepared;
  try {
    p = await tool.prepare(ctx, args);
  } catch (e) {
    if (e instanceof Problem) return { error: e.message };
    throw e;
  }
  const bad = p.recordId ? null : invalid(p.table, p.fields);
  if (bad) return { error: `Duely can't save this: ${bad}` };
  const code = randomToken(16);
  const now = Date.now();
  await AiPendingChangeModel.deleteMany({ connectionId: who.connectionId, expiresAt: { $lt: now } });
  await AiPendingChangeModel.create({
    _id: sha256(code),
    userId: who.userId,
    connectionId: who.connectionId,
    table: p.table,
    recordId: p.recordId,
    courseId: p.courseId,
    fields: p.fields,
    summary: p.summary,
    expiresAt: now + PENDING_TTL_MS,
  });
  return {
    saved: false,
    summary: p.summary,
    ...(p.details ? { details: p.details } : {}),
    ...(p.warning ? { warning: p.warning } : {}),
    code,
    next: 'Not saved yet. Show the student the summary (and any warning), ask if you should save it, and wait for their yes. Then call save_change with this summary and code.',
  };
}

const plain = (s: string) =>
  s.normalize('NFKC').replace(/["'“”‘’]/g, '').replace(/\s+/g, ' ').trim().toLowerCase();

export async function saveChange(who: AiCaller, sync: SyncService, args: Args): Promise<unknown> {
  if (!who.canWrite) return { error: WRITES_OFF };
  const mine = { _id: sha256(text(args.code)), userId: who.userId, connectionId: who.connectionId, expiresAt: { $gte: Date.now() } };
  const gone = { error: 'This code was already used or has expired. Check in Duely whether the change is there before preparing it again.' };
  const seen = await AiPendingChangeModel.findOne(mine).lean();
  if (!seen) return gone;
  if (plain(text(args.summary)) !== plain(seen.summary))
    return { error: `The summary doesn't match what was prepared. Show the student this and ask again: ${seen.summary}` };
  // Taking it out is what makes the code work once, even for two calls at the same moment.
  const change = await AiPendingChangeModel.findOneAndDelete(mine).lean();
  if (!change) return gone;

  const now = Date.now();
  let record: Record<string, unknown>;
  if (change.recordId) {
    // Push replaces the whole record, so start from how it is now, not how it was when prepared.
    const cur = toRecord(
      (await AssignmentModel.findOne({ _id: change.recordId, ...live(who.userId) }).lean()) as Record<string, unknown> | null,
    );
    if (!cur) return { error: 'That assignment is no longer in Duely.' };
    if (cur.status !== 'not_started' && cur.status !== 'in_progress')
      return { error: `That assignment is already ${String(cur.status)}.` };
    // A phone with a fast clock may have stamped it later than now; the newest stamp wins.
    record = { ...cur, ...change.fields, updatedAt: Math.max(now, (cur.updatedAt as number) + 1) };
  } else {
    if (!(await CourseModel.exists({ _id: change.courseId, ...live(who.userId) })))
      return { error: 'That course is no longer in Duely.' };
    record = { ...change.fields, id: uuidv7(), createdAt: now, updatedAt: now, deletedAt: null };
  }
  const res = await sync.push(who.userId, [{ table: change.table, record }]);
  if (res.accepted.length) return { saved: true, summary: change.summary, note: 'It shows in the Duely app after its next sync.' };
  return {
    error: res.conflicts.length
      ? 'The student changed this in Duely at the same moment, so nothing was saved. Prepare it again.'
      : `Duely couldn't save it: ${res.rejected[0]?.reason ?? 'unknown reason'}`,
  };
}
