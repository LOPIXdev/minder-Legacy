import { execFile } from "node:child_process";
import path from "node:path";
import { promisify } from "node:util";
import { definePluginEntry } from "openclaw/plugin-sdk/plugin-entry";

const execFileAsync = promisify(execFile);

const REMINDER_ID_RE = /\bminder[-_][0-9]{8}-[0-9]{6}-[0-9a-f]{8}\b/i;
const MONTHS = {
  ocak: 1,
  subat: 2,
  mart: 3,
  nisan: 4,
  mayis: 5,
  haziran: 6,
  temmuz: 7,
  agustos: 8,
  eylul: 9,
  ekim: 10,
  kasim: 11,
  aralik: 12,
};

function asNonEmptyString(value) {
  return typeof value === "string" && value.trim() ? value.trim() : "";
}

function asText(value) {
  if (typeof value === "string") {
    return value;
  }

  if (value === null || value === undefined) {
    return "";
  }

  return String(value);
}

function normalizeTurkishAscii(value) {
  return asText(value)
    .normalize("NFD")
    .toLocaleLowerCase("tr-TR")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/c/g, "c")
    .replace(/g/g, "g")
    .replace(/ı/g, "i")
    .replace(/İ/g, "i")
    .replace(/ö/g, "o")
    .replace(/ş/g, "s")
    .replace(/ü/g, "u")
    .replace(/ç/g, "c")
    .replace(/ğ/g, "g")
    .replace(/[^a-z0-9@:_./\-\s"'!?]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function resolvePluginConfig(api) {
  const config = api?.pluginConfig;

  if (!config || typeof config !== "object") {
    return null;
  }

  const workspaceDir = asNonEmptyString(config.workspaceDir);
  const telegramAccountId = asNonEmptyString(config.telegramAccountId);
  const timezone = asNonEmptyString(config.timezone);

  if (!workspaceDir || !telegramAccountId || !timezone) {
    return null;
  }

  return {
    workspaceDir,
    telegramAccountId,
    timezone,
    scriptsDir: path.join(workspaceDir, "scripts"),
  };
}

function isMinderInbound(event, config) {
  return (
    event?.channel === "telegram" &&
    event?.accountId === config.telegramAccountId &&
    event?.isGroup === false
  );
}

function removeSpan(text, match) {
  if (!match || match.index === undefined) {
    return text;
  }

  return `${text.slice(0, match.index)} ${text.slice(match.index + match[0].length)}`.trim();
}

function cleanMessageCandidate(text) {
  let next = asText(text).trim();

  next = next.replace(/^[\s:,-]+|[\s:,-]+$/g, "");
  next = next.replace(/^(bana|beni|lutfen|lütfen|minder|hatirlatici|hatırlatıcı)\b[\s,:-]*/iu, "");
  next = next.replace(/\b(diye\s+)?hatirlat(?:ir\s+misin|abilir\s+misin|sana)?\b/giu, "");
  next = next.replace(/\b(di̇ye\s+)?hatırlat(?:ır\s+mısın|abilir\s+misin|sana)?\b/giu, "");
  next = next.replace(/\b(hatirlatma|hatırlatma)\s+(ekle|kur)\b/giu, "");
  next = next.replace(/\bekle\b$/iu, "");
  next = next.replace(/^[\s:,-]+|[\s:,-]+$/g, "");
  next = next.replace(/\s+/g, " ").trim();

  if ((next.startsWith('"') && next.endsWith('"')) || (next.startsWith("'") && next.endsWith("'"))) {
    next = next.slice(1, -1).trim();
  }

  return next;
}

function extractQuotedMessage(text) {
  const quoteMatch = asText(text).match(/["']([^"']{1,280})["']/u);
  return quoteMatch ? cleanMessageCandidate(quoteMatch[1]) : "";
}

function normalizeTimeToken(raw) {
  const value = asText(raw).trim().replace(/[.'’]?(de|da)$/iu, "");
  const match = value.match(/^(\d{1,2})(?::(\d{2}))?$/);

  if (!match) {
    return null;
  }

  const hour = Number.parseInt(match[1], 10);
  const minute = match[2] ? Number.parseInt(match[2], 10) : 0;

  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) {
    return null;
  }

  return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
}

function padNumber(value) {
  return String(value).padStart(2, "0");
}

function getNowParts(timezone) {
  const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  const parts = formatter.formatToParts(new Date());
  const year = Number(parts.find((part) => part.type === "year")?.value ?? "0");
  const month = Number(parts.find((part) => part.type === "month")?.value ?? "0");
  const day = Number(parts.find((part) => part.type === "day")?.value ?? "0");

  return { year, month, day };
}

function buildDateString(year, month, day) {
  return `${year}-${padNumber(month)}-${padNumber(day)}`;
}

function chooseYearForMonthDay(nowParts, month, day, explicitYear) {
  if (explicitYear) {
    return explicitYear;
  }

  if (month > nowParts.month || (month === nowParts.month && day >= nowParts.day)) {
    return nowParts.year;
  }

  return nowParts.year + 1;
}

function parseListIntent(normalized) {
  if (!normalized) {
    return false;
  }

  if (/\b(hatirlatmalarimi|hatirlatmalari|hatirlaticilari|hatirlaticilarimi)\s+listele\b/u.test(normalized)) {
    return true;
  }

  if (/\baktif\s+(hatirlatma|hatirlatici)/u.test(normalized)) {
    return true;
  }

  if (/\bhatirlatma(lar)?\s+neler\s+var\b/u.test(normalized)) {
    return true;
  }

  if (/\b(hatirlatma|hatirlatici)/u.test(normalized) && /\bliste(le|si)\b/u.test(normalized)) {
    return true;
  }

  if (/\bhatirlaticilar\b/u.test(normalized) && /\b(goster|say|liste)/u.test(normalized)) {
    return true;
  }

  return false;
}

function parseRemoveIntent(original, normalized) {
  const idMatch = original.match(REMINDER_ID_RE);

  if (!idMatch) {
    return null;
  }

  if (!/\b(sil|kaldir|iptal|remove|delete)\b/u.test(normalized)) {
    return null;
  }

  return { id: idMatch[0] };
}

function parseDailyIntent(original) {
  const match = original.match(/\bher\s*g(?:u|ü)n(?:\s+saat)?\s+(?<time>\d{1,2}(?::\d{2})?(?:['’]?(?:de|da))?)/iu);

  if (!match?.groups?.time) {
    return null;
  }

  const time = normalizeTimeToken(match.groups.time);

  if (!time) {
    return { kind: "clarify_time", remainder: removeSpan(original, match) };
  }

  return {
    kind: "daily",
    time,
    remainder: removeSpan(original, match),
  };
}

function parseRelativeIntent(original) {
  const match = original.match(/\b(?<amount>\d{1,4})\s*(?<unit>dakika|dk|saat|g(?:u|ü)n)\s*sonra(?:s(?:i|ı)na)?\b/iu);

  if (!match?.groups?.amount || !match?.groups?.unit) {
    return null;
  }

  const amount = Number.parseInt(match.groups.amount, 10);

  if (!Number.isFinite(amount) || amount <= 0) {
    return { kind: "clarify_time", remainder: removeSpan(original, match) };
  }

  const normalizedUnit = normalizeTurkishAscii(match.groups.unit);

  if (normalizedUnit === "dakika" || normalizedUnit === "dk") {
    return {
      kind: "relative_minutes",
      amount,
      remainder: removeSpan(original, match),
    };
  }

  if (normalizedUnit === "saat") {
    return {
      kind: "relative_hours",
      amount,
      remainder: removeSpan(original, match),
    };
  }

  if (normalizedUnit === "gun") {
    return {
      kind: "relative_hours",
      amount: amount * 24,
      remainder: removeSpan(original, match),
    };
  }

  return null;
}

function parseTomorrowIntent(original, timezone) {
  const match = original.match(/\byarin(?:\s+saat)?\s+(?<time>\d{1,2}(?::\d{2})?(?:['’]?(?:de|da))?)/iu);

  if (!match?.groups?.time) {
    return null;
  }

  const time = normalizeTimeToken(match.groups.time);

  if (!time) {
    return { kind: "clarify_time", remainder: removeSpan(original, match) };
  }

  const now = getNowParts(timezone);
  const tomorrowDate = new Date(Date.UTC(now.year, now.month - 1, now.day + 1));
  const date = buildDateString(
    tomorrowDate.getUTCFullYear(),
    tomorrowDate.getUTCMonth() + 1,
    tomorrowDate.getUTCDate(),
  );

  return {
    kind: "once",
    date,
    time,
    remainder: removeSpan(original, match),
  };
}

function parseIsoDateIntent(original) {
  const match = original.match(/\b(?<date>\d{4}-\d{2}-\d{2})\s*(?:saat\s*)?(?<time>\d{1,2}(?::\d{2})?(?:['’]?(?:de|da))?)/iu);

  if (!match?.groups?.date || !match?.groups?.time) {
    return null;
  }

  const time = normalizeTimeToken(match.groups.time);

  if (!time) {
    return { kind: "clarify_time", remainder: removeSpan(original, match) };
  }

  return {
    kind: "once",
    date: match.groups.date,
    time,
    remainder: removeSpan(original, match),
  };
}

function parseDottedDateIntent(original) {
  const match = original.match(/\b(?<day>\d{1,2})[./](?<month>\d{1,2})[./](?<year>\d{4})\s*(?:saat\s*)?(?<time>\d{1,2}(?::\d{2})?(?:['’]?(?:de|da))?)/iu);

  if (!match?.groups?.day || !match?.groups?.month || !match?.groups?.year || !match?.groups?.time) {
    return null;
  }

  const time = normalizeTimeToken(match.groups.time);

  if (!time) {
    return { kind: "clarify_time", remainder: removeSpan(original, match) };
  }

  const year = Number.parseInt(match.groups.year, 10);
  const month = Number.parseInt(match.groups.month, 10);
  const day = Number.parseInt(match.groups.day, 10);

  return {
    kind: "once",
    date: buildDateString(year, month, day),
    time,
    remainder: removeSpan(original, match),
  };
}

function parseTextualDateIntent(original, timezone) {
  const match = original.match(/\b(?<day>\d{1,2})\s+(?<month>ocak|subat|şubat|mart|nisan|mayis|mayıs|haziran|temmuz|agustos|ağustos|eylul|eylül|ekim|kasim|kasım|aralik|aralık)(?:\s+(?<year>\d{4}))?\s*(?:saat\s*)?(?<time>\d{1,2}(?::\d{2})?(?:['’]?(?:de|da))?)/iu);

  if (!match?.groups?.day || !match?.groups?.month || !match?.groups?.time) {
    return null;
  }

  const time = normalizeTimeToken(match.groups.time);

  if (!time) {
    return { kind: "clarify_time", remainder: removeSpan(original, match) };
  }

  const monthKey = normalizeTurkishAscii(match.groups.month);
  const month = MONTHS[monthKey];

  if (!month) {
    return null;
  }

  const day = Number.parseInt(match.groups.day, 10);
  const year = match.groups.year ? Number.parseInt(match.groups.year, 10) : undefined;
  const nowParts = getNowParts(timezone);
  const resolvedYear = chooseYearForMonthDay(nowParts, month, day, year);

  return {
    kind: "once",
    date: buildDateString(resolvedYear, month, day),
    time,
    remainder: removeSpan(original, match),
  };
}

function parseAddIntent(original, timezone) {
  return (
    parseDailyIntent(original) ||
    parseRelativeIntent(original) ||
    parseTomorrowIntent(original, timezone) ||
    parseIsoDateIntent(original) ||
    parseDottedDateIntent(original) ||
    parseTextualDateIntent(original, timezone)
  );
}

function reminderishText(normalized) {
  return /\b(hatirlat|hatirlat|hatirlatma|hatırlat|hatırlatma|hatirlatici|hatırlatıcı)\b/u.test(normalized);
}

function extractReminderMessage(original, remainder) {
  const quoted = extractQuotedMessage(original);

  if (quoted) {
    return quoted;
  }

  const direct = cleanMessageCandidate(remainder);

  if (direct) {
    return direct;
  }

  return "";
}

const MONTH_LABELS = [
  "",
  "Ocak",
  "Subat",
  "Mart",
  "Nisan",
  "Mayis",
  "Haziran",
  "Temmuz",
  "Agustos",
  "Eylul",
  "Ekim",
  "Kasim",
  "Aralik",
];

function formatDateSpec(spec) {
  const match = asText(spec).match(/^(\d{4})-(\d{2})-(\d{2})@(\d{2}:\d{2})$/);

  if (!match) {
    return asText(spec);
  }

  const year = match[1];
  const month = Number.parseInt(match[2], 10);
  const day = Number.parseInt(match[3], 10);
  const time = match[4];
  const monthLabel = MONTH_LABELS[month] || match[2];

  return `${day} ${monthLabel} ${year} ${time}`;
}

function formatSchedule(kind, spec) {
  const normalizedKind = asText(kind).toLowerCase();
  const value = asText(spec);

  if (normalizedKind === "daily") {
    return `Her gun ${value}`;
  }

  if (normalizedKind === "once") {
    return formatDateSpec(value);
  }

  if (normalizedKind === "weekly") {
    return `Her hafta ${value}`;
  }

  return `${kind} ${spec}`.trim();
}

function formatReminderLine(entry, index) {
  const schedule = formatSchedule(entry.kind, entry.spec);
  const message = entry.message || "Mesaj yok";

  return `${index + 1}. ${schedule}\n   ${message}\n   ID: ${entry.id}`;
}

function parseReminderListOutput(stdout) {
  const text = asText(stdout).trim();

  if (!text || /No MINDER reminders found/i.test(text)) {
    return [];
  }

  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const parts = line.split(" | ");
      return {
        id: parts[0] ?? "",
        kindSpec: parts[1] ?? "",
        message: parts.slice(2).join(" | "),
      };
    })
    .filter((entry) => entry.id && entry.kindSpec)
    .map((entry) => {
      const spaceIndex = entry.kindSpec.indexOf(" ");
      return {
        id: entry.id,
        kind: spaceIndex >= 0 ? entry.kindSpec.slice(0, spaceIndex) : entry.kindSpec,
        spec: spaceIndex >= 0 ? entry.kindSpec.slice(spaceIndex + 1) : "",
        message: entry.message || "",
      };
    });
}

async function runScript(config, scriptName, args) {
  const scriptPath = path.join(config.scriptsDir, scriptName);
  return execFileAsync(scriptPath, args, {
    cwd: config.workspaceDir,
    timeout: 15000,
    maxBuffer: 1024 * 1024,
  });
}

function buildListReply(entries) {
  if (entries.length === 0) {
    return "Aktif hatirlatici yok. ⏰";
  }

  const lines = entries.map(formatReminderLine);
  return `⏰ Aktif hatirlaticilarin:\n\n${lines.join("\n\n")}`;
}

function buildAddReply(entry) {
  const schedule = formatSchedule(entry.kind, entry.spec);

  return `Hatirlatici eklendi. ⏰\n\nZaman: ${schedule}\nMesaj: ${entry.message}\nID: ${entry.id}`;
}


async function handleList(config) {
  const { stdout } = await runScript(config, "minder_list.sh", []);
  const entries = parseReminderListOutput(stdout);
  return buildListReply(entries);
}

async function handleRemove(config, reminderId) {
  const { stdout } = await runScript(config, "minder_list.sh", []);
  const entries = parseReminderListOutput(stdout);
  const target = entries.find((entry) => entry.id === reminderId);

  if (!target) {
    return "MINDER_ID bulunamadi. ⏰";
  }

  await runScript(config, "minder_remove.sh", ["--id", reminderId]);
  return `Hatirlatici silindi: ${target.id} ✅`;
}

function parseAddedEntry(stdout) {
  const lines = asText(stdout)
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const lastLine = lines[lines.length - 1] ?? "";
  const [id = "", kindSpec = "", ...messageParts] = lastLine.split(" | ");
  const spaceIndex = kindSpec.indexOf(" ");

  return {
    id,
    kind: spaceIndex >= 0 ? kindSpec.slice(0, spaceIndex) : kindSpec,
    spec: spaceIndex >= 0 ? kindSpec.slice(spaceIndex + 1) : "",
    message: messageParts.join(" | "),
  };
}

async function handleAdd(config, parsed, message) {
  const args = [];

  if (parsed.kind === "daily") {
    args.push("--daily", "--time", parsed.time, "--message", message);
  } else if (parsed.kind === "relative_minutes") {
    args.push("--in-minutes", String(parsed.amount), "--message", message);
  } else if (parsed.kind === "relative_hours") {
    args.push("--in-hours", String(parsed.amount), "--message", message);
  } else if (parsed.kind === "once") {
    args.push("--once", "--date", parsed.date, "--time", parsed.time, "--message", message);
  } else {
    throw new Error(`Unsupported add intent: ${parsed.kind}`);
  }

  const { stdout } = await runScript(config, "minder_add.sh", args);
  return buildAddReply(parseAddedEntry(stdout));
}

function buildReply(text, isError = false) {
  return {
    text,
    isError,
  };
}

export default definePluginEntry({
  id: "minder-router",
  name: "Minder Router",
  description: "Deterministic inbound router for basic MINDER reminder commands.",
  register(api) {
    const config = resolvePluginConfig(api);

    if (!config) {
      return;
    }

      api.on(
        "before_dispatch",
        async (event, ctx) => {
          const routedEvent = {
            ...event,
            channel: event?.channel || event?.provider || event?.surface || ctx?.channel || "",
            accountId: event?.accountId || ctx?.accountId || "",
            isGroup: event?.isGroup === true,
            bodyForAgent:
              event?.bodyForAgent ||
              event?.body ||
              event?.text ||
              event?.content ||
              event?.message ||
              event?.transcript ||
              "",
          };

          if (!isMinderInbound(routedEvent, config)) {
            return;
          }

          const original = asText(routedEvent.bodyForAgent).trim();

          if (!original) {
            return;
          }

          const normalized = normalizeTurkishAscii(original);

          if (!normalized || normalized.startsWith("/")) {
            return;
          }

          try {
            if (parseListIntent(normalized)) {
              return {
                handled: true,
                text: await handleList(config),
              };
            }

            const removeIntent = parseRemoveIntent(original, normalized);

            if (removeIntent) {
              return {
                handled: true,
                text: await handleRemove(config, removeIntent.id),
              };
            }

            const addIntent = parseAddIntent(original, config.timezone);

            if (addIntent?.kind === "clarify_time") {
              return {
                handled: true,
                text: "Saat kac olsun? ⏰",
              };
            }

            if (addIntent) {
              const message = extractReminderMessage(original, addIntent.remainder);

              if (!message) {
                return {
                  handled: true,
                  text: "Ne hatirlatmami istersin? ⏰",
                };
              }

              return {
                handled: true,
                text: await handleAdd(config, addIntent, message),
              };
            }

            if (REMINDER_ID_RE.test(original) && /\b(sil|kaldir|iptal)\b/u.test(normalized)) {
              return {
                handled: true,
                text: "Hangi MINDER_ID silinsin? ⏰",
              };
            }

            if (reminderishText(normalized)) {
              return {
                handled: true,
                text: "Ne zaman olsun? ⏰",
              };
            }
          } catch (error) {
            return {
              handled: true,
              text: "Islem tamamlanamadi. Tekrar dene. ⏰",
            };
          }

          return;
        },
        { priority: 1000, timeoutMs: 20000 },
      );

    api.on(
      "inbound_claim",
      async (event) => {
        if (!isMinderInbound(event, config)) {
          return;
        }

        const original = asText(event.bodyForAgent || event.body || event.content || event.transcript).trim();

        if (!original) {
          return;
        }

        const normalized = normalizeTurkishAscii(original);

        if (!normalized || normalized.startsWith("/")) {
          return;
        }

        try {
          if (parseListIntent(normalized)) {
            return {
              handled: true,
              reply: buildReply(await handleList(config)),
            };
          }

          const removeIntent = parseRemoveIntent(original, normalized);

          if (removeIntent) {
            return {
              handled: true,
              reply: buildReply(await handleRemove(config, removeIntent.id)),
            };
          }

          const addIntent = parseAddIntent(original, config.timezone);

          if (addIntent?.kind === "clarify_time") {
            return {
              handled: true,
              reply: buildReply("Saat kac olsun? ⏰"),
            };
          }

          if (addIntent) {
            const message = extractReminderMessage(original, addIntent.remainder);

            if (!message) {
              return {
                handled: true,
                reply: buildReply("Ne hatirlatmami istersin? ⏰"),
              };
            }

            return {
              handled: true,
              reply: buildReply(await handleAdd(config, addIntent, message)),
            };
          }

          if (REMINDER_ID_RE.test(original) && /\b(sil|kaldir|iptal)\b/u.test(normalized)) {
            return {
              handled: true,
              reply: buildReply("Hangi MINDER_ID silinsin? ⏰"),
            };
          }

          if (reminderishText(normalized)) {
            return {
              handled: true,
              reply: buildReply("Ne zaman olsun? ⏰"),
            };
          }
        } catch (error) {
          return {
            handled: true,
            reply: buildReply("Islem tamamlanamadi. Tekrar dene. ⏰", true),
          };
        }

        return;
      },
      { priority: 100 },
    );
  },
});
