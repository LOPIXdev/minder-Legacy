import { DatabaseSync } from "node:sqlite";
import { MINUTE, nextDailyAt } from "./istanbul.js";
import {
  buildAddReply, buildListReply, createReminderId, formatDelivery, parseReminder,
} from "./reminder-intent.js";

const SCHEMA = `
  PRAGMA busy_timeout = 5000;
  CREATE TABLE IF NOT EXISTS reminders (
    id TEXT PRIMARY KEY,
    kind TEXT NOT NULL CHECK (kind IN ('once', 'daily')),
    spec TEXT NOT NULL,
    message TEXT NOT NULL,
    due_at INTEGER,
    status TEXT NOT NULL CHECK (status IN ('active', 'cancelled', 'delivered', 'expired'))
  ) STRICT;
  CREATE TABLE IF NOT EXISTS input_events (
    id TEXT PRIMARY KEY,
    reply TEXT
  ) STRICT;
  CREATE TABLE IF NOT EXISTS deliveries (
    reminder_id TEXT NOT NULL REFERENCES reminders(id),
    due_at INTEGER NOT NULL,
    delivered_at INTEGER NOT NULL,
    text TEXT NOT NULL,
    PRIMARY KEY (reminder_id, due_at)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS telegram_attempts (
    message_key TEXT PRIMARY KEY,
    status TEXT NOT NULL CHECK (status IN ('unknown', 'rejected', 'acknowledged'))
  ) STRICT;
`;

export class ReminderEngine {
  #db;
  #clock;
  #lastTick = null;

  constructor({ database, clock = Date.now }) {
    this.#clock = clock;
    this.#db = new DatabaseSync(database);
    try {
      this.#db.exec(SCHEMA);
    } catch (error) {
      this.#db.close();
      throw error;
    }
  }

  close() {
    this.#db.close();
  }

  #write(operation) {
    this.#db.exec("BEGIN IMMEDIATE");
    try {
      const result = operation();
      this.#db.exec("COMMIT");
      return result;
    } catch (error) {
      if (this.#db.isTransaction) this.#db.exec("ROLLBACK");
      throw error;
    }
  }

  handle(input, eventId) {
    if (eventId !== undefined && (typeof eventId !== "string" || !eventId.trim() || eventId.length > 128)) {
      throw new TypeError("Event ID must contain 1–128 characters");
    }
    return this.#write(() => {
      if (eventId !== undefined) {
        const previous = this.#db.prepare("SELECT reply FROM input_events WHERE id = ?").get(eventId);
        if (previous) return previous.reply;
      }
      const now = this.#clock();
      const reply = this.#execute(parseReminder(input, now), now);
      if (eventId !== undefined) {
        this.#db.prepare("INSERT INTO input_events (id, reply) VALUES (?, ?)").run(eventId, reply);
      }
      return reply;
    });
  }

  #execute(intent, now) {
    switch (intent.type) {
      case "list": {
        const active = this.#db.prepare(
          "SELECT id, kind, spec, message, due_at AS dueAt FROM reminders WHERE status = 'active' ORDER BY due_at, id",
        ).all();
        return buildListReply(active);
      }
      case "cancel": {
        const result = this.#db.prepare(
          "UPDATE reminders SET status = 'cancelled', due_at = NULL WHERE id = ? AND status = 'active'",
        ).run(intent.id);
        return result.changes ? "Hatirlatici silindi: " + intent.id + " ✅" : "MINDER_ID bulunamadi. ⏰";
      }
      case "add": {
        const insert = this.#db.prepare(`
          INSERT INTO reminders (id, kind, spec, message, due_at, status)
          VALUES (?, ?, ?, ?, ?, 'active') ON CONFLICT (id) DO NOTHING
        `);
        let id;
        do {
          id = createReminderId(now);
        } while (!insert.run(id, intent.kind, intent.spec, intent.message, intent.dueAt).changes);
        return buildAddReply({ ...intent, id });
      }
      case "reply":
        return intent.text;
      default:
        return null;
    }
  }

  tick() {
    const now = this.#clock();
    // Start in the current minute. Only a running scheduler crosses whole
    // intervals, so reopening the store does not replay downtime.
    const after = this.#lastTick === null || now < this.#lastTick
      ? Math.floor(now / MINUTE) * MINUTE - 1
      : this.#lastTick;
    const events = this.#write(() => {
      const due = this.#db.prepare(`
        SELECT id, kind, spec, message, due_at FROM reminders
        WHERE status = 'active' AND due_at <= ? ORDER BY due_at, id
      `).all(now);
      const insert = this.#db.prepare(`
        INSERT INTO deliveries (reminder_id, due_at, delivered_at, text)
        VALUES (?, ?, ?, ?) ON CONFLICT (reminder_id, due_at) DO NOTHING
      `);
      const update = this.#db.prepare("UPDATE reminders SET due_at = ?, status = ? WHERE id = ?");
      const deliveries = [];

      for (const entry of due) {
        let next = entry.due_at;
        if (next <= after) next = entry.kind === "daily" ? nextDailyAt(entry.spec, after) : null;
        let status = next === null ? "expired" : "active";
        while (next !== null && next <= now) {
          const text = formatDelivery(entry.message);
          if (insert.run(entry.id, next, now, text).changes) {
            deliveries.push({ reminderId: entry.id, dueAt: next, deliveredAt: now, text });
          }
          next = entry.kind === "daily" ? nextDailyAt(entry.spec, next) : null;
          if (next === null) status = "delivered";
        }
        update.run(next, status, entry.id);
      }

      return deliveries.sort((a, b) => a.dueAt - b.dueAt || a.reminderId.localeCompare(b.reminderId));
    });
    this.#lastTick = now;
    return events;
  }

  deliveries() {
    return this.outbox().map(({ telegramStatus, ...event }) => event);
  }

  outbox() {
    return this.#db.prepare(`
      SELECT d.reminder_id AS reminderId, d.due_at AS dueAt, d.delivered_at AS deliveredAt,
        d.text, t.status AS telegramStatus
      FROM deliveries d LEFT JOIN telegram_attempts t
        ON t.message_key = 'due:' || d.reminder_id || ':' || d.due_at
      ORDER BY d.due_at, d.reminder_id
    `).all().map((row) => ({ ...row }));
  }

  claimTelegramAttempt(key) {
    return this.#write(() => this.#db.prepare(`
      INSERT INTO telegram_attempts (message_key, status)
      VALUES (?, 'unknown') ON CONFLICT (message_key) DO NOTHING
    `).run(key).changes !== 0);
  }

  finishTelegramAttempt(key, status) {
    this.#write(() => this.#db.prepare(`
      UPDATE telegram_attempts SET status = ? WHERE message_key = ? AND status = 'unknown'
    `).run(status, key));
  }
}
