import { Body, Controller, Delete, Get, Header, HttpCode, NotFoundException, Param, Patch, Post, Query, Req, Res } from '@nestjs/common';
import { SkipThrottle, Throttle } from '@nestjs/throttler';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { CurrentUser, Public, ZodPipe, type AuthedUser } from '../common/http';
import {
  apiBase,
  approve,
  consentOrigin,
  deny,
  listConnections,
  metadata,
  OAuthError,
  openSealed,
  registerClient,
  resourceMetadata,
  revokeConnection,
  revokeToken,
  sealAuthorize,
  setCanWrite,
  token,
} from './oauth';

/** Discovery documents AI apps read to find how to sign in (RFC 8414, RFC 9728). */
@Public()
@Controller('.well-known')
export class AiDiscoveryController {
  @Get('oauth-authorization-server')
  as(@Req() req: Request) {
    return metadata(apiBase(req));
  }

  @Get('oauth-authorization-server/mcp')
  asMcp(@Req() req: Request) {
    return metadata(apiBase(req));
  }

  @Get('oauth-protected-resource')
  pr(@Req() req: Request) {
    return resourceMetadata(apiBase(req));
  }

  @Get('oauth-protected-resource/mcp')
  prMcp(@Req() req: Request) {
    return resourceMetadata(apiBase(req));
  }
}

/** OAuth for the AI connector: registration, the consent hand-off, tokens and revocation. */
@Controller('oauth')
export class OAuthController {
  @Public()
  @Post('register')
  @HttpCode(201)
  @Throttle({ default: { ttl: 60_000, limit: 120 } })
  @Header('Cache-Control', 'no-store')
  register(@Body() body: Record<string, unknown>) {
    return registerClient(body ?? {});
  }

  /** The AI app sends the browser here; Duely's web app asks the student to allow it. */
  @Public()
  @Get('authorize')
  async authorize(@Query() q: Record<string, unknown>, @Res() res: Response) {
    try {
      const { sealed } = await sealAuthorize(q);
      res.redirect(302, `${consentOrigin()}/connect-ai?request=${encodeURIComponent(sealed)}`);
    } catch (e) {
      // Without a valid client and redirect_uri there is nowhere safe to send the error.
      const body = e instanceof OAuthError ? e.getResponse() : { error: 'invalid_request' };
      res.status(400).json(body);
    }
  }

  /** For the consent page: who is asking (shown before the student decides). */
  @Get('request')
  request(@Query('request') sealed: string) {
    const r = openSealed(sealed ?? '');
    let host = '';
    try {
      host = new URL(r.redirectUri).host;
    } catch {
      host = '';
    }
    return { clientName: r.clientName, redirectHost: host };
  }

  @Post('approve')
  @HttpCode(200)
  approve(@CurrentUser() u: AuthedUser, @Body('request') sealed: string) {
    return approve(u.userId, sealed ?? '');
  }

  @Post('deny')
  @HttpCode(200)
  deny(@Body('request') sealed: string) {
    return deny(sealed ?? '');
  }

  @Public()
  @Post('token')
  @HttpCode(200)
  // AI apps exchange codes from shared servers; codes and refresh tokens are single-use and long.
  @SkipThrottle()
  @Header('Cache-Control', 'no-store')
  token(@Body() body: Record<string, unknown>) {
    return token(body ?? {});
  }

  @Public()
  @Post('revoke')
  @HttpCode(200)
  async revoke(@Body('token') raw: string) {
    if (typeof raw === 'string' && raw) await revokeToken(raw);
    return {};
  }
}

const ConnectionPatch = z.object({ canWrite: z.boolean() });

/** The student's connected AI apps (Settings → Connect your AI). */
@Controller('ai/connections')
export class AiConnectionsController {
  @Get()
  list(@CurrentUser() u: AuthedUser) {
    return listConnections(u.userId);
  }

  /** Let this AI add things (off until the student turns it on; an AI's own token can't call this). */
  @Patch(':id')
  async patch(
    @CurrentUser() u: AuthedUser,
    @Param('id') id: string,
    @Body(new ZodPipe(ConnectionPatch)) body: z.infer<typeof ConnectionPatch>,
  ) {
    if (!(await setCanWrite(u.userId, id, body.canWrite))) throw new NotFoundException('Connection not found');
    return { ok: true };
  }

  @Delete(':id')
  async remove(@CurrentUser() u: AuthedUser, @Param('id') id: string) {
    if (!(await revokeConnection(u.userId, id))) throw new NotFoundException('Connection not found');
    return { ok: true };
  }
}
