import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  CLASS_SESSION_HORIZON_DAYS,
  DAY,
  SUBMISSION_LABELS,
  closestGoogleColorId,
  formatHHMM,
  guessEventKind,
  matchCourse,
  uuidv7,
  zonedDayAt,
  zonedParts,
  type Assignment,
  type CalendarDecision,
  type CalendarScanItem,
  type CalendarScanResult,
  type ClassSession,
  type Course,
  type GoogleSyncSummary,
  type Session,
  type Subtask,
} from '@duely/shared';
import {
  AssignmentModel,
  ClassSessionModel,
  CourseModel,
  IntegrationAccountModel,
  SemesterModel,
  SessionModel,
  SubtaskModel,
  UserModel,
  serverInsert,
  serverUpdate,
  toRecord,
  type IntegrationAccountDoc,
} from '../db/models';
import { sha1 } from '../common/crypto';
import { DUELY_SOURCE } from '../sync/schedule';
import {
  GOOGLE_API_FACTORY,
  type GEvent,
  type GoogleApi,
  type GoogleApiFactory,
} from './google.client';

export const DUELY_CALENDAR_NAME = 'Duely';
export const TASK_LIST_NAME = 'School';
const MIN_INTERVAL_MS = 5 * 60 * 1000;
const SCAN_DAYS = 120;
const MAX_DECISIONS = 3000;
const CLOSED = new Set(['done', 'submitted', 'graded']);

const rec = <T>(d: unknown) => toRecord<T>(d as Record<string, unknown>)!;

@Injectable()
export class GoogleSyncService {
  private readonly log = new Logger('GoogleSync');
  constructor(@Inject(GOOGLE_API_FACTORY) private readonly factory: GoogleApiFactory) {}

  async account(userId: string): Promise<IntegrationAccountDoc | null> {
    return IntegrationAccountModel.findOne({ userId }).lean();
  }

  api(acc: IntegrationAccountDoc): GoogleApi {
    return this.factory.forAccount(acc);
  }

  /** POST /integrations/google/sync — calendar + tasks two-way (§7.2, §7.3). */
  async sync(userId: string, force = false): Promise<GoogleSyncSummary> {
    const summary: GoogleSyncSummary = {
      classSessions: 0,
      unmatchedEvents: [],
      sessionsWritten: 0,
      sessionsPulled: 0,
      tasksPushed: 0,
      tasksCompletedFromGoogle: 0,
    };
    const acc = await this.account(userId);
    if (!acc?.refreshTokenEnc) return { ...summary, skipped: 'google-not-connected' };
    const startedAt = Date.now();
    if (!force && acc.lastSyncAt && startedAt - acc.lastSyncAt < MIN_INTERVAL_MS) {
      return { ...summary, skipped: 'debounced' };
    }
    const user = await UserModel.findById(userId).lean();
    const tz = user?.timezone ?? 'Africa/Kigali';
    const api = this.api(acc);
    const courses = (await CourseModel.find({ userId, deletedAt: null }).lean()).map((c) =>
      rec<Course>(c),
    );

    await this.syncTimetable(userId, acc, api, courses, summary);
    await this.syncDuelyCalendar(userId, acc, api, courses, tz, summary);
    await this.syncCourseSchedules(userId, acc, api, courses, tz);
    await this.syncTasks(userId, acc, api, courses, tz, summary);

    await IntegrationAccountModel.updateOne({ _id: acc._id }, { $set: { lastSyncAt: startedAt } });
    return summary;
  }

  // ---------- Timetable → ClassSession cache (21 days) ----------

  async syncTimetable(
    userId: string,
    acc: IntegrationAccountDoc,
    api: GoogleApi,
    courses: Course[],
    summary: GoogleSyncSummary,
  ): Promise<void> {
    const decisions = new Map((acc.calendarDecisions ?? []).map((d) => [d.key, d]));
    // Events the user filed as classes from the Duely calendar count as timetable too.
    const duelyClasses =
      acc.duelyCalendarId && [...decisions.values()].some((d) => d.as === 'class');
    const calendars = [...acc.timetableCalendarIds];
    if (duelyClasses && !calendars.includes(acc.duelyCalendarId!))
      calendars.push(acc.duelyCalendarId!);
    if (!calendars.length) return;
    const activeCourses = new Map(
      courses.filter((c) => c.status === 'active' && !c.deletedAt).map((c) => [c.id, c]),
    );
    const now = Date.now();
    const from = now - DAY; // keep today's earlier classes for the Today screen
    const to = now + CLASS_SESSION_HORIZON_DAYS * DAY;
    const seen = new Set<string>();
    const unmatched = new Map<string, GoogleSyncSummary['unmatchedEvents'][number]>();
    // Class times typed into Duely (sourceCalendarId 'duely') aren't Google's to delete.
    const existing = await ClassSessionModel.find({
      userId,
      deletedAt: null,
      sourceCalendarId: { $ne: DUELY_SOURCE },
    }).lean();
    const byEvent = new Map(existing.map((e) => [String(e.googleEventId), rec<ClassSession>(e)]));

    for (const calId of calendars) {
      const onlyDecided = !acc.timetableCalendarIds.includes(calId);
      const events = await api.listEvents(calId, from, to);
      for (const ev of events) {
        if (ev.status === 'cancelled' || ev.start == null || ev.end == null) continue;
        const key = ev.recurringEventId ?? ev.id;
        const decision = decisions.get(key);
        // Filed as an exam / study time / assignment: not a class (no alarm, no lecture prompt).
        if (decision && decision.as !== 'class' && decision.as !== 'ignore') continue;
        if (onlyDecided && decision?.as !== 'class') continue;
        const chosen =
          decision?.as === 'class' && decision.courseId
            ? activeCourses.get(decision.courseId)
            : undefined;
        const course =
          chosen ??
          matchCourse(
            { title: ev.summary, description: ev.description, location: ev.location },
            courses,
          );
        if (!course) {
          if (decision) continue;
          if (!unmatched.has(key) && ev.summary)
            unmatched.set(key, {
              eventId: key,
              title: ev.summary,
              calendarId: calId,
              recurring: !!ev.recurringEventId,
            });
          continue;
        }
        seen.add(ev.id);
        const prev = byEvent.get(ev.id);
        const fields = {
          courseId: course.id,
          googleEventId: ev.id,
          start: ev.start,
          end: ev.end,
          room: ev.location ?? null,
          sourceCalendarId: calId,
        };
        if (!prev) {
          await serverInsert('classSessions', userId, { id: uuidv7(), ...fields });
        } else if (
          prev.start !== fields.start ||
          prev.end !== fields.end ||
          prev.courseId !== fields.courseId ||
          (prev.room ?? null) !== fields.room
        ) {
          await serverUpdate('classSessions', userId, prev.id, fields);
        }
        summary.classSessions++;
      }
    }
    // Anything cached in the window that Google no longer has (or no longer matches) is soft-deleted.
    for (const [eventId, cs] of byEvent) {
      if (!seen.has(eventId) && cs.start >= from) {
        await serverUpdate('classSessions', userId, cs.id, { deletedAt: Date.now() });
      }
    }
    summary.unmatchedEvents = [...unmatched.values()];
  }

  // ---------- Duely calendar ↔ Sessions ----------

  async ensureDuelyCalendar(
    acc: IntegrationAccountDoc,
    api: GoogleApi,
    tz: string,
  ): Promise<string> {
    if (acc.duelyCalendarId) return acc.duelyCalendarId;
    const existing = (await api.listCalendars()).find((c) => c.summary === DUELY_CALENDAR_NAME);
    const id = existing?.id ?? (await api.createCalendar(DUELY_CALENDAR_NAME, tz));
    await IntegrationAccountModel.updateOne({ _id: acc._id }, { $set: { duelyCalendarId: id } });
    acc.duelyCalendarId = id;
    return id;
  }

  async syncDuelyCalendar(
    userId: string,
    acc: IntegrationAccountDoc,
    api: GoogleApi,
    courses: Course[],
    tz: string,
    summary: GoogleSyncSummary,
  ): Promise<void> {
    const calId = await this.ensureDuelyCalendar(acc, api, tz);

    // 1. Pull Google-side edits/deletes (incremental with syncToken).
    let r = await api.syncEvents(calId, acc.duelyCalendarSyncToken ?? null, Date.now() - 30 * DAY);
    if (r.tokenExpired) r = await api.syncEvents(calId, null, Date.now() - 30 * DAY);
    for (const ev of r.events) {
      const sid = ev.duelySessionId;
      const s = sid
        ? rec<Session>(await SessionModel.findOne({ _id: sid, userId }).lean())
        : rec<Session>(await SessionModel.findOne({ userId, googleEventId: ev.id }).lean());
      if (!s || !s.id) continue;
      if (ev.status === 'cancelled') {
        if (!s.deletedAt) {
          await serverUpdate('sessions', userId, s.id, {
            deletedAt: Date.now(),
            googleEventId: null,
          });
          summary.sessionsPulled++;
        }
        continue;
      }
      if (ev.start != null && ev.end != null && (ev.start !== s.start || ev.end !== s.end)) {
        await serverUpdate('sessions', userId, s.id, { start: ev.start, end: ev.end });
        summary.sessionsPulled++;
      }
    }
    await IntegrationAccountModel.updateOne(
      { _id: acc._id },
      { $set: { duelyCalendarSyncToken: r.nextSyncToken ?? acc.duelyCalendarSyncToken ?? null } },
    );

    // 2. Push local changes.
    const since = acc.lastSyncAt ?? 0;
    const sessions = (
      await SessionModel.find({
        userId,
        $or: [
          { googleEventId: { $in: [null, undefined] }, status: 'confirmed', deletedAt: null },
          { updatedAt: { $gt: since } },
        ],
      }).lean()
    ).map((s) => rec<Session>(s));
    const courseById = new Map(courses.map((c) => [c.id, c]));
    for (const s of sessions) {
      // Imported from another calendar: that event is the user's, Duely only reads it.
      if (s.sourceCalendarId && s.sourceCalendarId !== calId) continue;
      const live = !s.deletedAt && (s.status === 'confirmed' || s.status === 'done');
      if (!live) {
        if (s.googleEventId) {
          await api.deleteEvent(calId, s.googleEventId);
          await serverUpdate('sessions', userId, s.id, { googleEventId: null });
          summary.sessionsWritten++;
        }
        continue;
      }
      const course = await this.courseForSession(userId, s, courseById);
      const ev: Omit<GEvent, 'id'> = {
        summary: course ? `${course.shortName} · ${s.title}` : s.title,
        description: s.assignmentId
          ? `duely://assignment/${s.assignmentId}`
          : s.examId
            ? `duely://exam/${s.examId}`
            : null,
        start: s.start,
        end: s.end,
        colorId: course ? closestGoogleColorId(course.color) : null,
        duelySessionId: s.id,
      };
      if (!s.googleEventId) {
        const created = await api.insertEvent(calId, ev, tz);
        await serverUpdate('sessions', userId, s.id, { googleEventId: created.id });
      } else {
        await api.patchEvent(calId, s.googleEventId, ev, tz);
      }
      summary.sessionsWritten++;
    }
  }

  // ---------- "Find events in Google Calendar" ----------

  /**
   * Events in the Duely calendar (added by hand) and timetable calendars that look like exams, study
   * time or deadlines, which Duely doesn't know yet. The user confirms each and picks what it is.
   */
  async scan(userId: string): Promise<CalendarScanResult> {
    const acc = await this.account(userId);
    if (!acc?.refreshTokenEnc) throw new Error('google-not-connected');
    const user = await UserModel.findById(userId).lean();
    const api = this.api(acc);
    const tz = user?.timezone ?? 'Africa/Kigali';
    const duelyCalId = await this.ensureDuelyCalendar(acc, api, tz);
    const from = Date.now();
    const to = from + SCAN_DAYS * DAY;
    const courses = (
      await CourseModel.find({ userId, deletedAt: null, status: 'active' }).lean()
    ).map((c) => rec<Course>(c));
    const decided = new Set((acc.calendarDecisions ?? []).map((d) => d.key));
    const known = new Set<string>();
    for (const c of courses) for (const id of c.scheduleGoogleEventIds ?? []) known.add(id);
    for (const s of await SessionModel.find(
      { userId, googleEventId: { $nin: [null, undefined] } },
      { googleEventId: 1 },
    ).lean())
      known.add(String(s.googleEventId));
    const names = new Map((await api.listCalendars()).map((c) => [c.id, c.summary]));

    const items = new Map<string, CalendarScanItem>();
    const calendars = [duelyCalId, ...acc.timetableCalendarIds.filter((id) => id !== duelyCalId)];
    for (const calId of calendars) {
      const fromDuely = calId === duelyCalId;
      for (const ev of await api.listEvents(calId, from, to)) {
        if (ev.status === 'cancelled' || ev.start == null || ev.end == null || !ev.summary?.trim())
          continue;
        if (
          ev.duelySessionId ||
          known.has(ev.id) ||
          (ev.recurringEventId && known.has(ev.recurringEventId))
        )
          continue;
        const key = ev.recurringEventId ?? ev.id;
        if (decided.has(key)) continue;
        const course = matchCourse(
          { title: ev.summary, description: ev.description, location: ev.location },
          courses,
        );
        const guess = guessEventKind({ title: ev.summary, description: ev.description }, !!course);
        // Timetable calendars are already read as classes: only ask about what looks like something else.
        if (!fromDuely && (guess.kind === 'class' || guess.kind === 'ignore')) continue;
        const item = items.get(key);
        if (item) {
          if (item.occurrences.length < 60)
            item.occurrences.push({ eventId: ev.id, start: ev.start, end: ev.end });
          continue;
        }
        items.set(key, {
          key,
          occurrences: [{ eventId: ev.id, start: ev.start, end: ev.end }],
          calendarId: calId,
          calendarName: fromDuely ? DUELY_CALENDAR_NAME : (names.get(calId) ?? 'Calendar'),
          fromDuelyCalendar: fromDuely,
          title: ev.summary.trim(),
          location: ev.location ?? null,
          courseId: course?.id ?? null,
          guess: guess.kind,
          examType: guess.examType,
        });
      }
    }
    for (const it of items.values()) it.occurrences.sort((a, b) => a.start - b.start);
    return {
      items: [...items.values()].sort((a, b) => a.occurrences[0]!.start - b.occurrences[0]!.start),
      from,
      to,
    };
  }

  /** Remembers the answers so the same events aren't asked again, and so classes/exams sort correctly on sync. */
  async saveDecisions(userId: string, decisions: CalendarDecision[]): Promise<{ saved: number }> {
    const acc = await this.account(userId);
    if (!acc) throw new Error('google-not-connected');
    const merged = new Map((acc.calendarDecisions ?? []).map((d) => [d.key, d]));
    for (const d of decisions)
      merged.set(d.key, { key: d.key, as: d.as, courseId: d.courseId ?? null });
    const list = [...merged.values()].slice(-MAX_DECISIONS);
    // Forces the next sync so filed classes / exams take effect right away.
    await IntegrationAccountModel.updateOne(
      { _id: acc._id },
      { $set: { calendarDecisions: list, lastSyncAt: null } },
    );
    return { saved: decisions.length };
  }

  // ---------- Course class times → recurring events on the Duely calendar ----------

  async syncCourseSchedules(
    userId: string,
    acc: IntegrationAccountDoc,
    api: GoogleApi,
    courses: Course[],
    tz: string,
  ): Promise<void> {
    const relevant = courses.filter((c) => c.scheduleToGoogle || c.scheduleGoogleEventIds?.length);
    if (!relevant.length) return;
    const calId = await this.ensureDuelyCalendar(acc, api, tz);
    const semesters = new Map(
      (await SemesterModel.find({ userId, deletedAt: null }).lean()).map((s) => [
        String(s._id),
        s as unknown as { startsOn: string; endsOn: string },
      ]),
    );
    for (const c of relevant) {
      const sem = semesters.get(c.semesterId);
      const slots = c.schedule ?? [];
      const want =
        !!c.scheduleToGoogle && !c.deletedAt && c.status === 'active' && slots.length > 0 && !!sem;
      const hash = want
        ? sha1(
            JSON.stringify([
              slots,
              sem!.startsOn,
              sem!.endsOn,
              c.shortName,
              c.room,
              c.color,
              c.scheduleRev ?? 0,
              tz,
            ]),
          )
        : null;
      if (hash === (c.scheduleGoogleHash ?? null)) continue;
      for (const id of c.scheduleGoogleEventIds ?? [])
        await api.deleteEvent(calId, id).catch(() => undefined);
      const ids: string[] = [];
      if (want) {
        const now = Date.now();
        const semStart = zonedDayAt(isoNoon(sem!.startsOn), tz, 0, '00:00');
        const from = Math.max(semStart, zonedDayAt(now, tz, 0, '00:00'));
        const until = sem!.endsOn.replace(/-/g, '') + 'T235959Z';
        for (const slot of slots) {
          // First matching weekday on/after `from`.
          const offset = (slot.weekday - zonedParts(from, tz).weekday + 7) % 7;
          const start = zonedDayAt(from, tz, offset, slot.start);
          let end = zonedDayAt(from, tz, offset, slot.end);
          if (end <= start) end = start + 3600_000;
          const ev = await api.insertEvent(
            calId,
            {
              summary: c.shortName,
              description: [c.title, c.code].filter(Boolean).join(' · ') || null,
              location: slot.room || c.room || null,
              start,
              end,
              colorId: closestGoogleColorId(c.color),
              recurrence: [`RRULE:FREQ=WEEKLY;UNTIL=${until}`],
            },
            tz,
          );
          ids.push(ev.id);
        }
      }
      await serverUpdate('courses', userId, c.id, {
        scheduleGoogleEventIds: ids,
        scheduleGoogleHash: hash,
      });
    }
  }

  private async courseForSession(
    userId: string,
    s: Session,
    courseById: Map<string, Course>,
  ): Promise<Course | null> {
    if (s.assignmentId) {
      const a = await AssignmentModel.findOne({ _id: s.assignmentId, userId }).lean();
      return a ? (courseById.get(String(a.courseId)) ?? null) : null;
    }
    return null;
  }

  // ---------- Google Tasks ↔ Assignments/Subtasks ----------

  async ensureTaskList(acc: IntegrationAccountDoc, api: GoogleApi): Promise<string> {
    if (acc.tasksListId) return acc.tasksListId;
    const existing = (await api.listTaskLists()).find((l) => l.title === TASK_LIST_NAME);
    const id = existing?.id ?? (await api.createTaskList(TASK_LIST_NAME));
    await IntegrationAccountModel.updateOne({ _id: acc._id }, { $set: { tasksListId: id } });
    acc.tasksListId = id;
    return id;
  }

  static taskFields(a: Assignment, course: Course, tz: string) {
    const p = a.dueAt ? zonedParts(a.dueAt, tz) : null;
    // Tasks has no due time (§3.2): RFC3339 midnight of the local due date; time goes in notes.
    const due = p
      ? `${p.year}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}T00:00:00.000Z`
      : null;
    const parts = [
      a.dueAt ? `Due ${formatHHMM(a.dueAt, tz)}` : null,
      a.kind,
      SUBMISSION_LABELS[a.submission].toLowerCase(),
    ].filter(Boolean);
    return {
      title: `${course.shortName} — ${a.title}`,
      due,
      notes: `${parts.join(' · ')}\nduely://assignment/${a.id}`,
      status: CLOSED.has(a.status) ? 'completed' : 'needsAction',
    };
  }

  async syncTasks(
    userId: string,
    acc: IntegrationAccountDoc,
    api: GoogleApi,
    courses: Course[],
    tz: string,
    summary: GoogleSyncSummary,
  ): Promise<void> {
    const listId = await this.ensureTaskList(acc, api);
    const since = acc.lastSyncAt ?? 0;

    // 1. Pull completion changes from Google.
    const remote = await api.listTasks(listId, since || null);
    for (const t of remote) {
      const updated = t.updated ? Date.parse(t.updated) : 0;
      const a = await AssignmentModel.findOne({ userId, googleTaskId: t.id }).lean();
      if (a) {
        const asg = rec<Assignment>(a);
        if (t.deleted) {
          await serverUpdate('assignments', userId, asg.id, { googleTaskId: null });
          continue;
        }
        if (updated <= asg.updatedAt) continue;
        if (t.status === 'completed' && !CLOSED.has(asg.status)) {
          await serverUpdate('assignments', userId, asg.id, { status: 'done' });
          summary.tasksCompletedFromGoogle++;
        } else if (t.status === 'needsAction' && asg.status === 'done') {
          await serverUpdate('assignments', userId, asg.id, { status: 'in_progress' });
        }
        continue;
      }
      const s = await SubtaskModel.findOne({ userId, googleTaskId: t.id }).lean();
      if (s) {
        const sub = rec<Subtask>(s);
        if (t.deleted) {
          await serverUpdate('subtasks', userId, sub.id, { googleTaskId: null });
          continue;
        }
        if (updated <= sub.updatedAt) continue;
        const done = t.status === 'completed';
        if (done !== sub.done) {
          await serverUpdate('subtasks', userId, sub.id, { done });
          if (done) summary.tasksCompletedFromGoogle++;
        }
      }
    }

    // 2. Push assignments of ACTIVE courses (and their subtasks as child tasks).
    const active = new Map(courses.filter((c) => c.status === 'active').map((c) => [c.id, c]));
    const changed = (
      await AssignmentModel.find({
        userId,
        $or: [{ googleTaskId: { $in: [null, undefined] } }, { updatedAt: { $gt: since } }],
      }).lean()
    ).map((a) => rec<Assignment>(a));

    for (const a of changed) {
      const course = active.get(a.courseId);
      if (a.deletedAt) {
        if (a.googleTaskId) {
          await api.deleteTask(listId, a.googleTaskId);
          await serverUpdate('assignments', userId, a.id, { googleTaskId: null });
        }
        continue;
      }
      if (!course) continue; // finished courses are not pushed
      const fields = GoogleSyncService.taskFields(a, course, tz);
      if (!a.googleTaskId) {
        const t = await api.insertTask(listId, fields);
        await serverUpdate('assignments', userId, a.id, { googleTaskId: t.id });
        a.googleTaskId = t.id;
      } else {
        await api.patchTask(listId, a.googleTaskId, fields);
      }
      summary.tasksPushed++;
    }

    const subs = (
      await SubtaskModel.find({
        userId,
        $or: [
          { googleTaskId: { $in: [null, undefined] }, deletedAt: null },
          { updatedAt: { $gt: since } },
        ],
      }).lean()
    ).map((s) => rec<Subtask>(s));
    for (const s of subs) {
      const parent = rec<Assignment>(
        await AssignmentModel.findOne({ _id: s.assignmentId, userId }).lean(),
      );
      if (s.deletedAt || !parent?.id || parent.deletedAt) {
        if (s.googleTaskId) {
          await api.deleteTask(listId, s.googleTaskId);
          await serverUpdate('subtasks', userId, s.id, { googleTaskId: null });
        }
        continue;
      }
      if (!parent.googleTaskId || !active.has(parent.courseId)) continue;
      const fields = {
        title: s.title,
        due: s.dueAt
          ? GoogleSyncService.taskFields(
              { ...parent, dueAt: s.dueAt },
              active.get(parent.courseId)!,
              tz,
            ).due
          : null,
        notes: s.dueAt ? `Due ${formatHHMM(s.dueAt, tz)}` : null,
        status: s.done ? 'completed' : 'needsAction',
      };
      if (!s.googleTaskId) {
        const t = await api.insertTask(listId, fields, parent.googleTaskId);
        await serverUpdate('subtasks', userId, s.id, { googleTaskId: t.id });
      } else {
        await api.patchTask(listId, s.googleTaskId, fields);
      }
      summary.tasksPushed++;
    }
  }
}

const isoNoon = (d: string) => Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10), 12);
