/** @file Disposable Node SQLite adapter for testing the future native command boundary. */
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import type { Capture, Action } from "../entities/action";
import type { ActionStore } from "../controllers/actions";

/** A private SQLite file per test. Only use fresh temporary paths in this prototype. */
export class LocalStore implements ActionStore {
  private readonly db: DatabaseSync;

  /**
   * Open the scratch database with foreign keys enabled.
   * @param path - Path owned by the test session.
   */
  constructor(path: string) {
    this.db = new DatabaseSync(path, { enableForeignKeyConstraints: true });
    this.db.exec(`CREATE TABLE IF NOT EXISTS meetings(
      id TEXT PRIMARY KEY, title TEXT NOT NULL, reply TEXT NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS tasks(
      id TEXT PRIMARY KEY, meeting_id TEXT NOT NULL REFERENCES meetings(id),
      title TEXT NOT NULL, planned TEXT NOT NULL, due TEXT NOT NULL
    ) STRICT;`);
  }

  /**
   * Commit both records together so a failed insert cannot orphan a meeting.
   * @param draft - Fully validated fields.
   */
  capture(draft: Capture): void {
    const meetingId = randomUUID();
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.db.prepare("INSERT INTO meetings VALUES (?,?,?)").run(meetingId, draft.meeting, draft.reply);
      this.db
        .prepare("INSERT INTO tasks VALUES (?,?,?,?,?)")
        .run(randomUUID(), meetingId, draft.task, draft.planned, draft.due);
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  /**
   * Move the plan while leaving the deadline and link untouched.
   * @param id - Stable task ID.
   * @param day - Validated target day.
   * @throws Error if the task disappeared before the command arrived.
   */
  move(id: string, day: string): void {
    const update = this.db.prepare("UPDATE tasks SET planned=? WHERE id=?").run(day, id);
    if (!update.changes) throw new Error("This task no longer exists.");
  }

  /**
   * Load meeting content through the stored relationship.
   * @returns Rows ordered by plan and stable ID.
   */
  list(): Action[] {
    return this.db
      .prepare(
        `SELECT t.id, m.id AS meetingId, m.title AS meeting, m.reply,
      t.title AS task, t.planned, t.due FROM tasks t JOIN meetings m ON m.id=t.meeting_id
      ORDER BY t.planned,t.id`,
      )
      .all() as unknown as Action[];
  }

  /**
   * Create a standalone snapshot while the test database is open.
   * @param path - Fresh file path chosen by the test harness.
   */
  snapshot(path: string): void {
    this.db.prepare("VACUUM INTO ?").run(path);
  }

  /** Release the database before the test directory is removed. */
  close(): void {
    this.db.close();
  }
}
