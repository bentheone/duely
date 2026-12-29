import { createHash, randomBytes } from 'node:crypto';
import { uuidv7, zonedTime } from '@duely/shared';
import { textToBlocks } from '../src/ai/writes';
import { AiPendingChangeModel, ClassSessionModel } from '../src/db/models';
import { base, setup, teardown, type TestCtx } from './helpers';

/** The AI connector's changes: off by default, prepared first, saved once with a code and summary. */
const TZ = 'Africa/Kigali';
let ctx: TestCtx;
beforeAll(async () => {
  process.env.AI_CONNECT_ORIGIN = 'https://web.duely.test';
  process.env.PUBLIC_API_URL = 'https://api.duely.test';
  ctx = await setup();
});
afterAll(async () => {
  await teardown(ctx);
  delete process.env.PUBLIC_API_URL;
  delete process.env.AI_CONNECT_ORIGIN;
});

type Auth = { Authorization: string };
interface Result {
  isError: boolean;
  structuredContent: { error?: string; summary: string; code: string; warning?: string; saved?: boolean };
}

/** Connects an AI for this student and returns a way to call its tools. */
async function connect(auth: Auth) {
  const redirect = 'https://claude.ai/api/mcp/auth_callback';
  const reg = await ctx.http().post('/oauth/register').send({ client_name: 'Claude', redirect_uris: [redirect] }).expect(201);
  const verifier = randomBytes(32).toString('base64url');
  const q = new URLSearchParams({
    response_type: 'code',
    client_id: reg.body.client_id,
    redirect_uri: redirect,
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    code_challenge_method: 'S256',
  });
  const az = await ctx.http().get(`/oauth/authorize?${q}`).expect(302);
  const sealed = new URL(az.headers.location as string).searchParams.get('request');
  const yes = await ctx.http().post('/oauth/approve').set(auth).send({ request: sealed }).expect(200);
  const tok = await ctx
    .http()
    .post('/oauth/token')
    .send({ grant_type: 'authorization_code', code: new URL(yes.body.redirect).searchParams.get('code'), client_id: reg.body.client_id, redirect_uri: redirect, code_verifier: verifier })
    .expect(200);
  const conns = await ctx.http().get('/ai/connections').set(auth).expect(200);
  const ai = { Authorization: `Bearer ${tok.body.access_token}` };
  const call = async (name: string, args: Record<string, unknown>): Promise<Result> =>
    (await ctx.http().post('/mcp').set(ai).send({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })).body.result;
  return { id: conns.body[0].id as string, ai, call, allow: (canWrite: boolean) => ctx.http().patch(`/ai/connections/${conns.body[0].id}`).set(auth).send({ canWrite }) };
}

async function student(name: string) {
  const t = await ctx.signIn(name);
  const auth = { Authorization: `Bearer ${t.accessToken}` };
  const now = Date.now();
  const sem = uuidv7();
  const plsql = uuidv7();
  const push = async (table: string, record: Record<string, unknown>) => {
    const r = await ctx.http().post('/sync/push').set(auth).send({ changes: [{ table, record }] }).expect(200);
    expect(r.body.rejected).toEqual([]);
    return r.body;
  };
  const course = (id: string, code: string, title: string, shortName: string) => ({ ...base(id, now), semesterId: sem, code, title, shortName, color: '#EA580C', status: 'active', matchRules: [] });
  await push('semesters', { ...base(sem, now), name: 'Fall 2026', startsOn: '2026-09-01', endsOn: '2027-01-20', status: 'active' });
  await push('courses', course(plsql, 'INSY 8311', 'Database Programming', 'PL/SQL'));
  await push('courses', course(uuidv7(), 'INSY 8322', 'Web Programming', 'Web'));
  const rows = async (table: string): Promise<Record<string, unknown>[]> =>
    (await ctx.http().get(`/sync/pull?since=0&tables=${table}`).set(auth).expect(200)).body.changes.map((c: { record: unknown }) => c.record);
  return { auth, sem, plsql, push, rows };
}

const assignment = (id: string, s: { plsql: string; sem: string }, extra: Record<string, unknown> = {}) => ({
  ...base(id), courseId: s.plsql, semesterId: s.sem, title: 'Lab on cursors', notes: '', links: [], dueAt: null, kind: 'individual', submission: 'moodle', status: 'not_started', progressMode: 'auto', ...extra,
});

describe('AI connector: changes', () => {
  test('off until the student turns it on for that AI, and off again right away', async () => {
    const s = await student('w-off');
    const c = await connect(s.auth);
    const args = { course: 'PL/SQL', title: 'Lab 2' };
    expect((await ctx.http().get('/ai/connections').set(s.auth)).body[0].canWrite).toBe(false);
    const no = await c.call('prepare_assignment', args);
    expect(no.isError).toBe(true);
    expect(no.structuredContent.error).toMatch(/turned off/);

    // The AI's own token and another student can't turn it on.
    await ctx.http().patch(`/ai/connections/${c.id}`).set(c.ai).send({ canWrite: true }).expect(401);
    const other = await ctx.signIn('w-other');
    await ctx.http().patch(`/ai/connections/${c.id}`).set({ Authorization: `Bearer ${other.accessToken}` }).send({ canWrite: true }).expect(404);
    await ctx.http().patch(`/ai/connections/${c.id}`).set(s.auth).send({ canWrite: 'yes' }).expect(400);
    expect((await c.call('prepare_assignment', args)).isError).toBe(true);

    await c.allow(true).expect(200);
    const p = (await c.call('prepare_assignment', args)).structuredContent;
    expect(p.saved).toBe(false);
    // Turned off between the two steps: nothing is saved, and turning it on again doesn't revive it.
    await c.allow(false).expect(200);
    expect((await c.call('save_change', p as never)).structuredContent.error).toMatch(/turned off/);
    await c.allow(true).expect(200);
    expect((await c.call('save_change', { code: p.code, summary: p.summary })).isError).toBe(true);
    expect(await s.rows('assignments')).toHaveLength(0);

    // Another AI the same student connects starts off.
    const second = await connect(s.auth);
    expect((await second.call('prepare_assignment', args)).isError).toBe(true);
  });

  test('nothing is saved until save_change, with the same summary, once, by the same AI', async () => {
    const s = await student('w-steps');
    const c = await connect(s.auth);
    await c.allow(true).expect(200);
    const p = (await c.call('prepare_assignment', { course: 'insy 8311', title: 'Lab 2', due: '2027-01-08', notes: 'Bring the slides' })).structuredContent;
    expect(p.summary).toBe('Add assignment "Lab 2" to PL/SQL (INSY 8311), due Friday 2027-01-08 23:59');
    expect(await s.rows('assignments')).toHaveLength(0);

    const wrong = await c.call('save_change', { code: p.code, summary: 'Add a small lab' });
    expect(wrong.structuredContent.error).toContain(p.summary);
    const c2 = await connect(s.auth);
    const conns = (await ctx.http().get('/ai/connections').set(s.auth)).body as { id: string }[];
    for (const x of conns) await ctx.http().patch(`/ai/connections/${x.id}`).set(s.auth).send({ canWrite: true }).expect(200);
    expect((await c2.call('save_change', { code: p.code, summary: p.summary })).isError).toBe(true);
    expect(await s.rows('assignments')).toHaveLength(0);

    // Two saves at the same moment: one works. Quote marks and spacing don't matter.
    const both = await Promise.all([1, 2].map(() => c.call('save_change', { code: p.code, summary: p.summary.replace(/"/g, '”') })));
    expect(both.filter((r) => r.structuredContent.saved)).toHaveLength(1);
    const rows = await s.rows('assignments');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ title: 'Lab 2', courseId: s.plsql, semesterId: s.sem, notes: 'Bring the slides', status: 'not_started', dueAt: zonedTime(TZ, 2027, 1, 8, 23, 59), deletedAt: null });

    const again = (await c.call('prepare_assignment', { course: 'PL/SQL', title: 'lab 2' })).structuredContent;
    expect(again.warning).toMatch(/already has/);
    await AiPendingChangeModel.updateMany({}, { $set: { expiresAt: Date.now() - 1 } });
    expect((await c.call('save_change', { code: again.code, summary: again.summary })).structuredContent.error).toMatch(/expired/);
  });

  test('exams, marks and lecture notes', async () => {
    const s = await student('w-kinds');
    const c = await connect(s.auth);
    await c.allow(true).expect(200);
    const save = async (tool: string, args: Record<string, unknown>) => {
      const p = await c.call(tool, args);
      expect(p.structuredContent.error).toBeUndefined();
      const r = await c.call('save_change', { code: p.structuredContent.code, summary: p.structuredContent.summary });
      expect(r.structuredContent.saved).toBe(true);
      return p.structuredContent.summary;
    };
    expect(await save('prepare_exam', { course: 'PL/SQL', type: 'cat', starts: '2027-01-12 14:00', duration_minutes: 90, room: 'B12', topics: ['Cursors', 'Triggers'] })).toBe(
      'Add exam: CAT for PL/SQL (INSY 8311), Tuesday 2027-01-12 14:00, 90 minutes, room B12',
    );
    const [exam] = await s.rows('exams');
    expect(exam).toMatchObject({ type: 'cat', startsAt: zonedTime(TZ, 2027, 1, 12, 14), durationMin: 90, room: 'B12' });
    expect((exam!.topics as { title: string }[]).map((t) => t.title)).toEqual(['Cursors', 'Triggers']);

    await save('prepare_mark', { course: 'PL/SQL', part: 'final', title: 'Final', score: 34, out_of: 40 });
    expect((await s.rows('marks'))[0]).toMatchObject({ component: 'final', title: 'Final', score: 34, outOf: 40 });

    await save('prepare_lecture_notes', { course: 'PL/SQL', title: 'Cursors', topics: ['REF cursors'], notes: '# Cursors\n- OPEN\n  - with **parameters**\n[ ] redo lab', date: '2026-12-01' });
    const [lec] = await s.rows('lectures');
    expect(lec).toMatchObject({ title: 'Cursors', topics: ['REF cursors'], classSessionId: null, at: zonedTime(TZ, 2026, 12, 1, 12) });
    expect((lec!.blocks as { type: string; text: string }[]).map((b) => [b.type, b.text])).toEqual([['h1', 'Cursors'], ['bullet', 'OPEN'], ['bullet', 'with parameters'], ['check', 'redo lab']]);

    const bad: [string, Record<string, unknown>, RegExp][] = [
      ['prepare_assignment', { course: 'programming', title: 'x' }, /several courses/],
      ['prepare_assignment', { course: 'chemistry', title: 'x' }, /No course/],
      ['prepare_assignment', { course: 'Web', title: 'x', due: '2027-02-30' }, /real date/],
      ['prepare_assignment', { course: 'Web', title: 'x', kind: 'pair' }, /kind/],
      ['prepare_exam', { course: 'Web', type: 'cat', starts: '2027-01-12' }, /time is missing/],
      ['prepare_mark', { course: 'Web', part: 'project', score: 5, out_of: 10 }, /Midterm, CAT, Final exam/],
      ['prepare_mark', { course: 'Web', part: 'CAT', score: 12, out_of: 10 }, /between 0/],
      ['prepare_lecture_notes', { course: 'Web', title: 'x', notes: ' \n ' }, /empty/],
    ];
    for (const [tool, args, msg] of bad) expect((await c.call(tool, args)).structuredContent.error).toMatch(msg);
  });

  test('marking done keeps edits made after it was prepared', async () => {
    const s = await student('w-done');
    const c = await connect(s.auth);
    await c.allow(true).expect(200);
    const id = uuidv7();
    await s.push('assignments', assignment(id, s));
    const p = (await c.call('prepare_assignment_done', { assignment: 'cursors' })).structuredContent;
    // Edited on a phone whose clock runs ten minutes fast.
    const edited = Date.now() + 600_000;
    await s.push('assignments', assignment(id, s, { updatedAt: edited, notes: 'Written on the phone', title: 'Lab on cursors (v2)' }));
    expect((await c.call('save_change', { code: p.code, summary: p.summary })).structuredContent.saved).toBe(true);
    const [row] = await s.rows('assignments');
    expect(row).toMatchObject({ id, status: 'done', notes: 'Written on the phone', title: 'Lab on cursors (v2)' });
    expect(row!.updatedAt as number).toBeGreaterThan(edited);
    expect((await c.call('prepare_assignment_done', { assignment: id })).structuredContent.error).toMatch(/already done/);

    // Two with the same name: it has to ask which.
    const [a, b] = [uuidv7(), uuidv7()];
    await s.push('assignments', assignment(a, s, { title: 'Essay' }));
    await s.push('assignments', assignment(b, s, { title: 'Essay' }));
    expect((await c.call('prepare_assignment_done', { assignment: 'Essay' })).structuredContent.error).toContain(a);
    // Deleted before the student said yes: it stays deleted.
    const q = (await c.call('prepare_assignment_done', { assignment: b })).structuredContent;
    await s.push('assignments', assignment(b, s, { title: 'Essay', deletedAt: Date.now(), updatedAt: Date.now() }));
    expect((await c.call('save_change', { code: q.code, summary: q.summary })).structuredContent.error).toMatch(/no longer/);
  });

  test("lecture notes attach to that day's class, once", async () => {
    const s = await student('w-class');
    const c = await connect(s.auth);
    await c.allow(true).expect(200);
    const start = zonedTime(TZ, 2026, 12, 1, 8);
    const userId = (await s.rows('courses'))[0]!.userId as string;
    const cls = uuidv7();
    await ClassSessionModel.create({ ...base(cls), _id: cls, userId, rev: 1, courseId: s.plsql, googleEventId: 'g1', start, end: start + 2 * 3600_000, room: null, sourceCalendarId: 'x' });
    const args = { course: 'PL/SQL', title: 'Cursors', notes: '- OPEN', date: '2026-12-01' };
    const p = (await c.call('prepare_lecture_notes', args)).structuredContent;
    expect(p.warning).toBeUndefined();
    expect((await c.call('save_change', { code: p.code, summary: p.summary })).structuredContent.saved).toBe(true);
    expect((await s.rows('lectures'))[0]).toMatchObject({ classSessionId: cls, at: start });
    // The class is logged now: a second set of notes warns and stays separate.
    const p2 = (await c.call('prepare_lecture_notes', args)).structuredContent;
    expect(p2.warning).toMatch(/already has lecture notes/);
    expect((await c.call('save_change', { code: p2.code, summary: p2.summary })).structuredContent.saved).toBe(true);
    expect((await s.rows('lectures')).map((l) => l.classSessionId).sort()).toEqual([cls, null].sort());
  });

  test('notes text becomes editor blocks', () => {
    const b = textToBlocks('## Joins\n\n1. inner\n- [x] read ch. 4\n> quote\n?? hash joins\nplain 2 - 1\n---');
    expect(b.map((x) => [x.type, x.text])).toEqual([['h2', 'Joins'], ['number', 'inner'], ['check', 'read ch. 4'], ['quote', 'quote'], ['research', 'hash joins'], ['p', 'plain 2 - 1']]);
    expect(b[2]!.done).toBe(true);
  });
});
