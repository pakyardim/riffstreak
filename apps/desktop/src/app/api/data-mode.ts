/**
 * Where songs and practice history live, chosen at build time:
 * - `local` (default): a SQLite file in the app's data folder. Needs no services; the build
 *   shared on GitHub Releases uses this.
 * - `server`: apps/api-hub over HTTP (`VITE_API_URL`, default http://localhost:3000/api).
 *
 * Set with `VITE_DATA_MODE=server` (see `dev:all` / `build:app:server` in package.json).
 */
export type DataMode = 'local' | 'server';

export const DATA_MODE: DataMode = import.meta.env.VITE_DATA_MODE === 'server' ? 'server' : 'local';

/** Base URL of apps/api-hub (server mode only). */
export const API_BASE_URL: string =
  import.meta.env.VITE_API_URL?.replace(/\/+$/, '') || 'http://localhost:3000/api';
