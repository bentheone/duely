import { BadGatewayException, ForbiddenException } from '@nestjs/common';
import { googleCodeError } from '../src/auth/google-identity';
import { uuidv7, zonedTime } from '@duely/shared';
import { IntegrationAccountModel, UserModel } from '../src/db/models';
import { decrypt, encrypt } from '../src/common/crypto';
import { cloudinarySignature } from '../src/storage/storage.controller';
import { base, setup, teardown, type TestCtx } from './helpers';

let ctx: TestCtx;
beforeAll(async () => {
  ctx = await setup();
});
afterAll(async () => {
  await teardown(ctx);
});

const semester = (id = uuidv7(), t = Date.now()) => ({
  ...base(id, t),
  name: 'Fall 2026',
  startsOn: '2026-09-01',
  endsOn: '2026-12-20',
  status: 'active',
});
const course = (
  id: string,
  semesterId: string,
  t = Date.now(),
  extra: Record<string, unknown> = {},
) => ({
  ...base(id, t),
  semesterId,
  code: 'INSY 8311',
  title: 'Database Programming',
  shortName: 'PL/SQL',
  color: '#EA580C',
  status: 'active',
  matchRules: ['insy8311', 'pl/sql'],
  ...extra,
});
const assignment = (
  id: string,
  courseId: string,
  semesterId: string,
  t = Date.now(),
  extra: Record<string, unknown> = {},
) => ({
  ...base(id, t),
  courseId,
  semesterId,
  title: 'Lab on cursors',
  notes: '',
  links: [],
  dueAt: Date.now() + 3 * 86400000,
  kind: 'group',
  submission: 'moodle',
  status: 'not_started',
  progressMode: 'auto',
  ...extra,
});

describe('health & crypto', () => {
  test('GET /health is public', async () => {
    const r = await ctx.http().get('/health').expect(200);
    expect(r.body.ok).toBe(true);
  });
  test('AES-GCM round trip, random IV', () => {
    const a = encrypt('secret');
    expect(a).not.toBe(encrypt('secret'));
    expect(decrypt(a)).toBe('secret');
  });
  test('protected routes need a token', async () => {
    await ctx.http().get('/me').expect(401);
    await ctx.http().get('/me').set('Authorization', 'Bearer nope').expect(401);
  });
});

describe('auth', () => {
  test('google sign-in stores encrypted refresh token and returns user', async () => {
    const t = await ctx.signIn('auth1');
    const acc = await IntegrationAccountModel.findOne({ userId: t.userId }).lean();
    expect(acc!.refreshTokenEnc).toBeTruthy();
    expect(acc!.refreshTokenEnc).not.toContain('google-refresh');
    expect(decrypt(acc!.refreshTokenEnc!)).toBe('google-refresh');
    const me = await ctx
      .http()
      .get('/me')
      .set('Authorization', `Bearer ${t.accessToken}`)
      .expect(200);
    expect(me.body.user.timezone).toBe('Africa/Kigali');
    expect(me.body.user.settings.alarm.leadMinutes).toBe(30);
    expect(me.body.google.connected).toBe(true);
  });

  test('GET /config/web gives the public Google client ID without sign-in', async () => {
    const r = await ctx.http().get('/config/web').expect(200);
    expect(r.body.googleWebClientId).toBe('web-client');
  });

  test('web sign-in: code from an allowed /oauth-callback, no ID token', async () => {
    process.env.WEB_ORIGINS = 'https://app.duely.test,http://localhost:51735';
    const r = await ctx
      .http()
      .post('/auth/google')
      .send({
        serverAuthCode: 'webuser',
        redirectUri: 'http://localhost:51735/oauth-callback',
        timezone: 'Africa/Kigali',
      })
      .expect(200);
    expect(r.body.user.email).toBe('webuser@example.com');
    expect(r.body.google.connected).toBe(true);
    // No redirect URI, or one outside WEB_ORIGINS, is refused.
    await ctx.http().post('/auth/google').send({ serverAuthCode: 'webuser' }).expect(400);
    await ctx
      .http()
      .post('/auth/google')
      .send({ serverAuthCode: 'webuser', redirectUri: 'https://evil.test/oauth-callback' })
      .expect(400);
    delete process.env.WEB_ORIGINS;
  });

  test('refresh rotation + reuse detection revokes the family', async () => {
    const t = await ctx.signIn('auth2');
    const r1 = await ctx
      .http()
      .post('/auth/refresh')
      .send({ refreshToken: t.refreshToken })
      .expect(200);
    expect(r1.body.refreshToken).not.toBe(t.refreshToken);
    // Reusing the old token → 401, and the new one is revoked too.
    await ctx.http().post('/auth/refresh').send({ refreshToken: t.refreshToken }).expect(401);
    await ctx.http().post('/auth/refresh').send({ refreshToken: r1.body.refreshToken }).expect(401);
  });

  test('logout revokes refresh token', async () => {
    const t = await ctx.signIn('auth3');
    await ctx.http().post('/auth/logout').send({ refreshToken: t.refreshToken }).expect(204);
    await ctx.http().post('/auth/refresh').send({ refreshToken: t.refreshToken }).expect(401);
  });

  test('PATCH /me/settings deep-merges and validates', async () => {
    const t = await ctx.signIn('auth4');
    const r = await ctx
      .http()
      .patch('/me/settings')
      .set('Authorization', `Bearer ${t.accessToken}`)
      .send({ alarm: { leadMinutes: 20 }, activeSemesterId: 'sem1' })
      .expect(200);
    expect(r.body.settings.alarm.leadMinutes).toBe(20);
    expect(r.body.settings.alarm.snoozeMinutes).toBe(5);
    expect(r.body.activeSemesterId).toBe('sem1');
    await ctx
      .http()
      .patch('/me/settings')
      .set('Authorization', `Bearer ${t.accessToken}`)
      .send({ alarm: { leadMinutes: -5 } })
      .expect(400);
  });

  test('personal API tokens only work on export routes', async () => {
    const t = await ctx.signIn('auth5');
    const auth = { Authorization: `Bearer ${t.accessToken}` };
    const pat = await ctx.http().post('/auth/tokens').set(auth).send({ name: 'Mac' }).expect(201);
    expect(pat.body.token).toMatch(/^duely_pat_/);
    await ctx
      .http()
      .get('/export/reminders')
      .set('Authorization', `Bearer ${pat.body.token}`)
      .expect(200);
    await ctx.http().get('/me').set('Authorization', `Bearer ${pat.body.token}`).expect(401);
    const list = await ctx.http().get('/auth/tokens').set(auth).expect(200);
    expect(list.body).toHaveLength(1);
    expect(list.body[0].token).toBeUndefined();
    await ctx.http().delete(`/auth/tokens/${pat.body.id}`).set(auth).expect(204);
    await ctx
      .http()
      .get('/export/reminders')
      .set('Authorization', `Bearer ${pat.body.token}`)
      .expect(401);
  });
});

describe('sync', () => {
  test('push → pull round trip with rev', async () => {
    const t = await ctx.signIn('sync1');
    const auth = { Authorization: `Bearer ${t.accessToken}` };
    const sem = semester();
    const c = course(uuidv7(), sem.id);
    const push = await ctx
      .http()
      .post('/sync/push')
      .set(auth)
      .send({
        changes: [
          { table: 'semesters', record: sem },
          { table: 'courses', record: c },
        ],
      })
      .expect(200);
    expect(push.body.accepted).toEqual([sem.id, c.id]);
    const pull = await ctx.http().get('/sync/pull?since=0').set(auth).expect(200);
    expect(pull.body.changes).toHaveLength(2);
    expect(pull.body.changes[1].record.userId).toBe(t.userId);
    expect(pull.body.maxRev).toBe(2);
    const again = await ctx
      .http()
      .get(`/sync/pull?since=${pull.body.maxRev}`)
      .set(auth)
      .expect(200);
    expect(again.body.changes).toHaveLength(0);
  });

  test('last-write-wins on updatedAt; older write is a conflict returning server copy', async () => {
    const t = await ctx.signIn('sync2');
    const auth = { Authorization: `Bearer ${t.accessToken}` };
    const sem = semester(uuidv7(), 1000);
    const id = uuidv7();
    await ctx
      .http()
      .post('/sync/push')
      .set(auth)
      .send({
        changes: [{ table: 'courses', record: course(id, sem.id, 2000, { shortName: 'New' }) }],
      })
      .expect(200);
    const stale = await ctx
      .http()
      .post('/sync/push')
      .set(auth)
      .send({
        changes: [{ table: 'courses', record: course(id, sem.id, 1500, { shortName: 'Old' }) }],
      })
      .expect(200);
    expect(stale.body.accepted).toEqual([]);
    expect(stale.body.conflicts[0].record.shortName).toBe('New');
    const newer = await ctx
      .http()
      .post('/sync/push')
      .set(auth)
      .send({
        changes: [
          {
            table: 'courses',
            record: course(id, sem.id, 3000, { shortName: 'Newest', status: 'finished' }),
          },
        ],
      })
      .expect(200);
    expect(newer.body.accepted).toEqual([id]);
  });

  test('per-user scoping: other users cannot read or overwrite', async () => {
    const a = await ctx.signIn('sync3a');
    const b = await ctx.signIn('sync3b');
    const id = uuidv7();
    await ctx
      .http()
      .post('/sync/push')
      .set({ Authorization: `Bearer ${a.accessToken}` })
      .send({ changes: [{ table: 'semesters', record: semester(id, 1000) }] })
      .expect(200);
    const hijack = await ctx
      .http()
      .post('/sync/push')
      .set({ Authorization: `Bearer ${b.accessToken}` })
      .send({
        changes: [{ table: 'semesters', record: { ...semester(id, 9999), userId: a.userId } }],
      })
      .expect(200);
    expect(hijack.body.rejected[0].id).toBe(id);
    const pull = await ctx
      .http()
      .get('/sync/pull?since=0')
      .set({ Authorization: `Bearer ${b.accessToken}` })
      .expect(200);
    expect(pull.body.changes).toHaveLength(0);
  });

  test('rejects invalid records, unknown tables and server-managed tables', async () => {
    const t = await ctx.signIn('sync4');
    const r = await ctx
      .http()
      .post('/sync/push')
      .set({ Authorization: `Bearer ${t.accessToken}` })
      .send({
        changes: [
          { table: 'courses', record: { ...course(uuidv7(), 's'), color: 'red' } },
          { table: 'nope', record: { id: 'x' } },
          { table: 'classSessions', record: { id: 'y' } },
        ],
      })
      .expect(200);
    expect(r.body.rejected).toHaveLength(3);
  });

  test('soft deletes travel through pull', async () => {
    const t = await ctx.signIn('sync5');
    const auth = { Authorization: `Bearer ${t.accessToken}` };
    const sem = semester(uuidv7(), 1000);
    await ctx
      .http()
      .post('/sync/push')
      .set(auth)
      .send({ changes: [{ table: 'semesters', record: sem }] });
    await ctx
      .http()
      .post('/sync/push')
      .set(auth)
      .send({
        changes: [{ table: 'semesters', record: { ...sem, updatedAt: 2000, deletedAt: 2000 } }],
      });
    const pull = await ctx.http().get('/sync/pull?since=1').set(auth).expect(200);
    expect(pull.body.changes[0].record.deletedAt).toBe(2000);
  });
});

describe('google sync (mocked googleapis)', () => {
  test('timetable → class sessions, Duely calendar sessions, School tasks two-way', async () => {
    const t = await ctx.signIn('g1');
    const auth = { Authorization: `Bearer ${t.accessToken}` };
    const g = ctx.google;
    g.calendars.push({ id: 'timetable@x', summary: 'AUCA Timetable', primary: false });
    const day = 86400000;
    const now = Date.now();
    g.events.set('timetable@x', [
      {
        id: 'e1',
        summary: 'INSY 8311 PL/SQL',
        location: 'GB6',
        start: now + day,
        end: now + day + 7200000,
        recurringEventId: 'r1',
      },
      {
        id: 'e2',
        summary: 'Mystery seminar',
        start: now + day,
        end: now + day + 3600000,
        recurringEventId: 'r2',
      },
    ]);

    const cals = await ctx.http().get('/integrations/google/calendars').set(auth).expect(200);
    expect(cals.body.find((c: { id: string }) => c.id === 'primary@x').busy).toBe(true);
    await ctx
      .http()
      .put('/integrations/google/calendars')
      .set(auth)
      .send({ timetableCalendarIds: ['timetable@x'], busyCalendarIds: ['primary@x'] })
      .expect(200);

    const sem = semester();
    const c = course(uuidv7(), sem.id);
    const a = assignment(uuidv7(), c.id, sem.id);
    const sub = { ...base(uuidv7()), assignmentId: a.id, title: 'Outline', done: false, order: 0 };
    const sess = {
      ...base(uuidv7()),
      kind: 'work',
      assignmentId: a.id,
      title: 'Lab on cursors',
      start: now + 2 * day,
      end: now + 2 * day + 5400000,
      status: 'confirmed',
    };
    await ctx
      .http()
      .post('/sync/push')
      .set(auth)
      .send({
        changes: [
          { table: 'semesters', record: sem },
          { table: 'courses', record: c },
          { table: 'assignments', record: a },
          { table: 'subtasks', record: sub },
          { table: 'sessions', record: sess },
        ],
      })
      .expect(200);

    const s1 = await ctx
      .http()
      .post('/integrations/google/sync')
      .set(auth)
      .send({ force: true })
      .expect(200);
    expect(s1.body.classSessions).toBe(1);
    expect(s1.body.unmatchedEvents).toEqual([
      { eventId: 'r2', title: 'Mystery seminar', calendarId: 'timetable@x', recurring: true },
    ]);
    expect(s1.body.sessionsWritten).toBe(1);
    expect(g.calls).toContain('createCalendar:Duely');
    expect(g.calls).toContain('insertEvent:PL/SQL · Lab on cursors');
    expect(g.calls).toContain('insertTask:PL/SQL — Lab on cursors');
    expect(g.taskLists.map((l) => l.title)).toContain('School');
    const parentTask = [...g.tasks.values()].find((x) => x.title === 'PL/SQL — Lab on cursors')!;
    expect(parentTask.notes).toMatch(/^Due \d\d:\d\d · group · moodle\nduely:\/\/assignment\//);
    expect(parentTask.due).toMatch(/T00:00:00.000Z$/);
    const child = [...g.tasks.values()].find((x) => x.title === 'Outline')!;
    expect(child.parent).toBe(parentTask.id);

    // Debounced unless forced.
    const s2 = await ctx.http().post('/integrations/google/sync').set(auth).send({}).expect(200);
    expect(s2.body.skipped).toBe('debounced');

    // Complete in Google → assignment done in Duely.
    await new Promise((r) => setTimeout(r, 5));
    parentTask.status = 'completed';
    parentTask.updated = new Date(Date.now() + 60_000).toISOString();
    await ctx.http().post('/integrations/google/sync').set(auth).send({ force: true }).expect(200);
    const pull = await ctx.http().get('/sync/pull?since=0').set(auth).expect(200);
    const asg = pull.body.changes.find(
      (ch: { table: string; record: { id: string } }) =>
        ch.table === 'assignments' && ch.record.id === a.id,
    );
    expect(asg.record.status).toBe('done');
    expect(asg.record.googleTaskId).toBe(parentTask.id);
    const cs = pull.body.changes.filter((ch: { table: string }) => ch.table === 'classSessions');
    expect(cs).toHaveLength(1);
    expect(cs[0].record.courseId).toBe(c.id);
    expect(cs[0].record.room).toBe('GB6');
    const ses = pull.body.changes.find((ch: { table: string }) => ch.table === 'sessions');
    expect(ses.record.googleEventId).toBeTruthy();
  });

  test('calendar scan finds exams / study time, decisions file them and stop asking', async () => {
    const t = await ctx.signIn('scan1');
    const auth = { Authorization: `Bearer ${t.accessToken}` };
    const g = ctx.google;
    const day = 86400000;
    const now = Date.now();
    g.calendars.push({ id: 'tt-scan@x', summary: 'Class timetable', primary: false });
    await ctx
      .http()
      .put('/integrations/google/calendars')
      .set(auth)
      .send({ timetableCalendarIds: ['tt-scan@x'], busyCalendarIds: [] })
      .expect(200);
    const sem = semester();
    const c = course(uuidv7(), sem.id);
    await ctx
      .http()
      .post('/sync/push')
      .set(auth)
      .send({
        changes: [
          { table: 'semesters', record: sem },
          { table: 'courses', record: c },
        ],
      })
      .expect(200);
    g.events.set('tt-scan@x', [
      {
        id: 'cls',
        summary: 'PL/SQL',
        start: now + day,
        end: now + day + 3600000,
        recurringEventId: 'rcls',
      },
      {
        id: 'mid',
        summary: 'PL/SQL Midterm',
        location: 'GB6',
        start: now + 3 * day,
        end: now + 3 * day + 7200000,
      },
    ]);
    // First scan creates the Duely calendar; then the user adds events there by hand.
    await ctx.http().post('/integrations/google/scan').set(auth).expect(200);
    const duelyCal = (await IntegrationAccountModel.findOne({ userId: t.userId }).lean())!
      .duelyCalendarId!;
    g.events.set(duelyCal, [
      {
        id: 's1',
        summary: 'Study PL/SQL cursors',
        start: now + 2 * day,
        end: now + 2 * day + 3600000,
        recurringEventId: 'rs',
      },
      {
        id: 's2',
        summary: 'Study PL/SQL cursors',
        start: now + 9 * day,
        end: now + 9 * day + 3600000,
        recurringEventId: 'rs',
      },
      {
        id: 'mine',
        summary: 'Duely session',
        start: now + day,
        end: now + day + 1,
        duelySessionId: 'x',
      },
      { id: 'lab', summary: 'PL/SQL lab', start: now + 4 * day, end: now + 4 * day + 3600000 },
    ]);

    const r = await ctx.http().post('/integrations/google/scan').set(auth).expect(200);
    const byKey = Object.fromEntries(r.body.items.map((i: { key: string }) => [i.key, i]));
    expect(Object.keys(byKey).sort()).toEqual(['lab', 'mid', 'rs']);
    expect(byKey.mid).toMatchObject({
      guess: 'exam',
      examType: 'midterm',
      courseId: c.id,
      fromDuelyCalendar: false,
      location: 'GB6',
    });
    expect(byKey.rs.guess).toBe('study');
    expect(byKey.rs.occurrences.map((o: { eventId: string }) => o.eventId)).toEqual(['s1', 's2']);
    expect(byKey.lab).toMatchObject({ guess: 'class', courseId: c.id, fromDuelyCalendar: true });

    await ctx
      .http()
      .put('/integrations/google/scan/decisions')
      .set(auth)
      .send({
        decisions: [
          { key: 'mid', as: 'exam', courseId: c.id },
          { key: 'rs', as: 'study' },
          { key: 'lab', as: 'class', courseId: c.id },
        ],
      })
      .expect(200);
    expect(
      (await ctx.http().post('/integrations/google/scan').set(auth).expect(200)).body.items,
    ).toEqual([]);

    // The midterm is no longer a class; the hand-added lab now is.
    await ctx.http().post('/integrations/google/sync').set(auth).send({}).expect(200);
    const pull = await ctx
      .http()
      .get('/sync/pull?since=0&tables=classSessions')
      .set(auth)
      .expect(200);
    const live = pull.body.changes
      .filter((ch: { record: { deletedAt: number | null } }) => !ch.record.deletedAt)
      .map((ch: { record: { googleEventId: string } }) => ch.record.googleEventId)
      .sort();
    expect(live).toEqual(['cls', 'lab']);
  });

  test('Drive notes: course folders under Duely › semester, lecture notes as one Google Doc', async () => {
    const t = await ctx.signIn('drive1');
    const auth = { Authorization: `Bearer ${t.accessToken}` };
    const sem = semester();
    const cid = uuidv7();
    const lid = uuidv7();
    const t0 = Date.now();
    const lecture = {
      ...base(lid, t0),
      courseId: cid,
      semesterId: sem.id,
      classSessionId: null,
      at: t0,
      title: 'Cursors',
      topics: ['Explicit cursors'],
      blocks: [{ id: 'b1', type: 'bullet', text: 'OPEN, FETCH, CLOSE' }],
    };
    await ctx
      .http()
      .post('/sync/push')
      .set(auth)
      .send({
        changes: [
          { table: 'semesters', record: sem },
          { table: 'courses', record: course(cid, sem.id, t0) },
          { table: 'lectures', record: lecture },
        ],
      })
      .expect(200);
    // Not granted yet.
    expect((await ctx.http().get('/drive').set(auth).expect(200)).body.granted).toBe(false);
    await ctx.http().post(`/drive/courses/${cid}/folder`).set(auth).expect(400);
    await IntegrationAccountModel.updateOne(
      { userId: t.userId },
      { $push: { scopes: 'https://www.googleapis.com/auth/drive.file' } },
    );
    const before = ctx.google.calls.length;
    const f1 = await ctx.http().post(`/drive/courses/${cid}/folder`).set(auth).expect(200);
    expect(f1.body.url).toMatch(/^https:\/\/drive\.google\.com\/drive\/folders\//);
    expect(ctx.google.calls.slice(before)).toEqual([
      'createFolder:Duely',
      'createFolder:Fall 2026',
      'createFolder:PL/SQL (INSY 8311)',
    ]);
    // Asking again reuses the same folders; a renamed course renames its folder.
    expect((await ctx.http().post(`/drive/courses/${cid}/folder`).set(auth).expect(200)).body.url).toBe(f1.body.url);
    await ctx
      .http()
      .post('/sync/push')
      .set(auth)
      .send({ changes: [{ table: 'courses', record: course(cid, sem.id, t0 + 1000, { shortName: 'DB' }) }] })
      .expect(200);
    await ctx.http().post(`/drive/courses/${cid}/folder`).set(auth).expect(200);
    expect(ctx.google.calls).toContain('renameFolder:DB (INSY 8311)');
    // Lecture notes: created once, then updated in place.
    const d1 = await ctx.http().post(`/drive/lectures/${lid}`).set(auth).expect(200);
    const d2 = await ctx.http().post(`/drive/lectures/${lid}`).set(auth).expect(200);
    expect(d2.body.url).toBe(d1.body.url);
    const docId = decodeURIComponent(d1.body.url.split('/d/')[1].split('/')[0]);
    const doc = ctx.google.drive.get(docId)!;
    expect(doc.html).toContain('<li>OPEN, FETCH, CLOSE</li>');
    expect(doc.name).toMatch(/Cursors$/);
    const folderId = decodeURIComponent(f1.body.url.split('/folders/')[1]);
    expect(doc.parentId).toBe(folderId);
    // A file uploaded for this course goes into its folder.
    await ctx
      .http()
      .post('/files/drive-session')
      .set(auth)
      .send({ attachmentId: uuidv7(), courseId: cid, name: 'slides.pdf', mime: 'application/pdf', size: 1000 })
      .expect(200);
    expect(ctx.google.calls).toContain(`upload:${folderId}`);
    const st = await ctx.http().get('/drive').set(auth).expect(200);
    expect(st.body).toMatchObject({ granted: true, courses: { [cid]: f1.body.url } });
    expect(st.body.lectures[lid].url).toBe(d1.body.url);
    // Someone else's course or lecture is not found.
    const other = await ctx.signIn('drive2');
    const oauth = { Authorization: `Bearer ${other.accessToken}` };
    await IntegrationAccountModel.updateOne(
      { userId: other.userId },
      { $push: { scopes: 'https://www.googleapis.com/auth/drive.file' } },
    );
    await ctx.http().post(`/drive/courses/${cid}/folder`).set(oauth).expect(404);
    await ctx.http().post(`/drive/lectures/${lid}`).set(oauth).expect(404);
  });

  test('marks sync; course grade fields survive pushes from older app versions', async () => {
    const t = await ctx.signIn('grades1');
    const auth = { Authorization: `Bearer ${t.accessToken}` };
    const sem = semester();
    const cid = uuidv7();
    const t0 = Date.now();
    const graded = course(cid, sem.id, t0, {
      credits: 4,
      category: 'major',
      finalMark: 18,
      gradingComponents: [
        { key: 'project', label: 'Project', weight: 60 },
        { key: 'final', label: 'Final exam', weight: 40 },
      ],
    });
    const mark = {
      ...base(uuidv7(), t0),
      courseId: cid,
      semesterId: sem.id,
      component: 'project',
      title: 'Group project',
      score: 54,
      outOf: 60,
      at: t0,
    };
    const res = await ctx
      .http()
      .post('/sync/push')
      .set(auth)
      .send({
        changes: [
          { table: 'semesters', record: sem },
          { table: 'courses', record: graded },
          { table: 'marks', record: mark },
        ],
      })
      .expect(200);
    expect(res.body.accepted).toEqual([sem.id, cid, mark.id]);
    // A mark plan that doesn't add up to unique parts is refused.
    await ctx
      .http()
      .post('/sync/push')
      .set(auth)
      .send({
        changes: [
          {
            table: 'courses',
            record: course(uuidv7(), sem.id, t0, {
              gradingComponents: [
                { key: 'a', label: 'A', weight: 50 },
                { key: 'a', label: 'B', weight: 50 },
              ],
            }),
          },
        ],
      })
      .expect(200)
      .then((r) => expect(r.body.rejected).toHaveLength(1));
    // An older app edits the course without knowing the grade fields: they stay.
    await ctx
      .http()
      .post('/sync/push')
      .set(auth)
      .send({ changes: [{ table: 'courses', record: course(cid, sem.id, t0 + 1000, { shortName: 'DB' }) }] })
      .expect(200);
    // A current app clears the official mark with an explicit null.
    await ctx
      .http()
      .post('/sync/push')
      .set(auth)
      .send({
        changes: [{ table: 'courses', record: { ...graded, updatedAt: t0 + 2000, shortName: 'DB', finalMark: null } }],
      })
      .expect(200);
    const pull = await ctx.http().get('/sync/pull?since=0&tables=courses,marks').set(auth).expect(200);
    const c = pull.body.changes.find((ch: { table: string }) => ch.table === 'courses').record;
    expect(c).toMatchObject({ shortName: 'DB', credits: 4, category: 'major', finalMark: null });
    expect(c.gradingComponents).toHaveLength(2);
    expect(pull.body.changes.find((ch: { table: string }) => ch.table === 'marks').record.score).toBe(54);
    const legacy = await ctx.http().get('/sync/pull?since=0').set(auth).expect(200);
    expect(legacy.body.changes.some((ch: { table: string }) => ch.table === 'marks')).toBe(false);
    // Grading rules live in settings.
    const me = await ctx
      .http()
      .patch('/me/settings')
      .set(auth)
      .send({
        grading: {
          name: 'AUCA',
          outOf: 20,
          passMark: 10,
          target: 17,
          components: [
            { key: 'midterm', label: 'Midterm', weight: 30 },
            { key: 'cat', label: 'CAT', weight: 30 },
            { key: 'final', label: 'Final exam', weight: 40 },
          ],
        },
      })
      .expect(200);
    expect(me.body.settings.grading).toMatchObject({ outOf: 20, target: 17, passMark: 10 });
  });

  test('attendance marks sync; sessions imported from other calendars are left alone', async () => {
    const t = await ctx.signIn('att1');
    const auth = { Authorization: `Bearer ${t.accessToken}` };
    const mark = {
      ...base(uuidv7()),
      courseId: uuidv7(),
      classSessionId: uuidv7(),
      status: 'missed',
      at: Date.now() - 86400000,
    };
    const ext = {
      ...base(uuidv7()),
      kind: 'study',
      title: 'Group study',
      start: Date.now() + 86400000,
      end: Date.now() + 90000000,
      status: 'confirmed',
      googleEventId: 'other-ev',
      sourceCalendarId: 'tt@x',
    };
    const res = await ctx
      .http()
      .post('/sync/push')
      .set(auth)
      .send({
        changes: [
          { table: 'attendance', record: mark },
          { table: 'sessions', record: ext },
        ],
      })
      .expect(200);
    expect(res.body.accepted).toEqual([mark.id, ext.id]);
    await ctx
      .http()
      .post('/sync/push')
      .set(auth)
      .send({ changes: [{ table: 'attendance', record: { ...mark, status: 'late' } }] })
      .expect(200)
      .then((r) => expect(r.body.rejected).toHaveLength(1));
    const before = ctx.google.calls.length;
    await ctx.http().post('/integrations/google/sync').set(auth).send({ force: true }).expect(200);
    expect(
      ctx.google.calls
        .slice(before)
        .some((c) => c.includes('other-ev') || c.includes('Group study')),
    ).toBe(false);
    // Old app versions (no ?tables=) never receive the new table.
    const legacy = await ctx.http().get('/sync/pull?since=0').set(auth).expect(200);
    expect(legacy.body.changes.some((ch: { table: string }) => ch.table === 'attendance')).toBe(
      false,
    );
    const pull = await ctx
      .http()
      .get('/sync/pull?since=0&tables=attendance,sessions')
      .set(auth)
      .expect(200);
    expect(
      pull.body.changes.find((ch: { table: string }) => ch.table === 'attendance').record.status,
    ).toBe('missed');
  });

  test('finished courses are not pushed to Tasks', async () => {
    const t = await ctx.signIn('g2');
    const auth = { Authorization: `Bearer ${t.accessToken}` };
    const sem = semester();
    const c = course(uuidv7(), sem.id, Date.now(), { status: 'finished', shortName: 'Old' });
    const a = assignment(uuidv7(), c.id, sem.id, Date.now(), { title: 'Archived work' });
    await ctx
      .http()
      .post('/sync/push')
      .set(auth)
      .send({
        changes: [
          { table: 'courses', record: c },
          { table: 'assignments', record: a },
        ],
      });
    await ctx.http().post('/integrations/google/sync').set(auth).send({ force: true }).expect(200);
    expect(ctx.google.calls).not.toContain('insertTask:Old — Archived work');
  });

  test('planner suggests slots before due, avoiding busy', async () => {
    const t = await ctx.signIn('p1');
    const auth = { Authorization: `Bearer ${t.accessToken}` };
    const sem = semester();
    const c = course(uuidv7(), sem.id);
    const now = Date.now();
    const due = now + 4 * 86400000;
    const a = assignment(uuidv7(), c.id, sem.id, now, { dueAt: due });
    await ctx
      .http()
      .post('/sync/push')
      .set(auth)
      .send({
        changes: [
          { table: 'courses', record: c },
          { table: 'assignments', record: a },
        ],
      });
    const r = await ctx
      .http()
      .post('/planner/suggest')
      .set(auth)
      .send({ assignmentId: a.id, totalMinutes: 180 })
      .expect(200);
    expect(r.body.suggestions.length).toBeGreaterThan(0);
    for (const s of r.body.suggestions) {
      expect(s.end).toBeLessThanOrEqual(due);
      expect(s.status).toBe('suggested');
    }
    await ctx.http().post('/planner/suggest').set(auth).send({ totalMinutes: 60 }).expect(400);
  });
});

describe('storage', () => {
  test('owner gets owner Cloudinary by default and signed uploads', async () => {
    const t = await ctx.signIn('owner', 'owner@example.com');
    const auth = { Authorization: `Bearer ${t.accessToken}` };
    const info = await ctx.http().get('/storage').set(auth).expect(200);
    expect(info.body).toMatchObject({
      provider: 'cloudinary',
      usingOwnerCloudinary: true,
      cloudName: 'ownercloud',
    });
    const s = await ctx
      .http()
      .post('/files/sign')
      .set(auth)
      .send({
        attachmentId: 'att1',
        resourceType: 'raw',
        folder: 'Fall 2026/PL/SQL',
        mime: 'application/pdf',
        size: 1000,
      })
      .expect(200);
    expect(s.body.publicId).toBe('att1.pdf');
    expect(s.body.folder).toBe('duely/Fall 2026/PL/SQL');
    expect(s.body.signature).toMatch(/^[0-9a-f]{40}$/);
    expect(JSON.stringify(s.body)).not.toContain('ownersecret');
    await ctx
      .http()
      .post('/files/sign')
      .set(auth)
      .send({ attachmentId: 'a', resourceType: 'raw', mime: 'application/x-msdownload', size: 10 })
      .expect(400);
    await ctx
      .http()
      .post('/files/sign')
      .set(auth)
      .send({
        attachmentId: 'a',
        resourceType: 'raw',
        mime: 'application/pdf',
        size: 26 * 1024 * 1024,
      })
      .expect(400);
  });

  test('file download URL: PDFs via the signed API download (works with PDF delivery blocked), images via secure_url', async () => {
    const t = await ctx.signIn('owner', 'owner@example.com');
    const auth = { Authorization: `Bearer ${t.accessToken}` };
    const asgId = uuidv7();
    const pdf = {
      ...base(uuidv7()),
      ownerType: 'assignment',
      ownerId: asgId,
      name: 'Lab 1.pdf',
      mime: 'application/pdf',
      size: 1000,
      provider: 'cloudinary',
      remoteId: 'duely/Fall 2026/PL-SQL/att9.pdf',
      remoteUrl:
        'https://res.cloudinary.com/ownercloud/raw/upload/v17/duely/Fall%202026/PL-SQL/att9.pdf',
      checksum: 'x',
    };
    const img = {
      ...base(uuidv7()),
      ownerType: 'assignment',
      ownerId: asgId,
      name: 'board.jpg',
      mime: 'image/jpeg',
      size: 10,
      provider: 'cloudinary',
      remoteId: 'duely/att10',
      remoteUrl: 'https://res.cloudinary.com/ownercloud/image/upload/v17/duely/att10.jpg',
      checksum: 'y',
    };
    const pending = {
      ...base(uuidv7()),
      ownerType: 'assignment',
      ownerId: asgId,
      name: 'notyet.pdf',
      mime: 'application/pdf',
      size: 10,
      provider: 'cloudinary',
      remoteId: null,
      checksum: 'z',
    };
    await ctx
      .http()
      .post('/sync/push')
      .set(auth)
      .send({ changes: [pdf, img, pending].map((record) => ({ table: 'files', record })) })
      .expect(200);

    const r = await ctx.http().get(`/files/${pdf.id}/url`).set(auth).expect(200);
    const u = new URL(r.body.url);
    expect(u.origin + u.pathname).toBe('https://api.cloudinary.com/v1_1/ownercloud/raw/download');
    expect(u.searchParams.get('public_id')).toBe('duely/Fall 2026/PL-SQL/att9.pdf');
    expect(u.searchParams.get('api_key')).toBe('ownerkey');
    const ts = u.searchParams.get('timestamp')!;
    const expected = cloudinarySignature(
      {
        public_id: 'duely/Fall 2026/PL-SQL/att9.pdf',
        type: 'upload',
        timestamp: ts,
        expires_at: u.searchParams.get('expires_at')!,
      },
      'ownersecret',
    );
    expect(u.searchParams.get('signature')).toBe(expected);
    expect(r.body.fallbackUrl).toBe(pdf.remoteUrl);
    expect(JSON.stringify(r.body)).not.toContain('ownersecret');

    const ri = await ctx.http().get(`/files/${img.id}/url`).set(auth).expect(200);
    expect(ri.body.url).toBe(img.remoteUrl);
    await ctx.http().get(`/files/${pending.id}/url`).set(auth).expect(404);
    const other = await ctx.signIn('stranger2');
    await ctx
      .http()
      .get(`/files/${pdf.id}/url`)
      .set('Authorization', `Bearer ${other.accessToken}`)
      .expect(404);
  });

  test('non-owner without config cannot sign; owner-only option is forbidden', async () => {
    const t = await ctx.signIn('stranger');
    const auth = { Authorization: `Bearer ${t.accessToken}` };
    const info = await ctx.http().get('/storage').set(auth).expect(200);
    expect(info.body.provider).toBeNull();
    await ctx
      .http()
      .post('/files/sign')
      .set(auth)
      .send({ attachmentId: 'a', resourceType: 'raw', mime: 'application/pdf', size: 10 })
      .expect(400);
    await ctx
      .http()
      .put('/storage')
      .set(auth)
      .send({ provider: 'cloudinary', useOwner: true, pdfDeliveryConfirmed: true })
      .expect(403);
    await ctx.http().put('/storage').set(auth).send({ provider: 'gdrive' }).expect(400);
  });
});

describe('export (v2)', () => {
  test('reminders export lists assignments + subtasks of active courses, ack is monotonic', async () => {
    const t = await ctx.signIn('x1');
    const auth = { Authorization: `Bearer ${t.accessToken}` };
    const user = await UserModel.findById(t.userId).lean();
    const sem = semester();
    const c = course(uuidv7(), sem.id);
    const a = assignment(uuidv7(), c.id, sem.id, Date.now(), {
      dueAt: zonedTime(user!.timezone, 2026, 11, 13, 17, 0),
    });
    const sub = { ...base(uuidv7()), assignmentId: a.id, title: 'Part 1', done: true, order: 0 };
    await ctx
      .http()
      .post('/sync/push')
      .set(auth)
      .send({
        changes: [
          { table: 'courses', record: c },
          { table: 'assignments', record: a },
          { table: 'subtasks', record: sub },
        ],
      });
    const r = await ctx.http().get('/export/reminders?since=0').set(auth).expect(200);
    expect(r.body.items).toHaveLength(2);
    expect(r.body.items[0].title).toBe('PL/SQL — Lab on cursors');
    expect(r.body.items[0].notes).toMatch(/^Due 17:00/);
    expect(r.body.items[1]).toMatchObject({ parentId: a.id, completed: true });
    await ctx.http().post('/export/reminders/ack').set(auth).send({ rev: 3 }).expect(200);
    await ctx.http().post('/export/reminders/ack').set(auth).send({ rev: 1 }).expect(200);
    const r2 = await ctx.http().get('/export/reminders?since=3').set(auth).expect(200);
    expect(r2.body.ackedRev).toBe(3);
    expect(r2.body.items).toHaveLength(0);
  });
});

describe('access requests, feedback, admin', () => {
  test('anyone can request access; repeats are merged; admins are emailed once', async () => {
    ctx.mail.sent.length = 0;
    await ctx
      .http()
      .post('/access-requests')
      .send({ email: ' New.Person@Gmail.com ', name: 'New Person' })
      .expect(202);
    await ctx.http().post('/access-requests').send({ email: 'new.person@gmail.com' }).expect(202);
    await ctx.http().post('/access-requests').send({ email: 'not-an-email' }).expect(400);
    expect(ctx.mail.sent.map((m) => m.to)).toEqual(['owner@example.com']);
    expect(ctx.mail.sent[0]!.subject).toContain('new.person@gmail.com');
  });

  test('admin endpoints are owner-only; owner sees isAdmin', async () => {
    const bob = await ctx.signIn('bob-admin-test', 'bob@example.com');
    await ctx
      .http()
      .get('/admin/access-requests')
      .set('Authorization', `Bearer ${bob.accessToken}`)
      .expect(403);
    const me = await ctx
      .http()
      .get('/me')
      .set('Authorization', `Bearer ${bob.accessToken}`)
      .expect(200);
    expect(me.body.user.isAdmin).toBe(false);
    const owner = await ctx.signIn('owner-sub', 'owner@example.com');
    const meO = await ctx
      .http()
      .get('/me')
      .set('Authorization', `Bearer ${owner.accessToken}`)
      .expect(200);
    expect(meO.body.user.isAdmin).toBe(true);
  });

  test('admin lists requests, notifies by email, and handles missing SMTP', async () => {
    const owner = await ctx.signIn('owner-sub', 'owner@example.com');
    const auth = { Authorization: `Bearer ${owner.accessToken}` };
    const list = await ctx.http().get('/admin/access-requests').set(auth).expect(200);
    const req = list.body.find((r: { email: string }) => r.email === 'new.person@gmail.com');
    expect(req).toMatchObject({ status: 'pending', requests: 2, name: 'New Person' });

    ctx.mail.sent.length = 0;
    const n = await ctx
      .http()
      .post(`/admin/access-requests/${req.id}/notify`)
      .set(auth)
      .expect(200);
    expect(n.body).toMatchObject({ status: 'notified' });
    expect(n.body.notifiedAt).toBeGreaterThan(0);
    expect(ctx.mail.sent).toHaveLength(1);
    expect(ctx.mail.sent[0]).toMatchObject({
      to: 'new.person@gmail.com',
      subject: "You're in — sign in to Duely",
    });
    expect(ctx.mail.sent[0]!.html).toContain('Hi New');

    ctx.mail.configured = false;
    await ctx.http().post(`/admin/access-requests/${req.id}/notify`).set(auth).expect(503);
    ctx.mail.configured = true;

    await ctx
      .http()
      .patch(`/admin/access-requests/${req.id}`)
      .set(auth)
      .send({ status: 'dismissed' })
      .expect(200);
    const s = await ctx.http().get('/admin/summary').set(auth).expect(200);
    expect(s.body).toMatchObject({ emailConfigured: true });
  });

  test('signed-in users send feedback; admin reads and marks it read', async () => {
    const alice = await ctx.signIn('alice-fb', 'alice-fb@example.com');
    await ctx
      .http()
      .post('/feedback')
      .set('Authorization', `Bearer ${alice.accessToken}`)
      .send({ kind: 'bug', message: 'x' })
      .expect(400);
    await ctx
      .http()
      .post('/feedback')
      .set('Authorization', `Bearer ${alice.accessToken}`)
      .send({
        kind: 'bug',
        message: 'Calendar tab closes the app',
        appVersion: '1.0.0',
        device: 'android 15',
      })
      .expect(201);
    await ctx.http().post('/feedback').send({ kind: 'idea', message: 'no token' }).expect(401);

    const owner = await ctx.signIn('owner-sub', 'owner@example.com');
    const auth = { Authorization: `Bearer ${owner.accessToken}` };
    const fb = await ctx.http().get('/admin/feedback').set(auth).expect(200);
    expect(fb.body[0]).toMatchObject({
      kind: 'bug',
      message: 'Calendar tab closes the app',
      email: 'alice-fb@example.com',
      read: false,
    });
    await ctx
      .http()
      .patch(`/admin/feedback/${fb.body[0].id}`)
      .set(auth)
      .send({ read: true })
      .expect(204);
    const s = await ctx.http().get('/admin/summary').set(auth).expect(200);
    expect(s.body.unreadFeedback).toBe(0);
  });

  test('Google refusing the code (not a test user) becomes code google_access_denied', () => {
    const err = googleCodeError({
      response: { data: { error: 'access_denied' } },
    }) as ForbiddenException;
    expect(err.getStatus()).toBe(403);
    expect(err.getResponse()).toMatchObject({ code: 'google_access_denied' });
    expect(
      (
        googleCodeError({ response: { data: { error: 'invalid_grant' } } }) as BadGatewayException
      ).getStatus(),
    ).toBe(502);
  });
});

describe('shares', () => {
  test('owner shares an assignment; a friend reads the snapshot; landing page is public; others cannot share it', async () => {
    const a = await ctx.signIn('share-a', 'ann@example.com');
    const authA = { Authorization: `Bearer ${a.accessToken}` };
    const sem = semester();
    const c = course(uuidv7(), sem.id);
    const asg = assignment(uuidv7(), c.id, sem.id, Date.now(), {
      kind: 'group',
      group: {
        members: [
          { name: 'Me', isMe: true },
          { name: 'Kim', isMe: false },
        ],
        myPart: 'Slides',
        meetings: [],
        chatLink: null,
      },
    });
    await ctx
      .http()
      .post('/sync/push')
      .set(authA)
      .send({
        changes: [
          { table: 'semesters', record: sem },
          { table: 'courses', record: c },
          { table: 'assignments', record: asg },
        ],
      })
      .expect(200);

    const created = await ctx
      .http()
      .post('/shares')
      .set(authA)
      .send({ kind: 'assignment', id: asg.id })
      .expect(201);
    expect(created.body.url).toMatch(/\/s\/[A-Za-z0-9_-]+$/);
    const again = await ctx
      .http()
      .post('/shares')
      .set(authA)
      .send({ kind: 'assignment', id: asg.id })
      .expect(201);
    expect(again.body.token).toBe(created.body.token);

    const b = await ctx.signIn('share-b', 'ben@example.com');
    const authB = { Authorization: `Bearer ${b.accessToken}` };
    // Ben can't share Ann's assignment by id (scoped by userId).
    await ctx
      .http()
      .post('/shares')
      .set(authB)
      .send({ kind: 'assignment', id: asg.id })
      .expect(404);
    const got = await ctx.http().get(`/shares/${created.body.token}`).set(authB).expect(200);
    expect(got.body).toMatchObject({
      kind: 'assignment',
      course: { shortName: c.shortName },
      assignment: { title: asg.title, kind: 'group' },
    });
    expect(got.body.assignment.group.myPart).toBeNull();
    expect(got.body.assignment.group.members.every((m: { isMe: boolean }) => !m.isMe)).toBe(true);
    expect(JSON.stringify(got.body)).not.toContain('ann@example.com');

    await ctx.http().get(`/shares/${created.body.token}`).expect(401);
    await ctx.http().get('/shares/nope!').set(authB).expect(404);
    const page = await ctx.http().get(`/s/${created.body.token}`).expect(200);
    expect(page.text).toContain(`duely://share/${created.body.token}`);
    expect(page.text).not.toContain(asg.title);
  });
});

const ALL_TABLES =
  'semesters,courses,classSessions,assignments,subtasks,exams,sessions,files,missedChecks,lectures';

describe('course schedules, lectures', () => {
  test('weekly class times become duely class sessions; clearing the schedule removes future ones', async () => {
    const t = await ctx.signIn('sched-1');
    const auth = { Authorization: `Bearer ${t.accessToken}` };
    const sem = semester();
    const cid = uuidv7();
    const slots = [{ weekday: 2, start: '10:00', end: '12:00', room: 'GB6' }];
    await ctx
      .http()
      .post('/sync/push')
      .set(auth)
      .send({
        changes: [
          { table: 'semesters', record: sem },
          { table: 'courses', record: course(cid, sem.id, Date.now(), { schedule: slots }) },
        ],
      })
      .expect(200);
    const pull = await ctx
      .http()
      .get(`/sync/pull?since=0&tables=${ALL_TABLES}`)
      .set(auth)
      .expect(200);
    const classes = pull.body.changes
      .filter((c: { table: string }) => c.table === 'classSessions')
      .map((c: { record: Record<string, unknown> }) => c.record);
    // Fall 2026 ends 20 Dec; every remaining Tuesday gets a class.
    const tuesdaysLeft = Math.floor((Date.UTC(2026, 11, 20) - Date.now()) / (7 * 86400000));
    if (Date.now() < Date.UTC(2026, 11, 20))
      expect(classes.length).toBeGreaterThanOrEqual(tuesdaysLeft);
    for (const c of classes)
      expect(c).toMatchObject({ courseId: cid, sourceCalendarId: 'duely', room: 'GB6' });

    await ctx
      .http()
      .post('/sync/push')
      .set(auth)
      .send({
        changes: [
          { table: 'courses', record: course(cid, sem.id, Date.now() + 1000, { schedule: [] }) },
        ],
      })
      .expect(200);
    const after = await ctx
      .http()
      .get(`/sync/pull?since=${pull.body.maxRev}&tables=${ALL_TABLES}`)
      .set(auth)
      .expect(200);
    const deleted = after.body.changes.filter(
      (c: { table: string; record: { deletedAt: number | null } }) =>
        c.table === 'classSessions' && c.record.deletedAt,
    );
    expect(deleted.length).toBe(classes.length);
  });

  test('lectures sync; apps that do not send ?tables= never receive them', async () => {
    const t = await ctx.signIn('lect-1');
    const auth = { Authorization: `Bearer ${t.accessToken}` };
    const sem = semester();
    const cid = uuidv7();
    const lecture = {
      ...base(uuidv7()),
      courseId: cid,
      semesterId: sem.id,
      classSessionId: null,
      at: Date.now(),
      title: 'Cursors',
      topics: ['Explicit cursors', 'FOR loops'],
      blocks: [
        { id: uuidv7(), type: 'h1', text: 'Cursors' },
        { id: uuidv7(), type: 'research', text: 'Read about REF cursors', done: false },
      ],
    };
    const push = await ctx
      .http()
      .post('/sync/push')
      .set(auth)
      .send({
        changes: [
          { table: 'semesters', record: sem },
          { table: 'courses', record: course(cid, sem.id) },
          { table: 'lectures', record: lecture },
        ],
      })
      .expect(200);
    expect(push.body.accepted).toContain(lecture.id);
    const legacy = await ctx.http().get('/sync/pull?since=0').set(auth).expect(200);
    expect(legacy.body.changes.some((c: { table: string }) => c.table === 'lectures')).toBe(false);
    const modern = await ctx
      .http()
      .get(`/sync/pull?since=0&tables=${ALL_TABLES}`)
      .set(auth)
      .expect(200);
    expect(
      modern.body.changes.find((c: { table: string }) => c.table === 'lectures').record,
    ).toMatchObject({ title: 'Cursors', topics: ['Explicit cursors', 'FOR loops'] });
  });
});

describe('communities', () => {
  test('create, invite, join, post, list, permissions', async () => {
    const a = await ctx.signIn('com-a', 'cara@example.com');
    const b = await ctx.signIn('com-b', 'dan@example.com');
    const c = await ctx.signIn('com-c', 'eve@example.com');
    const A = { Authorization: `Bearer ${a.accessToken}` };
    const B = { Authorization: `Bearer ${b.accessToken}` };
    const C = { Authorization: `Bearer ${c.accessToken}` };

    const created = await ctx
      .http()
      .post('/communities')
      .set(A)
      .send({
        name: 'PL/SQL crew',
        course: {
          code: 'INSY 8311',
          shortName: 'PL/SQL',
          title: 'Database Programming',
          color: '#EA580C',
        },
      })
      .expect(201);
    const com = created.body;
    expect(com).toMatchObject({ isOwner: true, name: 'PL/SQL crew' });
    expect(com.inviteUrl).toContain(`/c/${com.inviteToken}`);

    const inv = await ctx.http().get(`/communities/invite/${com.inviteToken}`).set(B).expect(200);
    expect(inv.body).toMatchObject({
      communityId: com.id,
      memberCount: 1,
      alreadyMember: false,
      course: { code: 'INSY 8311' },
    });
    await ctx.http().get(`/communities/${com.id}`).set(B).expect(404);
    const joined = await ctx
      .http()
      .post('/communities/join')
      .set(B)
      .send({ token: com.inviteToken })
      .expect(200);
    expect(joined.body.members).toHaveLength(2);
    await ctx.http().post('/communities/join').set(B).send({ token: com.inviteToken }).expect(200); // idempotent

    // A posts one of their assignments; the snapshot is taken from A's data.
    const sem = semester();
    const cid = uuidv7();
    const asg = assignment(uuidv7(), cid, sem.id);
    await ctx
      .http()
      .post('/sync/push')
      .set(A)
      .send({
        changes: [
          { table: 'semesters', record: sem },
          { table: 'courses', record: course(cid, sem.id) },
          { table: 'assignments', record: asg },
        ],
      })
      .expect(200);
    await ctx
      .http()
      .post(`/communities/${com.id}/posts`)
      .set(A)
      .send({ kind: 'assignment', id: asg.id })
      .expect(201);
    // B can't post A's item (scoped by userId) but can post a resource.
    await ctx
      .http()
      .post(`/communities/${com.id}/posts`)
      .set(B)
      .send({ kind: 'assignment', id: asg.id })
      .expect(404);
    await ctx
      .http()
      .post(`/communities/${com.id}/posts`)
      .set(B)
      .send({ kind: 'resource', title: 'Past paper', url: 'https://example.com/p.pdf' })
      .expect(201);

    const posts = await ctx.http().get(`/communities/${com.id}/posts`).set(B).expect(200);
    expect(posts.body).toHaveLength(2);
    expect(posts.body[1]).toMatchObject({
      mine: false,
      item: { kind: 'assignment', assignment: { title: asg.title }, course: { code: 'INSY 8311' } },
    });
    expect(posts.body[0]).toMatchObject({
      mine: true,
      item: { kind: 'resource', resource: { title: 'Past paper' } },
    });

    // Outsiders see nothing; only author/owner can delete.
    await ctx.http().get(`/communities/${com.id}/posts`).set(C).expect(404);
    await ctx.http().delete(`/communities/${com.id}/posts/${posts.body[1].id}`).set(B).expect(403);
    await ctx.http().delete(`/communities/${com.id}/posts/${posts.body[0].id}`).set(A).expect(204);

    // Reset invite → old token dead; landing page is public.
    const reset = await ctx.http().post(`/communities/${com.id}/invite/reset`).set(A).expect(200);
    await ctx.http().post('/communities/join').set(C).send({ token: com.inviteToken }).expect(404);
    const page = await ctx.http().get(`/c/${reset.body.inviteToken}`).expect(200);
    expect(page.text).toContain(`duely://community/join/${reset.body.inviteToken}`);

    // Owner leaves → B becomes owner.
    await ctx.http().post(`/communities/${com.id}/leave`).set(A).expect(204);
    const now = await ctx.http().get(`/communities/${com.id}`).set(B).expect(200);
    expect(now.body).toMatchObject({ isOwner: true });
    expect(now.body.members).toHaveLength(1);
  });
});

describe('community auto-save', () => {
  test('creator posts marked auto-save reach opted-in members once; members cannot force it', async () => {
    const a = await ctx.signIn('auto-a', 'ana@example.com');
    const b = await ctx.signIn('auto-b', 'bo@example.com');
    const c = await ctx.signIn('auto-c', 'cy@example.com');
    const [A, B, C] = [a, b, c].map((t) => ({ Authorization: `Bearer ${t.accessToken}` }));
    const com = (
      await ctx
        .http()
        .post('/communities')
        .set(A)
        .send({
          name: 'Nets',
          course: { code: 'INSY 8211', shortName: 'Networks', title: 'Networks', color: '#2563EB' },
        })
        .expect(201)
    ).body;
    const joinedB = await ctx
      .http()
      .post('/communities/join')
      .set(B)
      .send({ token: com.inviteToken, autoSave: true })
      .expect(200);
    expect(joinedB.body.myAutoSave).toBe(true);
    await ctx.http().post('/communities/join').set(C).send({ token: com.inviteToken }).expect(200);

    const pushItem = async (auth: Record<string, string>) => {
      const sem = semester();
      const cid = uuidv7();
      const asg = assignment(uuidv7(), cid, sem.id, Date.now(), {
        title: `Quiz prep ${cid.slice(-4)}`,
      });
      await ctx
        .http()
        .post('/sync/push')
        .set(auth)
        .send({
          changes: [
            { table: 'semesters', record: sem },
            { table: 'courses', record: course(cid, sem.id) },
            { table: 'assignments', record: asg },
          ],
        })
        .expect(200);
      return asg;
    };
    const fromA = await pushItem(A);
    const fromB = await pushItem(B);
    const optional = await pushItem(A);
    const postA = (
      await ctx
        .http()
        .post(`/communities/${com.id}/posts`)
        .set(A)
        .send({ kind: 'assignment', id: fromA.id, autoSave: true })
        .expect(201)
    ).body;
    expect(postA.autoSave).toBe(true);
    await ctx
      .http()
      .post(`/communities/${com.id}/posts`)
      .set(A)
      .send({ kind: 'assignment', id: optional.id, autoSave: false })
      .expect(201);
    const postB = (
      await ctx
        .http()
        .post(`/communities/${com.id}/posts`)
        .set(B)
        .send({ kind: 'assignment', id: fromB.id, autoSave: true })
        .expect(201)
    ).body;
    expect(postB.autoSave).toBe(false); // only the creator can auto-save into members' accounts

    const pending = await ctx.http().get('/communities/auto-saves').set(B).expect(200);
    expect(pending.body.map((p: { id: string }) => p.id)).toEqual([postA.id]);
    expect((await ctx.http().get('/communities/auto-saves').set(C).expect(200)).body).toEqual([]);
    expect((await ctx.http().get('/communities/auto-saves').set(A).expect(200)).body).toEqual([]);

    await ctx
      .http()
      .post('/communities/auto-saves/ack')
      .set(B)
      .send({ ids: [postA.id] })
      .expect(204);
    expect((await ctx.http().get('/communities/auto-saves').set(B).expect(200)).body).toEqual([]);

    // C turns it on later: only posts from then on.
    const on = await ctx
      .http()
      .post(`/communities/${com.id}/me`)
      .set(C)
      .send({ autoSave: true })
      .expect(200);
    expect(on.body.myAutoSave).toBe(true);
    expect((await ctx.http().get('/communities/auto-saves').set(C).expect(200)).body).toEqual([]);
    const later = await pushItem(A);
    const postLater = (
      await ctx
        .http()
        .post(`/communities/${com.id}/posts`)
        .set(A)
        .send({ kind: 'assignment', id: later.id, autoSave: true })
        .expect(201)
    ).body;
    expect(
      (await ctx.http().get('/communities/auto-saves').set(C).expect(200)).body.map(
        (p: { id: string }) => p.id,
      ),
    ).toEqual([postLater.id]);
  });
});

describe('usernames, colleagues, activity, unread', () => {
  test('profile username is unique; colleagues are people I share a community with; unread clears when seen', async () => {
    const a = await ctx.signIn('col-a', 'kai@example.com');
    const b = await ctx.signIn('col-b', 'lea@example.com');
    const z = await ctx.signIn('col-z', 'zed@example.com');
    const [A, B, Z] = [a, b, z].map((t) => ({ Authorization: `Bearer ${t.accessToken}` }));

    const set = await ctx
      .http()
      .patch('/me/profile')
      .set(A)
      .send({ username: ' @Kai.Dev ' })
      .expect(200);
    expect(set.body.username).toBe('kai.dev');
    await ctx.http().patch('/me/profile').set(B).send({ username: 'kai.dev' }).expect(409);
    await ctx.http().patch('/me/profile').set(B).send({ username: 'no' }).expect(400);
    await ctx.http().patch('/me/profile').set(B).send({ username: 'lea_k' }).expect(200);

    const com = (
      await ctx
        .http()
        .post('/communities')
        .set(A)
        .send({
          name: 'Soft Eng',
          course: {
            code: 'SENG 8215',
            shortName: 'Soft Eng',
            title: 'Software Engineering',
            color: '#7C3AED',
          },
        })
        .expect(201)
    ).body;
    const since = Date.now();
    await ctx.http().post('/communities/join').set(B).send({ token: com.inviteToken }).expect(200);

    const colA = await ctx.http().get('/colleagues').set(A).expect(200);
    expect(colA.body).toEqual([
      expect.objectContaining({
        name: expect.any(String),
        username: 'lea_k',
        communities: [expect.objectContaining({ id: com.id, name: 'Soft Eng' })],
      }),
    ]);
    expect((await ctx.http().get('/colleagues').set(Z).expect(200)).body).toEqual([]);

    await ctx
      .http()
      .post(`/communities/${com.id}/posts`)
      .set(A)
      .send({ kind: 'resource', title: 'Slides week 9' })
      .expect(201);
    const act = await ctx.http().get(`/communities/activity?since=${since}`).set(B).expect(200);
    expect(act.body.posts).toHaveLength(1);
    expect(act.body.posts[0]).toMatchObject({
      communityName: 'Soft Eng',
      autoSavedForMe: false,
      item: { resource: { title: 'Slides week 9' } },
    });
    expect(
      (await ctx.http().get(`/communities/activity?since=${act.body.now}`).set(B).expect(200)).body
        .posts,
    ).toEqual([]);
    expect(
      (await ctx.http().get(`/communities/activity?since=${since}`).set(A).expect(200)).body.posts,
    ).toEqual([]); // own posts

    const before = await ctx.http().get(`/communities/${com.id}`).set(B).expect(200);
    expect(before.body.unread).toBe(1);
    expect((await ctx.http().get(`/communities/${com.id}`).set(A).expect(200)).body.unread).toBe(0);
    await ctx.http().post(`/communities/${com.id}/seen`).set(B).expect(204);
    expect((await ctx.http().get('/communities').set(B).expect(200)).body[0].unread).toBe(0);
  });
});

describe('email and password sign-in', () => {
  const tokenFrom = (text: string, path: string) =>
    decodeURIComponent(new RegExp(`${path}\\?token=([^\\s"&]+)`).exec(text)![1]!);
  beforeEach(() => {
    process.env.WEB_ORIGINS = 'https://app.duely.test,http://localhost:51735';
  });
  afterEach(() => {
    delete process.env.WEB_ORIGINS;
  });

  test('sign up, confirm by email, then sign in with the password', async () => {
    ctx.mail.sent.length = 0;
    const r = await ctx
      .http()
      .post('/auth/register')
      .send({
        name: 'Ada',
        email: 'PW-Ada@Example.com',
        password: 'correct horse',
        timezone: 'Africa/Kigali',
      })
      .expect(202);
    expect(r.body.status).toBe('verify-email');
    const mail = ctx.mail.sent.at(-1)!;
    expect(mail.to).toBe('pw-ada@example.com');
    expect(mail.text).toContain('https://app.duely.test/verify-email?token=');

    // Not confirmed yet: right password still can't sign in.
    const early = await ctx
      .http()
      .post('/auth/login')
      .send({ email: 'pw-ada@example.com', password: 'correct horse' })
      .expect(403);
    expect(early.body.code ?? early.body.message?.code).toBeDefined();

    const token = tokenFrom(ctx.mail.sent.at(-1)!.text, 'verify-email');
    const v = await ctx.http().post('/auth/email/verify').send({ token }).expect(200);
    expect(v.body.accessToken).toBeTruthy();
    expect(v.body.user.email).toBe('pw-ada@example.com');
    expect(v.body.user.googleSub).toBe('');
    expect(v.body.google.connected).toBe(false);

    await ctx
      .http()
      .post('/auth/login')
      .send({ email: 'pw-ada@example.com', password: 'wrong password' })
      .expect(401);
    const ok = await ctx
      .http()
      .post('/auth/login')
      .send({ email: 'PW-ADA@example.com', password: 'correct horse' })
      .expect(200);
    const me = await ctx
      .http()
      .get('/me')
      .set('Authorization', `Bearer ${ok.body.accessToken}`)
      .expect(200);
    expect(me.body.user.name).toBe('Ada');

    // A confirmed email can't be signed up again.
    await ctx
      .http()
      .post('/auth/register')
      .send({ name: 'Eve', email: 'pw-ada@example.com', password: 'another one' })
      .expect(409);
  });

  test('an email that signs in with Google is refused, and admin or owner rights never come from a password account', async () => {
    await ctx.signIn('gmailuser'); // fake Google user gmailuser@example.com
    await ctx
      .http()
      .post('/auth/register')
      .send({ name: 'X', email: 'gmailuser@example.com', password: 'whatever12' })
      .expect(409);

    // owner@example.com already signs in with Google in these tests, so it's refused outright.
    await ctx
      .http()
      .post('/auth/register')
      .send({ name: 'Not owner', email: 'owner@example.com', password: 'whatever12' })
      .expect(409);

    // An admin email with no Google account yet still gets no admin rights through a password.
    process.env.ADMIN_EMAILS = 'pw-admin@example.com';
    try {
      ctx.mail.sent.length = 0;
      await ctx
        .http()
        .post('/auth/register')
        .send({ name: 'Not admin', email: 'pw-admin@example.com', password: 'whatever12' })
        .expect(202);
      const token = tokenFrom(ctx.mail.sent.at(-1)!.text, 'verify-email');
      const v = await ctx.http().post('/auth/email/verify').send({ token }).expect(200);
      expect(v.body.user.isAdmin).toBe(false);
      await ctx
        .http()
        .get('/admin/summary')
        .set('Authorization', `Bearer ${v.body.accessToken}`)
        .expect(403);
      const u = await UserModel.findById(v.body.user.id).lean();
      expect(u!.googleSub.startsWith('local:')).toBe(true);
    } finally {
      delete process.env.ADMIN_EMAILS;
    }
  });

  test('forgot password emails a link that sets a new password and signs out other devices', async () => {
    ctx.mail.sent.length = 0;
    await ctx
      .http()
      .post('/auth/register')
      .send({ name: 'Bo', email: 'pw-bo@example.com', password: 'first password' })
      .expect(202);
    await ctx
      .http()
      .post('/auth/email/verify')
      .send({ token: tokenFrom(ctx.mail.sent.at(-1)!.text, 'verify-email') })
      .expect(200);
    const before = await ctx
      .http()
      .post('/auth/login')
      .send({ email: 'pw-bo@example.com', password: 'first password' })
      .expect(200);

    await ctx
      .http()
      .post('/auth/password/forgot')
      .send({ email: 'nobody@example.com' })
      .expect(204); // same answer
    await ctx.http().post('/auth/password/forgot').send({ email: 'pw-bo@example.com' }).expect(204);
    const reset = tokenFrom(ctx.mail.sent.at(-1)!.text, 'reset-password');
    await ctx
      .http()
      .post('/auth/password/reset')
      .send({ token: reset, password: 'short' })
      .expect(400);
    await ctx
      .http()
      .post('/auth/password/reset')
      .send({ token: reset, password: 'second password' })
      .expect(200);
    await ctx
      .http()
      .post('/auth/password/reset')
      .send({ token: reset, password: 'third password' })
      .expect(400); // one use

    await ctx
      .http()
      .post('/auth/refresh')
      .send({ refreshToken: before.body.refreshToken })
      .expect(401);
    await ctx
      .http()
      .post('/auth/login')
      .send({ email: 'pw-bo@example.com', password: 'first password' })
      .expect(401);
    await ctx
      .http()
      .post('/auth/login')
      .send({ email: 'pw-bo@example.com', password: 'second password' })
      .expect(200);
  });

  test('without email set up, sign-up says so instead of failing silently', async () => {
    ctx.mail.configured = false;
    try {
      await ctx
        .http()
        .post('/auth/register')
        .send({ name: 'Cy', email: 'pw-cy@example.com', password: 'a password' })
        .expect(503);
    } finally {
      ctx.mail.configured = true;
    }
  });
});
