import { mkdirSync } from "node:fs";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { dateSpec, MINUTE, parseClockStart, TIMEZONE } from "./src/istanbul.js";
import { formatSchedule } from "./src/reminder-intent.js";
import { ReminderEngine } from "./src/reminders.js";

const USAGE = "node cli.js [--at YYYY-MM-DDTHH:MM]  (" + TIMEZONE + ")";

async function main(args) {
  if (args.length === 1 && args[0] === "--help") {
    console.log(USAGE);
    return;
  }
  const simulated = args.length === 2 && args[0] === "--at";
  let now = simulated ? parseClockStart(args[1]) : null;
  if (args.length && (!simulated || now === null)) {
    console.error(USAGE);
    process.exitCode = 1;
    return;
  }

  const directory = new URL("./.minder/", import.meta.url);
  mkdirSync(directory, { recursive: true });
  const database = fileURLToPath(new URL(simulated ? "demo.sqlite" : "reminders.sqlite", directory));
  const clock = simulated ? () => now : Date.now;
  const engine = new ReminderEngine({ database, clock });
  const input = createInterface({ input: process.stdin, crlfDelay: Infinity });

  function printDeliveries(events) {
    for (const event of events) {
      const schedule = formatSchedule({ kind: "once", spec: dateSpec(event.dueAt) });
      console.log(schedule + "  " + event.text);
    }
  }

  let timer;
  try {
    console.log("⏰ MINDER · " + TIMEZONE);
    console.log("/time · /deliveries · /event ID mesaj · /exit" + (simulated ? " · /advance dakika" : ""));
    printDeliveries(engine.tick());
    if (!simulated) {
      timer = setInterval(() => {
        try {
          printDeliveries(engine.tick());
        } catch {
          console.error("Islem tamamlanamadi. Tekrar dene. ⏰");
          process.exitCode = 1;
          input.close();
        }
      }, 1000);
    }

    for await (const raw of input) {
      const line = raw.trim();
      if (!line) continue;
      if (line === "/exit") break;
      if (line === "/time") {
        console.log(dateSpec(clock()).replace("@", " ") + " " + TIMEZONE);
      } else if (line === "/deliveries") {
        const events = engine.deliveries();
        if (events.length) printDeliveries(events);
        else console.log("Teslim kaydi yok. ⏰");
      } else if (line === "/advance" || line.startsWith("/advance ")) {
        const minutes = Number(line.match(/^\/advance (\d{1,5})$/u)?.[1]);
        if (simulated && minutes >= 1 && minutes <= 10_080) {
          now += minutes * MINUTE;
          console.log(dateSpec(now).replace("@", " ") + " " + TIMEZONE);
          printDeliveries(engine.tick());
        } else {
          console.log(simulated ? "/advance dakika (1–10080)" : "/advance icin --at ile baslat. ⏰");
        }
      } else {
        const event = line.match(/^\/event\s+(\S{1,128})\s+(.+)$/u);
        if (!event && (line === "/event" || line.startsWith("/event "))) {
          console.log("/event ID mesaj");
          continue;
        }
        if (!simulated) printDeliveries(engine.tick());
        console.log(engine.handle(event ? event[2] : line, event?.[1]) ?? "Bir hatirlatma istegi yaz. ⏰");
      }
    }
  } finally {
    clearInterval(timer);
    input.close();
    engine.close();
  }
}

try {
  await main(process.argv.slice(2));
} catch {
  console.error("Islem tamamlanamadi. Tekrar dene. ⏰");
  process.exitCode = 1;
}
