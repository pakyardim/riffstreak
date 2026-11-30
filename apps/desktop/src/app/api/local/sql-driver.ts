/**
 * The little the local backend needs from SQLite. Statements use positional `?` parameters.
 * In the app this is tauri-plugin-sql; the tests use node:sqlite.
 */
export interface SqlDriver {
  execute(sql: string, params?: readonly unknown[]): Promise<{ rowsAffected: number }>;
  select<T>(sql: string, params?: readonly unknown[]): Promise<T[]>;
}

/** File name of the database, in the app's config folder (tauri-plugin-sql resolves it). */
export const LOCAL_DB_URL = 'sqlite:riffstreak.db';

export async function openTauriSqlDriver(): Promise<SqlDriver> {
  const { default: Database } = await import('@tauri-apps/plugin-sql');
  const db = await Database.load(LOCAL_DB_URL);
  return {
    async execute(sql, params) {
      const result = await db.execute(sql, params ? [...params] : []);
      return { rowsAffected: result.rowsAffected };
    },
    select: (sql, params) => db.select(sql, params ? [...params] : []),
  };
}
