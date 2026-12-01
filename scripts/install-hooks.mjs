// Adds / removes the phone-companion hooks in ~/.claude/settings.json.
//   node scripts/install-hooks.mjs            show what would change (no writes)
//   node scripts/install-hooks.mjs --apply    back up settings.json, then add the hooks
//   node scripts/install-hooks.mjs --remove   remove every phone-companion hook entry
// Entries are found by the hook script path, so removal never touches other hooks (e.g. Moshi).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SETTINGS = path.join(os.homedir(), '.claude', 'settings.json');
const HOOK = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'hooks', 'hook.mjs');
const MARKER = 'phone-companion';
const COMMAND = `node "${HOOK}"`;

// async: true everywhere: Claude never waits on us, so the desk prompt is never held.
const EVENTS = ['SessionStart', 'SessionEnd', 'UserPromptSubmit', 'PermissionRequest', 'Notification', 'PostToolUse', 'Stop'];
const entry = () => ({ hooks: [{ type: 'command', command: COMMAND, async: true, timeout: 10 }] });

const isOurs = (group) => (group.hooks || []).some((h) => typeof h.command === 'string' && h.command.includes(MARKER) && h.command.includes('hook.mjs'));

const mode = process.argv.includes('--apply') ? 'apply' : process.argv.includes('--remove') ? 'remove' : 'show';
const settings = JSON.parse(fs.readFileSync(SETTINGS, 'utf8'));
settings.hooks ||= {};

if (mode === 'show') {
  console.log(`Would add to ${SETTINGS} (alongside existing hooks, nothing else changes):\n`);
  const add = {};
  for (const ev of EVENTS) if (!(settings.hooks[ev] || []).some(isOurs)) add[ev] = [entry()];
  console.log(JSON.stringify({ hooks: add }, null, 2));
  console.log(Object.keys(add).length ? '\nRun with --apply to install, --remove to undo.' : '\nAlready installed.');
  process.exit(0);
}

const backup = `${SETTINGS}.bak-${MARKER}-${new Date().toISOString().replace(/[:.]/g, '-')}`;
fs.copyFileSync(SETTINGS, backup);

let changed = 0;
for (const ev of mode === 'apply' ? EVENTS : Object.keys(settings.hooks)) {
  const groups = settings.hooks[ev] || [];
  if (mode === 'apply') {
    if (!groups.some(isOurs)) { settings.hooks[ev] = [...groups, entry()]; changed++; }
  } else {
    const kept = groups.filter((g) => !isOurs(g));
    if (kept.length !== groups.length) {
      changed += groups.length - kept.length;
      if (kept.length) settings.hooks[ev] = kept; else delete settings.hooks[ev];
    }
  }
}

fs.writeFileSync(SETTINGS, JSON.stringify(settings, null, 2) + '\n');
console.log(`${mode === 'apply' ? 'Added' : 'Removed'} ${changed} hook entr${changed === 1 ? 'y' : 'ies'}. Backup: ${backup}`);
