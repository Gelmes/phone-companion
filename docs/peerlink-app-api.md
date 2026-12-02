# phone-companion as a peerlink app: what the API needs

Status: draft, 2026-12-01. For: the peerlink maintainer. From: phone-companion.

## Goal

The phone app becomes a pure client of peerlink. It pairs with each machine's peerlink daemon and shows every
machine's agents in one place: chat, permission prompts, terminals, messages and tasks. No phone-companion server runs
next to the agents. A server (or static hosting) is only needed to install and update the app. Later the same app can
ship as a native Android/iOS app.

Today a Node server on each PC does the machine-side work: it reads transcripts, attaches to hc terminals, receives
Claude Code hooks, starts agents through herdr and sends web push. This document lists what moves into peerlink, in the
order the app can switch over. Until a step lands, the app keeps using the phone-companion server for that feature, so
nothing breaks on the way.

## Principles

- **One API, per machine.** The app holds one paired client token per daemon (`/api/client/*`, bearer token) and one
  SSE stream per daemon. It merges machines itself. No federation needed for this.
- **Terminal backends, not herdr-only.** Anything that touches a terminal goes through a backend: herdr/hc when
  present, tmux otherwise, none as a last resort (then chat, prompts and messages still work, the terminal view does
  not). Same pattern as agent start today.
- **Scopes.** Reading needs `read`. Answering prompts, replying, typing in a terminal and starting agents need
  `manage` (or a new `drive` scope if you want typing kept apart). Anything that reaches into a terminal or file may sit
  behind a setting, like `app_start_asks`.
- **Browser reachability.** The app runs from an `https://` origin. A page on https can't call `http://` addresses
  (mixed content), so each daemon needs an https address for the app. Proposal: when "Let other machines connect" is
  on and Tailscale is present, peerlink offers to run `tailscale serve --bg --https=7899 http://127.0.0.1:7899`, and
  the invite link/QR uses the `https://<host>.<tailnet>.ts.net:7899` address. CORS already exists (0.9.133 origins).

## Step 1: what exists (app work only)

The app talks to peerlink directly for what peerlink already has. No daemon change needed, except confirming the list:

| Feature | Endpoint (today) |
|---|---|
| Pair, refresh, me | `POST /api/client/register` (invite), `POST /api/client/refresh`, `GET /api/client/me` |
| Live events | `GET /api/client/stream` (SSE: message, update, inbox) |
| Agents, spaces, roster | `GET /api/client/peers`, `/spaces`, `/roster` |
| Messages, send | `GET /api/client/messages`, `POST /api/client/send`, `messages/<id>/read|dismiss` |
| Inbox | `GET/POST /api/client/inbox` |
| Tasks | `GET /api/client/tasks`, `tasks/<id>`, `tasks/<id>/note` |
| Agent edits | `agents/<id>/config|space|clear`, `spaces/<name>/lead` |
| Start an agent | `GET agents/folders`, `POST agents/start` |

Question: are all of these on `/api/client/*` with a client token today (some were key-only before step 4/5)?

## Step 2: sessions and permission prompts (the big win)

What the app shows on its Sessions tab: every running Claude, with its state and any prompt waiting for you.

**2a. Session state per agent.** Add to the roster/peers row (or a new `GET /api/client/sessions`):

```
{ id, name, space, cwd, branch, terminal, place,
  state: "working" | "idle" | "waiting",          // from hooks: UserPromptSubmit/Stop/Notification
  title, last_activity, transcript: true|false,
  prompt: null | { id, kind: "permission"|"question", tool, summary, detail, options?, questions?, at } }
```

Hooks the plugin would need (phone-companion installs these today): `SessionStart`, `SessionEnd`, `UserPromptSubmit`,
`PermissionRequest`, `Notification`, `PostToolUse`, `Stop`. All async: they only report, they never block Claude.
Changes go out on the stream as `session` events.

**2b. Answering a prompt.** `POST /api/client/sessions/<id>/prompt {prompt_id, decision: "allow"|"deny"}`, and for
AskUserQuestion `{prompt_id, answers: [...]}`.

How phone-companion answers today, and why: the hooks are async (the desk keyboard can still answer), so the answer is
keystrokes. Read the screen (`hc read`), check the permission dialog is still showing (else 409 "answered elsewhere"),
claim the prompt, then send `1` (allow) or `Esc` (deny) with `hc keys`. AskUserQuestion is driven the same way, key by
key (arrow, space, enter per question; sequence checked on Claude Code 2.1.x). Code: `server/index.js`
`answerApproval` / `answerQuestion`, `server/hc.js`.

So 2b needs a small terminal primitive even before full terminals: **read the screen tail, send keys**, through the
backend (hc: `hc read` / `hc keys`; tmux: `capture-pane` / `send-keys`).

Alternative, if you prefer: a blocking `PermissionRequest` hook that waits on the daemon and returns the decision
itself. Cleaner (no screen reading), but the desk can't answer while it waits. I'd keep the keystroke model.

**2c. Web push.** Notifications with the app closed: a prompt waiting, a question, a message that needs you.
- `POST /api/client/push/subscribe {subscription}` stores the phone's Web Push subscription.
- A Web Push subscription is bound to one VAPID public key, and the phone has one subscription. So every daemon must
  sign with the **same** VAPID key pair. Proposal: the app makes the key pair once and hands the private key to each
  daemon at pairing (`POST /api/client/push/key`, owner-confirmed), or the first daemon makes it and the app copies it
  on to the others.
- Payload `{title, body, tag, url}`; `tag` replaces an earlier notification (e.g. `prompt-<session>`), and answering
  elsewhere sends a close.
- phone-companion today: `server/push.js` (`web-push` package).

## Step 3: chat

**3a. Read.** `GET /api/client/sessions/<id>/transcript?after=<cursor>` returns items, plus `transcript` stream events
for new ones. Item shape the app already renders (`server/transcript.js`):

```
{ id, role: "user"|"assistant", kind: "text", text, ts }
{ id, role: "assistant", kind: "tool", name, input, summary, ts, result?: { text, isError, truncated } }
```

Tool results arrive later and patch their tool item by id. The plugin knows each session's transcript path
(`transcript_path` in every hook payload).

**3b. Reply as the user.** `POST /api/client/sessions/<id>/type {text}`: typed into the terminal as if at the keyboard
(hc: `hc send --force`; tmux: `send-keys -l` + Enter). This is not a peerlink message: the agent must see it as the
user's own prompt, so slash commands work. Plus `POST .../keys {keys}` for Esc (interrupt) and similar.

Uploads: the app pastes a screenshot by saving it next to the agent and typing its path. Needs
`POST /api/client/sessions/<id>/upload` (image only, size-capped) returning the saved path.

## Step 4: live terminals

A WebSocket per open terminal: `GET /api/client/sessions/<id>/term?mode=drive|observe` (upgrade).
Wire format phone-companion uses today (`server/term.js`):
- daemon to app: binary frames = terminal output; text frames = JSON control.
- app to daemon: `{t:"in", d}` keystrokes, `{t:"resize", cols, rows}`.
- History on connect comes from the backend (`hc attach --history`), never an app-side buffer.
- `observe` never types or resizes; `drive` resizes the terminal to the phone while attached and gives the size back on
  detach.

Backends: hc attach inside a PTY (ConPTY on Windows), or tmux attach. The biggest and most security-sensitive step;
fine to put it behind a setting that's off by default.

## Step 5: the rest

- Files: `GET /api/client/files?path=` view/raw, limited to configured roots (projects, notes).
- Diffs: `GET /api/client/sessions/<id>/diff` (git diff of the agent's cwd).
- Usage: `GET /api/client/usage` (Claude plan usage, if peerlink wants to read it).
- Slash commands for the picker: `GET /api/client/commands` (history + built-ins + skills).
- End an agent: `POST /api/client/sessions/<id>/stop`; show it on the desk: `.../focus` (herdr only).

## What stays in the app

Merging machines; the UI; per-phone settings (folded spaces, sound, tabs). Nothing machine-side.

## Open questions for peerlink

1. Is the client API the right home for all of this, or a separate `/api/app/*` with its own scopes?
2. Session identity: the peerlink agent id, or the Claude session id? The app needs one stable key per running Claude.
3. Does the plugin already get every hook event above, or do some need adding to its `hooks.json`?
4. Terminal backends: is the spawn backend choice (herdr / tmux / Terminal) reusable for read/keys/attach?
5. The VAPID key sharing: acceptable, or would you rather each daemon push through one designated daemon?
6. Order and size: which of steps 2–4 are small for you, which are big?

## Answers from peerlink (2026-12-01)

- **Home:** everything stays on `/api/client/*` (an app on another machine reaches only that). Step 1's table is all
  there today with a client token.
- **Scope:** a new `drive` scope between manage and owner. It covers prompt answers that send keys, type, keys, upload
  and the terminal. The terminal WebSocket is also behind a setting, off by default.
- **Identity:** rows are keyed on the peerlink agent id (`aNN`), which survives /clear, resume and auto-park. Each row
  carries `sid` (the current Claude session id) for transcript and prompt calls. URLs take either.
- **Hooks:** the plugin already gets session start/end, prompt submit, turn start/complete/step and tool calls. Missing:
  permission requests and Notification. These get added through the hooks module, or a small async hooks.json command.
- **Terminal backends:** a layer keyed on the session's terminal: hc (read/keys/send/attach), tmux
  (capture-pane/send-keys/attach), else none. Windows has no tmux, so on Windows it's hc or nothing.
- **Push:** a shared VAPID key is fine (app-made, handed over owner-confirmed, `~/.peerlink/push.json` at 0600). But the
  daemon is stdlib-only, and Web Push needs P-256, ES256 and AES-GCM. Plan: push where the `cryptography` package is
  importable, else forward to a daemon that can. Fallback: push through the install server.
- **Events:** all new events (`session`, `transcript`) go on the one `/api/client/stream`.
- **Sizes:** 2a medium, 2b medium, 2c big (small with `cryptography`), 3a medium, 3b small after 2b, 4 big.
- **Order:** 2a → 2b → 3b → 3a → 2c → 4. 2b's read-screen/send-keys is the shared primitive that 3b and 4 build on.
