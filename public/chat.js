// Chat view: a session's transcript as chat, live, with reply + dictation.
import { md, esc, linkPaths } from './md.js';
import { fillApproval } from './approval.js';
import { play } from './sound.js';
import { linkRefs } from './refs.js';
import { addCodeTools, confirmRun } from './cmds.js';

const $ = (sel, root = document) => root.querySelector(sel);
const toolName = (n) => n.replace(/^mcp__(.+?)__/, '');

export function createChat({ toast, onApprove, openTerminal, openFile }) {
  const view = $('#chat');
  const msgs = $('#msgs');
  const form = $('#composer');
  const input = $('#reply');
  const micBtn = $('#mic');
  const stopBtn = $('#stop');
  const earlier = $('#earlier');

  let address = null;
  // A session on another machine (peerlink step 3): { key, label, load(after), type(text), keys(keys), prompt(body) }.
  // Its transcript comes from that machine's peerlink and replies are typed into its terminal there.
  let remote = null;
  let cursor = null;       // remote: the last transcript cursor seen
  const seen = new Set();  // remote: item ids already shown (stream events may repeat what a load returned)
  let folder = null;        // the session's folder name: a bare "#12" in its replies is that repo's
  let es = null;
  let start = 0;           // index of the oldest loaded item
  const nodes = new Map(); // tool id -> card element
  let pending = [];        // optimistic user bubbles { text, el }

  // ---------- scrolling ----------
  const nearBottom = () => msgs.scrollHeight - msgs.scrollTop - msgs.clientHeight < 120;
  const toBottom = () => { msgs.scrollTop = msgs.scrollHeight; };

  // ---------- rendering ----------
  // A command from the agent, run in its own session (after you confirm it).
  const runCmd = (cmd) => confirmRun(cmd, {
    name: $('#chat-title').textContent, toast,
    send: async (command) => {
      if (remote) return remote.type(command);
      const r = await fetch(`/api/sessions/${address}/run`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ command }) });
      if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || `HTTP ${r.status}`);
    },
  });
  function textBubble(item) {
    const el = document.createElement('div');
    el.className = `msg ${item.role}${item.source && item.source !== 'human' ? ` src-${item.source}` : ''}`;
    el.dataset.id = item.id;
    if (item.role === 'assistant') { el.innerHTML = md(item.text); if (!remote) linkPaths(el, (p, line) => openFile?.(p, address, line)); else if (remote.openFile) { const r = remote; linkPaths(el, (p, line) => r.openFile(p, line)); } linkRefs(el, folder); addCodeTools(el, { toast, run: runCmd }); }
    else if (item.source === 'compact') compactNote(el, item.text);
    else userContent(el, item.text);
    return el;
  }

  // The summary Claude Code writes when it compacts: not something you said, so it shows as a
  // divider; tap it to read the summary.
  function compactNote(el, text) {
    const d = document.createElement('details');
    d.innerHTML = '<summary>⟲ Conversation compacted · tap to read the summary</summary><div class="compact-body"></div>';
    const body = d.querySelector('.compact-body');
    body.innerHTML = md(String(text).replace(/^This session is being continued[^\n]*\n+/, '').replace(/^Summary:\s*/, ''));
    const r = remote;
    linkPaths(body, (p, line) => (r ? r.openFile?.(p, line) : openFile?.(p, address, line)));
    addCodeTools(body, { toast });
    el.replaceChildren(d);
  }

  // "[Image: <path>]" lines (added when sending attachments) show as thumbnails.
  const IMG_LINE = /^\[Image: (.+)\]$/;
  const UPLOAD = /(?:^|[\\/])(pc-\d{10,14}-[0-9a-f]{6,8}\.(?:jpg|png|webp|gif))$/;
  const remoteImgs = new Map();   // name -> blob URL (another machine's images need its token, so no plain src)
  function userContent(el, text) {
    const lines = String(text).split('\n');
    const imgs = [];
    const rest = lines.filter((l) => { const m = IMG_LINE.exec(l.trim()); if (m) imgs.push(m[1]); return !m; });
    el.replaceChildren();
    if (imgs.length) {
      const box = document.createElement('div');
      box.className = 'imgs';
      for (const p of imgs) {
        const name = UPLOAD.exec(p)?.[1];
        if (name) {
          const img = document.createElement('img');
          img.alt = 'image'; img.loading = 'lazy';
          img.onclick = () => window.open(img.src, '_blank');
          img.onerror = () => { const s = document.createElement('span'); s.className = 'missing'; s.textContent = '🖼 image'; img.replaceWith(s); };
          if (!remote) img.src = `/api/uploads/${name}`;
          else if (remoteImgs.has(name)) img.src = remoteImgs.get(name);
          else if (remote.image) remote.image(name).then((u) => { remoteImgs.set(name, u); img.src = u; }, () => img.onerror());
          else img.onerror();
          box.appendChild(img);
        } else {
          const s = document.createElement('span'); s.className = 'missing'; s.textContent = `🖼 ${p.split(/[\\/]/).pop()}`;
          box.appendChild(s);
        }
      }
      el.appendChild(box);
    }
    const t = rest.join('\n').trim();
    if (t) el.appendChild(document.createTextNode(t));
  }

  function statusOf(item) {
    if (!item.result) return '<span class="st run"></span>';
    return item.result.isError ? '<span class="st err">✕</span>' : '<span class="st ok">✓</span>';
  }

  function toolCard(item) {
    const el = document.createElement('details');
    el.className = 'tool';
    el.dataset.id = item.id;
    el.innerHTML = `<summary><span class="tn">${esc(toolName(item.name))}</span><span class="ts">${esc(item.summary || '')}</span>${statusOf(item)}</summary><div class="tb"></div>`;
    el.addEventListener('toggle', () => { if (el.open) fillTool(el, el._item); });
    el._item = item;
    nodes.set(item.id, el);
    return el;
  }

  function fillTool(el, item) {
    const body = $('.tb', el);
    body.replaceChildren();
    const i = item.input || {};
    if ((item.name === 'Edit' || item.name === 'MultiEdit') && i.file_path) {
      const edits = item.name === 'Edit' ? [i] : (i.edits || []);
      body.insertAdjacentHTML('beforeend', `<div class="path">${esc(i.file_path)}</div>`);
      for (const e of edits) body.appendChild(diff(e.old_string || '', e.new_string || ''));
    } else if (item.name === 'Write' && i.file_path) {
      body.insertAdjacentHTML('beforeend', `<div class="path">${esc(i.file_path)}</div>`);
      body.appendChild(diff('', (i.content || '').split('\n').slice(0, 80).join('\n')));
    } else if (i.command) {
      body.insertAdjacentHTML('beforeend', `<pre class="cmd">${esc(i.command)}</pre>`);
    } else if (Object.keys(i).length) {
      body.insertAdjacentHTML('beforeend', `<pre class="cmd">${esc(JSON.stringify(i, null, 2))}</pre>`);
    }
    if (item.result?.text) {
      body.insertAdjacentHTML('beforeend', `<pre class="out${item.result.isError ? ' err' : ''}">${esc(item.result.text)}${item.result.truncated ? '\n…' : ''}</pre>`);
    }
  }

  // Line diff: trims the common head/tail, shows the rest as -/+.
  function diff(a, b) {
    const A = a ? a.split('\n') : []; const B = b ? b.split('\n') : [];
    let h = 0; while (h < A.length && h < B.length && A[h] === B[h]) h++;
    let t = 0; while (t < A.length - h && t < B.length - h && A[A.length - 1 - t] === B[B.length - 1 - t]) t++;
    const pre = document.createElement('pre');
    pre.className = 'diff';
    const rows = [];
    const ctx = (l) => rows.push(`<span class="c"> ${esc(l)}</span>`);
    A.slice(Math.max(0, h - 2), h).forEach(ctx);
    A.slice(h, A.length - t).forEach((l) => rows.push(`<span class="d">-${esc(l)}</span>`));
    B.slice(h, B.length - t).forEach((l) => rows.push(`<span class="a">+${esc(l)}</span>`));
    A.slice(A.length - t, A.length - t + 2).forEach(ctx);
    pre.innerHTML = rows.join('\n');
    return pre;
  }

  // Consecutive tool calls fold into one group row.
  function groupFor(container, atEnd) {
    const edge = atEnd ? container.lastElementChild : null;
    if (edge?.classList.contains('tools')) return edge;
    const g = document.createElement('details');
    g.className = 'tools';
    g.innerHTML = '<summary><span class="gc"></span><span class="gl"></span></summary><div class="gb"></div>';
    return g;
  }

  function refreshGroup(g) {
    const cards = g.querySelectorAll('.tool');
    const last = cards[cards.length - 1]?._item;
    const running = [...cards].some((c) => !c._item.result);
    $('.gc', g).textContent = `${cards.length} tool call${cards.length === 1 ? '' : 's'}`;
    $('.gl', g).innerHTML = last ? `${esc(toolName(last.name))} · ${esc(last.summary || '')}` : '';
    g.classList.toggle('running', running);
  }

  // Build DOM for items into a fragment-like container (appending at the end).
  function appendItems(container, items) {
    for (const item of items) {
      if (item.kind === 'tool') {
        const g = groupFor(container, true);
        if (!g.parentNode) container.appendChild(g);
        $('.gb', g).appendChild(toolCard(item));
        refreshGroup(g);
      } else {
        container.appendChild(textBubble(item));
      }
    }
  }

  function settlePending(items) {
    for (const item of items) {
      if (item.role !== 'user') continue;
      const i = pending.findIndex((p) => p.text.trim() === item.text.trim());
      if (i >= 0) { pending[i].el.remove(); pending.splice(i, 1); }
    }
  }

  function onInit(d) {
    nodes.clear();
    msgs.querySelectorAll('.msg, .tools').forEach((n) => n.remove());
    start = d.start;
    earlier.hidden = start === 0;
    const frag = document.createElement('div');
    appendItems(frag, d.items);
    msgs.append(...frag.childNodes);
    pending.forEach((p) => msgs.appendChild(p.el));
    settlePending(d.items);
    $('#chat-exact').hidden = d.exact !== false;
    requestAnimationFrame(toBottom);
  }

  function onDelta(d) {
    const stick = nearBottom();
    // Pending bubbles stay last; insert new items before them.
    const pend = pending.map((p) => p.el);
    pend.forEach((el) => el.remove());
    appendItems(msgs, d.added);
    settlePending(d.added);
    pend.forEach((el) => { if (pending.some((p) => p.el === el)) msgs.appendChild(el); });
    for (const item of d.patched) {
      const el = nodes.get(item.id);
      if (!el) continue;
      el._item = item;
      el.querySelector('.st')?.remove();
      $('summary', el).insertAdjacentHTML('beforeend', statusOf(item));
      if (el.open) fillTool(el, item);
      const g = el.closest('.tools'); if (g) refreshGroup(g);
    }
    if (stick) requestAnimationFrame(toBottom);
  }

  async function loadEarlier() {
    earlier.disabled = true;
    try {
      const d = await fetch(`/api/sessions/${address}/chat?before=${start}`).then((r) => r.json());
      const frag = document.createElement('div');
      appendItems(frag, d.items);
      const h = msgs.scrollHeight;
      earlier.after(...frag.childNodes);
      msgs.scrollTop += msgs.scrollHeight - h; // keep the reading position
      start = d.start;
      earlier.hidden = start === 0;
    } finally { earlier.disabled = false; }
  }
  earlier.addEventListener('click', loadEarlier);

  // ---------- header + approval bar ----------
  function update(session) {
    if (!session || session.terminal !== address) return;
    folder = session.folder || null;
    $('#chat-title').textContent = session.name || session.folder || session.terminal;
    $('#chat-sub').textContent = [session.space && `${session.lead ? '★ ' : ''}${session.space}`, session.name && session.folder,
      session.branch && `⎇ ${session.branch}`, session.where].filter(Boolean).join(' · ');
    view.dataset.state = session.state;
    stopBtn.hidden = session.state !== 'working';
    if (session.model && session.model !== liveModel?.id) liveModel = { id: session.model, at: Date.now() };
    drawModel();
    const bar = $('#chat-approval');
    const a = session.approval;
    bar.hidden = !a;
    $('#approval-diff').hidden = !session.branch; // outside a git repo there are no changes to show
    if (a) {
      bar.dataset.approval = a.id;
      fillApproval(bar, a, { openTerminal, toast });
      bar.classList.remove('answered');
    }
  }
  const decide = async (decision) => {
    const bar = $('#chat-approval');
    if (!remote) return onApprove(bar, decision);
    navigator.vibrate?.(decision === 'allow' ? 18 : [12, 40, 12]); play(decision);
    bar.classList.add('answered');
    try { await remote.prompt({ decision }); toast(decision === 'allow' ? 'Allowed' : 'Denied'); }
    catch (e) { bar.classList.remove('answered'); play('error'); toast(e.message); }
  };
  $('#chat-approval .allow').addEventListener('click', () => decide('allow'));
  $('#chat-approval .deny').addEventListener('click', () => decide('deny'));

  // A session on another machine: its peerlink row ({ name, cwd, branch, state, prompt }) and its machine.
  function updateRemote(row, state) {
    if (!remote || !row) return;
    folder = (row.cwd || '').split(/[\\/]/).pop() || null;
    $('#chat-title').textContent = row.name || folder || row.id;
    $('#chat-sub').textContent = [remote.label, row.name && folder, row.branch && `⎇ ${row.branch}`].filter(Boolean).join(' · ');
    view.dataset.state = state;
    stopBtn.hidden = row.state !== 'working';
    if (row.model && row.model !== liveModel?.id) liveModel = { id: row.model, at: Date.now() };
    if (row.effort && row.effort !== liveEffort?.id) liveEffort = { id: row.effort, at: Date.now() };
    drawModel();
    const bar = $('#chat-approval');
    const a = row.prompt;
    bar.hidden = !a;
    $('#approval-diff').hidden = !row.branch || a?.kind === 'desk';
    if (a) {
      bar.dataset.approval = a.id;
      fillApproval(bar, { ...a, terminal: null }, {
        toast, openTerminal: () => toast(`Answer it at ${remote.label}`),
        submit: async (answers) => {
          try { return new Response(JSON.stringify(await remote.prompt({ answers })), { status: 200 }); }
          catch (e) { toast(e.message); return new Response(JSON.stringify(e.body || {}), { status: e.status || 502 }); }
        },
      });
      bar.classList.remove('answered');
    }
  }

  stopBtn.addEventListener('click', async () => {
    navigator.vibrate?.(15);
    stopBtn.disabled = true;
    if (remote) {
      try { await remote.keys(['Escape']); toast('Stop sent'); } catch (e) { toast(`Stop failed: ${e.message}`); } finally { stopBtn.disabled = false; }
      return;
    }
    try {
      const r = await fetch(`/api/sessions/${address}/interrupt`, { method: 'POST' });
      toast(r.ok ? 'Stop sent' : 'Stop failed');
    } finally { stopBtn.disabled = false; }
  });

  // ---------- model and effort ----------
  // Claude Code's /model <name> and /effort <level>, sent into the session like a typed line. The chip shows the
  // session's model (from its terminal on this PC, else the last one picked here) and the last effort picked here.
  const MODELS = [['opus', 'Opus'], ['sonnet', 'Sonnet'], ['haiku', 'Haiku'], ['claude-fable-5-2', 'Fable'], ['default', 'Default']];
  const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
  const modelBtn = $('#chat-model');
  let liveModel = null, liveEffort = null;   // what the session reports (peerlink 0.9.164+: row.model, row.effort)
  const picks = () => { try { return JSON.parse(localStorage.getItem(`pc.mdl.${address}`) || '{}'); } catch { return {}; } };
  const savePick = (k, v) => { try { localStorage.setItem(`pc.mdl.${address}`, JSON.stringify({ ...picks(), [k]: v })); } catch {} };
  const modelName = (m) => {
    if (!m) return '';
    const hit = MODELS.find(([id]) => id === m);
    if (hit) return hit[1];
    const x = String(m).replace(/^claude-/, '').replace(/\[1m\]$/, '').match(/^(opus|sonnet|haiku|fable)-?([\d-]*)/i);
    return x ? `${x[1][0].toUpperCase()}${x[1].slice(1)}${x[2] ? ` ${x[2].replace(/-$/, '').replace(/-/g, '.')}` : ''}` : String(m);
  };
  function drawModel() {
    const p = picks();
    $('.m', modelBtn).textContent = modelName(p.model && p.at > (liveModel?.at || 0) ? p.model : liveModel?.id || p.model) || 'Model';
    const eff = liveEffort && liveEffort.at > (p.effortAt || 0) ? liveEffort.id : p.effort || liveEffort?.id;
    $('.e', modelBtn).textContent = eff ? ` · ${eff}` : ' · effort';
  }
  async function sendCommand(text) {
    if (remote) return remote.type(text);
    const r = await fetch(`/api/sessions/${address}/send`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text }) });
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || `HTTP ${r.status}`);
  }
  modelBtn.addEventListener('click', () => {
    navigator.vibrate?.(6);
    const d = document.createElement('dialog');
    d.className = 'sheet ag-sheet model-sheet';
    d.innerHTML = `<h2>Model and effort</h2><p class="hint-l">Sent to ${$('#chat-title').textContent || 'this session'} as /model and /effort. It applies from its next reply.</p>
      <h3 class="pl-mm-h">Model</h3><div class="model-opts mo-model"></div>
      <h3 class="pl-mm-h">Thinking effort</h3><div class="model-opts mo-effort"></div>
      <div class="sheet-actions"><span class="grow"></span><button type="button" class="chip cancel">Done</button></div>`;
    const p = picks();
    const cur = modelName(liveModel && liveModel.at > (p.at || 0) ? liveModel.id : p.model || liveModel?.id);
    p.effort = liveEffort && liveEffort.at > (p.effortAt || 0) ? liveEffort.id : p.effort || liveEffort?.id;
    const opt = (box, label, on, cmd, key, val) => {
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'chip'; b.textContent = label; b.classList.toggle('on', on);
      b.onclick = async () => {
        b.disabled = true;
        try {
          await sendCommand(cmd);
          savePick(key, val); savePick(key === 'model' ? 'at' : 'effortAt', Date.now());
          for (const x of box.children) x.classList.toggle('on', x === b);
          drawModel(); toast(`Sent ${cmd}`); navigator.vibrate?.(10);
        } catch (e) { toast(`Not sent: ${e.message}`); }
        finally { b.disabled = false; }
      };
      box.appendChild(b);
    };
    for (const [id, label] of MODELS) opt($('.mo-model', d), label, cur && modelName(id) === cur.split(' ')[0] && id !== 'default', `/model ${id}`, 'model', id);
    for (const e of EFFORTS) opt($('.mo-effort', d), e, p.effort === e, `/effort ${e}`, 'effort', e);
    d.addEventListener('click', (e) => { if (e.target === d) d.close(); });
    d.addEventListener('close', () => d.remove());
    $('.cancel', d).onclick = () => d.close();
    document.body.append(d);
    d.showModal();
  });

  // ---------- composer ----------
  // Fit the box to its text. scrollHeight leaves out the border (box-sizing: border-box), so add
  // it back; otherwise the box is 2 px short and Android draws a scrollbar at its edge.
  const grow = () => {
    input.style.height = 'auto';
    const h = input.scrollHeight + (input.offsetHeight - input.clientHeight);
    input.style.height = `${Math.min(h, 160)}px`;
    input.style.overflowY = h > 160 ? 'auto' : 'hidden';
  };
  input.addEventListener('input', () => { grow(); saveDraft(); });

  const draftKey = () => `pc.draft.${address}`;
  function saveDraft() { try { localStorage.setItem(draftKey(), input.value); } catch {} }
  function loadDraft() { try { input.value = localStorage.getItem(draftKey()) || ''; } catch { input.value = ''; } grow(); }

  async function sendText(text, bubble) {
    bubble.classList.remove('failed');
    if (remote) {
      try {
        const r = await remote.type(text);
        if (r?.asMessage && !remote.toldMessage) { remote.toldMessage = true; toast(`Sent as a peerlink message: its terminal on ${remote.label} isn’t one the app can type into`); }
      } catch (e) {
        bubble.classList.add('failed'); play('error');
        const st = e.body?.state;
        toast(e.status === 404 ? `${remote.label}’s peerlink can’t take replies yet (needs its chat update)`
          : e.status === 403 ? `Replying needs the "drive" permission on ${remote.label}: pair again (⋯ in the side panel)`
          : st === 'prompt' ? 'It’s waiting on a prompt: answer that first, then tap the message to send it'
          : st === 'gone' ? 'This session has ended'
          : st === 'no-terminal' ? `It has no terminal on ${remote.label} to type into`
          : `Not sent — tap the message to retry (${e.message})`);
      }
      return;
    }
    try {
      const r = await fetch(`/api/sessions/${address}/send`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text }),
      });
      if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || 'failed');
    } catch (e) {
      bubble.classList.add('failed');
      play('error');
      toast(`Not sent — tap the message to retry (${e.message})`);
    }
  }

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    cancelDictation();
    // Keyboard voice typing (Samsung/Gboard) may still be composing: end it first, so the
    // keyboard commits its text now instead of re-inserting it after we clear the box.
    if (composing) { input.blur(); await new Promise((r) => setTimeout(r, 0)); }
    const typed = input.value.trim();
    if (!typed && !attachments.length) return;
    if (attachments.some((a) => a.state === 'uploading')) {
      toast('Waiting for images to upload…');
      await Promise.all(attachments.map((a) => a.done));
    }
    if (attachments.some((a) => a.state === 'error')) return toast('An image failed — remove it (✕) or try again');
    const text = [typed, ...attachments.map((a) => `[Image: ${a.path}]`)].filter(Boolean).join('\n');
    navigator.vibrate?.(10);
    play('send');
    const el = document.createElement('div');
    el.className = 'msg user pending';
    userContent(el, text);
    el.addEventListener('click', () => { if (el.classList.contains('failed')) sendText(text, el); });
    pending.push({ text, el });
    msgs.appendChild(el);
    toBottom();
    input.value = ''; grow(); saveDraft();
    justSent = { text: typed, until: Date.now() + 1500 };
    clearAttachments();
    sendText(text, el);
  });

  // Track keyboard composition, and catch a late re-insert of what was just sent.
  let composing = false;
  let justSent = null;
  input.addEventListener('compositionstart', () => { composing = true; });
  input.addEventListener('compositionend', () => { composing = false; });
  input.addEventListener('input', () => {
    if (!justSent) return;
    if (Date.now() > justSent.until) { justSent = null; return; }
    if (input.value.trim() === justSent.text) { input.value = ''; grow(); saveDraft(); justSent = null; }
  });

  // ---------- image attachments ----------
  // Picked images are shrunk on the phone (long edge 1600 px), uploaded at once, and put beside
  // the terminal by the server; sending adds an "[Image: <path>]" line per image.
  const tray = $('#attach-tray');
  const picker = $('#attach-input');
  let attachments = [];   // { el, url, state: 'uploading'|'ok'|'error', path, done }
  $('#attach').addEventListener('click', () => picker.click());
  picker.addEventListener('change', () => {
    for (const f of picker.files) if (f.type.startsWith('image/')) addAttachment(f);
    picker.value = '';
  });

  async function shrink(file) {
    if (file.type === 'image/gif') return file;                // keep animation
    try {
      const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
      const scale = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
      if (scale === 1 && file.size < 1.5e6 && /png|jpeg|webp/.test(file.type)) return file;
      const c = document.createElement('canvas');
      c.width = Math.round(bmp.width * scale); c.height = Math.round(bmp.height * scale);
      c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
      // Screenshots stay PNG (crisp text); photos become JPEG.
      const type = file.type === 'image/png' && file.size < 4e6 ? 'image/png' : 'image/jpeg';
      return await new Promise((r) => c.toBlob(r, type, 0.85)) || file;
    } catch { return file; }
  }

  function addAttachment(file) {
    const a = { state: 'uploading', url: URL.createObjectURL(file) };
    a.el = document.createElement('div');
    a.el.className = 'att uploading';
    a.el.innerHTML = '<img alt=""><button type="button" class="x" aria-label="Remove">✕</button>';
    $('img', a.el).src = a.url;
    $('.x', a.el).onclick = () => removeAttachment(a);
    tray.appendChild(a.el); tray.hidden = false;
    attachments.push(a);
    const target = address;
    const via = remote;   // another machine's session: the image is saved there
    a.done = (async () => {
      try {
        const blob = await shrink(file);
        // A network error ("Failed to fetch") on a weak signal gets two more tries.
        let r;
        for (let i = 0; ; i++) {
          try {
            if (via) { r = await via.upload(blob.type ? blob : new Blob([blob], { type: file.type })); break; }
            r = await fetch(`/api/sessions/${target}/upload`, { method: 'POST', headers: { 'Content-Type': blob.type || file.type }, body: blob }); break;
          } catch (e) { if (i >= 2 || (via && e.status !== 502)) throw e; await new Promise((ok) => setTimeout(ok, 1500 * (i + 1))); }
        }
        if (via) { a.path = r.path; remoteImgs.set(r.name, URL.createObjectURL(blob)); }   // a.url goes when the tray clears
        else {
          const b = await r.json().catch(() => ({}));
          if (!r.ok) throw new Error(b.error || `HTTP ${r.status}`);
          a.path = b.path;
        }
        a.state = 'ok';
      } catch (err) {
        a.state = 'error';
        toast(via && err.status === 404 ? `${via.label}’s peerlink can’t take images yet (needs 0.9.150)` : `Image upload failed: ${err.message}`);
      }
      a.el.classList.remove('uploading');
      a.el.classList.toggle('error', a.state === 'error');
    })();
  }

  function removeAttachment(a) {
    attachments = attachments.filter((x) => x !== a);
    a.el.remove(); URL.revokeObjectURL(a.url);
    tray.hidden = !attachments.length;
  }
  function clearAttachments() { [...attachments].forEach(removeAttachment); }
  // Enter sends on a hardware keyboard; on the phone, the send button does.
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && matchMedia('(pointer: fine)').matches) { e.preventDefault(); form.requestSubmit(); }
  });

  // ---------- dictation (Web Speech API) ----------
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  let rec = null;
  if (!SR) micBtn.hidden = true;
  function stopDictation() { rec?.stop(); }
  // On send: cancel outright. stop() still delivers the last result, which used to write the
  // dictated text back into the box after it was cleared.
  function cancelDictation() {
    if (!rec) return;
    rec.onresult = null; rec.onerror = null;
    try { rec.abort(); } catch {}
    rec = null; micBtn.classList.remove('on');
  }
  micBtn.addEventListener('click', () => {
    if (rec) { rec.stop(); return; }
    rec = new SR();
    rec.lang = navigator.language || 'en-US';
    rec.continuous = true;
    rec.interimResults = true;
    const base = input.value ? input.value.replace(/\s*$/, ' ') : '';
    let finalText = '';
    rec.onresult = (ev) => {
      let interim = '';
      for (let i = ev.resultIndex; i < ev.results.length; i++) {
        const r = ev.results[i];
        if (r.isFinal) finalText += r[0].transcript; else interim += r[0].transcript;
      }
      input.value = base + finalText + interim;
      grow(); saveDraft();
    };
    rec.onend = () => { rec = null; micBtn.classList.remove('on'); };
    rec.onerror = (ev) => { if (ev.error !== 'no-speech' && ev.error !== 'aborted') toast(`Mic: ${ev.error}`); };
    navigator.vibrate?.(8);
    micBtn.classList.add('on');
    rec.start();
  });

  // ---------- live transcript stream ----------
  // The server answers in well under a second; anything longer is the phone's connection (e.g. the
  // tailnet waking up). Say so instead of showing an empty chat, and retry on our own.
  const conn = $('#chat-conn');
  let slowTimer = null;
  let gotInit = false;
  function connState(text, retry) {
    conn.hidden = !text;
    $('.txt', conn).textContent = text || '';
    $('button', conn).hidden = !retry;
  }
  function stream() {
    es?.close();
    clearTimeout(slowTimer);
    gotInit = false;
    const hasItems = !!msgs.querySelector('.msg, .tools');
    connState(hasItems ? '' : 'Loading the chat…');
    const mine = es = new EventSource(`/api/sessions/${address}/stream`);
    es.addEventListener('init', (e) => { if (es !== mine) return; gotInit = true; clearTimeout(slowTimer); connState(''); onInit(JSON.parse(e.data)); });
    es.addEventListener('delta', (e) => { if (es === mine) onDelta(JSON.parse(e.data)); });
    es.onerror = () => {
      if (es !== mine) return;
      connState(navigator.onLine === false ? 'Offline. Waiting for the network…' : 'Connection lost. Reconnecting…', true);
      if (mine.readyState === EventSource.CLOSED) slowTimer = setTimeout(stream, 3000);
    };
    // No answer in 6 s: say so; at 15 s start a fresh connection (a stalled one may never error).
    slowTimer = setTimeout(() => {
      if (es !== mine || gotInit) return;
      connState('Still connecting. The phone’s connection to the PC is slow…', true);
      slowTimer = setTimeout(() => { if (es === mine && !gotInit) stream(); }, 9000);
    }, 6000);
  }
  $('button', conn).addEventListener('click', () => { if (remote) remoteLoad(true); else if (address) stream(); });
  window.addEventListener('online', () => { if (es && address && !gotInit) stream(); });

  // ---------- a remote session's transcript ----------
  // Items arrive from a load and from stream events; a tool item seen again carries its result.
  function remoteItems(items, first) {
    const added = [], patched = [];
    for (const it of items || []) {
      if (!it?.id) continue;
      if (seen.has(it.id)) { if (it.kind === 'tool') patched.push(it); continue; }
      seen.add(it.id); added.push(it);
    }
    if (first) onInit({ start: 0, items: added, exact: true }); else if (added.length || patched.length) onDelta({ added, patched });
  }
  // peerlink 0.9.146: { items, cursor, reset?, gap? }. Each load also (re)subscribes this app to the session's
  // `transcript` events for 15 minutes, from the cursor it returned.
  async function remoteLoad(first) {
    const mine = remote;
    if (first) connState('Loading the chat…');
    try {
      const d = await mine.load(first ? null : cursor);
      if (remote !== mine) return;
      // A new session in that terminal (/clear, resume), or more new items than one load holds: start over.
      if (!first && (d.reset || d.gap)) return remoteLoad(true);
      if (first) { seen.clear(); nodes.clear(); }
      if (d.cursor != null) cursor = d.cursor;
      connState('');
      remoteItems(d.items, first);
    } catch (e) {
      if (remote !== mine) return;
      if (e.status === 404 && !e.body?.state) connState(`${mine.label}’s peerlink can’t show this chat yet (it needs the chat update). Replies may still work.`);
      else if (e.status === 409 && e.body?.state === 'gone') connState('This session has ended.');
      else connState(`Couldn’t load the chat: ${e.message}`, true);
    }
  }
  // From the machine's stream: { id, session, sid, items, cursor, reset? }.
  function remoteEvent(d) {
    if (!remote) return;
    if (d.reset) return remoteLoad(true);
    if (d.cursor != null) cursor = d.cursor;
    remoteItems(d.items || (d.item ? [d.item] : []), false);
  }
  // Events stop 15 minutes after the last load: while a chat is open, load again (from the cursor) every 10.
  setInterval(() => { if (remote && !view.hidden && document.visibilityState === 'visible') remoteLoad(false); }, 10 * 60_000);
  document.addEventListener('visibilitychange', () => {
    // The stream may have dropped while the phone slept: catch up from the cursor.
    if (remote && document.visibilityState === 'visible' && !view.hidden) remoteLoad(false);
  });

  // Header buttons that only work on this PC (Changes, terminal, herdr menu, attachments).
  const localOnly = [];
  const showLocal = (on) => { for (const sel of localOnly) { const b = $(sel); if (b) b.hidden = !on; } };

  // ---------- open / close ----------
  return {
    open(addr, session) {
      if (remote) { remote = null; address = null; showLocal(true); }
      if (address !== addr) {
        liveModel = null; liveEffort = null;
        es?.close();
        pending.forEach((p) => p.el.remove()); pending = [];
        if (addr !== address) clearAttachments();
        address = addr;
        msgs.querySelectorAll('.msg, .tools').forEach((n) => n.remove());
        loadDraft();
      }
      update(session);
      if (!es || es.readyState === EventSource.CLOSED) stream();
    },
    // be: { key, label, load, type, keys, prompt }; row: its peerlink session row; state: the card state.
    openRemote(be, row, state) {
      if (remote?.key !== be.key) {
        es?.close(); es = null;
        pending.forEach((p) => p.el.remove()); pending = [];
        clearAttachments();
        remote = be; address = `r:${be.key}`; liveModel = null; liveEffort = null;
        cursor = null; seen.clear(); nodes.clear();
        msgs.querySelectorAll('.msg, .tools').forEach((n) => n.remove());
        earlier.hidden = true; $('#chat-exact').hidden = true;
        loadDraft();
        showLocal(false);
        remoteLoad(true);
      } else remote = be;
      updateRemote(row, state);
    },
    updateRemote,
    remoteEvent,
    get remoteKey() { return remote?.key || null; },
    close() { es?.close(); es = null; clearTimeout(slowTimer); stopDictation(); },
    update,
    get address() { return remote ? null : address; },
  };
}
