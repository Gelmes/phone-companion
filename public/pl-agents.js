// Peerlink tab: the Agents and Tasks views, and a task's full record in a sheet.
// Read through the server (/api/pl/*), which talks to the peerlink daemon as a paired app.
import { md, linkPaths } from './md.js';
import { linkRefs } from './refs.js';
import { addCodeTools } from './cmds.js';
import { CHEV, foldToggle, slideBlock } from './fold.js';

const $ = (sel, root = document) => root.querySelector(sel);
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const CLOSED = new Set(['done', 'failed', 'cancelled']);

function since(sec) {
  const s = Math.max(0, Date.now() / 1000 - sec);
  if (s < 60) return 'now';
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  return `${Math.floor(s / 86400)}d`;
}

export function createPlAgents({ api, machine = () => 'local', machineLabel = () => 'that machine', local = () => true, toast, go, rerender, openFile }) {
  // Each machine keeps its own lists, so switching machines shows that machine's at once (refreshed
  // behind it) and never the one you just left. null = not loaded yet.
  const byMachine = new Map();
  const my = (k = machine()) => { if (!byMachine.has(k)) byMachine.set(k, { peers: null, tasks: null, shells: null }); return byMachine.get(k); };
  let showClosed = false;
  const open = new Set();     // expanded agent ids
  let composeFor = null;      // agent id with the message box open

  async function loadPeers() {
    const s = my();   // the machine asked, even if you switch away before it answers
    const shells = local() ? null : loadShells(s);
    try { s.peers = (await api('peers')).peers || []; } catch (e) { toast(`peerlink: ${e.message}`); s.peers ??= []; }
    await shells;
  }
  // Another machine's plain shells (its agents are the cards above); This PC's are in the drawer.
  async function loadShells(s) {
    try { s.shells = ((await api('terminals')).terminals || []).filter((t) => t.kind !== 'claude' && !t.agent); }
    catch { s.shells ??= []; }
  }
  function shellsSection() {
    const list = my().shells;
    if (local() || !list?.length) return null;
    const sec = el('div', 'pl-shells');
    sec.append(el('div', 'ws-name', `Shells on ${machineLabel()}`));
    for (const t of list) {
      const b = el('button', 'ws-term');
      b.type = 'button';
      b.append(el('span', 'dot'), el('span', 'n', t.name || t.id), el('span', 'k', [t.kind, (t.cwd || '').split(/[\\/]/).pop()].filter(Boolean).join(' · ')));
      b.onclick = () => go(`#/rts/${encodeURIComponent(machine())}/${encodeURIComponent(t.id)}`);
      sec.append(b);
    }
    return sec;
  }
  // File paths in task text and notes open in the file viewer. A relative path is taken from
  // the folder of the agent who wrote it (looked up by name among the running agents).
  // Who asked / who owns: a name, or (newer peerlink task lists) { id, name, cwd }.
  const nameOf = (x) => (x && typeof x === 'object' ? x.name || x.id : x) || '?';
  const cwdOf = (who) => (who && typeof who === 'object' && who.cwd)
    || my().peers?.find((a) => a.name === nameOf(who) || a.id === (who?.id ?? who))?.cwd || null;
  // Also links PR numbers and Jira keys (refs.js).
  const linkFiles = (box, who) => {
    const base = cwdOf(who);
    linkPaths(box, (p, line) => openFile?.(/^([A-Za-z]:[\\/]|~|\/)/.test(p) || !base ? p : `${base}\\${p}`, null, line));
    linkRefs(box, base);
    addCodeTools(box, { toast });
  };
  let jiraBase = '';   // config.json jiraBaseUrl; unset = ticket chips without links
  async function loadTasks() {
    const s = my();
    try {
      const r = await api('tasks');
      s.tasks = r.tasks || [];
      if (r.jiraBase) jiraBase = r.jiraBase;
    } catch (e) { toast(`peerlink: ${e.message}`); s.tasks ??= []; }
  }

  // ---------- agents ----------
  function agentCard(a) {
    const card = el('article', 'card pl-agent');
    card.dataset.state = a.busy ? 'working' : a.sleeping ? 'sleeping' : 'idle';
    const row = el('div', 'row');
    row.append(el('span', 'dot'), el('strong', 'from', a.name));
    if (a.leads) row.append(el('span', 'badge lead', 'lead'));
    const ctx = Number(a.context) || 0;
    if (ctx) { const c = el('span', `ctx${ctx >= 80 ? ' hi' : ctx >= 50 ? ' mid' : ''}`, `${ctx}%`); c.title = 'Context window used'; row.append(c); }
    // Working: three moving bars in the pill (and the card's own animation, from data-state).
    const st = el('span', 'state');
    if (a.busy) st.innerHTML = '<span class="bars"><i></i><i></i><i></i></span>';
    st.append(el('span', 'lbl', a.busy ? 'Working' : a.sleeping ? 'Sleeping' : 'Idle'));
    row.append(el('span', 'grow'), st, el('span', 'when', since(a.busy_since || 0)));
    card.append(row);

    const head = a.headline || a.summary;
    if (head) card.append(el('p', 'pl-sum', head));

    if (a.task_ids?.length) {
      const chips = el('div', 'pl-taskchips');
      for (const id of a.task_ids) {
        const b = el('button', 'chip', id); b.type = 'button';
        b.onclick = (e) => { e.stopPropagation(); openTask(id); };
        chips.append(b);
      }
      card.append(chips);
    }

    // Tapped open: role, folder, threads, then Chat and Edit, in one block that slides in and out.
    const exp = open.has(a.id) ? el('div', 'pl-exp') : null;
    if (exp) {
      const more = el('div', 'pl-more');
      if (a.role) more.append(el('p', 'pl-role', a.role));
      more.append(el('p', 'pl-path', [a.cwd, a.branch && `[${a.branch}]`].filter(Boolean).join(' ')));
      const owes = a.threads?.owes?.length || 0, waiting = a.threads?.waiting?.length || 0;
      if (owes || waiting) more.append(el('p', 'pl-path', `owes ${owes} repl${owes === 1 ? 'y' : 'ies'} · waiting on ${waiting}`));
      exp.append(more);
    }

    // Expanded only (tap the card): Chat and Edit. This PC: its hc terminal's chat. Another machine: the chat
    // through its peerlink, by agent id (#/r/...). An agent seen here only through a link to a third machine
    // (a.remote) has no chat from this one, so it keeps Message.
    if (exp) {
      const acts = el('div', 'pl-acts');
      const chatTo = a.terminal ? `#/s/${a.terminal}`
        : !local() && !a.remote && (a.agent || a.id) ? `#/r/${encodeURIComponent(machine())}/${encodeURIComponent(a.agent || a.id)}` : null;
      if (chatTo) {
        const b = el('button', 'chip', 'Chat'); b.type = 'button';
        b.onclick = (e) => { e.stopPropagation(); go(chatTo); };
        acts.append(b);
      } else {
        const msg = el('button', 'chip', composeFor === a.id ? 'Cancel' : 'Message'); msg.type = 'button';
        msg.onclick = (e) => { e.stopPropagation(); composeFor = composeFor === a.id ? null : a.id; rerender(true); };
        acts.append(msg);
      }
      if (!a.remote) {
        const ed = el('button', 'chip', 'Edit'); ed.type = 'button'; ed.title = 'Rename, role, space, lead, clear context';
        ed.onclick = (e) => { e.stopPropagation(); editMenu(a); };
        acts.append(ed);
      }
      exp.append(acts);
      if (composeFor === a.id) exp.append(composeBox(a));
      card.append(exp);
    }

    card.dataset.agent = a.id;
    card.onclick = async (e) => {
      if (e.target.closest('button, textarea, form')) return;
      if (open.has(a.id)) {
        await slideBlock(card.querySelector('.pl-exp'), false);
        open.delete(a.id);
        rerender(true);
      } else {
        open.add(a.id);
        rerender(true);
        // The list was rebuilt: find this card again and grow its details in.
        const again = document.querySelector(`.pl-agent[data-agent="${CSS.escape(a.id)}"] .pl-exp`);
        slideBlock(again, true);
      }
    };
    return card;
  }

  // ---------- editing an agent (peerlink's /api/client/agents/*, through the server) ----------
  function edSheet(title, sub) {
    const d = el('dialog', 'sheet ag-sheet pl-edit');
    d.addEventListener('click', (e) => { if (e.target === d) d.close(); });
    d.addEventListener('close', () => d.remove());
    d.append(el('h2', '', title));
    if (sub) d.append(el('p', 'hint-l', sub));
    document.body.append(d);
    return d;
  }
  function actions(d, buttons) {
    const row = el('div', 'sheet-actions');
    for (const [label, cls, fn] of buttons) { const b = el('button', `chip ${cls || ''}`, label); b.type = 'button'; b.onclick = () => fn(b); row.append(b); }
    d.append(row);
    return row;
  }
  // Runs one edit; a peerlink without these calls yet answers 404.
  async function edit(path, body, done) {
    try { await api(path, body); toast(done); my().peers = null; await loadPeers(); rerender(true); return true; }
    catch (e) { toast(/not found|HTTP 404/i.test(e.message) ? 'peerlink doesn’t take this from the app yet (it needs an update)' : e.message); return false; }
  }
  const enc = encodeURIComponent;

  function editMenu(a) {
    const where = a.space && a.space !== 'default' ? `Space ${a.space}${a.leads ? ' · lead' : ''}` : 'No space';
    const d = edSheet(a.name, [where, a.cwd].filter(Boolean).join(' · '));
    const row = (label, fn, cls = '') => { const b = el('button', `ag-item ${cls}`, label); b.type = 'button'; b.onclick = () => { d.close(); fn(); }; d.append(b); };
    row('✎  Rename…', () => renameSheet(a));
    row('☰  Role…', () => roleSheet(a));
    row('⌂  Space…', () => spaceSheet(a));
    if (a.space && a.space !== 'default') {
      if (a.leads) row(`☆  Stop leading ${a.space}…`, () => leadSheet(a, false));
      else row(`★  Make lead of ${a.space}…`, () => leadSheet(a, true));
    }
    row('⟲  Clear its context…', () => clearSheet(a), 'danger');
    actions(d, [['Close', '', () => d.close()]]);
    d.showModal();
  }

  function renameSheet(a) {
    const d = edSheet(`Rename ${a.name}`, 'What other agents call it. Kept for this folder. Leave it empty for the name it picked.');
    const inp = el('input', 'ag-q'); inp.type = 'text'; inp.placeholder = a.name; inp.value = a.nickname || ''; inp.autocomplete = 'off';
    d.append(inp);
    actions(d, [['Cancel', '', () => d.close()], ['Save', 'go', async (b) => {
      b.disabled = true;
      const v = inp.value.trim();
      if (await edit(`agents/${enc(a.id)}/config`, { nickname: v }, v ? `Renamed to ${v}` : 'Name reset')) d.close(); else b.disabled = false;
    }]]);
    d.showModal(); inp.focus();
  }

  function roleSheet(a) {
    const own = a.role && a.role !== a.folder_role ? a.role : '';
    const d = edSheet(`Role of ${a.name}`, `Its brief, kept across /clear and resume; other agents see it too. Up to 4,000 characters.${a.folder_role ? ' Leave it empty to use its folder’s role.' : ''}`);
    const ta = el('textarea', 'ag-task'); ta.rows = 7; ta.maxLength = 4000; ta.value = own;
    ta.placeholder = a.folder_role ? `From the folder: ${a.folder_role}` : 'What this agent is here for';
    d.append(ta);
    actions(d, [['Cancel', '', () => d.close()], ['Save', 'go', async (b) => {
      b.disabled = true;
      if (await edit(`agents/${enc(a.id)}/config`, { role: ta.value.trim() }, `Role of ${a.name} saved`)) d.close(); else b.disabled = false;
    }]]);
    d.showModal(); ta.focus();
  }

  async function spaceSheet(a) {
    const d = edSheet(`Move ${a.name}`, a.leads ? `It leads ${a.space}: moving it leaves that space without a lead.` : 'Which space it works in. Its peers are the agents in the same space.');
    const box = el('div', 'ag-folders'); d.append(box);
    const inp = el('input', 'ag-q'); inp.type = 'text'; inp.placeholder = 'Or a new space name'; inp.autocomplete = 'off'; inp.style.marginTop = '8px';
    d.append(inp);
    const move = async (to, b) => {
      if (b) b.disabled = true;
      const where = to === '' ? 'back to its folder’s space' : to === 'unassigned' ? 'out of every space' : `to ${to}`;
      if (await edit(`agents/${enc(a.id)}/space`, { space: to }, `Moved ${a.name} ${where}`)) d.close(); else if (b) b.disabled = false;
    };
    actions(d, [['Cancel', '', () => d.close()], ['Move', 'go', (b) => { if (inp.value.trim()) move(inp.value.trim(), b); }]]);
    d.showModal();
    // Every space peerlink knows (with leads); without that call, the spaces of running agents.
    let names = [];
    try { const r = await api('spaces'); names = (r.spaces || []).map((x) => (typeof x === 'string' ? { name: x } : x)); }
    catch { names = [...new Set((my().peers || []).map((p) => p.space).filter((x) => x && x !== 'default'))].map((name) => ({ name })); }
    const here = a.space && a.space !== 'default' ? a.space : 'unassigned';
    const pick = (val, title, sub) => {
      const b = el('button', `ag-folder${val === here ? ' on' : ''}`); b.type = 'button';
      b.append(el('b', '', title)); if (sub) b.append(el('small', '', sub));
      b.disabled = val === here;
      b.onclick = () => move(val);
      box.append(b);
    };
    for (const n of names) {
      const lead = n.lead ? `lead ${typeof n.lead === 'object' ? n.lead.name : n.lead}` : 'no lead';
      pick(n.name, n.name, n.agents != null ? `${n.agents} running · ${lead}` : lead);
    }
    pick('', 'Its folder’s space', 'the space set for its folder, if any');
    pick('unassigned', 'No space', 'it works alone');
  }

  function leadSheet(a, make) {
    const d = edSheet(make ? `Make ${a.name} lead of ${a.space}?` : `${a.name} stops leading ${a.space}?`,
      make ? 'Work sent to the space goes to it, and it hands work out to the others.' : 'Work sent to the space won’t reach anyone until you pick a new lead.');
    actions(d, [['Cancel', '', () => d.close()], [make ? 'Make lead' : 'Stop leading', make ? 'go' : 'danger', async (b) => {
      b.disabled = true;
      if (await edit(`spaces/${enc(a.space)}/lead`, { id: make ? a.id : '' }, make ? `${a.name} now leads ${a.space}` : `${a.space} has no lead now`)) d.close(); else b.disabled = false;
    }]]);
    d.showModal();
  }

  function clearSheet(a) {
    const d = edSheet(`Clear ${a.name}’s context?`, 'It starts fresh, like /clear: it keeps its name, role, space and tasks, but forgets this conversation.');
    actions(d, [['Cancel', '', () => d.close()], ['Clear it', 'danger', async (b) => {
      b.disabled = true;
      if (await edit(`agents/${enc(a.id)}/clear`, {}, `Clearing ${a.name}’s context`)) d.close(); else b.disabled = false;
    }]]);
    d.showModal();
  }

  function composeBox(a) {
    const form = el('form', 'pl-reply pl-compose');
    form.innerHTML = '<textarea rows="2" placeholder=""></textarea><div class="pl-compose-row"><label class="opt"><input type="checkbox"> as a task</label><button type="submit" class="chip">Send</button></div>';
    const ta = $('textarea', form);
    ta.placeholder = `Message ${a.name}…`;
    form.onsubmit = async (e) => {
      e.preventDefault();
      const text = ta.value.trim();
      if (!text) return;
      const kind = $('input', form).checked ? 'task' : 'message';
      try {
        await api('send', { to: a.name, text, kind });
        toast(kind === 'task' ? `Task sent to ${a.name}` : `Sent to ${a.name}`);
        composeFor = null; document.activeElement?.blur?.(); rerender(true);
      } catch (err) { toast(err.message); }
    };
    setTimeout(() => ta.focus(), 0);
    return form;
  }

  // Folded spaces, kept per machine on this phone: tap a space's name to fold or unfold it.
  const foldKey = () => `pc.pl.folded.${machine()}`;
  const folded = () => { try { return new Set(JSON.parse(localStorage.getItem(foldKey()) || '[]')); } catch { return new Set(); } };
  function toggleFold(space) {
    const f = folded();
    if (f.has(space)) f.delete(space); else f.add(space);
    try { localStorage.setItem(foldKey(), JSON.stringify([...f])); } catch {}
    rerender(true);
  }

  // A new agent, started in the herdr window on this PC. With a space, it is moved there once it
  // joins peerlink (it starts in its folder's space).
  const moving = new Map();   // terminal -> space, until the agent shows up
  async function newAgent(space) {
    const into = space && space !== 'default' ? space : '';
    if (!local()) return remoteStart(into);
    const { openStartSheet } = await import('./agents.js');
    openStartSheet({
      toast, places: false, kinds: false,
      title: into ? `New agent in ${into}` : 'New agent',
      onStarted: (terminal, kind) => {
        if (kind !== 'claude') return;
        if (into) { moving.set(terminal, into); rerender(true); watchJoin(terminal); }
        else setTimeout(() => { my().peers = null; rerender(true); }, 5000);
      },
    });
  }
  async function watchJoin(terminal) {
    const until = Date.now() + 120_000;
    while (moving.has(terminal) && Date.now() < until) {
      await new Promise((r) => setTimeout(r, 3000));
      await loadPeers();
      const a = my().peers?.find((x) => x.terminal === terminal);
      if (!a) continue;
      const to = moving.get(terminal);
      moving.delete(terminal);
      if (a.space === to) { rerender(true); return; }
      await edit(`agents/${enc(a.id)}/space`, { space: to }, `${a.name} joined ${to}`);
      return;
    }
    if (moving.delete(terminal)) toast('The new agent hasn’t joined peerlink yet; move it to its space from Edit');
    rerender(true);
  }

  // Another machine: its peerlink starts the agent (in its herdr window, else tmux), straight into the space.
  function remoteStart(into) {
    const where = machineLabel();
    // true / false from peerlink 0.9.139+; null (older, or not read yet) = it may ask.
    let asks = null;
    const askLine = () => (asks === false ? '' : asks ? ' You click Allow on that screen first.' : ' It may ask for Allow on that screen first.');
    const d = edSheet(into ? `New agent in ${into}` : 'New agent', `Starts Claude on ${where} through its peerlink.${askLine()}`);
    api('me').then((m) => {
      if (typeof m.app_start_asks !== 'boolean') return;
      asks = m.app_start_asks;
      const sub = d.querySelector('.hint-l'); if (sub) sub.textContent = `Starts Claude on ${where} through its peerlink.${askLine()}`;
    }).catch(() => {});
    const q = el('input', 'ag-q'); q.type = 'search'; q.placeholder = 'Folder: type to filter, or a full path'; q.autocomplete = 'off';
    const box = el('div', 'ag-folders');
    const nm = el('input', 'ag-q'); nm.type = 'text'; nm.placeholder = 'Name (optional)'; nm.autocomplete = 'off'; nm.style.marginTop = '8px';
    const ta = el('textarea', 'ag-task'); ta.rows = 2; ta.placeholder = 'First message (optional)';
    const err = el('p', 'pl-add-err'); err.hidden = true;
    d.append(q, box, nm, ta, err);
    let list = null, dir = null, home = '';
    const draw = () => {
      box.replaceChildren();
      if (!list) { box.append(el('p', 'hint-l', 'Loading folders…')); return; }
      const s = q.value.trim().toLowerCase();
      const hits = list.filter((f) => !s || f.dir.toLowerCase().includes(s)).slice(0, 40);
      for (const f of hits) {
        const b = el('button', `ag-folder${dir === f.dir ? ' on' : ''}`); b.type = 'button';
        b.append(el('b', '', f.name || f.dir), el('small', '', [typeof f.running === 'number' ? (f.running ? `${f.running} running` : '') : f.running ? 'running' : '', f.dir].filter(Boolean).join(' · ')));
        b.onclick = () => { dir = f.dir; go.disabled = false; draw(); };
        box.append(b);
      }
      if (/^[a-z]:[\\/]|^[\\/~]/i.test(s) && !hits.length) { dir = q.value.trim(); go.disabled = false; box.append(el('p', 'hint-l', `Use ${dir}`)); }
      else if (!hits.length) box.append(el('p', 'hint-l', 'No folder matches.'));
    };
    q.addEventListener('input', draw);
    const row = actions(d, [['Cancel', '', () => d.close()], ['Start agent', 'go', async (b) => {
      if (!dir) return;
      b.disabled = true; b.textContent = asks ? 'Waiting for Allow…' : 'Starting…'; err.hidden = true;
      // peerlink may ask on that machine's screen before an app starts an agent there.
      const wait = el('p', 'hint-l pl-allow', asks ? `Click Allow on ${where}’s screen to start it (it waits about a minute).`
        : `If ${where} asks, click Allow on its screen (it waits about a minute).`);
      if (asks !== false) row.before(wait);
      try {
        const r = await api('agents/start', { dir, name: nm.value, space: into, first_prompt: ta.value });
        toast(`Started in ${r.dir || dir}${r.space ? ` (${r.space})` : ''}`);
        d.close();
        setTimeout(() => { my().peers = null; rerender(true); }, 6000);
      } catch (e) {
        wait.remove();
        err.textContent = e.body?.step_up ? `Not allowed on ${where}: nobody clicked Allow in time, or it was refused. Nothing started.`
          : /not found|HTTP 404/i.test(e.message) ? 'That machine’s peerlink can’t start agents from the app yet: it needs 0.9.136.' : e.message;
        err.hidden = false; b.disabled = false; b.textContent = 'Start agent';
      }
    }]]);
    const go = row.querySelector('.go'); go.disabled = true;
    d.showModal();
    draw();
    api('agents/folders').then((r) => { list = r.folders || []; home = r.home || ''; draw(); }).catch((e) => {
      list = [];
      err.textContent = /not found|HTTP 404/i.test(e.message) ? 'That machine’s peerlink can’t start agents from the app yet: it needs 0.9.136. You can still type a full path.' : e.message;
      err.hidden = false; draw();
    });
  }

  function spaceHead(space, list, isFolded) {
    const h = el('div', 'pl-space-head');
    h.dataset.fold = `ag:${space}`;
    const b = el('button', `ws-name pl-space${isFolded ? ' folded' : ''}`);
    b.type = 'button';
    b.setAttribute('aria-expanded', String(!isFolded));
    const busy = list.filter((a) => a.busy).length;
    const cnt = el('span', `cnt${busy ? ' busy' : ''}`);
    if (busy) cnt.innerHTML = '<span class="bars"><i></i><i></i><i></i></span>';
    const asleep = list.filter((a) => a.sleeping).length;
    cnt.append(busy ? `${busy} of ${list.length} working` : asleep === list.length ? `${asleep} sleeping` : asleep ? `${list.length - asleep} idle, ${asleep} sleeping` : `${list.length} idle`);
    const chev = el('span', 'chev');
    chev.innerHTML = CHEV;
    b.append(chev, el('span', 'nm', space), cnt);
    b.onclick = () => foldToggle(h, isFolded, () => toggleFold(space));
    h.append(b);
    {
      const add = el('button', 'chip pl-space-add', '＋'); add.type = 'button';
      add.title = `New agent in ${space}`; add.setAttribute('aria-label', add.title);
      add.onclick = () => newAgent(space);
      h.append(add);
    }
    return h;
  }

  function agentsView() {
    const box = el('div', 'pl-view');
    {
      // Each space's header has its own ＋; this one only when there's no space to start from.
      const top = el('div', 'pl-agents-top');
      if (my().peers && !my().peers.length) {
        const nb = el('button', 'chip pl-new-agent', '＋ New agent'); nb.type = 'button';
        nb.onclick = () => newAgent('');
        top.append(nb);
      }
      if (moving.size) top.append(el('span', 'pl-path', `Starting ${moving.size}, joining its space…`));
      if (top.childNodes.length) box.append(top);
    }
    if (!my().peers) { box.append(el('p', 'empty', `Loading ${machineLabel()}’s agents…`)); loadPeers().then(() => rerender()); return box; }
    const shells = shellsSection();
    if (!my().peers.length) { box.append(el('p', 'empty', 'No agents running.')); if (shells) box.append(shells); return box; }
    // Group by space; the lead first, then busy agents, then by name. A folded space shows only its header.
    const spaces = new Map();
    for (const a of my().peers) { const k = a.space || 'default'; if (!spaces.has(k)) spaces.set(k, []); spaces.get(k).push(a); }
    const f = folded();
    for (const [space, list] of [...spaces].sort((x, y) => y[1].length - x[1].length)) {
      box.append(spaceHead(space, list, f.has(space)));
      if (f.has(space)) continue;
      list.sort((x, y) => (!!y.leads - !!x.leads) || (y.busy - x.busy) || x.name.localeCompare(y.name));
      for (const a of list) box.append(agentCard(a));
    }
    if (shells) box.append(shells);
    return box;
  }

  // ---------- tasks ----------
  function taskRow(t) {
    const card = el('article', `card pl-task${CLOSED.has(t.status) ? ' closed' : ''}`);
    const row = el('div', 'row');
    row.append(el('strong', 'tid', t.id), el('span', `badge st-${t.status}`, t.status.replace('_', ' ')));
    if (t.blocked) row.append(el('span', 'badge needs', 'blocked'));
    row.append(el('span', 'when', since(t.updated || t.created)));
    card.append(row, el('p', 'pl-sum', t.title));
    const foot = el('div', 'pl-task-foot');
    foot.append(el('span', 'pl-path', `${nameOf(t.owner)} ← ${nameOf(t.requester)}`));
    const j = jiraChips(t); if (j) foot.append(j);
    card.append(foot);
    card.onclick = () => openTask(t.id);
    return card;
  }

  function tasksView() {
    const box = el('div', 'pl-view');
    if (!my().tasks) { box.append(el('p', 'empty', `Loading ${machineLabel()}’s tasks…`)); loadTasks().then(() => rerender()); return box; }
    const openT = my().tasks.filter((t) => !CLOSED.has(t.status)).sort((a, b) => (b.updated || b.created) - (a.updated || a.created));
    const closed = my().tasks.filter((t) => CLOSED.has(t.status)).sort((a, b) => (b.updated || b.created) - (a.updated || a.created));
    box.append(el('div', 'ws-name pl-space', `Open (${openT.length})`));
    if (!openT.length) box.append(el('p', 'pl-path', 'No open tasks.'));
    for (const t of openT) box.append(taskRow(t));
    const tog = el('button', 'chip pl-closed-btn', showClosed ? 'Hide finished' : `Show finished (${closed.length})`); tog.type = 'button';
    tog.onclick = () => { showClosed = !showClosed; rerender(true); };
    box.append(tog);
    if (showClosed) for (const t of closed.slice(0, 30)) box.append(taskRow(t));
    return box;
  }

  // ---------- one task's record, in a sheet ----------
  let sheet = null;
  function ensureSheet() {
    if (sheet) return sheet;
    sheet = el('dialog', 'sheet pl-task-sheet');
    sheet.innerHTML = '<div class="pl-ts-body"></div><div class="sheet-actions pl-ts-actions"><button type="button" class="chip done">Close</button></div>';
    $('.done', sheet).onclick = () => sheet.close();
    document.body.append(sheet);
    return sheet;
  }

  async function openTask(id) {
    const s = ensureSheet();
    const body = $('.pl-ts-body', s);
    body.replaceChildren(el('p', 'pl-path', `Loading ${id}…`));
    if (!s.open) s.showModal();
    let rec;
    try { rec = await api(`tasks/${id}`); } catch (e) { body.replaceChildren(el('p', 'pl-path', `Could not load ${id}: ${e.message}`)); return; }
    const t = rec.task;
    body.replaceChildren();
    const head = el('div', 'row');
    head.append(el('strong', 'tid', t.id), el('span', `badge st-${t.status}`, t.status.replace('_', ' ')), el('span', 'when', since(t.updated || t.created)));
    body.append(head, el('h2', 'pl-ts-title', t.title), el('p', 'pl-path', `${nameOf(t.owner)} ← ${nameOf(t.requester)}`));
    const jc = jiraChips(t, 'pl-jira pl-ts-jira'); if (jc) body.append(jc);
    if (t.blocked) body.append(el('p', 'pl-blocked', `Blocked: ${t.blocked}`));
    const links = (label, list) => {
      if (!list?.length) return;
      const r = el('div', 'pl-taskchips'); r.append(el('span', 'pl-path', label));
      for (const x of list) { const b = el('button', 'chip', `${x.id} · ${x.status}`); b.type = 'button'; b.title = x.title || ''; b.onclick = () => openTask(x.id); r.append(b); }
      body.append(r);
    };
    links('Part of', rec.above ? [].concat(rec.above) : []);
    links('Subtasks', rec.below);
    const text = el('div', 'body md pl-ts-text'); text.innerHTML = md(t.text || '');
    if (!my().peers) loadPeers();
    linkFiles(text, t.requester);
    body.append(text);
    if (t.log?.length) {
      body.append(el('div', 'ws-name pl-space', 'Record'));
      for (const entry of t.log) {
        const e = el('div', `pl-log k-${entry.kind || 'note'}`);
        const r = el('div', 'row'); r.append(el('strong', '', entry.by ? nameOf(entry.by) : ''), el('span', 'badge', entry.kind || 'note'), el('span', 'when', since(entry.ts)));
        const tx = el('div', 'body md'); tx.innerHTML = md(entry.text || '');
        linkFiles(tx, entry.by);
        e.append(r, tx); body.append(e);
      }
    }
    // The note box spans the sheet; its "Add note" button sits beside Close in the bottom row.
    $('.pl-ts-add', s)?.remove();
    if (!CLOSED.has(t.status)) {
      const form = el('form', 'pl-ts-note');
      form.id = 'pl-ts-note';
      form.innerHTML = '<textarea rows="2" placeholder="Add a note to this task…"></textarea>';
      const ta = $('textarea', form);
      ta.addEventListener('input', () => {
        ta.style.height = 'auto';
        const h = ta.scrollHeight + (ta.offsetHeight - ta.clientHeight);
        ta.style.height = `${Math.min(h, 180)}px`;
        ta.style.overflowY = h > 180 ? 'auto' : 'hidden';
      });
      form.onsubmit = async (e) => {
        e.preventDefault();
        const v = ta.value.trim();
        if (!v) return;
        try { await api(`tasks/${t.id}/note`, { text: v }); toast('Note added'); openTask(t.id); }
        catch (err) { toast(err.message); }
      };
      body.append(form);
      const add = el('button', 'chip pl-ts-add', 'Add note');
      add.type = 'submit'; add.setAttribute('form', 'pl-ts-note');
      $('.pl-ts-actions', s).append(add);
    }
  }

  // Jira tickets a task names (peerlink's task.jira), as links.
  function jiraChips(t, cls = 'pl-jira') {
    if (!t.jira?.length) return null;
    const r = el('div', cls);
    // The task list gives keys ("ABC-445"); one task's record gives { key, url }.
    for (const j of t.jira) {
      const k = typeof j === 'string' ? j : j?.key;
      if (!k) continue;
      const href = (typeof j === 'object' && /^https:\/\//.test(j.url || '')) ? j.url : jiraBase ? `${jiraBase}/browse/${encodeURIComponent(k)}` : '';
      if (!href) { r.append(el('span', 'chip jira', k)); continue; }
      const a = el('a', 'chip jira', k);
      a.href = href;
      a.target = '_blank'; a.rel = 'noopener';
      a.onclick = (e) => e.stopPropagation();
      r.append(a);
    }
    return r;
  }

  function focus(id) {
    const a = my().peers?.find((x) => x.id === id);
    if (!a) return;
    open.add(id); composeFor = id;
    const f = folded(), sp = a.space || 'default';
    if (f.has(sp)) { f.delete(sp); try { localStorage.setItem(foldKey(), JSON.stringify([...f])); } catch {} }
    rerender(true);
    setTimeout(() => document.querySelector('.pl-compose textarea')?.closest('.card')?.scrollIntoView({ block: 'center', behavior: 'smooth' }), 50);
  }

  return {
    linkFiles, focus,
    agentsView, tasksView, openTask,
    async refresh(which) { if (which === 'agents') await loadPeers(); else if (which === 'tasks') await loadTasks(); },
  };
}
