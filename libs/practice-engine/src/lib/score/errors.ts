/**
 * Error thrown when a song file cannot be imported. `message` is meant to be shown to the user.
 * Re-exported from `import.ts` (and therefore from the package index).
 */
export class SongImportError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message);
    this.name = 'SongImportError';
    if (options && 'cause' in options) {
      Object.defineProperty(this, 'cause', {
        value: options.cause,
        enumerable: false,
        writable: true,
        configurable: true,
      });
    }
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

/** Best-effort readable text of an unknown thrown value. */
export function describeError(error: unknown): string {
  if (error instanceof Error) return error.message || error.name;
  if (typeof error === 'string') return error;
  return 'unknown error';
}
