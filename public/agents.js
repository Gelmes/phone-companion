// Start, end and show agents (through the herdr window; see server/herdr.js). Shared by the phone
// app. Its sheets are built here, so the page needs no markup for them.
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };

async function post(path, body) {
  const r = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const b = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(b.error || `HTTP ${r.status}`);
  return b;
}

function sheet(cls) {
  const d = el('dialog', `sheet ag-sheet ${cls || ''}`);
  d.addEventListener('click', (e) => { if (e.target === d) d.close(); });
  d.addEventListener('close', () => d.remove());
  document.body.append(d);
  return d;
}

// "New agent": pick a folder, Claude or a shell, an optional first message, and where it goes.
export function openStartSheet({ toast, onStarted, places = true, kinds = true, title } = {}) {
  const d = sheet('ag-start');
  d.innerHTML = `
    <h2></h2>
    <div class="ag-kind seg" ${kinds ? '' : 'hidden'}><button type="button" data-k="claude" class="on">Claude agent</button><button type="button" data-k="shell">Shell</button></div>
    <input type="search" class="ag-q" placeholder="Folder: type to filter, or a full path" autocomplete="off">
    <div class="ag-folders"></div>
    <textarea class="ag-task" rows="2" placeholder="First message (optional)"></textarea>
    <div class="ag-place seg" ${places ? '' : 'hidden'}>
      <button type="button" data-p="tab" class="on">New herdr tab</button><button type="button" data-p="right">Split right</button><button type="button" data-p="down">Split down</button>
    </div>
    <p class="hint-l ag-note">Starts in the herdr window on the PC, so it has a tab there too. Without the herdr window open, it runs in hc only.</p>
    <div class="sheet-actions"><button type="button" class="chip cancel">Cancel</button><button type="button" class="chip go" disabled>Start</button></div>`;
  const $ = (s) => d.querySelector(s);
  let kind = 'claude', place = 'tab', folder = null, list = [];
  const segPick = (sel, attr, set) => d.querySelectorAll(`${sel} button`).forEach((b) => b.addEventListener('click', () => {
    d.querySelectorAll(`${sel} button`).forEach((x) => x.classList.toggle('on', x === b)); set(b.dataset[attr]);
  }));
  // The title and Start button say what starts: Claude or a plain shell.
  const label = () => {
    $('h2').textContent = title || (kind === 'shell' ? 'New shell' : 'New agent');
    if (!$('.go').textContent.endsWith('…')) $('.go').textContent = kind === 'shell' ? 'Start shell' : 'Start agent';
  };
  segPick('.ag-kind', 'k', (v) => { kind = v; $('.ag-task').hidden = v !== 'claude'; label(); });
  label();
  segPick('.ag-place', 'p', (v) => { place = v; });
  const draw = () => {
    const q = $('.ag-q').value.trim().toLowerCase();
    const box = $('.ag-folders');
    box.replaceChildren();
    const hits = list.filter((f) => !q || f.path.toLowerCase().includes(q)).slice(0, 40);
    for (const f of hits) {
      const b = el('button', `ag-folder${folder === f.path ? ' on' : ''}`);
      b.type = 'button';
      b.append(el('b', '', f.name), el('small', '', f.tag ? `${f.tag} · ${f.path}` : f.path));
      b.onclick = () => { folder = f.path; $('.go').disabled = false; draw(); };
      box.append(b);
    }
    // A full path typed in is a choice too.
    if (/^[a-z]:[\\/]|^[\\/]/i.test(q) && !hits.length) { folder = $('.ag-q').value.trim(); $('.go').disabled = false; box.append(el('p', 'hint-l', `Use ${folder}`)); }
    else if (!hits.length) box.append(el('p', 'hint-l', list.length ? 'No folder matches.' : 'Loading folders…'));
  };
  $('.ag-q').addEventListener('input', draw);
  $('.cancel').onclick = () => d.close();
  $('.go').onclick = async () => {
    if (!folder) return;
    $('.go').disabled = true; $('.go').textContent = 'Starting…';
    try {
      const r = await post('/api/agents/start', { folder, kind, place, task: $('.ag-task').value });
      toast(r.via === 'herdr' ? `Started in herdr${r.terminal ? ` (${r.terminal})` : ''}` : `Started in hc${r.terminal ? ` (${r.terminal})` : ''}, no herdr pane`);
      if (r.note) setTimeout(() => toast(r.note), 2600);
      d.close();
      if (r.terminal) onStarted?.(r.terminal, kind);
    } catch (e) { toast(`Start failed: ${e.message}`); $('.go').disabled = false; $('.go').textContent = ''; label(); }
  };
  d.showModal();
  fetch('/api/agents/folders').then((r) => r.json()).then((f) => { list = f; draw(); }).catch(() => toast('Could not list folders'));
  draw();
}

// focus / stop (in opts): another machine's agent, through its peerlink; else this PC's.
export async function showInHerdr(terminal, { toast, focus, machine }) {
  try { await (focus ? focus() : post('/api/agents/focus', { terminal })); toast(machine ? `Shown in herdr on ${machine}` : 'Shown in herdr'); }
  catch (e) {
    toast(e.status === 404 && focus ? `${machine}’s peerlink can’t do this yet (needs 0.9.151)`
      : e.body?.state === 'no-terminal' ? `It isn’t in a herdr terminal on ${machine}`
      : e.status === 502 || /no running|not running|window/i.test(e.message) ? `The herdr window isn’t open${machine ? ` on ${machine}` : ''}`
      : `herdr: ${e.message}`);
  }
}

// Ending asks first: it ends the terminal and its sub-agents.
export function endAgent(terminal, name, { toast, onEnded, stop, machine } = {}) {
  const d = sheet('ag-end');
  d.append(el('h2', '', `End ${name || terminal}${machine ? ` on ${machine}` : ''}?`),
    el('p', 'hint-l', stop
      ? 'peerlink there tells it to finish, and stops it after 60 s if it hasn’t. The conversation stays in its transcript (claude --resume).'
      : 'This ends its terminal and any sub-agents, and closes its herdr pane. The conversation stays in its transcript (claude --resume).'));
  const acts = el('div', 'sheet-actions');
  const no = el('button', 'chip', 'Cancel'); no.type = 'button'; no.onclick = () => d.close();
  const yes = el('button', 'chip danger', 'End it'); yes.type = 'button';
  yes.onclick = async () => {
    yes.disabled = true;
    try {
      const r = stop ? await stop() : await post('/api/agents/stop', { terminal });
      toast(r?.already ? `${name || terminal} is already ending` : stop ? `Ending ${name || terminal}` : `Ended ${name || terminal}`); d.close(); onEnded?.();
    } catch (e) {
      toast(e.status === 404 && stop ? `${machine}’s peerlink can’t end agents from the app yet (needs 0.9.151)`
        : e.body?.state === 'gone' ? 'It has already ended'
        : e.status === 403 && stop ? `Ending needs the "manage" permission on ${machine}: pair again`
        : `End failed: ${e.message}`);
      yes.disabled = false;
    }
  };
  acts.append(no, yes); d.append(acts);
  d.showModal();
}

// A small menu for one agent: show it in herdr, or end it.
export function agentMenu(terminal, name, opts) {
  const d = sheet('ag-menu');
  d.append(el('h2', '', name || terminal), el('p', 'hint-l', opts.machine ? `On ${opts.machine}` : `Terminal ${terminal}`));
  const row = (label, fn, cls = '') => { const b = el('button', `ag-item ${cls}`, label); b.type = 'button'; b.onclick = () => { d.close(); fn(); }; d.append(b); };
  row(`⇱  Show in herdr (on ${opts.machine || 'the PC'})`, () => showInHerdr(terminal, opts));
  row('⏻  End this agent…', () => endAgent(terminal, name, opts), 'danger');
  const acts = el('div', 'sheet-actions');
  const c = el('button', 'chip', 'Close'); c.type = 'button'; c.onclick = () => d.close();
  acts.append(c); d.append(acts);
  d.showModal();
}
