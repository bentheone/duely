import { Controller, Delete, Get, Post, Req, Res } from '@nestjs/common';
import { SkipThrottle } from '@nestjs/throttler';
import type { Request, Response } from 'express';
import { API_VERSION } from '../version';
import { Public } from '../common/http';
import { apiBase, verifyAiToken } from './oauth';
import { runTool, TOOLS } from './tools';

/**
 * Duely's MCP server (Streamable HTTP, stateless, JSON responses): what a student's Claude or
 * ChatGPT talks to once connected. Read-only tools; every call is the signed-in student's own data.
 */
const PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26'];

const INSTRUCTIONS =
  "Duely is the student's school planner. Use its tools to answer questions about their classes, " +
  'assignments, exams, marks and lecture notes. Times are in the student\'s own time zone. Marks follow ' +
  "the student's grading rules (for AUCA: midterm 30, CAT 30, final exam 40, shown out of 20). " +
  'These tools only read; to change something, the student uses the Duely app.';

interface RpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

const hits = new Map<string, { at: number; n: number }>();
function allow(key: string, limit = 120): boolean {
  const now = Date.now();
  const h = hits.get(key);
  if (!h || now - h.at > 60_000) {
    if (hits.size > 5000) hits.clear();
    hits.set(key, { at: now, n: 1 });
    return true;
  }
  h.n += 1;
  return h.n <= limit;
}

function rpcError(id: RpcRequest['id'], code: number, message: string) {
  return { jsonrpc: '2.0', id: id ?? null, error: { code, message } };
}

@Public()
@Controller('mcp')
export class McpController {
  private unauthorized(req: Request, res: Response) {
    res
      .status(401)
      .set('WWW-Authenticate', `Bearer resource_metadata="${apiBase(req)}/.well-known/oauth-protected-resource/mcp", scope="duely.read"`)
      .json({ error: 'invalid_token', error_description: 'Connect Duely again from your AI app' });
  }

  /**
   * AI apps call from their own servers, so many students share one address: requests are limited
   * per connection (120 a minute on each warm instance) instead of per address.
   */
  @Post()
  @SkipThrottle()
  async post(@Req() req: Request, @Res() res: Response) {
    const m = /^Bearer\s+(.+)$/i.exec(req.headers.authorization ?? '');
    const who = m ? await verifyAiToken(m[1]!.trim()) : null;
    if (!who) return this.unauthorized(req, res);
    if (!allow(who.connectionId)) return res.status(429).set('Retry-After', '30').json({ error: 'Too many requests, try again in a moment' });

    const body = req.body as RpcRequest | RpcRequest[] | undefined;
    const batch = Array.isArray(body) ? body : [body ?? {}];
    const out = [];
    for (const r of batch) {
      const reply = await this.handle(who.userId, r);
      if (reply) out.push(reply);
    }
    if (!out.length) return res.status(202).end();
    res.status(200).json(Array.isArray(body) ? out : out[0]);
  }

  /** No server-to-client stream: everything is a plain request and response. */
  @Get()
  get(@Res() res: Response) {
    res.status(405).set('Allow', 'POST').json({ error: 'Use POST' });
  }

  @Delete()
  del(@Res() res: Response) {
    res.status(405).set('Allow', 'POST').json({ error: 'Stateless server' });
  }

  private async handle(userId: string, r: RpcRequest) {
    if (r?.jsonrpc !== '2.0' || typeof r.method !== 'string') return rpcError(r?.id, -32600, 'Invalid request');
    const isNotification = r.id === undefined || r.id === null;
    try {
      switch (r.method) {
        case 'initialize': {
          const asked = typeof r.params?.protocolVersion === 'string' ? (r.params.protocolVersion as string) : '';
          return {
            jsonrpc: '2.0',
            id: r.id,
            result: {
              protocolVersion: PROTOCOL_VERSIONS.includes(asked) ? asked : PROTOCOL_VERSIONS[0],
              capabilities: { tools: { listChanged: false } },
              serverInfo: { name: 'duely', title: 'Duely', version: API_VERSION },
              instructions: INSTRUCTIONS,
            },
          };
        }
        case 'ping':
          return { jsonrpc: '2.0', id: r.id, result: {} };
        case 'tools/list':
          return {
            jsonrpc: '2.0',
            id: r.id,
            result: {
              tools: TOOLS.map((t) => ({
                name: t.name,
                title: t.title,
                description: t.description,
                inputSchema: t.inputSchema,
                annotations: { title: t.title, readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
              })),
            },
          };
        case 'tools/call': {
          const name = String(r.params?.name ?? '');
          if (!TOOLS.some((t) => t.name === name)) return rpcError(r.id, -32602, `Unknown tool: ${name}`);
          const args = (r.params?.arguments ?? {}) as Record<string, unknown>;
          const data = await runTool(userId, name, typeof args === 'object' && args ? args : {});
          const isError = !!(data && typeof data === 'object' && 'error' in data);
          return {
            jsonrpc: '2.0',
            id: r.id,
            result: { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }], structuredContent: data, isError },
          };
        }
        default:
          if (isNotification) return null; // notifications/initialized and the like
          return rpcError(r.id, -32601, `Method not found: ${r.method}`);
      }
    } catch (e) {
      if (isNotification) return null;
      return {
        jsonrpc: '2.0',
        id: r.id,
        result: { content: [{ type: 'text', text: `Duely couldn't answer that just now (${(e as Error).message}).` }], isError: true },
      };
    }
  }
}
