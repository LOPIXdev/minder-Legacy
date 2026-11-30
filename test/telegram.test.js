import assert from "node:assert/strict";
import { test } from "node:test";
import { ReminderEngine } from "../src/reminders.js";
import { createTelegramTransport, readTelegramConfig } from "../src/telegram.js";

const owner = 741;
const env = {
  MINDER_TELEGRAM_USER_ID: String(owner),
  MINDER_TELEGRAM_BOT_TOKEN: ["19", "synthetic".repeat(3)].join(":"),
};
const add = '1 dakika sonra "Çayı demle" diye hatırlat';

function update(id, text = add, overrides = {}) {
  return {
    update_id: id,
    message: { message_id: 1, text, chat: { id: owner, type: "private" }, from: { id: owner, is_bot: false }, ...overrides },
  };
}

function json(body, status = 200) {
  return Response.json(body, { status });
}

function acknowledgement() {
  return json({ ok: true, result: { message_id: 21, chat: { id: owner, type: "private" } } });
}

test("Telegram remains disabled unless both credential fields pass validation", () => {
  for (const settings of [
    {}, { ...env, MINDER_TELEGRAM_BOT_TOKEN: "" },
    ...["", "-741", "741,742", "1.5", "9007199254740992"].map((id) => ({ ...env, MINDER_TELEGRAM_USER_ID: id })),
  ]) {
    const config = readTelegramConfig(settings);
    assert.equal(config, null);
    assert.equal(createTelegramTransport({ config, request: () => assert.fail("request with missing config") }), null);
  }
  const config = readTelegramConfig(env);
  assert.equal(config.userId, owner);
  assert.match(config.databaseName, /^telegram-[0-9a-f]{24}\.sqlite$/u);
  assert.notEqual(readTelegramConfig({ ...env, MINDER_TELEGRAM_USER_ID: "742" }).databaseName, config.databaseName);
});

test("only verified owner updates can mutate the core or receive a reply", async () => {
  const invalid = [
    update(1, add, { chat: { id: owner, type: "group" } }),
    update(2, add, { from: { id: 742, is_bot: false } }),
    update(3, add, { chat: { id: 742, type: "private" } }),
    update(4, add, { chat: { id: owner } }),
    update(5, add, { from: { id: owner } }),
    update(6, add, { from: { id: owner, is_bot: true } }),
    update(7, add, { from: undefined }),
    update(8, add, { message_id: undefined }),
    update(undefined),
    update(9, add + "\u001b"),
  ];
  const engine = new ReminderEngine({ database: ":memory:", clock: () => 1_800_000_000_000 });
  const batches = [invalid, [update(42)], [update(42)]];
  const polls = [];
  const sends = [];
  const adapter = createTelegramTransport({
    engine, config: readTelegramConfig(env),
    request: async (url, options) => {
      assert.equal(new URL(url).origin, "https://api.telegram.org");
      assert.equal(options.redirect, "error");
      const data = JSON.parse(options.body);
      if (url.endsWith("/getUpdates")) {
        polls.push(data);
        return json({ ok: true, result: batches.shift() });
      }
      sends.push(data);
      return acknowledgement();
    },
  });
  try {
    assert.equal(await adapter.poll(), true);
    assert.equal(sends.length, 0);
    assert.equal(engine.handle("hatırlatmalarımı listele"), "Aktif hatirlatici yok. ⏰");
    assert.equal(await adapter.poll(), true);
    assert.equal(await adapter.poll(), true);
    assert.equal(sends.length, 1);
    assert.equal(sends[0].chat_id, owner);
    assert.match(sends[0].text, /^Hatirlatici eklendi/u);
    assert.equal(polls[2].offset, 43);
    const list = engine.handle("hatırlatmalarımı listele");
    assert.equal(list.split("ID:").length - 1, 1);
    assert.match(list, /Çayı demle/u);
  } finally {
    adapter.stop();
    engine.close();
  }
});

for (const [label, response, expected] of [
  ["acknowledgement", acknowledgement, "acknowledged"],
  ["explicit rejection", () => json({ ok: false, error_code: 403 }, 403), "rejected"],
  ["lost response", () => { throw new Error("synthetic connection failure"); }, "unknown"],
  ["server error", () => json({ ok: false, error_code: 502 }, 502), "unknown"],
  ["unverifiable acknowledgement", () => json({ ok: true, result: { message_id: 21 } }), "unknown"],
]) {
  test("Telegram " + label + " stays distinct from the local delivery", async () => {
    let now = 1_800_000_000_000;
    const engine = new ReminderEngine({ database: ":memory:", clock: () => now });
    let reminderSends = 0;
    const adapter = createTelegramTransport({
      engine, config: readTelegramConfig(env),
      request: async (url, options) => {
        if (url.endsWith("/getUpdates")) return json({ ok: true, result: [update(42, "/start")] });
        const { text } = JSON.parse(options.body);
        if (!text.startsWith("⏰ MINDER:")) return acknowledgement();
        reminderSends += 1;
        assert.equal(engine.outbox()[0].telegramStatus, "unknown");
        return response();
      },
    });
    try {
      engine.tick();
      engine.handle(add);
      now += 60_000;
      const event = engine.tick()[0];
      assert.equal(await adapter.deliver(event), null);
      assert.equal(engine.outbox()[0].telegramStatus, null);
      await adapter.poll();
      assert.equal(await adapter.deliver(event), expected);
      assert.equal(await adapter.deliver(event), null);
      assert.equal(reminderSends, 1);
      assert.equal(engine.outbox()[0].telegramStatus, expected);
      assert.deepEqual(engine.deliveries(), [event]);
    } finally {
      adapter.stop();
      engine.close();
    }
  });
}
