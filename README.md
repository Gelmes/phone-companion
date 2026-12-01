# phone-companion

A self-hosted phone app (PWA) for driving [Claude Code](https://claude.com/claude-code) sessions on a
Windows PC: push notifications, Allow/Deny approvals from the notification, chat view of each
session, a real terminal with touch gestures, file and diff viewers, and an inbox for
peerlink agents (one or several machines).

It runs as a small Node server on the PC and is reached only over your Tailscale tailnet
(`tailscale serve`, never Funnel). New phones must be approved from the PC.

## Requirements

- Windows, Node 22+, [Tailscale](https://tailscale.com)
- Claude Code, run inside herdr / `hc` terminals for the terminal and chat features
- Optional: peerlink 0.9.121+ for the Peerlink tab

## Setup

```sh
npm install
npm start                 # starts the supervised server on :8787
npm run serve             # tailscale serve --bg 8787
node scripts/install-hooks.mjs   # adds the notification/approval hooks to ~/.claude/settings.json
```

Open the `https://<pc>.<tailnet>.ts.net` address on the phone, add it to the home screen, then
approve the phone on the PC with `npm run devices`.

## Configuration

Config, secrets and state live outside the repo in `%APPDATA%\phone-companion\` (or
`PHONE_COMPANION_DIR`). `config.json` is created on first run; optional keys:

| key | what it does |
| --- | --- |
| `allowedLogins` | Tailscale logins allowed to pair a phone (empty = anyone on the tailnet) |
| `jiraBaseUrl`, `jiraKeys` | e.g. `"https://example.atlassian.net"`, `["ABC"]`: ticket keys become links |
| `repoAliases` | `{ "api": "owner/api-server" }`: short names for "api PR #12" links |
| `fileRoots` | extra folders to look up relative paths in |
| `obsidianVault` | `.md` files under it open in Obsidian (herdr mods) |

## herdr mods

`herdr-mods/` adds the same "tap to open" for files, tickets and PRs to the herdr desktop app.
See `herdr-mods/README.md`.

See `CHANGELOG.md` for what each version added and `ROADMAP.md` for the plan.
