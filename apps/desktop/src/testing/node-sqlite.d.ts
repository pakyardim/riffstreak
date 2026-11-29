/**
 * The part of Node's built-in `node:sqlite` (Node >= 22.13) the local backend tests use. The
 * workspace's @types/node predates it.
 */
declare module 'node:sqlite' {
  export type SQLInputValue = null | number | bigint | string | Uint8Array;

  export interface StatementSync {
    run(...params: SQLInputValue[]): { changes: number | bigint; lastInsertRowid: number | bigint };
    all(...params: SQLInputValue[]): unknown[];
    get(...params: SQLInputValue[]): unknown;
  }

  export class DatabaseSync {
    constructor(path: string);
    exec(sql: string): void;
    prepare(sql: string): StatementSync;
    close(): void;
  }
}
