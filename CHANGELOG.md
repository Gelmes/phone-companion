# Changelog

The version lives in `package.json`. The app shows it, plus the git commit, at the bottom of the
drawer, next to Devices. A `+` after the commit means uncommitted changes were running.

**Releasing:** bump `version` in `package.json`, add a section here, commit, then `npm run restart`.
The service worker's cache name comes from the build (since 0.5.2), so phones refresh by themselves.
Versioning: minor for a feature, patch for a fix.

## 0.65.0

- Unread FYIs count toward the badges: a machine's tab shows questions plus unread FYIs, and the installed app's icon shows the total across machines. Dismissing an FYI takes it off. A question that is also unread counts once.

## 0.64.2

- A Crewbell card mirrored from peerlink has no Ask box: its agent still runs in peerlink, so a question asked there would reach nobody. Answer it with its buttons, as before.

## 0.64.1

- When pairing can't reach a hub or a machine, the error now says why (for example "timed out", or the browser's own network or certificate error), not only "Can't reach".

## 0.64.0

- Reply / ask on a Crewbell hub's approval cards: ask the agent behind a card a question without deciding it. Its answer, and what you asked, show on the card. The card names the agent (not its id) and says how long ago it came in.

## 0.63.0

- Sleeping Crewbell agents show on the Sessions page with a "Sleeping" chip (and a hollow dot), in Active (folded with the idle ones unless pinned) and By space, and in the hub's Agents list. Tap one and send it a message to wake it. Hub agents also show in Active now, not only By space.
- The Agents list counts sleeping agents ("2 idle, 3 sleeping"), and a hub agent's time is its last activity, not 1970.

## 0.62.1

- A Crewbell hub paired on its own gets a tab named "Crewbell", not "Peerlink".

## 0.62.0

- Alerts straight from a Crewbell hub. After pairing, the phone hands the hub its alert key (you allow it once, in the hub's Inbox on that PC) and its subscription; the hub's questions, tasks and approvals then arrive with their options as buttons, answered straight to the hub, and close by themselves once answered anywhere.
- The app can be served by a Crewbell hub or any static host: `npm run build:app` writes it to `dist/app` (vendor files and build stamp included). With no phone-companion server on its origin, the phone makes its own alert key and runs on its own pairings.
- The service worker leaves `/v1/` (a hub's API on the same origin) alone.

## 0.61.0

- A Crewbell hub can be paired straight from the phone, with no phone-companion server in between: in "Add a machine", scan or paste the hub's https pairing link (Devices › Pair a phone, with the hub published on Tailscale). Its inbox, questions, tasks and approvals work as for a machine paired through the server. Alerts from the hub itself come in a later version.
- The Crewbell translation now lives in one place (`public/crewcore.js`), used by the server and the phone alike.

## 0.60.3

- A Crewbell pairing link on https (a hub published over Tailscale) is added through the server, not paired directly from the phone, which only peerlink supports.

## 0.60.2

- Scanning a Crewbell hub's pairing QR code (Devices, "Pair a phone") adds the hub straight away, as a scanned peerlink invite does.

## 0.60.1

- A Crewbell hub that restarts is back on the phone within about 5 seconds. Before, the app could wait up to a minute before it noticed.

## 0.60.0

- A Crewbell hub can be added as a machine. Paste its pairing link (or the 8-character code) under Devices; its inbox questions, tasks and approval requests then show up and push like a peerlink machine's, and answering one resolves it on the hub. Chat, terminal views and permission prompts from Crewbell agents come later.

## 0.59.1

- A permission card says what it is for. A prompt Claude Code announced only as "Claude needs your permission" now names the tool call that is running and shows its input, for agents on this PC and (with peerlink 0.9.167) on other machines. A rules lead's rule change shows the rule's text and, since only that computer's screen can answer it, no Allow or Deny.
- "See what changed so far" shows only when the agent's folder is a git repo: elsewhere it opened an empty page.

## 0.59.0

- Inbox items open on a tap: a task opens its full record (owner, requester, the whole text, every note, the tasks above and below it). A question, approval or info opens a sheet with the whole text, who sent it from which space and folder, when, its options and default, and the task it's about. An open question can be answered there, an approval allowed or denied. Buttons, chips, links and the reply box on a card still act directly.

## 0.58.1

- Model · effort chip: shows the model and effort a session on another machine reports (peerlink 0.9.164+), and marks them in the picker. A pick made here shows until the session reports again.

## 0.58.0

- Chat: a Model · effort chip above the message box. Tap it to pick the model (Opus, Sonnet, Haiku, Fable, Default) or the thinking effort (low to max); the app sends /model or /effort into that session, on this PC or another machine. The chip shows the session's model where its terminal reports one, else the last pick made here.

## 0.57.0

- Side panel, Tabs: other machines show herdr's workspaces and tabs too, once their peerlink sends the layout (0.9.158+). Agents are placed by their terminal; anything in no herdr tab is listed after. Older peerlinks keep the compact list.

## 0.56.0

- Side panel: one view switch for every machine, Tabs (herdr's workspaces and tabs), Spaces (by peerlink space) or Compact (agents, then shells, one short list per machine). Other machines show Tabs as the compact list until their peerlink sends herdr's layout.

## 0.55.1

- Swiping back to Sessions scrolls the tab row so the Sessions tab shows in full (it was left cut off under the menu button). The first and last tabs now scroll the row to its edge.

## 0.55.0

- **Pin** a session to the top: the pin at the right of a card's pill row. Pinned sessions come first in Active (and never fold into "idle"), first in their space in By space, and first in the side panel; they get an accent edge. Kept on this phone.
- Side panel: every other machine has its own section, with its agents (tap: chat) and plain shells (tap: terminal), not only This PC's. This PC's herdr layout sits under its own "This PC" heading while its server runs.

## 0.54.1

- Session cards: the space and machine pills sit on their own row under the agent's name, so the name gets the card's width instead of being cut to one letter.

## 0.54.0

- Info messages (FYIs) are no longer marked read just by being on screen. They stay in Needs me, under **Info**, until you tap **Dismiss** on the card (or **Dismiss all**), which also clears them from that machine's Inbox (peerlink 0.9.157 keeps Inbox FYIs until dismissed). Every info card has Dismiss, in All too.

## 0.53.0

- Moving machines off this PC's server (step 5 of retiring the server, first half). The side panel says how many machines still reach the phone only through this PC, and marks them "pair from this phone". Their ⋯ menu has **Pair from this phone**: paste or scan an https invite from that machine's peerlink. Once the phone's own pairing is connected and that machine sends this phone its alerts itself, the old pairing through this PC is removed on its own (or by hand, from the menu). This PC's own connection stays while the server runs.
- "Waiting idle" and "Every finished turn" now come from each machine's own peerlink (0.9.156, step 4): the app sends each machine paired from this phone whether you want them, from the Notifications sheet, and the phone applies Buzz or Quiet. This PC's server stops sending its own copies once This PC pushes for itself.

## 0.52.0

- Notifications work without This PC's server (step 3 of retiring the server). Buzz / Quiet / Off per kind is kept on this phone, and the service worker applies it to alerts from each machine's own peerlink: Off hides them, Quiet shows them without sound or vibration. While the server runs it still gets the same settings for the alerts it sends. The test button falls back to each paired machine's own test alert.

## 0.51.0

- Allow and Deny on alerts from any machine's own peerlink: a permission prompt's notification has the two buttons, and a tap answers straight to that machine's peerlink with this phone's pairing, app closed or not (step 2 of retiring the server). This PC's alerts get them back too, now that they come from its peerlink. Questions and plans still open the app.

## 0.50.0

- This PC paired from the phone is This PC, server up or not (step 1 of retiring the server, `docs/retire-server.md`). Its sessions, tab and alerts come through its own peerlink, like every other machine. The server's connection only stands in while that pairing is down. Without a phone pairing of This PC, nothing changes.

## 0.49.0

- Sessions tab: **Active** and **By space**. Active (the default) is every machine's agents in one list, most urgent first: needs you, then Your turn, then working, then finished in the last hour, newest first within each. Agents idle longer fold into an "N more idle" row at the end. Each card has a tag naming its machine. By space is the grouped view as before. The phone remembers which one you used.

## 0.48.1

- Sessions tab: no more big gap between This PC and the next machine. The two lists used to each add their own padding there; now it's the usual spacing.

## 0.48.0

- Sessions tab: machines and spaces look different at a glance. A machine is a solid banner with a computer icon and its name in larger type; a space is indented under it, its name in the purple of the cards' space tags, with a purple line down its left.
- Cards from other machines no longer show a "default" space tag where the header says No space.

## 0.47.1

- Agent cards open smoothly: tapping one slides its details (role, folder, Chat and Edit) down into place, and tapping again slides them back up, like the space headers. No animation with reduced motion on.

## 0.47.0

- Session cards from machines paired from the phone match This PC's (peerlink 0.9.155): the text is the end of the agent's last answer, not its short headline, and an agent that answered and waits on you shows **Your turn**, not Done. Their times come from peerlink's real last activity. Older peerlinks, and agents not yet reloaded to 0.9.155, show as before.

## 0.46.0

- Agent cards (machine tabs › Agents) are tidier: the buttons show only when you tap a card open, next to its role, folder and branch. They're now **Chat** and **Edit**. Message is gone, since the chat does the same and is quick to go in and out of. An agent you can't open a chat with from here (one on a third machine, seen through a link) keeps Message.

## 0.45.0

- Machine tabs › Agents: agents on other machines now have **Open chat**, as This PC's do. It opens the chat through that machine's peerlink.
- The "＋ New agent" button at the top of Agents is gone: each space's header has its own ＋. The top button still shows when a machine has no agents yet.
- A 404 from `/api/state` (no phone-companion server at this address) counts as the server being off.

## 0.44.1

- With this PC's server off, its connection says "server off" (side panel) and "This PC's server is off" (its tab) instead of "can't reach". Machines paired from the phone, This PC included, keep working meanwhile.

## 0.44.0

- Runs without this PC's server. If the server is off or unreachable, the app still opens (from its cache) and works on the machines this phone paired with itself: their sessions, chats, terminals, Changes, files and alerts. This PC included, once it's paired from the phone too. The app looks for the server every 15 s and switches back when it returns. A server that stops while the app is open is noticed too.
- This PC paired both ways (through its server and from the phone, matched by host name) shows once. While the server is up its "This PC" stays, since it has more (hooks, herdr). With the server off, the phone's own pairing takes over.
- Alerts for This PC come from one place. Once its peerlink alerts the phone itself, the server stops sending its own "needs you" alerts for This PC; idle and finished-turn alerts, if switched on, still come from the server. Those peerlink alerts open the chat when tapped but have no Allow/Deny buttons.
- The bell works with the server off, using the alert key this phone keeps.

## 0.43.0

- Files on other machines (peerlink 0.9.154, read-only): file paths in another machine's chat open in the file viewer, from that machine. So do the Changes view's Open buttons and its Files tab. Browse folders, view text, Markdown and images, open PDFs, download the rest. Only the folders that machine lets apps read (its agents' folders by default); secrets are never served. Older peerlinks, and "Files for apps" switched off, say so.

## 0.42.0

- Usage on other machines: the Usage sheet has a row to pick This PC or any connected machine, and shows that machine's Claude Code usage from its own transcripts. Needs peerlink 0.9.153 there (`GET usage`); older ones say so.
- Fixed: 0.40.0's Notifications sheet changed the look of the segmented buttons everywhere (Sessions filters, Agents/Tasks, drawer). Its style now applies to that sheet only.

## 0.41.0

- Shells on other machines: a machine's Agents tab now lists its plain terminals (shells, not agents) under "Shells on <machine>". Tap one to watch or drive it in the terminal view. Uses peerlink's `GET terminals` and terminal tickets (0.9.148), from the phone or through this PC.

## 0.40.0

- Notification settings: the bell now opens a sheet with Buzz, Quiet or Off for each kind of alert: an agent needs you (permission, question, plan), Inbox items, an agent waiting idle, and every finished turn. The defaults buzz only for the first two. Before, every finished turn on every agent buzzed. The test alert moved into the sheet.
- New approvals in peerlink's Inbox (a start, a schedule, a release) now notify too. Before, only questions and tasks did.
- An MCP server asking for input counts as "needs you"; Claude's idle "waiting for your input" is "Waiting idle".

## 0.39.1

- Cards for sessions on machines paired directly now show the agent's space, as This PC's cards do.

## 0.39.0 — 2026-12-02

For peerlink 0.9.151, in chats and terminals of other machines' sessions:
- **Changes**: the diff button opens that session's git changes (Uncommitted, Commits, one commit), read on its
  machine. No Open/Files there yet (that waits for peerlink's file access).
- **`/` commands**: the key bar's /cmd sheet lists that machine's built-ins, personal, project and plugin commands
  and recent prompts.
- **⋯ menu**: Show in herdr (on that machine) and End this agent (peerlink tells it to finish, then stops it
  after 60 s).
An older peerlink says which version it needs.

## 0.38.0 — 2026-12-02

- **Images in other machines' chats** (peerlink 0.9.150): the attach button now shows there too. The image is
  shrunk on the phone, saved on that machine, and sent as an "[Image: <path>]" line, as in This PC's chats;
  thumbnails load back from that machine. An older peerlink says it needs 0.9.150.

## 0.37.1 — 2026-12-02

- **Chats with agents in a plain terminal**: on a machine whose agent runs outside herdr or tmux (so peerlink
  can't type into it), a reply now goes as a peerlink message, as the Peerlink tab sends it, instead of failing
  with "no terminal to type into". It reaches the agent at its next turn.
- **Summaries on other machines' session cards**: each card shows the agent's summary under its name, like the
  older cards did.

## 0.37.0 — 2026-12-02

For peerlink 0.9.149:
- **Alerts at pairing, no second OK**: an invite with *May send alerts to this phone* lets the app hand its alert
  key over right after pairing, with nothing to press on that machine.
- **Allow from the web UI**: when a machine does ask, it now also waits in its peerlink web UI Inbox; the app says
  so and waits the full 2 minutes.
- **"peerlink needs your Allow" alerts**: tapping one opens a sheet with a link to that machine's peerlink web UI,
  the only place that can answer it.

## 0.36.0 — 2026-12-02

- **Folding slides**: a machine or space opens by sliding down and closes by sliding up (Sessions and Agents),
  instead of appearing at once. Off when the phone asks for reduced motion.

## 0.35.1 — 2026-12-02

- Setting up alerts says peerlink's own reason when the machine doesn't allow it, and where its OK box is (that
  machine's desktop, possibly behind other windows).

## 0.35.0 — 2026-12-02

- **Rename a machine** from its ⋯ menu in the side panel (Name › Save); the pairing stays. This PC keeps its name.
- **Alerts row** in the ⋯ menu of a machine paired from the phone: whether it sends alerts to this phone itself,
  and if not, why (alerts off on the phone, peerlink too old, no `cryptography` there, not set up yet), with a
  **Set up alerts** button that asks for OK on that machine's screen and says how it went.

## 0.34.0 — 2026-12-01

- **Live terminals on other machines** (peerlink 0.9.148, step 4). A session on another machine has the terminal
  button in its chat again: its real terminal, with history, typing and resizing (or Watch only), as for this PC's.
  Paired from the phone, the phone gets a one-use ticket and connects straight to that machine; through this PC,
  this server relays it. Off until you turn on "Live terminals for apps" in that machine's peerlink Settings; the
  terminal says so.

## 0.33.0 — 2026-12-01

- **Alerts straight from a machine paired from the phone** (peerlink 0.9.147, step 2c): it alerts you with the app
  closed and this PC's server off. The phone hands that machine the key its alerts are signed with (tap Allow on
  the machine's screen, once) and its alert subscription; after that the machine pushes its own prompts and
  questions, and closes them once answered. Tapping one opens that agent's chat. When the machine is also paired
  through this PC, this PC stops its own alerts for it, so nothing buzzes twice.
- The phone now keeps a copy of the alert key pair (from this server), to hand to machines when the server is off.

## 0.32.0 — 2026-12-01

- **One tab per machine.** A machine paired both through this PC and from the phone (same host name, or same
  name) gets one tab and one Sessions section: the phone's own pairing while it is connected, else this PC's.
  The side panel still lists both, marked "from this phone" / "through this PC" (and which is the tab), so each
  can be re-paired, moved or removed. Alerts still come through this PC's pairing.
- The tab you picked last comes back after a reload even when the server's machines arrive after the phone's.
- The Sessions page no longer misses a machine when two refreshes overlap.

## 0.31.1 — 2026-12-01

- Other machines' chats follow peerlink 0.9.146's final shapes: a session that ended says so; a reply refused
  because a prompt is waiting says to answer it first; /clear or a long gap reloads the chat; an open chat
  loads again every 10 minutes so its live updates keep coming. Tested end to end against 0.9.146.
- Slash commands in this PC's chats show their arguments again (`/model opus`, not `/model`).

## 0.31.0 — 2026-12-01

- **Chat with sessions on other machines** (peerlink step 3, ready ahead of it). Tapping another machine's session
  on the Sessions page opens it as a chat, as for this PC's: its transcript, live; replies typed into its terminal
  as you; Stop (Esc); and its prompt to Allow / Deny / answer in the bar. Through a server-linked machine or one
  paired from the phone. Until that machine's peerlink has the chat update, the chat says so (replies may already
  work: 3b comes first). Changes, terminal, the herdr menu and images stay this PC's only for now.

## 0.30.1 — 2026-12-01

- Swiping works on the empty space under a short list too (e.g. Sessions with every machine folded), not just
  on the list itself.

## 0.30.0 — 2026-12-01

- **Swipe through the tabs.** Swipe the content left or right to go Sessions → This PC → each other machine and
  back. The page follows your finger and the next tab slides in from that side; past the first or last tab it
  only gives a little. The left edge still opens the side panel, and text boxes and anything that scrolls
  sideways keep their own swipes.

## 0.29.2 — 2026-12-01

- **Switching machines is instant and never shows the wrong one's agents.** Agents and Tasks keep a list per
  machine: a tab shows that machine's last list at once and refreshes it behind; the first visit says "Loading
  Renfri's agents…" instead of leaving This PC's on screen. The list slides in on a switch.

## 0.29.1 — 2026-12-01

- **Change a machine's address** from its ⋯ menu in the side panel, keeping the pairing (no new invite). For a
  peerlink that moved, e.g. to port 7900 after "Set up HTTPS with Tailscale" on peerlink 0.9.145+. Phone-paired
  machines need an https:// address.

## 0.29.0 — 2026-12-01

- **Pair a machine straight from the phone** (step 1 of docs/peerlink-app-api.md). An **https** invite link or QR in
  Add a machine (peerlink 0.9.143+ with Setup › Set up HTTPS with Tailscale) makes the phone pair with that peerlink
  itself. It asks for `drive` and registers the app's origin. The phone keeps its own token (localStorage, name
  pc-phone-xxxxx) and calls `/api/client/*` and the stream directly, with no phone-companion server in between. Its
  tab, Agents, Tasks, Inbox, messages and the Sessions tab (state, prompts, answers) all work as for a server-linked
  machine. ⋯ › Pair again / Remove work too. An http address or invite still goes through the server as before.
- Not yet for a direct machine: notifications with the app closed (peerlink step 2c), so keep a server link where
  you need those.
- public/direct.js: pairing, calls, a fetch-read SSE stream per machine, reconnect on wake. Tested end to end against
  peerlink 0.9.144 behind an https proxy that stands in for tailscale serve.

## 0.28.1 — 2026-12-01

- Side panel: every peerlink machine has a ⋯ button. It offers **Pair again** (paste or scan a new invite: re-pairs at once,
  e.g. to get `drive` for answering prompts; the old pairing is replaced) and **Remove** (not for this PC). Before, Remove
  only showed while a machine wasn't connected.

## 0.28.0 — 2026-12-01

- Another machine's running Claude sessions on the Sessions tab, when its peerlink is 0.9.144+ (steps 2a/2b of
  docs/peerlink-app-api.md). They use the same card as this PC's: working / done / your turn / needs you. A waiting
  permission prompt shows Allow/Deny, and a question shows its answer form, answered on that machine through peerlink.
  It updates live from the `session` stream event, with a sound and a phone notification for a new prompt there. On an
  older peerlink, the agent list shows as before.
- Answering needs the `drive` scope on that machine. Pairing with an invite now asks for it, capped at what the invite
  gives; an older daemon gets the default ask.
- Server: `/api/pl/@<machine>/sessions` and `/sessions/<id>/prompt` pass through with only the known fields.
  `approval.js` takes a `submit` for where a question's answers go.

## 0.27.0 — 2026-12-01

- Sessions tab: running agents are grouped by machine (This PC, then each other peerlink machine), then by space. Every
  machine and every space folds on a tap, and the phone remembers which ones are folded. Each header shows how many are
  working and, for this PC, how many need you, so a folded group still tells you when to look. "No space" comes last.
- One chevron for every fold (public/fold.js): 16 px stroked, in a 22 px tinted square (26 px for a machine). The Agents
  view uses the same one.

## 0.26.0 — 2026-12-01

- The Sessions tab also lists the agents on your other peerlink machines, under "On <machine>" (this PC's sessions get a
  "This PC" heading then). It shows each agent's name, space, whether it is working and its headline. peerlink can't send
  another machine's transcript or terminal, so a tap opens the agent in that machine's Peerlink tab, with its space
  unfolded and the message box open. The list refreshes every 30 s while the tab is open, and when a machine connects.
- Removed the desk (`/desk`: tabs and split panes for a big screen). The herdr desktop app connects to the same agents and
  copies the layout, which covers what it was for. Gone with it: desk.html/js/css, keys.js, the Desk button in the dock,
  and the pane mode in app.js.

## 0.25.1 — 2026-12-01

- Agents page: the fold arrow on each space is a clear stroked chevron in a small tinted square (it read as a dot). It points right when the space is folded.

## 0.25.0 — 2026-12-01

A new look for the whole app. Nothing moved on the server.

- **Colours with one meaning each**: coral = needs you, blue = an agent is working, green = done or connected,
  red = destructive or unreachable. Deeper background, softer borders, more room inside cards and between them.
- **Working agents move**: a ripple on the dot, three moving bars, and a light sweeping across the top of the card
  (sessions, Peerlink agents, the side panel, the chat header). An open chat shows three dots while the agent works.
  Cards that need you glow slowly in coral. Done and idle stay still. All of it stops with "reduce motion".
- **Session cards** name their state in a pill: Working, Needs you, Your turn, Done. The branch moved to the second line.
- **Side panel** rebuilt in three fixed parts: the app name and one big **New agent or shell** button on top, the
  machines and sessions scrolling in the middle, and Devices, Usage, Sound and Desk as a dock pinned to the bottom
  (they used to trail off the end of the list). The version sits under the dock. A session that needs you is coral there.
- **Peerlink**: the filter row is a row of pills with counts; message cards are tinted by kind (needs you, new, read);
  answer options are big buttons; agent cards have a full-width action row and a context-used chip; space headers say
  "2 of 3 working". Pairing and "can't reach" screens are cards.
- **Sheets** rise from the bottom with a grab handle and a blurred backdrop; their main button is filled. Usage and a
  task's record keep their buttons in view while the content scrolls.
- **Toasts** are a pill that now shows above an open sheet too (it was hidden under it).
- Fix: the Peerlink filter row's own styles lost to the drawer's segmented control (a stylesheet order mix-up).

## 0.24.6 — 2026-12-01

- The remote New agent sheet reads app_start_asks (peerlink 0.9.139+) and only shows the Allow step when that machine asks for it.
  On older peerlinks it still says it *may* ask.

## 0.24.5 — 2026-12-01

- The remote folder picker shows how many agents already run in each folder ("2 running").

## 0.24.4 — 2026-12-01

- Less load on the PC: the peerlink roster is read every 30 s instead of every 5 s (each read past peerlink's cache starts
  a process). It is also read on demand, at most once per 5 s, when a terminal comes or goes or the drawer opens. A change
  in it redraws the drawer at once.

## 0.24.3 — 2026-12-01

- Fix: the remote start's wait line names the machine again (0.24.2 dropped it).

## 0.24.2 — 2026-12-01

- The remote New agent sheet says peerlink *may* ask for Allow: since peerlink 0.9.137 that step is a setting (app_start_asks).

## 0.24.1 — 2026-12-01

- Starting an agent on another machine waits for **Allow** on that machine's screen (peerlink 0.9.136). The sheet shows
  "Click Allow on <machine>'s screen…" while it waits. When nobody allows it, the sheet says nothing started. The server waits
  up to 100 s for that call instead of 10 s, so the machine isn't marked unreachable meanwhile.

## 0.24.0 — 2026-12-01

- **＋ New agent** and a space's **＋** now work on other machines' tabs too: that machine's peerlink starts Claude
  (in its herdr window, else tmux), straight into the space. Pick from its folders, or type a full path; a name and a
  first message are optional. It needs peerlink 0.9.136 there; older ones say so in the sheet.
- Server: `/api/pl/<machine>/agents/folders` and `/agents/start` pass through to peerlink, with only the known fields.

## 0.23.1 — 2026-12-01

- The side panel's button is now **＋ Agent / Shell**. Its sheet's switch reads "Claude agent | Shell", and the title and
  Start button follow it ("New shell" / "Start shell").

## 0.23.0 — 2026-12-01

- Agents page: each space folds and unfolds by tapping its name, so you can keep only the spaces you care about open.
  The header shows how many agents it has and how many are working. Folded spaces are remembered per machine on the phone.
- **＋ New agent** at the top of the Agents page (this PC only): pick a folder and an optional first message; it starts
  in a new herdr tab. The **＋** on a space's header does the same and moves the agent into that space once it joins peerlink.

## 0.22.1 — 2026-12-01

- A removed machine no longer comes back in the drawer: its connection's last status, sent as it closed, is ignored.
- The drawer redraws each time it opens.

## 0.22.0 — 2026-12-01

- **Scan QR** beside the address in **Add a machine** (and on a machine's tab when it needs pairing
  again): point the camera at the invite QR code from that machine's peerlink (0.9.135+) and the
  machine is added and paired. Uses the browser's BarcodeDetector where there is one, else jsQR
  (Apache-2.0, `/vendor/jsqr.js`).

## 0.21.0 — 2026-12-01

- **Pair another machine with an invite link** (needs peerlink 0.9.134+ on that machine). In its
  peerlink, Setup › Invite an app gives a one-use link (10 minutes). Paste it into **Add a
  machine**: the machine is named after its host and paired at once, with no code to approve
  there and no `client_remote_nets` to set. Typing an address and approving a code still works.
- A machine's tab can pair again with a fresh invite link, e.g. after this PC's address changed
  (peerlink then forgets the old pairing, and the tab asks for a new link).

## 0.20.2 — 2026-12-01

- Fix: with the drawer open, session cards flashed on top of it for a moment whenever the list
  updated. The card-reorder animation (a view transition, which draws above every layer) is now
  skipped while the drawer is open.

## 0.20.1 — 2026-12-01

- Fix: when **Add a machine** failed, nothing seemed to happen (the error toast sat under the
  dialog). The error now shows inside the dialog.
- The address can be typed without `http://` (`100.x.y.z:7899`, `lab-pc`); with no port, peerlink's
  7899 is used.

## 0.20.0 — 2026-12-01

- **One tab per peerlink machine.** Next to Sessions, each machine has its own tab (just
  "Peerlink" while there's only this PC), with its own Needs me / All / Agents / Tasks, its own
  badge, and a status dot when it isn't connected. The merged feed and the machine picker inside
  Agents are gone.
- **Machines live in the drawer:** a "Peerlink machines" list with each one's status (tap to open
  its tab) and **＋ Add a machine**, reachable even when nothing is paired yet. A new machine opens
  on its own tab, ready to Pair.
- A peerlink notification opens the tab of the machine it came from.

## 0.19.3 — 2026-11-30

- Fix: a duplicate is only offered (and closed) when the roster row's own pid is known and differs
  from it. Right after a peerlink restart a row can have no pid and list the agent itself as its
  duplicate, and closing it would have ended the real agent.

## 0.19.2 — 2026-11-30

- Fix: the Spaces list showed every agent twice (a "Center › Hub" row and a "headless" row) and
  named the Center rows by folder, so they were wrong. It now comes from peerlink's roster
  (0.9.127+, `/api/roster`): one row per agent, badged with its herdr place, and panes that only
  view an agent (`hc attach`) never get a row. Agents are never matched by folder any more.
- A conversation open in two Claude processes shows a "2×" badge; tapping it closes the extra one.
- Older peerlink (no roster): the previous matching still applies.

## 0.19.1 — 2026-11-30

- Fix: swiping the terminal key bar sideways pressed the key under the finger. Keys now fire when
  the finger lifts without moving; arrows and paging still repeat while held.
- Work-specific defaults (Jira site and keys, repo short names, Obsidian vault) now come from
  config.json; see README.md.

## 0.19.0 — 2026-11-30

- **Several peerlink machines.** The Peerlink tab can connect to other PCs running peerlink, one
  paired connection each, next to this PC's. **Agents** and **Tasks** have a machine picker
  (green dot = connected); **+ Machine** adds one by name and address, then you pair it once in
  that machine's peerlink. **Needs me** and **All** merge every machine, and cards name theirs.
  Answers, approvals, read marks and notification buttons go to the machine the item came from;
  pushes from another machine start with its name.
- The address must reach that daemon from this PC: an SSH tunnel to a local port, or its
  Tailscale address once its peerlink (0.9.121+) lists the tailnet under `client_remote_nets`.
- Server: `server/peerlinks.js` keeps the list (`peerlinks.json`; each machine's token in
  `peerlink-<id>.json`; this PC keeps `peerlink.json`). Routes: `/api/pl/@<machine>/...`, plus
  `GET/POST /api/pl/links` and `POST /api/pl/links/<id>/remove`. Events carry `link`.

## 0.18.2 — 2026-11-27

- Finger scrolling works in the terminal view of a Claude session. Claude Code runs full screen (the
  alternate screen, with mouse tracking), which has no scrollback, so the swipe now sends mouse wheel
  events and Claude Code scrolls its own transcript. Plain shells scroll the scrollback as before.

## 0.18.1 — 2026-11-25

- When Claude Code compacts a conversation, the summary it writes no longer shows as a message from
  you. It shows as a "Conversation compacted" divider; tap it to read the summary. (Claude Code marks
  these records `isCompactSummary`.)

## 0.18.0 — 2026-11-25
- **Commands are easy to use:** every code block has a Copy button; inline code that isn't a file
  path copies on tap. In a chat, a one-line shell command also has **▶ Run**, and so does an inline
  `! command`: after you confirm (the command is editable), it runs in that agent's own session as
  a `!` command (Claude Code's shell mode), so the output lands in its conversation. Refused while
  the agent is working. Server: `POST /api/sessions/<t>/run {command}` pastes `!<command>` (checked
  on a throwaway Claude session: the output came back in its conversation).
- **File links with spaces and vault paths:** inline paths like `Daily6-11-25 Daily Summary.md`
  are tappable (spaces allowed after the first slash, with a known extension; `node scripts/x.mjs`
  stays a command). A relative path not found in the agent's folder is looked up in the vault,
  then Projects, then Notes (config.json `fileRoots` adds more).

## 0.17.2 — 2026-11-25
- Tables in chat and peerlink no longer squash columns to a letter or two ("#7/6", "GSS/-320/8"):
  cells keep words whole (they inherited the message's break-anywhere), cells of up to 18
  characters never wrap, long ones wrap at about 16em, and a table wider than the screen scrolls
  sideways.

## 0.17.1 — 2026-11-25
- Agent editing is live: peerlink 0.9.58 (commit 0349e2b) takes the five calls. Checked against
  the daemon: GET spaces, a no-op rename (200), an unknown agent (404 "that agent isn't running").
  The space picker shows each space's running agents and lead.

## 0.17.0 — 2026-11-25
- **Edit agents from the Agents tab:** an Edit button on each agent opens Rename, Role, Space
  (pick one, its folder's space, no space, or a new name), Make lead / Stop leading, and Clear
  its context. The server passes these to peerlink's paired-app API (`/api/pl/agents/<id>/config|space|clear`,
  `/api/pl/spaces/<name>/lead`, `GET /api/pl/spaces`), with only the known fields.
- Needs peerlink's client API to take these calls;
  until then each edit says peerlink needs an update, and the space list falls back to the
  spaces of running agents.

## 0.16.0 — 2026-11-25
- **PR numbers and Jira keys are links** in peerlink messages, Needs me cards, task sheets and
  chat replies (public/refs.js). "api PR #79", "web #101" and "owner/repo#12" open
  that PR on GitHub; a bare "#78" after one ("hub #76-#78", "then merge #101") uses the repo named
  last, else the writer's own repo. CH-, GSS- and DEVO- keys open the Jira ticket.
- Repo names come from `/api/repos` (server/repos.js): the Projects folders' git remotes, their
  unique short forms (my_repo, my-repo), and short names from config.json repoAliases (e.g. api, web,
  bootloader). Add or override with config.json `"repoAliases": { "name": "owner/repo" }`;
  `"jiraKeys"` sets the Jira project keys.

## 0.15.3 — 2026-11-25
- Tasks tab: "Owner ← [object Object]". peerlink's task list now gives the requester as
  `{ id, name, cwd }` (one task's record still gives a name); owner, requester and note authors
  now take either. A task's relative file paths use that `cwd` directly.

## 0.15.2 — 2026-11-25
- Peerlink: file paths are now tappable outside the All tab too: in Needs me cards, and in a
  task's text and record (task sheet). A relative path opens from the folder of the agent who
  wrote it. Before, only message cards linked them.

## 0.15.1 — 2026-11-25
- Task sheet: the Jira chips showed "[object Object]". One task's record (`tasks/<id>`) gives
  its tickets as `{ key, url }`, while the task list gives plain keys; the chips now take both.

## 0.15.0 — 2026-11-25
- **Sound effects** (public/sound.js), synthesized with Web Audio, so there are no files to load:
  a chime when an approval or question comes in, a soft ding when the open chat's agent finishes
  its turn, a two-note pop for a peerlink message that wants an answer, a tick when you send, and
  short cues for allow, deny and errors. A desk pane only chimes for its own session.
- **Setting:** "🔊 Sound" in the drawer turns them off and on; on the desk, "sound" in the palette
  does the same. Stored per browser (`pc.sound`), shared by the desk and its panes.
- Sounds play only while the app is open; browsers allow them after the first tap. In the
  background, push notifications still do the alerting.

## 0.14.0 — 2026-11-25
- **Start and end agents** through the herdr window's command interface (`herdr-app do`, server/herdr.js),
  so a new agent gets a real herdr tab, not "Headless". New agent: pick a folder (running sessions'
  folders first, then Projects by last change, or type a path inside home), Claude or a shell, an
  optional first message; on the desk also "split right/down" of herdr's focused pane. Opens its chat
  (phone) or a pane (desk). With the herdr window closed it falls back to `hc run --bg` and `hc kill`.
  End asks first, then ends the terminal and its sub-agents (`terminal.kill`).
  Phone: "＋ Agent" in the drawer; ⋯ in the chat and terminal headers (Show in herdr, End).
  Desk: "＋ New agent" in the sidebar, empty panes and the palette; ⇱ (show in herdr) and ⏻ (end) on
  each pane. Routes: GET /api/herdr, GET /api/agents/folders, POST /api/agents/start|stop|focus.
- **Desk: "From herdr"** makes one desk tab per herdr tab with the same terminals (Claude as chat,
  others as terminal) in a grid; again later refreshes those tabs. herdr doesn't report its pane
  sizes, so the arrangement is the desk's.
- Fix (desk): the palette and help dialogs had no sheet styling (term.css wasn't loaded).
- Checked end to end on a scratch server: a shell started in a background herdr tab, shown, ended.

## 0.13.1 — 2026-11-25
- Fix (Desk): a tab with a single pane showed it as a narrow strip at the left. The pane box had no
  flex grow, so it shrank to its content; only split panes got a size (from the split).

## 0.13.0 — 2026-11-25
- **Desk** (`/desk`, or Desk in the drawer): herdr-like tabs of split panes for a big screen. Each
  pane is a chat, terminal, Changes or file view of any session: the app itself in an iframe in
  "pane" mode (`/?pane=1#/s/<t>`: no push, its own back stack). A sessions sidebar (click opens
  in the active pane, Shift+click splits), a picker in empty panes, a command palette, gutters
  you can drag, zoom, and Columns / Rows / Grid. Each pane's header switches chat ⇄ terminal.
  The layout is kept per browser (localStorage `pc.desk.v1`). Iframes are never moved in the DOM
  (that reloads them): the layout draws empty slots and each iframe sits over its slot.
- **Shortcuts as in herdr** (`~/.config/herdr-app/keys.json`), working inside panes and terminals too:
  Ctrl+Shift+O / E split right / down, Ctrl+Shift+X close, Ctrl+Shift+Z zoom, Alt+H/J/K/L (and
  Alt+←/→) focus, Alt+Shift+H/J/K/L swap, Alt+↑/↓ cycle panes, Ctrl+1…9 or Alt+1…9 tabs, Alt+[ / ]
  and Ctrl+PgUp/PgDn previous/next tab, Ctrl+Shift+T new tab, Ctrl+Shift+W close tab (Alt+T and Alt+W
  where the browser keeps those), F2 rename, Ctrl+Shift+L rearrange, Ctrl+Shift+B sidebar,
  Ctrl+Shift+P palette, Ctrl+? this list. public/keys.js.
- Every terminal pane attaches normally, so it resizes that terminal to the pane (as the phone does).

## 0.12.2 — 2026-11-25
- Fix: the server crashed when the phone's connection dropped in the middle of sending a Peerlink
  message, reply or task note (16:44 UTC today; the supervisor restarted it a second later). The
  route handlers were returned without `await` inside the request's try/catch, so the error got
  past it. Every phone request failed while the server came back. Now awaited, a dropped client is
  logged as "client went away", and a stray rejection is logged instead of crashing.
  Reproduced on the old code and checked on the new one with eight aborted request types.
- The chat says "Loading the chat…" until it arrives, "Still connecting…" after 6 s with a Retry
  button, and starts a fresh connection by itself at 15 s, after a dropped stream, or when the phone
  comes back online. Before, it stayed blank. The server sends Mailman's chat in about 24 ms, so a
  long wait is the phone's connection to the PC.
- Image uploads retry twice on a network error before saying they failed.

## 0.12.1 — 2026-11-25
- Fix: opening the terminal of the agent that last restarted the server (Patrick Queen, t1k)
  showed "t1k is the terminal you are in: attached to itself". The server inherited that terminal's
  `HC_*` variables, and `hc attach` took them as its own location. The supervisor now starts the
  server without them, and the terminal bridge strips them too (hc.js already did since 0.10.0).

## 0.12.0 — 2026-11-25
- **Command picker** in the terminal: a new `/cmd` key (added at the front of the key bar, also on
  bars already customised) opens a searchable list. "Recent" holds the slash commands typed before,
  arguments included (`/login microsoft`), from Claude Code's prompt history, this folder's first.
  "Commands" lists Claude Code's built-ins and the skills/commands installed (personal, claude.ai,
  project, plugins), with descriptions. Tap a row to type it at the prompt (add arguments, then
  Enter); ⏎ on the row runs it. server/commands.js, GET /api/commands?t=<terminal>.
- The arrow pad is easier to move and to read past: a ⠿ handle on its corner moves it at once (holding
  the middle still works; holding an arrow now only repeats it and no longer picks the pad up), it
  keeps the offset where you grabbed it, it can go anywhere on screen, and it is see-through until
  touched.

## 0.11.0 — 2026-11-25
- Tasks show their **Jira tickets** (peerlink's new `task.jira`) as chips on each
  task card and in the task sheet; tapping one opens it in Jira. The address is
  the Jira site in config.json `jiraBaseUrl`.
- Task sheet layout: the note box spans the sheet and grows as you type. "Add note" sits beside
  Close in a bottom bar that stays put while the record scrolls. Before, the box was squeezed next to a
  small Add button, with Close alone on another row.
- Bare URLs in messages and task text are links with a short label (host + start of the path). A
  long Teams link no longer takes half the screen.

## 0.10.3 — 2026-11-24
- Fix: Razz, Meek Hilton and Wheeliam still showed as grey "a firmware repo" shells. In their
  herdr tabs hc reports pwsh as the foreground process although Claude runs under it, and the app
  trusted that. A live peerlink agent in a terminal now marks it as Claude. The terminal list is
  re-read 6 s after start, once peerlink's agents have loaded.

## 0.10.2 — 2026-11-24
- Fix: agents whose hc terminal started in another folder (e.g. a herdr tab opened in
  a firmware repo, then `cd other-repo; claude`) showed under the wrong folder, without their
  peerlink name, and their chat could open another session's transcript. Razz, Rex, Meek Hilton and
  Wheeliam were affected. Each session is now matched to its agent by peerlink's `attach: hc attach
  tX`. That gives the real folder (name, branch, Changes, file links) and the session id
  (exact transcript).

## 0.10.1 — 2026-11-24
- Fix: the page (header included) slid sideways on live updates. Opening or leaving a chat set
  `data-nav` on `<html>` for the slide animation and never cleared it, so every later inbox update
  (each SSE change runs a view transition) replayed that slide. It is now cleared when the page slide
  ends, and list updates skip their transition while one runs.
- `scrollbar-gutter: stable` on html, so a scrollbar appearing on PC doesn't shift the page.

## 0.10.0 — 2026-11-24
- **Answer Claude's questions (AskUserQuestion) from the phone.** The inbox card and the chat
  approval bar show each question with its options as big buttons (descriptions underneath); multiple
  choice toggles, single choice also takes a typed answer. "Send answer(s)" drives the terminal's
  dialog: the option's number for single choice, "Type something" + the text + Enter for a typed
  answer, numbers then → for multiple choice, and 1 on the review screen. Before each step the server
  checks that question is on screen; if the desk got there first it stops and says so. Sequence
  verified on Claude Code 2.1.331 (two questions, typed answer, multiple choice, single question).
  "Answer in the terminal instead" stays as a fallback. Plans still go to the terminal.
- New info in Needs me no longer vanishes while you read it: read cards stay (dimmed) until you
  leave the Peerlink tab, switch filter or put the app away. "Clear" empties the section at once.
- The server strips `HC_*` from the environment of its hc calls, so text it types is never tagged
  `<hc from=…>` when the server was started from an hc terminal.

## 0.9.1 — 2026-11-24
- Peerlink read/unread you can see: unread info shows a "New" badge, a dot and a blue edge; read info
  is dimmed and badged "Read". Needs me also lists unread info in a "New info" section with Mark all
  read; All has Mark all read too. Tab names carry counts. Read state lives in peerlink, so PC and phone
  agree. A message counts as read after 2 s on screen (was 1 s).

## 0.9.0 — 2026-11-24
- **File viewer** (`#/f/…`): code with line numbers and colouring (jumps to `path:123`), Markdown
  rendered or raw, images, folders to browse, anything else as a download. Opens from: file paths in
  chat and peerlink messages (tappable code spans), files attached to peerlink messages, "Open" on
  each file in the Changes view, and a new Files tab there (browse the repo).
- server/files.js: read-only, limited to the home folder, symlinks resolved, deny-list for secrets
  (.ssh, cloud creds, .env, keys, Claude credentials, ~/.peerlink, the app's own state). Raw files
  are served sandboxed (CSP) so an SVG or HTML file can't run on the app's origin.
- Peerlink filters are a plain row of text tabs (on PC they had stretched into a card); Agents and
  Tasks use both columns on wide screens; Sessions | Peerlink centred on wide screens.

## 0.8.2 — 2026-11-24
- Approvals show everything: tap the approval for the full command (with its description), an edit's
  old/new text, or a new file's start. The short summary stays for the notification.
- Claude's questions (AskUserQuestion) and plan approvals no longer show Allow/Deny (Allow would
  press "1"). They show the question and options in full, with "Open the terminal to answer";
  the server refuses an Allow for them.

## 0.8.1 — 2026-11-24
- Key bar editor: drag a key by its label to reorder it (replaces the ‹ move-left button).

## 0.8.0 — 2026-11-24
- **Usage** sheet (drawer › Usage): Claude Code tokens from this PC's transcripts — last ~5 h, today,
  7 days; tokens per day (tap a bar); by model and by project. A banner when peerlink holds agents on
  the usage limit. server/usage.js scans ~/.claude/projects incrementally (3 s first time, then ~0.15 s),
  caching offsets and hourly buckets in usage-cache.json.

## 0.7.2 — 2026-11-24
- Fix: after dictating and sending, the text could come back into the reply box. The app's mic is now
  cancelled on send (stop() still delivered a late result); keyboard voice typing is committed before
  the box is cleared, and a re-insert of the sent text within 1.5 s is cleared again.

## 0.7.1 — 2026-11-24
- Fix: in the Changes view, file cards were squeezed to empty strips when there were many files
  (a fixed-height grid let cards with overflow:hidden shrink to nothing). Now a plain column.

## 0.7.0 — 2026-11-24
- **Changes view** (`#/g/<terminal>`): what a session changed in its repo. Uncommitted (staged, unstaged,
  new files) or the last 15 commits; one collapsible card per file with +/− counts, line numbers and
  syntax colouring (highlight.js, served locally); wrap toggle; refresh. Open it from the chat header
  (branch icon) or "See what changed so far" on an approval.

## 0.6.0 — 2026-11-24
- Peerlink tab: **Agents** view (grouped by space; working/idle, context %, summary, open tasks; tap to expand;
  Open chat; Message or send a task as you) and **Tasks** view (open first, finished on demand).
- A task's full record in a sheet: status, owner and requester, parent and subtasks, the log; add a note.
- Filters renamed to fit the folded phone: Needs me / All / Agents / Tasks.

## 0.5.2 — 2026-11-24
- The drawer shows the phone's own build next to the server's when they differ ("tap to update").
- The server stamps the build into `index.html` and the service worker's cache name, so a release
  refreshes the phone's cache without a manual bump.

## 0.5.1 — 2026-11-24
- Fix: a stray scrollbar showed at the right edge of the reply box on Android (the box was sized 2 px short).

## 0.5.0 — 2026-11-24
- Version shown in the drawer, next to Devices (version + git commit, from the server).
- Phones no longer ask for approval again on every launch. Only a page load creates a device;
  the cookie is `SameSite=Lax`; why each new device was created is logged (64a3fbe).
- Chat: attach images; they are shrunk on the phone and put beside the terminal with `hc put` (214d354).
- Alerts button is a bell icon (9bddf77).
- Peerlink tab: every message to you, marked "needs answer" or "info", answered from the phone;
  phone-companion is paired with peerlink as an app (d6184ea, 22665c7).

## 0.4.0 — 2026-11-24
- Always-on server: a supervisor restarts it after a crash and starts it at logon (16e4f33).
- Device pairing: login locked to the owner, new devices need approval, Devices sheet, desk CLI (52668a9).

## 0.3.0 — 2026-11-24
- Web terminal over `hc attach`, a key bar, a D-pad, gestures, and the workspace drawer (18ec06d, 7f00e7f, 30eee2d).

## 0.2.0 — 2026-11-24
- Chat view: live transcript, reply, Stop, dictation (b8deee9).

## 0.1.0 — 2026-11-20
- Phase 1: server, hook bridge, inbox PWA, Web Push, Allow/Deny from the notification (fa7cf53, b7087a1).
