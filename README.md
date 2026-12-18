<p align="center">
  <!-- [GÖRSEL 1: AI üretimi MINDER karakter/logosunu buraya ekle] -->
  <img src="https://github.com/user-attachments/assets/b6413796-e0a3-47ef-815f-720cc1276a5b" alt="MINDER Avatar" width="130" />
</p>

<h1 align="center">MINDER</h1>

<p align="center">
  <strong>A reminder should not depend on a language model waking up on time.</strong>
</p>

<p align="center">
  <em>From a prompt-driven Telegram agent to a deterministic, SQLite-backed reminder engine.</em>
</p>

---

MINDER started as the smallest specialist in my personal AI-agent ecosystem: a Turkish-language assistant meant to take natural messages like *"remind me in 5 minutes"* and deliver them on schedule. In real use, model timeouts, duplicate cron jobs, and empty agent replies exposed a simple architectural truth—**interpreting a request and executing a scheduled action do not belong in the same reliability layer.**

I separated timed delivery and recognized commands from LLM generation, debugged the real execution chain layer by layer, and later recovered the core workflow as a self-contained **Node.js + SQLite** prototype with a controlled clock and reproducible tests.

---

## The Story: Why I Rebuilt It

### 1. The Prompt-Driven Start (March 2026)
In its first version, MINDER ran on OpenClaw and Telegram. Behavior was defined through markdown identity/policy files, and scheduled reminders triggered a full `agentTurn`—meaning a language model had to wake up and generate a reply just to deliver a message whose text and time were already known.

When I first noticed reminders failing, I looked for a cheaper model. The better question turned out to be: *why is an LLM running at delivery time at all?*

<p align="center">
  <img src="https://github.com/user-attachments/assets/391a6e07-404b-4618-8bb2-2046fec8393d" alt="Initial Telegram setup and persona configuration" width="280" />
  &nbsp;&nbsp;&nbsp;
  <img src="https://github.com/user-attachments/assets/644941ac-da35-4ac4-9126-de05cfa6fefb" alt="Real Telegram usage showing language drift and redundant confirmations" width="280" />
</p>
<p align="center">
  <sub><em>Left: Initial persona setup in Telegram (March 2026). Right: Real usage showing why a pure-LLM loop is noisy for simple reminders—language drift, redundant confirmations, and inconsistent replies.</em></sub>
</p>

### 2. Separating Reasoning from Execution (May 2026)
Moving scheduled delivery to Linux user `crontab` and small Bash scripts removed the model dependency from timed notifications—but debugging the full chain revealed how many layers sit between a chat message and a reliable alert:

* **Environment & Cron Semantics:** A running service did not guarantee the sender script resolved the right binary path, and cron's special handling of `%` broke the one-shot year guard until escaped.
* **Action vs. Acknowledgement:** Even after a reminder was successfully created, the agent turn occasionally ended with `stopReason=stop payloads=0`—leaving the user with an error and inviting duplicate retries.
* **Loaded ≠ Executed:** An initial extension hook (`inbound_claim`) was loaded by the gateway without intercepting the real Telegram path. Inspecting the host dispatch contract and moving recognized intents to `before_dispatch` finally returned deterministic replies before a model turn began.
* **Verifying AI Coding Agents:** While experimenting with alternative coding agents under quota limits, I ran into repetitive loops, out-of-scope file edits, and reported "PASS" results that exited with `1` in the terminal. That episode permanently changed my workflow: *separate the agent proposing a change from the terminal evidence proving it works.*

### 3. Honest Audit & Local Recovery (Late 2026)
Months later, a static source audit of the May V2 archive uncovered a critical flaw in the legacy cancellation script (`minder_remove.sh`): it checked for the marked crontab block with `grep -qF` (which signals via exit status, not stdout) while the caller captured stdout and compared it against `"true"`. Under that branch, rewriting the crontab could have dropped unrelated user cron jobs.

Instead of patching a shared host scheduler, I recovered MINDER's core contract as a clean, offline **Node.js + SQLite** prototype that owns its own state and can be tested without external APIs, VPS access, or live credentials.

---

## Architecture Evolution

```text
[V1 · March 2026]  Telegram ──> OpenClaw Agent ──> Model Turn ──> Cron ──> Model Turn ──> Telegram
                                                                           (timeout / empty reply risk)

[V2 · May 2026]    Telegram ──> before_dispatch ──> Intent Parser ──> Bash Scripts ──> User Crontab ──> Sender
                                (recognized Turkish intents)                           (shared host state risk)

[Recovered Demo]   Turkish CLI ──> Intent Parser ──> Reminder Engine ──> SQLite Store ──> Local Outbox
                   (explicit Istanbul clock)         (idempotent IDs & occurrences)       (optional Telegram stub)
```

---

## Recovered Prototype: What It Guarantees

The recovered local runtime (`Node.js 24+`, `SQLite`) focuses on an explicit, testable contract rather than broad feature count:

* **Turkish Command Parsing:** Supports structured relative reminders, daily recurrence, listing, and exact-ID cancellation.
* **Explicit Time Domain:** Uses an injectable `Europe/Istanbul` clock (`/time`, `/advance`, `/tick`) so midnight and year rollovers can be tested on demand.
* **Input Replay Protection:** Replaying the same explicit `/event <id>` returns the same reminder identity instead of creating duplicates.
* **Occurrence-Level Deduplication & Outbox:** Repeated scheduler ticks do not create duplicate local deliveries, and canceling an active reminder stops future occurrences while preserving past delivery history.

---

## Try the Local Demo

Requires **Node.js 24+**. From the recovered runtime directory, start the CLI with a controlled clock set just before midnight:

```bash
node cli.js --at 2026-12-31T23:57
```

Run through the synthetic acceptance scenario inside the CLI:

```text
/event demo-1 5 dakika sonra "Fırını kontrol et" diye hatırlat
/event demo-1 5 dakika sonra "Fırını kontrol et" diye hatırlat
/advance 5
/tick
Her gün saat 08:09 "Masayı topla" diye hatırlat
/advance 487
/outbox
iptal et <active daily reminder ID>
/advance 1440
/outbox
/exit
```

**What you will observe:**
1. Submitting `/event demo-1` twice returns the **exact same reminder ID**.
2. Advancing 5 minutes crosses midnight into `2027-01-01 00:02` and triggers **one** local delivery.
3. Running `/tick` again produces **no duplicate delivery**.
4. Advancing 487 minutes triggers the `08:09` daily reminder; after canceling it by exact ID and advancing a full day (`1440` min), `/outbox` still holds **exactly two** delivery records.

Run the automated test suite:

```bash
node --test
```

*(Final recovery acceptance recorded **17 passing automated tests** alongside manual controlled-clock verification.)*

---

## Scope, Limitations & My Role

* **Not a production service:** This repository is a recovered engineering retrospective and offline demonstrator, not a hosted reminder service or a guarantee of exactly-once network delivery.
* **Historical vs. current boundary:** Live Telegram delivery was observed in the historical May 2026 deployment; in the recovered local prototype, the optional Telegram adapter (`--telegram`) is **stub-tested** and not required to run the demo.
* **AI-assisted engineering:** I defined the workflow, architectural boundaries, and acceptance criteria, debugged runtime failures in the terminal, and directed AI coding agents for implementation and refactoring. Every claim in this README is grounded in the archived source history and recorded tests.
