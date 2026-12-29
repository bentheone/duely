import { createHash } from 'node:crypto';
import { BadRequestException, HttpException, HttpStatus } from '@nestjs/common';
import jwt from 'jsonwebtoken';
import { uuidv7 } from '@duely/shared';
import type { Request } from 'express';
import { config, webOrigins } from '../config';
import { randomToken, safeEqual, sha256 } from '../common/crypto';
import {
  AiConnectionModel,
  AiPendingChangeModel,
  AiTokenModel,
  OAuthClientModel,
  OAuthCodeModel,
  type AiConnectionDoc,
} from '../db/models';

/**
 * Sign-in for AI apps (Claude, ChatGPT) that connect to Duely's MCP server: OAuth 2.1 with PKCE and
 * dynamic client registration, which is what both apps use for a custom connector. The student
 * approves on Duely's own web app while signed in; the AI app only ever gets Duely tokens that work
 * on /mcp and nowhere else.
 */
// Changes are not an OAuth scope: the student turns them on per AI in Duely (AiConnection.canWrite).
export const AI_SCOPE = 'duely.read';
export const AI_ACCESS_TTL_MS = 60 * 60 * 1000;
export const AI_REFRESH_TTL_MS = 90 * 24 * 3600 * 1000;
const CODE_TTL_MS = 5 * 60 * 1000;
const REQUEST_TTL_S = 15 * 60;

/** Error in the shape OAuth clients expect ({ error, error_description }). */
export class OAuthError extends HttpException {
  constructor(error: string, description: string, status = HttpStatus.BAD_REQUEST) {
    super({ error, error_description: description }, status);
  }
}

/** The API's own public address (behind Vercel: the alias the request came in on). */
export function apiBase(req: Request): string {
  const fixed = process.env.PUBLIC_API_URL?.replace(/\/$/, '');
  if (fixed) return fixed;
  const proto = (req.headers['x-forwarded-proto'] as string | undefined)?.split(',')[0]?.trim() || req.protocol || 'https';
  const host = (req.headers['x-forwarded-host'] as string | undefined)?.split(',')[0]?.trim() || req.headers.host || 'localhost';
  return `${proto}://${host}`;
}

/** Where students approve a connection: the web app (AI_CONNECT_ORIGIN, else the first https web origin). */
export function consentOrigin(): string {
  const fixed = process.env.AI_CONNECT_ORIGIN?.replace(/\/$/, '');
  if (fixed) return fixed;
  const o = webOrigins().find((x) => x.startsWith('https://')) ?? webOrigins()[0];
  if (!o) throw new OAuthError('server_error', 'Duely web app address is not set', HttpStatus.SERVICE_UNAVAILABLE);
  return o;
}

export function metadata(base: string) {
  return {
    issuer: base,
    authorization_endpoint: `${base}/oauth/authorize`,
    token_endpoint: `${base}/oauth/token`,
    registration_endpoint: `${base}/oauth/register`,
    revocation_endpoint: `${base}/oauth/revoke`,
    response_types_supported: ['code'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none'],
    scopes_supported: [AI_SCOPE],
    client_id_metadata_document_supported: true,
  };
}

export function resourceMetadata(base: string) {
  return {
    resource: `${base}/mcp`,
    authorization_servers: [base],
    scopes_supported: [AI_SCOPE],
    bearer_methods_supported: ['header'],
    resource_name: 'Duely',
  };
}

/** Redirect URIs an AI app may register: https, or loopback http for desktop apps. */
function validRedirect(u: unknown): u is string {
  if (typeof u !== 'string' || u.length > 2000) return false;
  try {
    const url = new URL(u);
    if (url.hash) return false;
    if (url.protocol === 'https:') return true;
    return url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  } catch {
    return false;
  }
}

export async function registerClient(body: Record<string, unknown>) {
  const uris = Array.isArray(body.redirect_uris) ? body.redirect_uris : [];
  if (!uris.length || uris.length > 10 || !uris.every(validRedirect))
    throw new OAuthError('invalid_redirect_uri', 'redirect_uris must be https (or loopback http) addresses');
  const auth = body.token_endpoint_auth_method;
  if (auth !== undefined && auth !== 'none')
    throw new OAuthError('invalid_client_metadata', 'Only public clients (token_endpoint_auth_method "none") are supported');
  const name = typeof body.client_name === 'string' && body.client_name.trim() ? body.client_name.trim().slice(0, 80) : 'AI app';
  const id = `duely_client_${randomToken(16)}`;
  const createdAt = Date.now();
  await OAuthClientModel.create({ _id: id, name, redirectUris: uris as string[], createdAt });
  return {
    client_id: id,
    client_id_issued_at: Math.floor(createdAt / 1000),
    client_name: name,
    redirect_uris: uris,
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
    token_endpoint_auth_method: 'none',
  };
}

/** A hostname that resolves to the public internet (no IP literals, no local or private names). */
function publicHost(host: string): boolean {
  const h = host.toLowerCase();
  if (!h.includes('.') || h.endsWith('.local') || h.endsWith('.internal') || h === 'localhost') return false;
  if (/^[\d.]+$/.test(h) || h.startsWith('[')) return false;
  return true;
}

/**
 * The AI app behind a client_id: one that registered itself, or (Client ID Metadata Documents) an
 * https address that publishes the app's name and redirect addresses, read once and kept.
 */
export async function resolveClient(clientId: string | null) {
  if (!clientId) return null;
  const known = await OAuthClientModel.findById(clientId).lean();
  if (known && (!clientId.startsWith('https://') || Date.now() - known.createdAt < 24 * 3600 * 1000)) return known;
  if (!clientId.startsWith('https://') || clientId.length > 500) return known;
  let url: URL;
  try {
    url = new URL(clientId);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.port || !publicHost(url.hostname) || url.pathname === '/') return known;
  try {
    const r = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(5000), headers: { Accept: 'application/json' } });
    if (!r.ok) return known;
    const text = await r.text();
    if (text.length > 20_000) return known;
    const doc = JSON.parse(text) as Record<string, unknown>;
    const uris = Array.isArray(doc.redirect_uris) ? doc.redirect_uris : [];
    if (doc.client_id !== clientId || !uris.length || uris.length > 10 || !uris.every(validRedirect)) return known;
    const name = typeof doc.client_name === 'string' && doc.client_name.trim() ? doc.client_name.trim().slice(0, 80) : url.hostname;
    const row = { _id: clientId, name, redirectUris: uris as string[], createdAt: Date.now() };
    await OAuthClientModel.updateOne({ _id: clientId }, { $set: row }, { upsert: true });
    return row;
  } catch {
    return known;
  }
}

export interface AuthorizeRequest {
  clientId: string;
  clientName: string;
  redirectUri: string;
  state: string | null;
  codeChallenge: string;
  resource: string | null;
}

/** Checks an /oauth/authorize request and seals it for the consent page (so it can't be altered). */
export async function sealAuthorize(q: Record<string, unknown>): Promise<{ sealed: string; req: AuthorizeRequest }> {
  const s = (k: string) => (typeof q[k] === 'string' ? (q[k] as string) : null);
  const clientId = s('client_id');
  const redirectUri = s('redirect_uri');
  const client = await resolveClient(clientId);
  if (!client) throw new OAuthError('invalid_client', 'Unknown client_id');
  if (!redirectUri || !client.redirectUris.includes(redirectUri))
    throw new OAuthError('invalid_request', 'redirect_uri is not registered for this client');
  if (s('response_type') !== 'code') throw new OAuthError('unsupported_response_type', 'Only response_type=code');
  const challenge = s('code_challenge');
  if (!challenge || s('code_challenge_method') !== 'S256' || !/^[A-Za-z0-9_-]{43,128}$/.test(challenge))
    throw new OAuthError('invalid_request', 'PKCE with code_challenge_method=S256 is required');
  const req: AuthorizeRequest = {
    clientId: client._id,
    clientName: client.name,
    redirectUri,
    state: s('state'),
    codeChallenge: challenge,
    resource: s('resource'),
  };
  const sealed = jwt.sign({ typ: 'ai_authorize', ...req }, config().jwtSecret, { expiresIn: REQUEST_TTL_S, algorithm: 'HS256' });
  return { sealed, req };
}

export function openSealed(sealed: string): AuthorizeRequest {
  try {
    const p = jwt.verify(sealed, config().jwtSecret, { algorithms: ['HS256'] }) as jwt.JwtPayload & AuthorizeRequest;
    if (p.typ !== 'ai_authorize') throw new Error('bad type');
    const { clientId, clientName, redirectUri, state, codeChallenge, resource } = p;
    return { clientId, clientName, redirectUri, state, codeChallenge, resource };
  } catch {
    throw new BadRequestException('This connection request has expired. Start again from your AI app.');
  }
}

function withParams(uri: string, params: Record<string, string | null>): string {
  const url = new URL(uri);
  for (const [k, v] of Object.entries(params)) if (v != null) url.searchParams.set(k, v);
  return url.toString();
}

/** The student said yes: a one-time code goes back to the AI app. */
export async function approve(userId: string, sealed: string): Promise<{ redirect: string }> {
  const r = openSealed(sealed);
  const code = randomToken(32);
  await OAuthCodeModel.create({
    _id: sha256(code),
    clientId: r.clientId,
    userId,
    redirectUri: r.redirectUri,
    codeChallenge: r.codeChallenge,
    resource: r.resource,
    expiresAt: Date.now() + CODE_TTL_MS,
    usedAt: null,
  });
  return { redirect: withParams(r.redirectUri, { code, state: r.state }) };
}

export function deny(sealed: string): { redirect: string } {
  const r = openSealed(sealed);
  return { redirect: withParams(r.redirectUri, { error: 'access_denied', error_description: 'The student did not allow access', state: r.state }) };
}

function pkceOk(verifier: string, challenge: string): boolean {
  if (!/^[A-Za-z0-9._~-]{43,128}$/.test(verifier)) return false;
  return safeEqual(createHash('sha256').update(verifier).digest('base64url'), challenge);
}

async function mint(conn: Pick<AiConnectionDoc, '_id' | 'userId'>) {
  const access = `duely_ai_${randomToken(32)}`;
  const refresh = `duely_air_${randomToken(32)}`;
  const now = Date.now();
  await AiTokenModel.insertMany([
    { _id: sha256(access), kind: 'access', connectionId: conn._id, userId: conn.userId, expiresAt: now + AI_ACCESS_TTL_MS, usedAt: null },
    { _id: sha256(refresh), kind: 'refresh', connectionId: conn._id, userId: conn.userId, expiresAt: now + AI_REFRESH_TTL_MS, usedAt: null },
  ]);
  return { access_token: access, token_type: 'Bearer', expires_in: AI_ACCESS_TTL_MS / 1000, refresh_token: refresh, scope: AI_SCOPE };
}

export async function token(body: Record<string, unknown>) {
  const s = (k: string) => (typeof body[k] === 'string' ? (body[k] as string) : '');
  const grant = s('grant_type');
  if (grant === 'authorization_code') {
    const row = await OAuthCodeModel.findOneAndUpdate(
      { _id: sha256(s('code')), usedAt: null },
      { $set: { usedAt: Date.now() } },
    ).lean();
    if (!row || row.expiresAt < Date.now() || row.clientId !== s('client_id') || row.redirectUri !== s('redirect_uri'))
      throw new OAuthError('invalid_grant', 'The code is invalid, expired or already used');
    if (!pkceOk(s('code_verifier'), row.codeChallenge)) throw new OAuthError('invalid_grant', 'PKCE check failed');
    const client = await OAuthClientModel.findById(row.clientId).lean();
    const conn = await AiConnectionModel.create({
      _id: uuidv7(),
      userId: row.userId,
      clientId: row.clientId,
      clientName: client?.name ?? 'AI app',
      createdAt: Date.now(),
      lastUsedAt: null,
      revokedAt: null,
      canWrite: false,
    });
    return mint(conn);
  }
  if (grant === 'refresh_token') {
    const hash = sha256(s('refresh_token'));
    const row = await AiTokenModel.findOneAndUpdate(
      { _id: hash, kind: 'refresh', usedAt: null },
      { $set: { usedAt: Date.now() } },
    ).lean();
    if (!row) {
      // A refresh token used twice: someone else may hold it, so the connection ends.
      const reused = await AiTokenModel.findById(hash).lean();
      if (reused) await revokeConnection(reused.userId, reused.connectionId);
      throw new OAuthError('invalid_grant', 'Refresh token is invalid or already used');
    }
    const conn = await AiConnectionModel.findOne({ _id: row.connectionId, revokedAt: null }).lean();
    if (!conn || row.expiresAt < Date.now()) throw new OAuthError('invalid_grant', 'This connection was disconnected');
    if (s('client_id') && s('client_id') !== conn.clientId) throw new OAuthError('invalid_grant', 'Wrong client');
    return mint(conn);
  }
  throw new OAuthError('unsupported_grant_type', 'Use authorization_code or refresh_token');
}

/** The student (or the AI app) ends a connection: every token it holds stops working. */
export async function revokeConnection(userId: string, connectionId: string): Promise<boolean> {
  const r = await AiConnectionModel.updateOne({ _id: connectionId, userId, revokedAt: null }, { $set: { revokedAt: Date.now() } });
  await AiTokenModel.deleteMany({ connectionId });
  await AiPendingChangeModel.deleteMany({ connectionId });
  return r.modifiedCount > 0;
}

export async function revokeToken(raw: string): Promise<void> {
  const row = await AiTokenModel.findById(sha256(raw)).lean();
  if (row) await revokeConnection(row.userId, row.connectionId);
}

/** The user behind an AI access token, or null. */
export async function verifyAiToken(raw: string): Promise<{ userId: string; connectionId: string; canWrite: boolean } | null> {
  if (!raw.startsWith('duely_ai_')) return null;
  const row = await AiTokenModel.findOne({ _id: sha256(raw), kind: 'access' }).lean();
  if (!row || row.expiresAt < Date.now()) return null;
  const conn = await AiConnectionModel.findOneAndUpdate(
    { _id: row.connectionId, revokedAt: null },
    { $set: { lastUsedAt: Date.now() } },
  ).lean();
  return conn ? { userId: row.userId, connectionId: conn._id, canWrite: conn.canWrite === true } : null;
}

export async function listConnections(userId: string) {
  const rows = await AiConnectionModel.find({ userId, revokedAt: null }).sort({ createdAt: -1 }).lean();
  return rows.map((c) => ({ id: c._id, name: c.clientName, createdAt: c.createdAt, lastUsedAt: c.lastUsedAt, canWrite: c.canWrite === true }));
}

/** The student lets one AI app add things, or stops it (changes it prepared are dropped). */
export async function setCanWrite(userId: string, connectionId: string, canWrite: boolean): Promise<boolean> {
  const r = await AiConnectionModel.updateOne({ _id: connectionId, userId, revokedAt: null }, { $set: { canWrite } });
  if (r.matchedCount && !canWrite) await AiPendingChangeModel.deleteMany({ connectionId });
  return r.matchedCount > 0;
}
