import { randomBytes } from "node:crypto";
import { dateSpec, localInstant, localParts, MINUTE, nextDailyAt, nextDate } from "./istanbul.js";

const MONTHS = {
  ocak: 1, subat: 2, mart: 3, nisan: 4, mayis: 5, haziran: 6,
  temmuz: 7, agustos: 8, eylul: 9, ekim: 10, kasim: 11, aralik: 12,
};
const MONTH_LABELS = [
  "", "Ocak", "Subat", "Mart", "Nisan", "Mayis", "Haziran",
  "Temmuz", "Agustos", "Eylul", "Ekim", "Kasim", "Aralik",
];
const ID = /(?<![\p{L}\p{N}_-])minder[-_]\d{8}-\d{6}-[a-f0-9]{8}(?![\p{L}\p{N}_-])/iu;
const REMOVE = /\b(?:sil|kaldir|iptal|remove|delete)\b/u;
const ADD = /\b(?:(?:diye\s+)?hatirlat(?:ir(?:\s+misin)?|abilir(?:\s+misin)?|sana)?|(?:hatirlatma|hatirlatici)\s+(?:ekle|kur))\b(?:[.!?](?=\s|$))?/u;
const REMINDER_WORD = /\b(?:hatirlat\w*|hatirlatici\w*)\b/u;
const QUOTED = /"([^"\r\n]*)"|“([^”\r\n]*)”|(?<![\p{L}\p{N}])'([^'\r\n]*)'(?![\p{L}\p{N}])|‘([^’\r\n]*)’/gu;
// Capture the whole clock token. Validate it separately so a malformed time
// cannot pass by matching its first hour or minute digits.
const CLOCK = String.raw`(?<time>\S+)`;
const DAILY = new RegExp(String.raw`\bher\s*gun(?:\s+saat)?\s+${CLOCK}`, "u");
const TOMORROW = new RegExp(String.raw`\byarin(?:\s+saat)?\s+${CLOCK}`, "u");
const ISO_DATE = new RegExp(String.raw`\b(?<year>\d{4})-(?<month>\d{2})-(?<day>\d{2})\s+(?:saat\s+)?${CLOCK}`, "u");
const NUMERIC_DATE = new RegExp(String.raw`\b(?<day>\d{1,2})(?<sep>[./])(?<month>\d{1,2})\k<sep>(?<year>\d{4})\s+(?:saat\s+)?${CLOCK}`, "u");
const NAMED_DATE = new RegExp(String.raw`\b(?<day>\d{1,2})\s+(?<month>${Object.keys(MONTHS).join("|")})(?:\s+(?<year>\d{4}))?\s+(?:saat\s+)?${CLOCK}`, "u");
const RELATIVE = /(?<![\w.,+-])(?<amount>\d{1,4})\s*(?<unit>dakika|dk|saat|gun)\s*sonra(?:sina)?\b/u;

function normalizeTurkishAscii(text) {
  // Keep the source indices aligned so payloads are sliced from the original.
  return text.replace(/[A-ZÇĞİÖŞÜçğıöşü]/gu, (character) =>
    character.toLocaleLowerCase("tr-TR").normalize("NFD")
      .replace(/[\u0300-\u036f]/gu, "").replace("ı", "i"),
  );
}

function isList(text) {
  return (
    /\b(?:hatirlatmalarimi|hatirlatmalari|hatirlaticilari|hatirlaticilarimi)\s+listele\b/u.test(text) ||
    /\baktif\s+(?:hatirlatma|hatirlatici)/u.test(text) ||
    /\bhatirlatma(?:lar)?\s+neler\s+var\b/u.test(text) ||
    (REMINDER_WORD.test(text) && /\b(?:liste|listele|listesi|goster|say)\b/u.test(text))
  );
}

function parseTime(raw) {
  const match = raw.match(/^(\d{1,2})(?::(\d{2}))?(?:[.'’]?(?:de|da))?[,.!?;]?$/u);
  if (!match) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2] ?? 0);
  if (hour > 23 || minute > 59) return null;
  return { hour, minute, spec: String(hour).padStart(2, "0") + ":" + String(minute).padStart(2, "0") };
}

function scheduleFrom(text, now) {
  const daily = DAILY.exec(text);
  if (daily) {
    const time = parseTime(daily.groups.time);
    if (!time) return { error: "Saat kac olsun? ⏰" };
    const dueAt = nextDailyAt(time.spec, now);
    return dueAt === null
      ? { error: "Gecerli bir tarih sec. ⏰" }
      : { kind: "daily", spec: time.spec, dueAt, match: daily };
  }

  const relative = RELATIVE.exec(text);
  if (relative) {
    const { amount, unit } = relative.groups;
    const minutes = Number(amount) * (unit === "gun" ? 1440 : unit === "saat" ? 60 : 1);
    if (minutes < 1 || minutes > 10_080) return { error: "1 dakika ile 7 gun arasi sec. ⏰" };
    const dueAt = now + minutes * MINUTE;
    return { kind: "once", spec: dateSpec(dueAt), dueAt, match: relative };
  }

  const tomorrow = TOMORROW.exec(text);
  const absolute = tomorrow ?? ISO_DATE.exec(text) ?? NUMERIC_DATE.exec(text) ?? NAMED_DATE.exec(text);
  if (!absolute) return null;
  const time = parseTime(absolute.groups.time);
  if (!time) return { error: "Saat kac olsun? ⏰" };
  const today = localParts(now);
  let date = nextDate(today);
  if (!tomorrow) {
    const month = MONTHS[absolute.groups.month] ?? Number(absolute.groups.month);
    const day = Number(absolute.groups.day);
    const passed = month < today.month || (month === today.month && day < today.day);
    const year = absolute.groups.year ? Number(absolute.groups.year) : today.year + Number(passed);
    date = { year, month, day };
  }
  const dueAt = localInstant({ ...date, hour: time.hour, minute: time.minute });
  if (dueAt === null) return { error: "Gecerli bir tarih sec. ⏰" };
  if (dueAt <= now) return { error: "Bu zaman gecmis. ⏰" };
  return { kind: "once", spec: dateSpec(dueAt), dueAt, match: absolute };
}

function readMessage(text, normalized, quoted, spans) {
  if (quoted) return quoted.slice(1).find((part) => part !== undefined).trim();
  const lead = /^\s*(?:(?:bana|beni|lutfen|minder|hatirlatici)\b[\s,:-]*)+/u.exec(normalized);
  const firstSpan = Math.min(...spans.map((span) => span.index));
  if (lead && lead[0].length <= firstSpan) spans.push(lead);
  let remainder = text;
  for (const span of spans.sort((a, b) => b.index - a.index)) {
    remainder = remainder.slice(0, span.index) + " " + remainder.slice(span.index + span[0].length);
  }
  return remainder.replace(/^[\s:,-]+|[\s:,-]+$/gu, "").replace(/\s+/gu, " ");
}

export function parseReminder(input, now) {
  const text = input.trim();
  if (!text || text.startsWith("/")) return { type: "unmatched" };
  const quoted = [...text.matchAll(QUOTED)];
  const unquoted = text.replace(QUOTED, (span) => " ".repeat(span.length));
  const normalized = normalizeTurkishAscii(unquoted);
  const add = ADD.exec(normalized);
  if (!add) {
    if (isList(normalized)) return { type: "list" };
    const id = ID.exec(unquoted)?.[0];
    const remove = REMOVE.test(normalized);
    if (remove && id) return { type: "cancel", id };
    if (remove && (REMINDER_WORD.test(normalized) || /^(?:sil|kaldir|iptal)\s+.*minder[-_]/u.test(normalized))) {
      return { type: "reply", text: "Hangi MINDER_ID silinsin? ⏰" };
    }
    return REMINDER_WORD.test(normalized)
      ? { type: "reply", text: "Ne zaman olsun? ⏰" }
      : { type: "unmatched" };
  }

  const schedule = scheduleFrom(normalized, now);
  if (!schedule) return { type: "reply", text: "Ne zaman olsun? ⏰" };
  if (schedule.error) return { type: "reply", text: schedule.error };
  const message = readMessage(text, normalized, quoted[0], [add, schedule.match]);
  if (!message || /^[.!?;]+$/u.test(message)) {
    return { type: "reply", text: "Ne hatirlatmami istersin? ⏰" };
  }
  if (/[\r\n]/u.test(message) || [...message].length > 300) {
    return { type: "reply", text: "Mesaj tek satir ve en fazla 300 karakter olsun. ⏰" };
  }
  const { kind, spec, dueAt } = schedule;
  return { type: "add", kind, spec, dueAt, message };
}

export function createReminderId(now) {
  const stamp = dateSpec(now).replaceAll("-", "").replace("@", "-").replace(":", "");
  const seconds = String(new Date(now).getUTCSeconds()).padStart(2, "0");
  return "minder-" + stamp + seconds + "-" + randomBytes(4).toString("hex");
}

export function formatSchedule({ kind, spec }) {
  if (kind === "daily") return "Her gun " + spec;
  const [date, time] = spec.split("@");
  const [year, month, day] = date.split("-");
  return [Number(day), MONTH_LABELS[Number(month)], year, time].join(" ");
}

export function buildListReply(entries) {
  if (!entries.length) return "Aktif hatirlatici yok. ⏰";
  const lines = entries.map((entry, index) => {
    const next = entry.kind === "daily"
      ? "\n   Sonraki: " + formatSchedule({ kind: "once", spec: dateSpec(entry.dueAt) })
      : "";
    return (index + 1) + ". " + formatSchedule(entry) + next + "\n   " + entry.message + "\n   ID: " + entry.id;
  });
  return "⏰ Aktif hatirlaticilarin:\n\n" + lines.join("\n\n");
}

export function buildAddReply(entry) {
  return "Hatirlatici eklendi. ⏰\n\nZaman: " + formatSchedule(entry) +
    "\nMesaj: " + entry.message + "\nID: " + entry.id;
}

export function formatDelivery(message) {
  return "⏰ MINDER: " + message;
}
