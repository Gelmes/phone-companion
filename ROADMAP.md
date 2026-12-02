# phone-companion — roadmap

Working name. A self-hosted phone app for driving Claude Code sessions on this
Windows laptop: notifications, approvals, chat, terminal. Replaces Moshi, whose
Android app skips the e2ee key fetch on Windows hosts (diagnosed 2026-11-20).

## Architecture

```
 phone (PWA, home-screen app)
   │  HTTPS + WebSocket, Tailscale only (tailscale serve → valid *.ts.net cert)
   ▼
 companion server (Node, 127.0.0.1 only)
   ├─ hook endpoint  ◄── Claude Code hooks (Notification, Stop, PreToolUse, SessionStart/End)
   ├─ session store  ◄── ~/.claude/projects/**/*.jsonl transcripts
   ├─ push           ──► Web Push (VAPID, self-hosted) to the phone
   └─ terminals      ──► herdr / ConPTY panes (later phases)
```

- Nothing leaves the tailnet; no third-party relay, so no e2ee key dance.
- Auth: Tailscale identity (`Tailscale-User-Login` header from `tailscale serve`) + a device token.
- PWA, not native: no app store, no Android toolchain; installs from Chrome.
- **Terminals: build on `hc` (herdr-core 0.1.21), not on a herdr front-end.** `hc` is the
  server that keeps the terminals alive; the herdr desktop app shows them (each `hc ls` entry
  has `where: "Center / Hub"` = workspace / tab). `hc` already gives us: `ls` (detects
  claude-code + working/done), `read` (screen + history), `send`/`keys`/`interrupt`, `events`
  (live stream), `attach`. Our app is then one more client beside the GUI, on the same terminals.
  Answered 2026-11-20 (a peer agent): the herdr TUI (`herdr.sock`, 0.9.5) keeps its
  **own** panes, not hc's. Building on hc covers the herdr GUI and peerlink-spawned agents
  (`pl-*` terminals), but not sessions started in the herdr TUI; those get alerts only.

## Feel (2026-11-20)
Moshi felt **fluid**; that's a requirement, not a nice-to-have. Every screen should feel native:
60 fps transitions and gestures, instant optimistic UI (tap → visible reaction in <100 ms), no
layout jumps, no spinners where cached state can show, haptics on approve/deny, dark theme first.
Prefer CSS transforms/View Transitions; measure on the actual phone (Galaxy Z Fold5, folded + open).

## Phase 1 — MVP: alerts + approvals (done 2026-11-20)
- [x] Server skeleton, served via `tailscale serve`
- [x] Hook bridge: `Notification`/`Stop` → push "needs input" / "finished"
- [x] Approvals: Allow / Deny **buttons on the notification itself**; first answer wins (phone or desk keyboard), so the host prompt is never held hostage
- [x] Inbox screen: live list of sessions (folder, branch, state, last message)
- [x] Installable PWA + Web Push

## Phase 2 — Chat view
- [x] Read a session's transcript as chat (messages, tool calls collapsed, diffs) — phone demo confirmed 2026-11-24
- [x] Reply to a session from the phone (`hc send`, optimistic bubble, Stop button)
- [x] Speech input (Web Speech API mic button; Gboard voice also works)

## Phase 3 — Workspaces + terminal
- [x] Sidebar with workspaces (projects / herdr tabs / sessions), jump-to (drawer, edge swipe)
- [x] Web terminal (xterm.js) attached to herdr / ConPTY panes (`hc attach` in ConPTY over WebSocket; desk terminal takes the phone's size while attached and gets its own size back on detach; watch-only option)
- [x] Terminal gestures (one/two-finger scroll, pinch zoom, flick for left/right)
- [x] Toolbar row: Esc, Tab, Ctrl, arrows, `/` commands — **user-customizable**; draggable D-pad; keys drag to reorder
- [x] Reconnect cleanly after sleep/network change; scrollback always from hc (`attach --history 3000`)

## Pairing lockdown (done 2026-11-24, 52668a9)
- [x] `allowedLogins` locked to the user's Tailscale login
- [x] New devices stay pending until approved from an approved device or at the desk (`node scripts/devices.mjs`); a push announces each request
- [x] Devices sheet in the drawer: approve, revoke (signs out at once), remove unused
- [x] Fix the first-load race that paired one browser several times
- [x] Pruned to two devices: the Fold5 and the Windows PC

## Next up (agreed 2026-11-24, in this order)

### 1. Always-on server (done 2026-11-24)
The app is for when you are away from the desk; a crash or a reboot must not leave it dead.
- [x] Supervisor (`scripts/supervise.mjs`, `npm start|stop|restart|status`) restarts the server after a crash, with backoff; log at `%APPDATA%\phone-companion\server.log`
- [x] Starts at Windows logon: per-user Task Scheduler task `phone-companion` (`scripts/install-autostart.ps1`, no admin). A console may flash for ~1 s at logon (`conhost --headless` is refused here)
- [x] Loopback `/healthz`; a hung server is killed after 3 missed checks; crash loop (5 exits in 5 min) pauses 10 min and pushes one alert
- [x] `tailscale serve` was set with `--bg`, which tailscaled persists across reboots
- [ ] Verify on a real reboot

### 2. peerlink in the app
Most sessions are peerlink agents, and their questions to you reach only the terminal or Discord.
The app stays a **client**: it reads and answers, it never coordinates.
Interface (agreed with the peerlink maintainer, 2026-11-24): the daemon HTTP API at 127.0.0.1:7899 only, never
~/.peerlink files (messages.jsonl patches records by id and is rewritten). Reads take
`X-Peerlink-Key`: `/api/inbox`, `/api/peers?local=1`, `/api/tasks`, `/api/snapshot`, `/api/stream`
(SSE, full snapshot on change → diff inbox ids for push). Writes as you (`POST /api/inbox`,
`/api/web/send`, task notes) refuse the key by design; answering from the phone needs a new
peerlink "client" kind (own token, approved once by you, audited, modelled on agentslink.py).
Built in the peerlink fork.
- [x] server/peerlink.js now uses `/api/peers?local=1` (polled every 5 s), not the ~/.peerlink files
- [x] The paired-client API landed (peerlink 8ad4397, docs/reference.md "Paired apps")
- [x] server/peerclient.js: pairs as "phone-companion", one daemon stream fanned out to phones, push for needs-answer messages (option buttons on the notification)
- [x] Peerlink tab: every message to you, badged Needs answer / Info / Task; options, reply, dismiss; approvals and tasks with Approve/Deny, Done/Failed; info marked read when seen
- [x] Paired on the phone (2026-11-24)
- [x] Agent list: space, role, current summary, busy/idle, context, open tasks; open chat, message or task (0.6.0)
- [x] Task view (the task record: notes, subtasks, decisions; add a note) (0.6.0)

### 3. Diff viewer (0.7.0)
- [x] Per-session `git diff` (working tree and staged, plus new files) for the session's repo, by file; recent commits too
- [x] Syntax-coloured, collapsible files, line numbers, wrap toggle
- [x] Reachable from the chat header and from an approval (see what changed before allowing)

### 4. Usage / rate-limit view (0.8.0)
Low priority: Moshi users barely mentioned it.
- [x] Token usage from the transcripts: last ~5 h, today, 7 days, per day, by model, by project
- [x] Banner when peerlink holds agents on the usage limit (with reset time)
- [ ] Plan limit % (5 h / weekly): Claude Code only hands it to status-line scripts (`rate_limits`), and none arrive here today

### Done along the way (2026-11-24)
- [x] Chat: attach images (shrunk on the phone, put beside the terminal with `hc put`, sent as "[Image: <path>]" lines; thumbnails in the chat, kept 30 days)
- [x] Alerts button is a bell icon (no overlap with the tabs on the folded phone)

### Small leftovers
- [x] Key bar: drag to reorder (0.8.1)
- [x] Phone push: the Fold5 is subscribed

## Files from agents (0.9.0, picked 2026-11-24)
- [x] File viewer: code, Markdown, images, folders, downloads; read-only, home folder only, secrets deny-listed
- [x] Opens from chat paths, peerlink paths and attachments, the Changes view (Open + Files tab)

## Phone pairs with each machine (peerlink app API, 2026-12-01 → 2026-12-02)
Goal: the phone talks to every machine's peerlink daemon itself; this PC's server is only needed to install the app.
Spec: `docs/peerlink-app-api.md`. peerlink side built by its maintainer (0.9.144–0.9.149), app side 0.28–0.37.
- [x] Pair from the phone with an https invite (Tailscale serve on that machine); rename, change address, remove (0.28–0.35)
- [x] One tab per machine, even when paired both ways (from the phone and through this PC) (0.32)
- [x] Sessions of other machines on the Sessions tab, with state, prompts answered from the card (0.29–0.31)
- [x] Chat with a session on another machine: transcript, reply, keys, prompts (0.31; peerlink 0.9.146)
- [x] Replies to agents in a plain terminal (not herdr/tmux) go as peerlink messages (0.37.1)
- [x] Alerts straight from each machine (its own Web Push, phone's VAPID key) (0.33; peerlink 0.9.147)
- [x] Live terminals on other machines, watch or drive (0.34; peerlink 0.9.148, setting off by default)
- [x] Alerts set up at pairing with no second OK (invite grant), Allow also in the web UI, topmost ask (0.37; peerlink 0.9.149)
- [x] **Step 3, uploads: images in other machines' chats** (0.38; peerlink 0.9.150). In the plan from the start (`POST sessions/<id>/upload`),
  but left out of the step 3 task sent to peerlink, so 0.9.146 shipped without it. Asked 2026-12-02 (t124)
- [x] **Step 5** — diff, commands, stop/focus (0.39; peerlink 0.9.151); usage (0.42; peerlink 0.9.153); files (0.43; peerlink 0.9.154) (Marco approved all incl. stop + files 2026-12-02; peerlink t125, order diff → commands → focus/stop → files → usage): files (`GET files?path=`), diffs (`sessions/<id>/diff`), usage, slash-command
  list, stop / focus an agent — so Changes, Files, Usage, the `/` picker and End work on other machines too
- [x] Shells list per machine (`GET terminals`, 0.9.148): on its Agents tab, opens in the terminal view (0.41)
- [x] Run without this PC's server (0.44): starts and runs on the phone's own pairings with the server off, This PC paired both ways shows once, one source of alerts, key kept on the phone. tested by Marco with the server stopped 2026-12-02 (direct pairings, This PC included, kept working)
- [ ] Retire the "through this PC" connections (plan: `docs/retire-server.md`):
  1. [x] This PC is its peerlink pairing, server up or not (0.50)
  2. [x] Answer from the notification for every machine (service worker → that machine's peerlink) (0.51)
  3. [x] Quiet / Off per kind in the service worker (0.52)
  4. [x] Opt-in "Your turn" alerts from peerlink (George, 0.9.156; app 0.53)
  5. [ ] Move machines off the server (0.53: Pair from this phone, old pairing removed), then switch off its relay, hooks, hc and herdr code
  6. [ ] Side panel without the herdr layout
- [x] Renfri on peerlink 0.9.155 (2026-12-02)
- [x] Session cards from peerlink match This PC's: last reply, "Your turn", real last activity (0.47; peerlink 0.9.155)

## Ideas, not scheduled
- [x] Start and end agents from the phone and the desk, through herdr-app (0.14.0). Resume (claude --resume) not yet
- [ ] Notification controls: choose what pushes, Buzz/Quiet/Off per kind (done, 0.40); mute a session, quiet hours (not yet)
- [ ] Search across transcripts and peerlink messages
- [x] Answer Claude's questions (AskUserQuestion) from the phone (0.10.0; key sequence verified on 2.1.331)
- [ ] More from the Moshi user research (below)

## Moshi user research (2026-11-20)
Evidence: ~85 iOS App Store reviews (4.7★ avg), ~6 HN comments, vendor docs. Reddit/X/Play Store:
nothing reachable. Vendor-only features are marked as such.

**What users praise, most to least:**
1. Sessions that survive drops and reattach (mosh → tmux/herdr), ~15 reviews → `hc` keeps terminals alive; the app must reconnect cleanly.
2. Push + tap-to-approve from the notification, ~5 reviews → Phase 1 core.
3. Agent-oriented input: toolbar (Ctrl/Esc/Tab/arrows), draggable D-pad, pinch zoom, tmux/herdr shortcut panels; users want the toolbar **customizable**.
4. Chat View (thin, 1–2 reviews): transcript as chat, tool cards, approve/deny bar, Stop, subagent tabs; input goes back into the same terminal.
5. Voice, diff, browser preview, usage rings, Live Activities: documented by the vendor, barely mentioned by users → low priority.

**Complaints to design around:**
- Approval UI too heavy for a yes/no → **answer from the notification's buttons**; inbox card is secondary.
- The hook takes over the host prompt until it times out → **first answer wins**, phone or keyboard; never block the desk.
- Fragile pairing (QR picks the wrong LAN IP), SSH auth errors → Tailscale name + `tailscale serve`, no pairing dance.
- Broken scrollback after reconnect, buffer corruption → read history from `hc read`, never from a phone-side buffer.
- Battery drain → no constant socket when the app is in the background; push does the waking.
- Paywalls, closed source, prompts sent to vendor servers → ours is self-hosted and stays on the tailnet.

**Competitor ideas worth stealing:** chat-first view that hides tool calls (Happy Coder), two-way realtime voice (Happy), better keyboard/mouse on tablets (Blink).

Sources: App Store review feed `itunes.apple.com/us/rss/customerreviews/id=6757859949/sortBy=mostRecent/json`,
getmoshi.app/guides/claude-code, getmoshi.app/docs/chat-view, getmoshi.app/compare/happy, news.ycombinator.com/item?id=49646100.
