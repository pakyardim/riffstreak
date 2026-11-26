import type { IncomingMessage, ServerResponse } from 'node:http';
import { isIP } from 'node:net';

import { ValidationPipe } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';

import { UnstorableInputFilter } from './common/unstorable-input.filter';

export const GLOBAL_PREFIX = 'api';

/**
 * Session reports (per-note results of every loop pass) can be large; song files go through
 * multipart instead. 25 MB holds roughly 90k uncompacted results.
 */
export const BODY_LIMIT = '25mb';

/**
 * Browser origins of the desktop app: the Vite dev server and the Tauri webview
 * (macOS / Linux: tauri://localhost, Windows: http(s)://tauri.localhost).
 * Override with CORS_ORIGINS (comma-separated exact origins).
 */
export const DEFAULT_CORS_ORIGINS: readonly string[] = [
  'http://localhost:4200',
  'http://127.0.0.1:4200',
  'tauri://localhost',
  'http://tauri.localhost',
  'https://tauri.localhost',
];

/** api-hub has no authentication, so by default it only accepts connections from this machine. */
export const DEFAULT_LISTEN_HOST = '127.0.0.1';

export interface HttpSecurityOptions {
  /** Exact browser origins allowed to call the API. Requests from any other origin get 403. */
  corsOrigins: readonly string[];
  /**
   * Reject requests whose Host header is not a loopback name (403). Blocks DNS rebinding, which
   * would otherwise let any website talk to the local API as if it were same-origin.
   */
  loopbackHostsOnly: boolean;
}

/** CORS_ORIGINS -> allowed origins; unset or blank keeps DEFAULT_CORS_ORIGINS. */
export function parseCorsOrigins(raw: string | undefined): string[] {
  const origins = (raw ?? '')
    .split(',')
    .map((origin) => origin.trim().replace(/\/+$/, ''))
    .filter((origin) => origin.length > 0);
  return origins.length > 0 ? [...new Set(origins)] : [...DEFAULT_CORS_ORIGINS];
}

/** HOST -> interface to listen on; unset or blank = loopback only. */
export function resolveListenHost(raw: string | undefined): string {
  return raw?.trim() || DEFAULT_LISTEN_HOST;
}

/** localhost, 127.0.0.0/8 and ::1 (brackets optional). */
export function isLoopbackHostname(hostname: string): boolean {
  const name = hostname
    .trim()
    .toLowerCase()
    .replace(/^\[(.*)\]$/, '$1')
    .replace(/\.$/, '');
  if (name === 'localhost') {
    return true;
  }
  if (isIP(name) === 4) {
    return name.startsWith('127.');
  }
  return isIP(name) === 6 && (name === '::1' || name === '0:0:0:0:0:0:0:1');
}

export function httpSecurityOptionsFromEnv(
  env: Record<string, string | undefined> = process.env
): HttpSecurityOptions {
  return {
    corsOrigins: parseCorsOrigins(env['CORS_ORIGINS']),
    // Only when listening on loopback: HOST=0.0.0.0 deliberately exposes the API on the network.
    loopbackHostsOnly: isLoopbackHostname(resolveListenHost(env['HOST'])),
  };
}

/** Host header without the port ("localhost:3000" -> "localhost", "[::1]:3000" -> "[::1]"). */
function hostHeaderName(host: string): string {
  if (host.startsWith('[')) {
    const end = host.indexOf(']');
    return end === -1 ? host : host.slice(0, end + 1);
  }
  const colon = host.indexOf(':');
  return colon === -1 ? host : host.slice(0, colon);
}

function sendForbidden(res: ServerResponse, message: string): void {
  res.statusCode = 403;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(JSON.stringify({ statusCode: 403, message, error: 'Forbidden' }));
}

type Middleware = (req: IncomingMessage, res: ServerResponse, next: () => void) => void;

/**
 * Runs before CORS, body parsing and routing. CORS alone only stops a foreign page from reading
 * responses; it does not stop "simple" cross-site requests (a multipart form POST to /songs) from
 * being processed, so requests that carry a foreign Origin are refused outright.
 * Requests without an Origin header (curl, server-side clients) are allowed.
 */
function requestGuard(options: HttpSecurityOptions): Middleware {
  const allowedOrigins = new Set(options.corsOrigins);
  return (req, res, next) => {
    const host = req.headers.host;
    if (options.loopbackHostsOnly && host && !isLoopbackHostname(hostHeaderName(host))) {
      sendForbidden(res, 'Host not allowed');
      return;
    }
    const origin = req.headers.origin;
    if (origin !== undefined && !allowedOrigins.has(origin)) {
      sendForbidden(res, 'Origin not allowed');
      return;
    }
    next();
  };
}

/**
 * Applies the HTTP setup shared by `main.ts` and the HTTP-level tests.
 * The app must be created with `{ bodyParser: false }` so these parsers (with the raised
 * limit) are the only ones registered.
 */
export function configureApp(
  app: NestExpressApplication,
  security: HttpSecurityOptions = httpSecurityOptionsFromEnv()
): NestExpressApplication {
  app.setGlobalPrefix(GLOBAL_PREFIX);
  app.use(requestGuard(security));
  app.enableCors({ origin: [...security.corsOrigins], exposedHeaders: ['Content-Disposition'] });
  app.useBodyParser('json', { limit: BODY_LIMIT });
  app.useBodyParser('urlencoded', { limit: BODY_LIMIT, extended: true });
  app.useGlobalPipes(new ValidationPipe({ transform: true }));
  app.useGlobalFilters(new UnstorableInputFilter(app.getHttpAdapter()));
  return app;
}
