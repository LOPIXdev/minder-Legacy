import { mkdirSync } from "node:fs";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { dateSpec, MINUTE, parseClockStart, TIMEZONE } from "./src/istanbul.js";
import { formatSchedule } from "./src/reminder-intent.js";
import { ReminderEngine } from "./src/reminders.js";
import { createTelegramTransport, readTelegramConfig } from "./src/telegram.js";

const USAGE = "node cli.js [--at YYYY-MM-DDTHH:MM | --telegram]  (" + TIMEZONE + ")";
const TELEGRAM_STATUS = {
  acknowledged: "Telegram API onayladı",
  rejected: "Telegram reddetti",
  unknown: "Telegram sonucu belirsiz",
};

async function main(args) {
  if (args.length === 1 && args[0] === "--help") {
    console.log(USAGE);
    return;
  }
  const simulated = args.length === 2 && args[0] === "--at";
  const useTelegram = args.length === 1 && args[0] === "--telegram";
  let now = simulated ? parseClockStart(args[1]) : null;
  if (args.length && !useTelegram && (!simulated || now === null)) {
    console.error(USAGE);
    process.exitCode = 1;
    return;
  }
  const config = useTelegram ? readTelegramConfig(process.env) : null;
  if (useTelegram && !config) {
    console.error("Telegram için MINDER_TELEGRAM_BOT_TOKEN ve MINDER_TELEGRAM_USER_ID gerekli.");
    process.exitCode = 1;
    return;
  }

  const directory = new URL("./.minder/", import.meta.url);
  mkdirSync(directory, { recursive: true });
  const databaseName = config?.databaseName ?? (simulated ? "demo.sqlite" : "reminders.sqlite");
  const clock = simulated ? () => now : Date.now;
  const engine = new ReminderEngine({ database: fileURLToPath(new URL(databaseName, directory)), clock });
  const telegram = createTelegramTransport({ config, engine });
  const input = createInterface({ input: process.stdin, crlfDelay: Infinity });

  let timer;
  let outbound = Promise.resolve();
  let polling;
  let pollUnavailable = false;
  let stopping = false;

  function fail() {
    if (stopping) return;
    stopping = true;
    console.error("Islem tamamlanamadi. Tekrar dene. ⏰");
    process.exitCode = 1;
    input.close();
  }

  function tick(showEmpty = false) {
    const events = engine.tick();
    if (showEmpty && !events.length) console.log("Yeni bildirim yok. ⏰");
    for (const event of events) console.log(event.text);
    if (telegram && events.length) {
      outbound = outbound.then(async () => {
        for (const event of events) {
          const status = await telegram.deliver(event);
          if (!stopping) {
            const label = TELEGRAM_STATUS[status] ?? "Telegram denenmedi";
            const log = status === "rejected" || status === "unknown" ? console.error : console.log;
            log(label + " · " + event.reminderId);
          }
        }
      }).catch(fail);
    }
  }

  function printOutbox() {
    const events = engine.outbox();
    if (!events.length) {
      console.log("Teslim kaydi yok. ⏰");
      return;
    }
    console.log("⏰ Bildirimler · Yerel kayıt");
    for (const event of events) {
      const schedule = formatSchedule({ kind: "once", spec: dateSpec(event.dueAt) });
      console.log(schedule + "  " + event.text);
      const status = telegram ? " · " + (TELEGRAM_STATUS[event.telegramStatus] ?? "Telegram denenmedi") : "";
      console.log("ID: " + event.reminderId + status);
    }
  }

  function poll() {
    if (!telegram || polling || stopping) return;
    polling = telegram.poll().then((ok) => {
      if (!ok && !pollUnavailable && !stopping) console.error("Telegram bağlantısı kurulamadı.");
      pollUnavailable = !ok;
    }).catch(fail).finally(() => { polling = undefined; });
  }

  try {
    const mode = simulated ? "kontrollü saat" : telegram ? "Telegram açık" : "yerel saat";
    console.log("⏰ MINDER · " + TIMEZONE + " · " + mode);
    console.log("/time · /outbox · /tick · /event ID mesaj · /exit" + (simulated ? " · /advance dakika" : ""));
    if (telegram) console.log("Telegram için botla özel sohbette bir mesaj gönder.");
    tick();
    poll();
    if (!simulated) {
      timer = setInterval(() => {
        try {
          if (!stopping) tick();
          poll();
        } catch {
          fail();
        }
      }, 1000);
    }

    for await (const raw of input) {
      const line = raw.trim();
      if (!line) continue;
      if (line === "/exit") break;
      if (line === "/time") {
        console.log(dateSpec(clock()).replace("@", " ") + " " + TIMEZONE);
      } else if (line === "/outbox" || line === "/deliveries") {
        printOutbox();
      } else if (line === "/tick") {
        tick(true);
      } else if (line === "/advance" || line.startsWith("/advance ")) {
        const minutes = Number(line.match(/^\/advance (\d{1,5})$/u)?.[1]);
        if (simulated && minutes >= 1 && minutes <= 10_080) {
          now += minutes * MINUTE;
          console.log(dateSpec(now).replace("@", " ") + " " + TIMEZONE);
          tick(true);
        } else {
          console.log(simulated ? "/advance dakika (1–10080)" : "/advance icin --at ile baslat. ⏰");
        }
      } else {
        const event = line.match(/^\/event\s+(\S{1,128})\s+(.+)$/u);
        if (!event && (line === "/event" || line.startsWith("/event "))) {
          console.log("/event ID mesaj");
          continue;
        }
        if (!simulated) tick();
        const eventId = event && (telegram ? "cli:" + event[1] : event[1]);
        if (eventId?.length > 128) {
          console.log("Olay ID’si çok uzun. ⏰");
          continue;
        }
        console.log(engine.handle(event ? event[2] : line, eventId ?? undefined) ?? "Bir hatirlatma istegi yaz. ⏰");
      }
    }
  } finally {
    stopping = true;
    clearInterval(timer);
    input.close();
    telegram?.stop();
    await Promise.all([outbound, polling]);
    engine.close();
  }
}

try {
  await main(process.argv.slice(2));
} catch {
  console.error("Islem tamamlanamadi. Tekrar dene. ⏰");
  process.exitCode = 1;
}
