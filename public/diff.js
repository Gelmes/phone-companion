// Changes view (#/g/<terminal>): what a session changed in its repo. Uncommitted changes
// (staged, unstaged, new files) or recent commits, one collapsible card per file, coloured with
// highlight.js (loaded on demand from /vendor/hljs).
const $ = (sel, root = document) => root.querySelector(sel);
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };

// File extension -> highlight.js grammar (served locally; see HLJS_LANGS in server/index.js).
const LANG = {
  c: 'c', h: 'c', cpp: 'cpp', cc: 'cpp', cxx: 'cpp', hpp: 'cpp', hh: 'cpp', ino: 'cpp',
  js: 'javascript', mjs: 'javascript', cjs: 'javascript', jsx: 'javascript', ts: 'typescript', tsx: 'typescript',
  py: 'python', json: 'json', css: 'css', scss: 'scss', html: 'xml', xml: 'xml', svg: 'xml', md: 'markdown',
  sh: 'bash', bash: 'bash', ps1: 'powershell', psm1: 'powershell', bat: 'dos', cmd: 'dos', yml: 'yaml', yaml: 'yaml',
  ini: 'ini', cfg: 'ini', toml: 'ini', mk: 'makefile', cmake: 'cmake', rs: 'rust', go: 'go', java: 'java', cs: 'csharp',
  sql: 'sql', s: 'armasm', asm: 'x86asm', rb: 'ruby', php: 'php', kt: 'kotlin', swift: 'swift', lua: 'lua', pl: 'perl',
};
const NAME_LANG = { makefile: 'makefile', dockerfile: 'dockerfile', 'cmakelists.txt': 'cmake' };
export const langFor = (p) => {
  const base = p.split('/').pop().toLowerCase();
  return NAME_LANG[base] || LANG[base.includes('.') ? base.split('.').pop() : ''] || null;
};

let hljsP = null;
const grammars = new Map();
export async function highlighter(lang) {
  if (!lang) return null;
  hljsP ||= import('/vendor/hljs/core.mjs').then((m) => m.default);
  const hljs = await hljsP;
  if (!grammars.has(lang)) {
    grammars.set(lang, import(`/vendor/hljs/lang/${lang}.mjs`).then((m) => { hljs.registerLanguage(lang, m.default); return true; }).catch(() => false));
  }
  return (await grammars.get(lang)) ? hljs : null;
}

const STATUS = { M: 'modified', A: 'added', D: 'deleted', R: 'renamed' };
const SOURCE = { staged: 'staged', unstaged: '', new: 'new file', commit: '' };
const AUTO_OPEN_LINES = 400;   // bigger files start collapsed

function since(sec) {
  const s = Math.max(0, Date.now() / 1000 - sec);
  if (s < 3600) return `${Math.max(1, Math.floor(s / 60))}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}

export function createDiff({ toast, openFile }) {
  const view = $('#diff');
  const body = $('#diff-body');
  let address = null;
  let mode = 'tree';            // 'tree' | 'commits' | 'commit'
  let sha = null;
  let wrap = (() => { try { return localStorage.getItem('pc.diff.wrap') === '1'; } catch { return false; } })();
  let seq = 0;
  let root = null;          // repo root of the last load, for "Open" and the Files tab
  let src = null;           // another machine's session: { get(q), label, openFile(path) }

  $('#diff-wrap').addEventListener('click', () => {
    wrap = !wrap;
    try { localStorage.setItem('pc.diff.wrap', wrap ? '1' : '0'); } catch {}
    view.classList.toggle('wrap', wrap);
  });
  view.classList.toggle('wrap', wrap);
  $('#diff-refresh').addEventListener('click', () => { navigator.vibrate?.(8); load(); });

  async function get(q) {
    if (src) {
      try { return await src.get(q); } catch (e) {
        throw new Error(e.status === 404 ? `${src.label}’s peerlink can’t show changes yet (needs 0.9.151)`
          : e.body?.state === 'no-repo' ? 'its folder isn’t in a git repository'
          : e.body?.state === 'gone' ? 'this session has ended' : e.message);
      }
    }
    const r = await fetch(`/api/sessions/${address}/diff${q}`);
    const b = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(b.detail || b.error || `HTTP ${r.status}`);
    return b;
  }

  async function load() {
    const my = ++seq;
    body.replaceChildren(el('p', 'diff-msg', 'Loading…'));
    let d;
    try {
      d = await get(mode === 'commits' ? '?view=commits' : mode === 'commit' ? `?commit=${sha}` : '');
    } catch (e) {
      if (my === seq) body.replaceChildren(el('p', 'diff-msg', `Could not read the repo: ${e.message}`));
      return;
    }
    if (my !== seq) return;
    if (d.notRepo) { body.replaceChildren(el('p', 'diff-msg', `Not a git repository: ${d.cwd}`)); return; }
    root = d.root || root;
    $('#diff-sub').textContent = [d.root?.split(/[\\/]/).pop(), d.branch].filter(Boolean).join(' · ');
    body.replaceChildren(tabs());
    if (mode === 'commits') return renderCommits(d);
    if (mode === 'commit') body.append(commitHead(d.commit));
    renderFiles(d.files, d);
  }

  function tabs() {
    const seg = el('div', 'seg diff-seg');
    for (const [id, label] of [['tree', 'Uncommitted'], ['commits', 'Commits'], ['files', 'Files']]) {
      const b = el('button', '', label); b.type = 'button';
      b.classList.toggle('on', mode === id || (id === 'commits' && mode === 'commit'));
      // Files: browse the repo in the file viewer.
      b.onclick = () => { if (id === 'files') return src ? src.openFile(root || '.') : openFile?.(root || '.', address); mode = id; sha = null; load(); };
      seg.append(b);
    }
    return seg;
  }

  function commitHead(c) {
    const box = el('div', 'diff-commit');
    const back = el('button', 'chip', '‹ Commits'); back.type = 'button';
    back.onclick = () => { mode = 'commits'; sha = null; load(); };
    box.append(back, el('div', 'diff-csub', c.subject), el('div', 'diff-cmeta', `${c.sha} · ${c.author} · ${since(c.ts)}`));
    if (c.body) box.append(el('pre', 'diff-cbody', c.body));
    return box;
  }

  function renderCommits(d) {
    if (!d.commits.length) { body.append(el('p', 'diff-msg', 'No commits yet.')); return; }
    for (const c of d.commits) {
      const row = el('button', 'diff-crow'); row.type = 'button';
      const top = el('div', 'row');
      top.append(el('code', 'sha', c.sha), el('span', 'diff-ctitle', c.subject));
      const meta = el('div', 'diff-cmeta');
      meta.append(`${since(c.ts)} · ${c.files} file${c.files === 1 ? '' : 's'} `, el('span', 'plus', `+${c.add}`), ' ', el('span', 'minus', `−${c.del}`));
      row.append(top, meta);
      row.onclick = () => { mode = 'commit'; sha = c.sha; load(); };
      body.append(row);
    }
  }

  function renderFiles(files, d) {
    if (!files.length) { body.append(el('p', 'diff-msg', mode === 'tree' ? 'No uncommitted changes.' : 'No file changes.')); return; }
    const add = files.reduce((n, f) => n + f.add, 0), del = files.reduce((n, f) => n + f.del, 0);
    const sum = el('div', 'diff-total');
    sum.append(`${files.length} file${files.length === 1 ? '' : 's'} · `, el('span', 'plus', `+${add}`), ' ', el('span', 'minus', `−${del}`));
    body.append(sum);
    for (const f of files) body.append(fileCard(f));
    if (d.moreUntracked) body.append(el('p', 'diff-msg', `…and ${d.moreUntracked} more new files not shown.`));
  }

  function fileCard(f) {
    const card = el('details', 'diff-file');
    const sm = el('summary');
    const name = f.path.split('/');
    const label = el('span', 'diff-path');
    label.append(el('span', 'dir', name.length > 1 ? `${name.slice(0, -1).join('/')}/` : ''), el('b', '', name.at(-1)));
    sm.append(el('span', `diff-st st-${f.status}`, f.status), label);
    const tag = SOURCE[f.source];
    if (tag) sm.append(el('span', 'diff-tag', tag));
    const n = el('span', 'diff-n');
    n.append(el('span', 'plus', `+${f.add}`), ' ', el('span', 'minus', `−${f.del}`));
    sm.append(n);
    if (f.status !== 'D' && root) {
      const open = el('button', 'diff-open', 'Open'); open.type = 'button';
      open.onclick = (e) => { e.preventDefault(); e.stopPropagation(); src ? src.openFile(`${root}/${f.path}`) : openFile?.(`${root}/${f.path}`); };
      sm.append(open);
    }
    card.append(sm);
    card.title = f.from ? `${STATUS[f.status]} from ${f.from}` : STATUS[f.status] || '';
    let built = false;
    const build = () => {
      if (built) return; built = true;
      if (f.from) card.append(el('div', 'diff-note', `renamed from ${f.from}`));
      if (f.binary) return card.append(el('div', 'diff-note', 'Binary file'));
      if (f.tooBig) return card.append(el('div', 'diff-note', `New file, ${Math.round(f.tooBig / 1024)} KB: too big to show`));
      if (!f.lines.length) return card.append(el('div', 'diff-note', 'No content changes'));
      const pre = el('div', 'diff-code');
      renderLines(pre, f);
      card.append(pre);
      if (f.truncated) card.append(el('div', 'diff-note', `Showing the first ${f.lines.length} of ${f.truncated} lines`));
    };
    card.addEventListener('toggle', () => { if (card.open) build(); });
    if (f.lines.length && f.lines.length <= AUTO_OPEN_LINES && mode !== 'commits') { card.open = true; build(); }
    return card;
  }

  // One row per line: old and new line numbers, then the code. Colour comes later, async.
  function renderLines(pre, f) {
    let oldN = 0, newN = 0;
    const rows = [];
    for (const line of f.lines) {
      const row = el('div', 'dl');
      if (line.startsWith('@@')) {
        const m = /^@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(line);
        if (m) { oldN = +m[1]; newN = +m[2]; }
        row.className = 'dl hunk';
        row.append(el('span', 'ln'), el('span', 'ln'), el('span', 'tx', line));
        pre.append(row);
        continue;
      }
      const k = line[0];
      const text = line.slice(1);
      if (k === '\\') { row.className = 'dl meta'; row.append(el('span', 'ln'), el('span', 'ln'), el('span', 'tx', line)); pre.append(row); continue; }
      row.className = `dl ${k === '+' ? 'add' : k === '-' ? 'del' : 'ctx'}`;
      row.append(el('span', 'ln', k === '+' ? '' : String(oldN)), el('span', 'ln', k === '-' ? '' : String(newN)));
      const tx = el('span', 'tx', text || ' ');
      row.append(tx);
      rows.push([tx, text]);
      if (k !== '+') oldN++;
      if (k !== '-') newN++;
      pre.append(row);
    }
    highlighter(langFor(f.path)).then((hljs) => {
      if (!hljs) return;
      const lang = langFor(f.path);
      // Line by line keeps the row layout; multi-line constructs may colour imperfectly.
      for (const [tx, text] of rows) {
        if (!text) continue;
        try { tx.innerHTML = hljs.highlight(text, { language: lang, ignoreIllegals: true }).value; } catch {}
      }
    }).catch(() => {});
  }

  return {
    open(addr, { label, commit, source = null } = {}) {
      if (addr !== address) { mode = 'tree'; sha = null; }
      src = source;
      if (commit) { mode = 'commit'; sha = commit; }
      address = addr;
      $('#diff-title').textContent = label ? `Changes · ${label}` : 'Changes';
      $('#diff-sub').textContent = '';
      load();
    },
    close() { seq++; },
  };
}
