import { createHash } from "node:crypto";

function positiveInteger(value) {
  return Number.isSafeInteger(value) && value > 0 && value < Number.MAX_SAFE_INTEGER;
}

export function readTelegramConfig(env) {
  const token = env.MINDER_TELEGRAM_BOT_TOKEN?.trim();
  const user = env.MINDER_TELEGRAM_USER_ID?.trim();
  if (!token || !/^[1-9]\d*:[A-Za-z0-9_-]{20,}$/u.test(token)) return null;
  if (!user || !/^[1-9]\d*$/u.test(user) || !positiveInteger(Number(user))) return null;
  const bot = token.split(":")[0];
  const key = createHash("sha256").update(bot + ":" + user).digest("hex").slice(0, 24);
  return { token, userId: Number(user), databaseName: "telegram-" + key + ".sqlite" };
}

function ownerText(update, userId) {
  const message = update.message;
  if (
    !positiveInteger(message?.message_id) || message.chat?.type !== "private" ||
    message.chat.id !== userId || message.from?.id !== userId || message.from.is_bot !== false ||
    message.sender_chat || typeof message.text !== "string" || message.text.length > 1024 ||
    /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(message.text)
  ) return null;
  return message.text.trim() || null;
}

export function createTelegramTransport({ config, engine, request = fetch }) {
  if (!config) return null;
  const stop = new AbortController();
  let offset;
  let verified = false;

  async function call(method, data, timeout) {
    try {
      const response = await request("https://api.telegram.org/bot" + config.token + "/" + method, {
        method: "POST",
        redirect: "error",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(data),
        signal: AbortSignal.any([stop.signal, AbortSignal.timeout(timeout)]),
      });
      return { ok: response.ok, status: response.status, body: await response.json() };
    } catch {
      return null;
    }
  }

  async function send(key, text) {
    if (!verified || stop.signal.aborted || !engine.claimTelegramAttempt(key)) return null;
    // The claim is stored as unknown before sending. A lost response or crash
    // leaves it unknown and never triggers an automatic resend.
    const response = await call("sendMessage", {
      chat_id: config.userId,
      text,
      link_preview_options: { is_disabled: true },
    }, 5000);
    const body = response?.body;
    if (
      response?.ok && body?.ok === true && positiveInteger(body.result?.message_id) &&
      body.result.chat?.type === "private" && body.result.chat.id === config.userId
    ) {
      engine.finishTelegramAttempt(key, "acknowledged");
      return "acknowledged";
    }
    if (response && response.status < 500 && body?.ok === false &&
        Number.isInteger(body.error_code) && body.error_code >= 400 && body.error_code < 500) {
      engine.finishTelegramAttempt(key, "rejected");
      return "rejected";
    }
    return "unknown";
  }

  return {
    async poll() {
      if (stop.signal.aborted) return true;
      const response = await call("getUpdates", {
        offset, timeout: 10, limit: 20, allowed_updates: ["message"],
      }, 15_000);
      if (!response?.ok || response.body?.ok !== true || !Array.isArray(response.body.result)) return false;
      for (const update of response.body.result) {
        if (stop.signal.aborted) break;
        if (!positiveInteger(update?.update_id)) continue;
        const text = ownerText(update, config.userId);
        if (text) {
          verified = true;
          const eventId = "telegram:" + update.update_id;
          const reply = engine.handle(text, eventId);
          await send("reply:" + eventId, reply ?? "Bir hatirlatma istegi yaz. ⏰");
        }
        offset = Math.max(offset ?? 0, update.update_id + 1);
      }
      return true;
    },
    deliver(event) {
      return send("due:" + event.reminderId + ":" + event.dueAt, event.text);
    },
    stop() {
      stop.abort();
    },
  };
}
