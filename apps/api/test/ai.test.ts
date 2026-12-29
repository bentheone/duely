import { createHash, randomBytes } from 'node:crypto';
import { uuidv7 } from '@duely/shared';
import { base, setup, teardown, type TestCtx } from './helpers';

/** The AI connector: discovery → registration → consent → PKCE token → MCP tools → refresh → disconnect. */
let ctx: TestCtx;
beforeAll(async () => {
  process.env.AI_CONNECT_ORIGIN = 'https://web.duely.test';
  // Each supertest request runs on a new port, so the API's own address is fixed here.
  process.env.PUBLIC_API_URL = 'https://api.duely.test';
  ctx = await setup();
});
afterAll(async () => {
  await teardown(ctx);
  delete process.env.PUBLIC_API_URL;
  delete process.env.AI_CONNECT_ORIGIN;
});

const pkce = () => {
  const verifier = randomBytes(32).toString('base64url');
  return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') };
};

describe('AI connector', () => {
  test('a student connects their AI, it reads their Duely, and they can disconnect it', async () => {
    const t = await ctx.signIn('aiuser');
    const auth = { Authorization: `Bearer ${t.accessToken}` };
    const now = Date.now();
    const semId = uuidv7();
    const cid = uuidv7();
    await ctx
      .http()
      .post('/sync/push')
      .set(auth)
      .send({
        changes: [
          { table: 'semesters', record: { ...base(semId, now), name: 'Fall 2026', startsOn: '2026-09-01', endsOn: '2026-12-20', status: 'active' } },
          {
            table: 'courses',
            record: { ...base(cid, now), semesterId: semId, code: 'INSY 8311', title: 'Database Programming', shortName: 'PL/SQL', color: '#EA580C', status: 'active', matchRules: [], credits: 4, category: 'major' },
          },
          {
            table: 'assignments',
            record: { ...base(uuidv7(), now), courseId: cid, semesterId: semId, title: 'Lab on cursors', notes: '', links: [], dueAt: now + 3600_000, kind: 'individual', submission: 'moodle', status: 'not_started', progressMode: 'auto' },
          },
          { table: 'marks', record: { ...base(uuidv7(), now), courseId: cid, semesterId: semId, component: 'midterm', title: 'Midterm', score: 24, outOf: 30, at: null } },
          {
            table: 'lectures',
            record: { ...base(uuidv7(), now), courseId: cid, semesterId: semId, classSessionId: null, at: now - 86400_000, title: 'Cursors', topics: ['REF cursors'], blocks: [{ id: 'b', type: 'bullet', text: 'OPEN FETCH CLOSE' }] },
          },
        ],
      })
      .expect(200);

    // Discovery: /mcp without a token points to how to sign in.
    const un = await ctx.http().post('/mcp').send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }).expect(401);
    expect(un.headers['www-authenticate']).toContain('resource_metadata="https://api.duely.test/.well-known/oauth-protected-resource/mcp"');
    // A Duely app token is not an AI token.
    await ctx.http().post('/mcp').set(auth).send({ jsonrpc: '2.0', id: 1, method: 'ping' }).expect(401);
    const pr = await ctx.http().get('/.well-known/oauth-protected-resource/mcp').expect(200);
    expect(pr.body).toMatchObject({ resource: 'https://api.duely.test/mcp', authorization_servers: ['https://api.duely.test'] });
    const as = await ctx.http().get('/.well-known/oauth-authorization-server').expect(200);
    expect(as.body).toMatchObject({ issuer: 'https://api.duely.test', token_endpoint: 'https://api.duely.test/oauth/token', code_challenge_methods_supported: ['S256'] });

    // Registration.
    await ctx.http().post('/oauth/register').send({ client_name: 'Bad', redirect_uris: ['http://evil.example/cb'] }).expect(400);
    const reg = await ctx.http().post('/oauth/register').send({ client_name: 'Claude', redirect_uris: ['https://claude.ai/api/mcp/auth_callback'] }).expect(201);
    const clientId = reg.body.client_id as string;
    const redirect = 'https://claude.ai/api/mcp/auth_callback';

    // Authorize → Duely's consent page.
    const p = pkce();
    const q = new URLSearchParams({ response_type: 'code', client_id: clientId, redirect_uri: redirect, code_challenge: p.challenge, code_challenge_method: 'S256', state: 'xyz' });
    await ctx.http().get(`/oauth/authorize?${q.toString().replace('S256', 'plain')}`).expect(400);
    await ctx.http().get(`/oauth/authorize?${q.toString().replace(encodeURIComponent(redirect), encodeURIComponent('https://evil.example/cb'))}`).expect(400);
    const az = await ctx.http().get(`/oauth/authorize?${q}`).expect(302);
    const consent = new URL(az.headers.location as string);
    expect(consent.origin + consent.pathname).toBe('https://web.duely.test/connect-ai');
    const sealed = consent.searchParams.get('request')!;
    const info = await ctx.http().get(`/oauth/request?request=${encodeURIComponent(sealed)}`).set(auth).expect(200);
    expect(info.body).toEqual({ clientName: 'Claude', redirectHost: 'claude.ai' });

    // Deny sends access_denied back; approve sends a code.
    const no = await ctx.http().post('/oauth/deny').set(auth).send({ request: sealed }).expect(200);
    expect(new URL(no.body.redirect).searchParams.get('error')).toBe('access_denied');
    await ctx.http().post('/oauth/approve').send({ request: sealed }).expect(401);
    const yes = await ctx.http().post('/oauth/approve').set(auth).send({ request: sealed }).expect(200);
    const back = new URL(yes.body.redirect);
    expect(back.origin + back.pathname).toBe(redirect);
    expect(back.searchParams.get('state')).toBe('xyz');
    const code = back.searchParams.get('code')!;

    // Token: PKCE must match; the code works once.
    const form = (o: Record<string, string>) => new URLSearchParams(o).toString();
    await ctx.http().post('/oauth/token').type('form').send(form({ grant_type: 'authorization_code', code, client_id: clientId, redirect_uri: redirect, code_verifier: pkce().verifier })).expect(400);
    // The failed try used the code up, so the student approves again.
    const yes2 = await ctx.http().post('/oauth/approve').set(auth).send({ request: sealed }).expect(200);
    const code2 = new URL(yes2.body.redirect).searchParams.get('code')!;
    const tok = await ctx.http().post('/oauth/token').type('form').send(form({ grant_type: 'authorization_code', code: code2, client_id: clientId, redirect_uri: redirect, code_verifier: p.verifier })).expect(200);
    expect(tok.body).toMatchObject({ token_type: 'Bearer', scope: 'duely.read' });
    await ctx.http().post('/oauth/token').type('form').send(form({ grant_type: 'authorization_code', code: code2, client_id: clientId, redirect_uri: redirect, code_verifier: p.verifier })).expect(400);
    const ai = { Authorization: `Bearer ${tok.body.access_token}` };
    // The AI token works on /mcp only.
    await ctx.http().get('/me').set(ai).expect(401);

    // MCP.
    const rpc = async (method: string, params: Record<string, unknown> = {}, id: number | null = 1) =>
      (await ctx.http().post('/mcp').set(ai).send({ jsonrpc: '2.0', ...(id === null ? {} : { id }), method, params })).body;
    const init = await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
    expect(init.result).toMatchObject({ protocolVersion: '2025-06-18', serverInfo: { name: 'duely' }, capabilities: { tools: {} } });
    const note = await ctx.http().post('/mcp').set(ai).send({ jsonrpc: '2.0', method: 'notifications/initialized' });
    expect(note.status).toBe(202);
    const list = await rpc('tools/list');
    const names = list.result.tools.map((x: { name: string }) => x.name);
    expect(names).toEqual(expect.arrayContaining(['get_schedule', 'list_courses', 'list_assignments', 'list_exams', 'get_grades', 'get_transcript', 'search_notes', 'get_attendance']));
    // Only saving changes anything, so it is the one tool the AI app asks approval for.
    expect(list.result.tools.filter((x: { annotations: { readOnlyHint: boolean } }) => !x.annotations.readOnlyHint).map((x: { name: string }) => x.name)).toEqual(['save_change']);
    const call = async (name: string, args: Record<string, unknown> = {}) => (await rpc('tools/call', { name, arguments: args })).result;
    const courses = await call('list_courses');
    expect(courses.structuredContent.courses[0]).toMatchObject({ name: 'PL/SQL', code: 'INSY 8311', credits: 4, type: 'major' });
    const todo = await call('list_assignments', { course: 'pl/sql' });
    expect(todo.structuredContent.assignments[0]).toMatchObject({ title: 'Lab on cursors', course: 'PL/SQL (INSY 8311)', status: 'not_started' });
    expect((await call('list_assignments', { course: 'chemistry' })).isError).toBe(true);
    const grades = await call('get_grades');
    const g = grades.structuredContent.courses[0];
    expect(g.parts.find((x: { part: string }) => x.part === 'Midterm').points).toBe(24);
    expect(g.markSoFar).toBe(16); // 24/30 on the 30 points marked → 16 of 20
    const notes = await call('search_notes', { query: 'fetch' });
    expect(notes.structuredContent.lectures[0]).toMatchObject({ title: 'Cursors', notes: '- OPEN FETCH CLOSE' });
    expect((await rpc('tools/call', { name: 'delete_everything' })).error.code).toBe(-32602);
    expect((await call('get_schedule', { days: 2 })).structuredContent.items.some((x: { kind: string }) => x.kind === 'assignment due')).toBe(true);

    // Refresh rotates; reusing an old refresh token ends the connection.
    const r1 = await ctx.http().post('/oauth/token').type('form').send(form({ grant_type: 'refresh_token', refresh_token: tok.body.refresh_token, client_id: clientId })).expect(200);
    await ctx.http().post('/mcp').set({ Authorization: `Bearer ${r1.body.access_token}` }).send({ jsonrpc: '2.0', id: 2, method: 'ping' }).expect(200);
    await ctx.http().post('/oauth/token').type('form').send(form({ grant_type: 'refresh_token', refresh_token: tok.body.refresh_token, client_id: clientId })).expect(400);
    await ctx.http().post('/mcp').set({ Authorization: `Bearer ${r1.body.access_token}` }).send({ jsonrpc: '2.0', id: 3, method: 'ping' }).expect(401);

    // Connect again, then disconnect from Settings.
    const yes3 = await ctx.http().post('/oauth/approve').set(auth).send({ request: sealed }).expect(200);
    const tok3 = await ctx
      .http()
      .post('/oauth/token')
      .send({ grant_type: 'authorization_code', code: new URL(yes3.body.redirect).searchParams.get('code'), client_id: clientId, redirect_uri: redirect, code_verifier: p.verifier })
      .expect(200);
    const conns = await ctx.http().get('/ai/connections').set(auth).expect(200);
    expect(conns.body).toHaveLength(1);
    expect(conns.body[0]).toMatchObject({ name: 'Claude' });
    const other = await ctx.signIn('aiother');
    await ctx.http().delete(`/ai/connections/${conns.body[0].id}`).set({ Authorization: `Bearer ${other.accessToken}` }).expect(404);
    await ctx.http().delete(`/ai/connections/${conns.body[0].id}`).set(auth).expect(200);
    await ctx.http().post('/mcp').set({ Authorization: `Bearer ${tok3.body.access_token}` }).send({ jsonrpc: '2.0', id: 4, method: 'ping' }).expect(401);
    expect((await ctx.http().get('/ai/connections').set(auth).expect(200)).body).toHaveLength(0);
  });
});
