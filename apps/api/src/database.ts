import { Inject, Injectable, OnModuleDestroy } from '@nestjs/common';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { CONFIG, type AppConfig } from './config.js';

const schema = `
CREATE TABLE users (
  id TEXT PRIMARY KEY,
  email TEXT UNIQUE,
  password_hash TEXT,
  date_of_birth TEXT NOT NULL,
  is_demo INTEGER NOT NULL DEFAULT 0 CHECK (is_demo IN (0, 1)),
  profile TEXT,
  photo TEXT UNIQUE,
  CHECK ((is_demo = 1 AND email IS NULL AND password_hash IS NULL) OR
         (is_demo = 0 AND email IS NOT NULL AND password_hash IS NOT NULL))
) STRICT;
CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
) STRICT;
CREATE INDEX sessions_user ON sessions(user_id);
CREATE TABLE likes (
  actor_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  target_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  PRIMARY KEY (actor_id, target_id),
  CHECK (actor_id != target_id)
) STRICT;
CREATE INDEX likes_target ON likes(target_id);
CREATE TABLE blocks (
  actor_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  target_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  PRIMARY KEY (actor_id, target_id),
  CHECK (actor_id != target_id)
) STRICT;
CREATE INDEX blocks_target ON blocks(target_id);
CREATE TABLE matches (
  id TEXT PRIMARY KEY,
  low_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  high_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  created_at TEXT NOT NULL,
  low_read_id INTEGER NOT NULL DEFAULT 0,
  high_read_id INTEGER NOT NULL DEFAULT 0,
  UNIQUE (low_id, high_id),
  CHECK (low_id < high_id)
) STRICT;
CREATE INDEX matches_high ON matches(high_id);
CREATE TABLE messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  match_id TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  sender_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  client_message_id TEXT NOT NULL,
  text TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (match_id, sender_id, client_message_id)
) STRICT;
CREATE INDEX messages_history ON messages(match_id, id);
CREATE INDEX messages_sender ON messages(sender_id);
CREATE TABLE reports (
  id INTEGER PRIMARY KEY,
  reporter_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  target_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  reason TEXT NOT NULL,
  created_at TEXT NOT NULL
) STRICT;
CREATE INDEX reports_reporter ON reports(reporter_id);
CREATE INDEX reports_target ON reports(target_id);
PRAGMA user_version = 1;
`;

@Injectable()
export class Database implements OnModuleDestroy {
  private readonly db: DatabaseSync;

  constructor(@Inject(CONFIG) config: AppConfig) {
    mkdirSync(config.dataDir, { recursive: true });
    this.db = new DatabaseSync(join(config.dataDir, 'quietly.sqlite'), { timeout: 5000 });
    try {
      this.db.exec('PRAGMA journal_mode = WAL; PRAGMA secure_delete = ON;');
      this.transaction(() => {
        const version = this.get<{ user_version: number }>('PRAGMA user_version')!.user_version;
        if (version === 0) this.db.exec(schema);
        else if (version !== 1) throw new Error(`Unsupported SQLite schema version ${version}`);
        this.db.exec('CREATE INDEX IF NOT EXISTS users_discovery ON users(is_demo, id) WHERE profile IS NOT NULL');
      });
    } catch (error) {
      this.db.close();
      throw error;
    }
  }

  get<T>(sql: string, ...params: SQLInputValue[]): T | undefined {
    return this.db.prepare(sql).get(...params) as T | undefined;
  }

  all<T>(sql: string, ...params: SQLInputValue[]): T[] {
    return this.db.prepare(sql).all(...params) as T[];
  }

  getNamed<T>(sql: string, params: Record<string, SQLInputValue>): T | undefined {
    return this.db.prepare(sql).get(params) as T | undefined;
  }

  iterateNamed<T>(sql: string, params: Record<string, SQLInputValue>): IterableIterator<T> {
    return this.db.prepare(sql).iterate(params) as IterableIterator<T>;
  }

  run(sql: string, ...params: SQLInputValue[]) {
    return this.db.prepare(sql).run(...params);
  }

  transaction<T>(work: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = work();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  onModuleDestroy() {
    this.db.close();
  }
}
