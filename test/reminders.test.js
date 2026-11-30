import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdirSync, rmSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { dateSpec, MINUTE, parseClockStart } from "../src/istanbul.js";
import { parseReminder } from "../src/reminder-intent.js";
import { ReminderEngine } from "../src/reminders.js";

const START = Date.parse("2026-12-31T20:57:00Z");
const ID = /\b(minder-\d{8}-\d{6}-[a-f0-9]{8})\b/u;
const LIST = "Hatırlatmalarımı listele";

function fixtureDatabase(t) {
  const directory = new URL("../.minder/", import.meta.url);
  mkdirSync(directory, { recursive: true });
  const database = fileURLToPath(new URL("test-" + randomUUID() + ".sqlite", directory));
  t.after(() => rmSync(database, { force: true }));
  return database;
}

test("Turkish and ASCII input use Istanbul dates across rollover", () => {
  assert.equal(dateSpec(START), "2026-12-31@23:57");
  assert.equal(parseClockStart("2026-12-31T23:57"), START);
  for (const tomorrow of ["yarın", "yarin", "YARIN"]) {
    const intent = parseReminder(tomorrow + " saat 08:09'da “Fırını kontrol et” diye hatırlat", START);
    assert.deepEqual(intent, {
      type: "add", kind: "once", spec: "2027-01-01@08:09",
      dueAt: Date.parse("2027-01-01T05:09:00Z"), message: "Fırını kontrol et",
    });
  }
  assert.equal(parseReminder("5 dk sonra \"Kontrol et\" diye hatırlaT", START).spec, "2027-01-01@00:02");
  assert.equal(parseReminder("1 saat sonra çay demle diye hatırlat", START).spec, "2027-01-01@00:57");
  assert.equal(parseReminder("1 gün sonra çay demle diye hatırlat", START).spec, "2027-01-01@23:57");
  assert.equal(parseReminder("8 gün sonra çay demle diye hatırlat", START).type, "reply");
  assert.equal(parseReminder("1,5 dakika sonra çay demle diye hatırlat", START).type, "reply");
});

test("a one-minute reminder waits a full minute even near the next wall-clock minute", () => {
  let now = START + 58_500;
  const engine = new ReminderEngine({ database: ":memory:", clock: () => now });
  try {
    const dueAt = now + MINUTE;
    engine.tick();
    engine.handle('1 dakika sonra "Çayı demle" diye hatırlat');
    now = dueAt - 1;
    assert.deepEqual(engine.tick(), []);
    now = dueAt;
    assert.equal(engine.tick()[0].dueAt, dueAt);
    assert.deepEqual(engine.tick(), []);
  } finally {
    engine.close();
  }
});

test("calendar dates use whole clock tokens and reject past and invalid dates", () => {
  for (const date of ["2027-01-02", "02.01.2027", "02/01/2027", "2 Ocak 2027", "2 Ocak"]) {
    const intent = parseReminder(date + " saat 08:09 defteri aç diye hatırlat", START);
    assert.equal(intent.spec, "2027-01-02@08:09");
    assert.equal(intent.message, "defteri aç");
  }
  assert.equal(parseReminder("29 Şubat 2028 saat 08:09 defteri aç diye hatırlat", START).spec, "2028-02-29@08:09");
  for (const date of ["2027-02-29", "31 Nisan 2027", "2027-13-01", "00/01/2027"]) {
    assert.match(parseReminder(date + " 08:09 defteri aç diye hatırlat", START).text, /Gecerli bir tarih/u);
  }
  for (const token of ["08:090", "08:9", "08:09:30", "08:09,30", "08.09", "08:09abc", "24:00", "08:60", "008:09"]) {
    assert.equal(parseReminder("yarın saat " + token + " fırını kontrol et diye hatırlat", START).text, "Saat kac olsun? ⏰");
  }
  for (const date of ["2026-12-31", "31 Aralık", "30 Aralık 2026"]) {
    assert.equal(parseReminder(date + " 08:09 defteri aç diye hatırlat", START).text, "Bu zaman gecmis. ⏰");
  }
});

test("reminders require clear intent and preserve quoted payloads", () => {
  assert.deepEqual(parseReminder("Yarın saat 08:09 fırını kontrol edeceğim.", START), { type: "unmatched" });
  assert.deepEqual(parseReminder('5 dakika sonra "bana hatırlat"', START), { type: "unmatched" });
  assert.equal(parseReminder('"yarın 08:09" diye hatırlat', START).text, "Ne zaman olsun? ⏰");
  assert.equal(parseReminder('5 dakika sonra "" diye hatırlat', START).text, "Ne hatirlatmami istersin? ⏰");
  assert.equal(parseReminder("5 dakika sonra hatırlat.", START).text, "Ne hatirlatmami istersin? ⏰");
  const intent = parseReminder('5 dakika sonra "Her gün 08:09,  sonra %100 hazır & gözden geçir!" diye hatırlat', START);
  assert.equal(intent.spec, "2027-01-01@00:02");
  assert.equal(intent.message, "Her gün 08:09,  sonra %100 hazır & gözden geçir!");
  assert.equal(parseReminder("Bana 5 dakika sonra çayı demle diye hatırlatır mısın?", START).message, "çayı demle");
  assert.equal(parseReminder("Hatırlatıcı ekle 5 dakika sonra çayı demle", START).message, "çayı demle");
});

test("create, list and cancel require an exact full ID and leave unrelated reminders active", () => {
  let now = START;
  const engine = new ReminderEngine({ database: ":memory:", clock: () => now });
  try {
    assert.equal(engine.handle(LIST), "Aktif hatirlatici yok. ⏰");
    engine.tick();
    const first = engine.handle('5 dakika sonra "Fırını kontrol et" diye hatırlat');
    const second = engine.handle('5 dakika sonra "Defteri aç" diye hatırlat');
    const id = first.match(ID)[1];
    const other = second.match(ID)[1];
    assert.ok(id.startsWith("minder-20261231-235700-"));
    assert.notEqual(id, other);
    assert.match(engine.handle(LIST), /Fırını kontrol et/u);
    for (const mismatch of [id + "-extra", id + "ş", id.slice(0, -1), id.toUpperCase()]) {
      assert.doesNotMatch(engine.handle("Hatırlatmayı iptal et " + mismatch), /^Hatirlatici silindi/u);
      assert.ok(engine.handle(LIST).includes(id));
    }
    assert.equal(engine.handle("İptal et " + id), "Hatirlatici silindi: " + id + " ✅");
    assert.ok(!engine.handle(LIST).includes(id));
    assert.ok(engine.handle(LIST).includes(other));
    now += 5 * MINUTE;
    assert.deepEqual(engine.tick().map((event) => event.text), ["⏰ MINDER: Defteri aç"]);
    assert.deepEqual(engine.tick(), []);
    assert.equal(engine.handle(LIST), "Aktif hatirlatici yok. ⏰");
  } finally {
    engine.close();
  }
});

test("a daily reminder delivers once per local day and can be stopped", () => {
  let now = START;
  const engine = new ReminderEngine({ database: ":memory:", clock: () => now });
  try {
    engine.tick();
    const daily = engine.handle('Her gün saat 08:09 “Masayı topla” diye hatırlat');
    assert.match(daily, /Her gun 08:09/u);
    assert.match(engine.handle(LIST), /Sonraki: 1 Ocak 2027 08:09/u);
    const firstDue = parseClockStart("2027-01-01T08:09");
    now = firstDue - MINUTE;
    assert.deepEqual(engine.tick(), []);
    now = firstDue + MINUTE;
    assert.equal(engine.tick()[0].dueAt, firstDue);
    assert.deepEqual(engine.tick(), []);
    assert.match(engine.handle(LIST), /Sonraki: 2 Ocak 2027 08:09/u);
    now = parseClockStart("2027-01-02T08:09");
    assert.equal(engine.tick().length, 1);
    assert.equal(engine.deliveries().length, 2);
    engine.handle("sil " + daily.match(ID)[1]);
    now = parseClockStart("2027-01-03T08:09");
    assert.deepEqual(engine.tick(), []);
    assert.equal(engine.deliveries().length, 2);
  } finally {
    engine.close();
  }
});

test("restart preserves the event reply, the pending reminder and the delivered occurrence", (t) => {
  let now = START;
  const database = fixtureDatabase(t);
  const open = () => new ReminderEngine({ database, clock: () => now });
  let engine = open();
  try {
    engine.tick();
    const original = engine.handle('5 dk sonra "Çayı demle" diye hatırlat', "msg-1");
    assert.equal(engine.handle('7 dk sonra "Başka" diye hatırlat', "msg-1"), original);
    engine.close();

    engine = open();
    assert.equal(engine.handle("İptal et " + original.match(ID)[1], "msg-1"), original);
    assert.match(engine.handle(LIST), /Çayı demle/u);
    assert.doesNotMatch(engine.handle(LIST), /Başka/u);
    now += 5 * MINUTE;
    const events = engine.tick();
    assert.equal(events.length, 1);
    assert.equal(events[0].text, "⏰ MINDER: Çayı demle");
    engine.close();

    engine = open();
    assert.deepEqual(engine.tick(), []);
    assert.deepEqual(engine.deliveries(), events);
    assert.equal(engine.handle(LIST), "Aktif hatirlatici yok. ⏰");
  } finally {
    engine.close();
  }
});

test("two store connections share event and delivery uniqueness", (t) => {
  const database = fixtureDatabase(t);
  let now = START;
  const clock = () => now;
  const first = new ReminderEngine({ database, clock });
  const second = new ReminderEngine({ database, clock });
  try {
    first.tick();
    second.tick();
    const input = '1 dakika sonra "Çayı demle" diye hatırlat';
    assert.equal(first.handle(input, "shared"), second.handle(input, "shared"));
    now += MINUTE;
    assert.equal(first.tick().length, 1);
    assert.deepEqual(second.tick(), []);
    assert.deepEqual(second.deliveries(), first.deliveries());
  } finally {
    second.close();
    first.close();
  }
});

test("reopening after downtime skips missed one-shot and daily occurrences", (t) => {
  const database = fixtureDatabase(t);
  let now = START;
  const clock = () => now;
  const before = new ReminderEngine({ database, clock });
  try {
    before.handle('1 dakika sonra "Tek sefer" diye hatırlat');
    before.handle('Her gün saat 08:09 "Günlük" diye hatırlat');
  } finally {
    before.close();
  }
  now = parseClockStart("2027-01-01T09:00");
  const after = new ReminderEngine({ database, clock });
  try {
    assert.deepEqual(after.tick(), []);
    assert.doesNotMatch(after.handle(LIST), /Tek sefer/u);
    now = parseClockStart("2027-01-02T08:09");
    assert.deepEqual(after.tick().map((event) => event.text), ["⏰ MINDER: Günlük"]);
  } finally {
    after.close();
  }
});

test("a claimed but unresolved external attempt stays unknown after reopening", (t) => {
  const database = fixtureDatabase(t);
  let now = START;
  const clock = () => now;
  const before = new ReminderEngine({ database, clock });
  let key;
  try {
    before.tick();
    before.handle('1 dakika sonra "Çayı demle" diye hatırlat');
    now += MINUTE;
    const event = before.tick()[0];
    key = "due:" + event.reminderId + ":" + event.dueAt;
    assert.equal(before.claimTelegramAttempt(key), true);
  } finally {
    before.close();
  }
  const after = new ReminderEngine({ database, clock });
  try {
    assert.equal(after.outbox()[0].telegramStatus, "unknown");
    assert.equal(after.claimTelegramAttempt(key), false);
    assert.equal(after.deliveries().length, 1);
    assert.deepEqual(after.tick(), []);
  } finally {
    after.close();
  }
});
