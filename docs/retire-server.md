# Retiring the "through this PC" connections

Status: plan, 2026-12-02. Roadmap: "Phone pairs with each machine", last step.

Goal: the phone talks only to each machine's peerlink. This PC's server only serves the app (install, update,
the alert key it was first made with). Everything below is what the app still gets from the server, and where it goes.

## What the server still does, and where it goes

| Server feature | Used for | Goes to |
|---|---|---|
| `/api/state`, `/api/events` (hooks, hc) | This PC's session list, live | **This PC's peerlink pairing** (sessions, prompts, transcript, terminals, all in 0.9.144–0.9.155) |
| `/api/sessions/<t>/*`, `/api/term`, `/api/approve`, `/api/answer` | This PC's chat, terminal, answering prompts | **peerlink**, as for every other machine |
| `/api/files`, `/api/usage`, `/api/commands`, diff | Files, Usage, `/` picker, Changes | **peerlink** (0.9.151–0.9.154) |
| `/api/pl/*` relay | Machines paired through this PC | **Pair each from the phone**, then remove the server's pairing |
| Allow / Deny on a notification | Answer without opening the app | **App**: the service worker answers through that machine's peerlink (prompt id and agent are in peerlink's alert) |
| "Waiting idle" and "Every finished turn" alerts | Optional alerts (Notifications sheet) | **peerlink** (asked of George): an opt-in "Your turn" alert per paired app; the sheet's settings move there. Otherwise dropped |
| Notifications sheet (`/api/notify-prefs`) | Buzz / Quiet / Off per kind | **App + peerlink**: Quiet/Off applied by the app's service worker, per kind |
| herdr side panel (`/api/workspaces`, `/api/herdr`, `/api/agents/*`) | herdr layout, start agent or shell, close duplicate | **Dropped**: machines and their shells are already in the side panel and each machine's Agents tab (start, end, show in herdr through peerlink) |
| `/api/repos` | Repo names and Jira keys as links | **Stays on the install server** (static config, not machine-side work) |
| Devices, `/api/subscribe`, `/api/push/vapid`, `/api/test-push` | Who may open the app; the alert key | **Stays on the install server**; the phone keeps its alert key (0.44) |

## Steps

1. **This PC is its peerlink pairing.** When This PC is paired from the phone, that pairing is "This PC" everywhere,
   server up or not (today the server's list wins while it's up). App only.
2. **Answer from the notification** for every machine: the service worker keeps each pairing (URL and token) in
   IndexedDB and answers a permission prompt with Allow / Deny, a question's first options, straight to that
   machine's peerlink. App only.
3. **Quiet / Off per kind** in the service worker, so the Notifications sheet works without the server.
   App only.
4. **Opt-in "Your turn" alerts** from peerlink, for the "waiting idle" and "finished turn" kinds. George.
5. **Move machines off the server**: any machine still paired only through this PC gets a "Pair from this phone"
   prompt; once paired, the server's pairing is removed. Then the server's relay, hooks, hc and herdr code
   are switched off (kept in git), and its routes shrink to the app, Devices and the alert key.
6. **The side panel** loses the herdr layout; it keeps Machines (with their shells) and Usage, Devices, Sound.
