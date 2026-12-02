/**
 * Post password protection is deliberately kept out of the discovery migration
 * module. Discovery owns that module and its version sequence; this adjacent
 * migration is registered by lib/db.ts immediately after discovery v34.
 */
export const POST_PASSWORD_MIGRATIONS: ReadonlyArray<{ version: number; sql: string }> = [
  {
    version: 35,
    sql: `
      CREATE TABLE IF NOT EXISTS post_password_protection (
        post_id INTEGER PRIMARY KEY REFERENCES posts(id) ON DELETE CASCADE,
        password_hash TEXT NOT NULL DEFAULT '',
        password_version INTEGER NOT NULL DEFAULT 1 CHECK (password_version >= 0),
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS post_password_attempts (
        post_id INTEGER NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
        client_hash TEXT NOT NULL,
        window_started_at TEXT NOT NULL,
        attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
        updated_at TEXT NOT NULL,
        PRIMARY KEY (post_id, client_hash)
      );
    `,
  },
];
