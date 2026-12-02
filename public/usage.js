// Usage sheet (drawer › Usage): Claude Code tokens from this machine's transcripts.
// Tiles for the last ~5 h, today and 7 days; a 7-day bar chart (one series, tap a bar for its
// numbers); by model and by project as ranked lists. A banner when peerlink is holding agents
// on the usage limit.
const $ = (sel, root = document) => root.querySelector(sel);
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };

const fmt = (n) => (n >= 1e9 ? `${(n / 1e9).toFixed(1)}B` : n >= 1e6 ? `${(n / 1e6).toFixed(n >= 1e7 ? 0 : 1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : String(n));
const DAY = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

// machines(): other connected machines [{ link, label }]; fetch(link): that machine's usage through its peerlink.
export function createUsage({ toast, machines = () => [], fetch: fetchRemote = null }) {
  const sheet = $('#usage-sheet');
  const body = $('#usage-body');
  $('.done', sheet).onclick = () => sheet.close();
  let range = 'today';
  let which = null;   // null: This PC; else a machine's link
  let label = 'this PC';

  // This PC, then each connected machine: whose usage the sheet shows.
  function picker() {
    const ms = fetchRemote ? machines() : [];
    if (!ms.length) return null;
    const seg = el('div', 'seg u-machines');
    for (const [id, name] of [[null, 'This PC'], ...ms.map((m) => [m.link, m.label || m.link])]) {
      const b = el('button', '', name); b.type = 'button'; b.classList.toggle('on', which === id);
      b.onclick = () => { if (which === id) return; which = id; label = id ? name : 'this PC'; load(); };
      seg.append(b);
    }
    return seg;
  }

  async function load() {
    const pick = picker();
    body.replaceChildren(...[pick, el('p', 'diff-msg', 'Reading transcripts…')].filter(Boolean));
    let d;
    const asked = which;
    try {
      if (which) {
        try { d = await fetchRemote(which); }
        catch (e) { throw new Error(e.status === 404 ? `${label}’s peerlink can’t report usage yet (needs 0.9.153)` : e.message); }
      } else {
        const r = await fetch('/api/usage');
        d = await r.json();
        if (!r.ok) throw new Error(d.error || `HTTP ${r.status}`);
      }
    } catch (e) {
      if (asked !== which) return;
      body.replaceChildren(...[picker(), el('p', 'diff-msg', `Could not load usage: ${e.message}`)].filter(Boolean)); return;
    }
    if (asked !== which) return;   // picked another machine meanwhile
    render(d);
  }

  function tile(label, s, note) {
    const t = el('div', 'u-tile');
    t.append(el('div', 'u-label', label), el('div', 'u-num', fmt(s.total)), el('div', 'u-sub', note || `${fmt(s.out)} out · ${fmt(s.cr)} cache reads`));
    return t;
  }

  function chart(days) {
    const wrap = el('div', 'u-chart');
    const max = Math.max(1, ...days.map((d) => d.total));
    const tip = el('div', 'u-tip'); tip.hidden = true;
    const bars = el('div', 'u-bars');
    days.forEach((d, i) => {
      const col = el('button', 'u-col'); col.type = 'button';
      const h = d.total ? Math.max(3, Math.round((d.total / max) * 100)) : 0;
      const bar = el('span', 'u-bar'); bar.style.height = `${h}%`;
      if (i === days.length - 1) bar.classList.add('today');
      const day = new Date(d.start);
      col.append(bar);
      col.setAttribute('aria-label', `${day.toDateString()}: ${fmt(d.total)} tokens`);
      const show = () => {
        bars.querySelectorAll('.u-col').forEach((c) => c.classList.toggle('on', c === col));
        tip.hidden = false;
        tip.textContent = `${DAY[day.getDay()]} ${day.getMonth() + 1}/${day.getDate()} · ${fmt(d.total)} tokens · ${fmt(d.out)} out`;
      };
      col.addEventListener('click', show);
      col.addEventListener('pointerenter', (e) => { if (e.pointerType === 'mouse') show(); });
      bars.append(col);
    });
    const axis = el('div', 'u-axis');
    for (const d of days) { const day = new Date(d.start); axis.append(el('span', '', DAY[day.getDay()].slice(0, 2))); }
    wrap.append(el('div', 'u-ctitle', `Tokens per day · peak ${fmt(max)}`), bars, axis, tip);
    return wrap;
  }

  function ranked(title, rows) {
    const box = el('div', 'u-rank');
    box.append(el('div', 'ws-name', title));
    if (!rows.length) { box.append(el('p', 'pl-path', 'Nothing yet.')); return box; }
    const top = rows[0].total || 1;
    for (const r of rows.slice(0, 10)) {
      const row = el('div', 'u-row');
      const name = el('span', 'u-name', r.name);
      const meter = el('span', 'u-meter'); const fill = el('span', 'u-fill'); fill.style.width = `${Math.max(2, (r.total / top) * 100)}%`; meter.append(fill);
      row.append(name, meter, el('span', 'u-val', fmt(r.total)));
      box.append(row);
    }
    return box;
  }

  function render(d) {
    body.replaceChildren();
    const pick = picker();
    if (pick) body.append(pick);
    if (d.limit) {
      const until = d.limit.until || d.limit.reset || d.limit.resets_at;
      const when = until ? new Date((until > 1e12 ? until : until * 1000)).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : null;
      body.append(el('div', 'u-banner', `Usage limit reached — peerlink is holding agents${when ? ` until about ${when}` : ''}.`));
    }
    const tiles = el('div', 'u-tiles');
    tiles.append(tile('Last ~5 h', d.last5h), tile('Today', d.today), tile('7 days', d.week));
    body.append(tiles, chart(d.days));
    const seg = el('div', 'seg');
    for (const [id, label] of [['last5h', 'Last 5 h'], ['today', 'Today'], ['week', '7 days']]) {
      const b = el('button', '', label); b.type = 'button'; b.classList.toggle('on', range === id);
      b.onclick = () => { range = id; render(d); };
      seg.append(b);
    }
    body.append(seg, ranked('By model', d[range].models), ranked('By project', d[range].projects));
    body.append(el('p', 'u-foot', `Tokens = input + output + cache writes, from Claude Code transcripts on ${label}. Cache reads are counted apart. Plan limit percentages aren\'t shown: Claude Code doesn’t report them here.`));
  }

  return { open() { if (!sheet.open) sheet.showModal(); load(); } };
}
