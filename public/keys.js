// Desk keyboard shortcuts, the same as herdr's (~/.config/herdr-app/keys.json) where a browser
// lets a page have them. Used by the desk and by every pane inside it (a pane passes the key up).
//
// Browsers keep a few keys for themselves (ctrl+t, ctrl+w, ctrl+tab, ctrl+shift+t/w/n), even
// in an installed app window on some systems, so each of those herdr keys has an alt+ twin.

export const BINDINGS = [
  // [keys, action, label for the help sheet]
  ['ctrl-shift-o', 'pane.split:right', 'Split right'],
  ['ctrl-shift-e', 'pane.split:down', 'Split down'],
  ['ctrl-shift-x', 'pane.close', 'Close pane'],
  ['ctrl-shift-z', 'pane.zoom', 'Zoom pane (toggle)'],
  ['alt-h', 'pane.go:left', 'Focus pane left'],
  ['alt-j', 'pane.go:down', 'Focus pane down'],
  ['alt-k', 'pane.go:up', 'Focus pane up'],
  ['alt-l', 'pane.go:right', 'Focus pane right'],
  ['alt-left', 'pane.go:left'],
  ['alt-right', 'pane.go:right'],
  ['alt-up', 'pane.prev', 'Previous pane'],
  ['alt-down', 'pane.next', 'Next pane'],
  ['alt-shift-h', 'pane.swap:left', 'Swap pane left'],
  ['alt-shift-j', 'pane.swap:down', 'Swap pane down'],
  ['alt-shift-k', 'pane.swap:up', 'Swap pane up'],
  ['alt-shift-l', 'pane.swap:right', 'Swap pane right'],
  ['ctrl-shift-t', 'tab.new', 'New tab'],
  ['alt-t', 'tab.new'],
  ['ctrl-shift-w', 'tab.close', 'Close tab'],
  ['alt-w', 'tab.close'],
  ['alt-]', 'tab.next', 'Next tab'],
  ['alt-[', 'tab.prev', 'Previous tab'],
  ['ctrl-pagedown', 'tab.next'],
  ['ctrl-pageup', 'tab.prev'],
  ['f2', 'tab.rename', 'Rename tab'],
  ['ctrl-shift-l', 'layout.switch', 'Rearrange: columns / rows / grid'],
  ['ctrl-shift-b', 'layout.toggle:sidebar', 'Show / hide the sessions sidebar'],
  ['ctrl-shift-p', 'app.palette', 'Command palette: open a session, run an action'],
  ['ctrl-shift-k', 'app.palette'],
  ['ctrl-?', 'app.help', 'These shortcuts'],
  ['ctrl-shift-/', 'app.help'],
  ['ctrl-shift-?', 'app.help'],
];
for (let i = 1; i <= 9; i++) {
  BINDINGS.push([`ctrl-${i}`, `tab.select:${i}`, i === 1 ? 'Go to tab 1…9 (also alt+1…9)' : undefined]);
  BINDINGS.push([`alt-${i}`, `tab.select:${i}`]);
}
const MAP = new Map(BINDINGS.map(([k, a]) => [k, a]));

const CODE = {
  BracketLeft: '[', BracketRight: ']', Slash: '/', Comma: ',', Period: '.', Minus: '-', Equal: '=',
  Backquote: '`', Semicolon: ';', Quote: "'", Backslash: '\\',
  ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down',
  PageUp: 'pageup', PageDown: 'pagedown', Tab: 'tab', Enter: 'enter', Escape: 'escape', Backspace: 'backspace',
};

// "ctrl-shift-o" style name of a keydown, from the physical key (alt+shift+h gives "H" or "Ó").
export function comboOf(e) {
  let k;
  if (/^Key[A-Z]$/.test(e.code)) k = e.code.slice(3).toLowerCase();
  else if (/^Digit\d$/.test(e.code)) k = e.code.slice(5);
  else if (/^F\d{1,2}$/.test(e.code)) k = e.code.toLowerCase();
  else k = CODE[e.code] || (e.key === '?' ? '?' : null);
  if (!k) return null;
  return `${e.ctrlKey || e.metaKey ? 'ctrl-' : ''}${e.altKey ? 'alt-' : ''}${e.shiftKey ? 'shift-' : ''}${k}`;
}

export function actionFor(e) {
  const c = comboOf(e);
  return c ? MAP.get(c) || (e.key === '?' && e.ctrlKey ? 'app.help' : null) : null;
}

// For the help sheet: "ctrl-shift-o" -> "Ctrl+Shift+O".
export const pretty = (k) => k.split('-').map((p) => (p.length === 1 ? p.toUpperCase() : p[0].toUpperCase() + p.slice(1)))
  .join('+').replace('Left', '←').replace('Right', '→').replace('Up', '↑').replace('Down', '↓').replace('Pagedown', 'PgDn').replace('Pageup', 'PgUp');
