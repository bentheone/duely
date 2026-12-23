import { BadRequestException } from '@nestjs/common';
import { webOrigins } from '../config';

export const WEB_OAUTH_CALLBACK_PATH = '/oauth-callback';

/**
 * Web/desktop sign-in redirect: only `<origin>/oauth-callback` for an origin in WEB_ORIGINS, so a
 * code can't be exchanged for a page we don't serve.
 */
export function allowedRedirectUri(uri: string | undefined): string {
  let url: URL;
  try {
    url = new URL(uri ?? '');
  } catch {
    throw new BadRequestException('Invalid redirect URI');
  }
  if (
    url.pathname !== WEB_OAUTH_CALLBACK_PATH ||
    url.search ||
    url.hash ||
    !webOrigins().includes(url.origin)
  ) {
    throw new BadRequestException('Redirect URI not allowed');
  }
  return `${url.origin}${WEB_OAUTH_CALLBACK_PATH}`;
}
