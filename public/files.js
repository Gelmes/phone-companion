// File viewer (#/f/<ref>): code with line numbers and colouring, Markdown rendered, images,
// folders to browse; anything else as a download. <ref> is base64url JSON {p, b, l}:
// path, base terminal (relative paths resolve against its folder), line to jump to.
import { md } from './md.js';
import { highlighter, langFor } from './diff.js';

const $ = (sel, root = document) => root.querySelector(sel);
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const MAX_LINES = 6000;

export const fileRef = (p, b, l) => {
  const json = JSON.stringify({ p, ...(b ? { b } : {}), ...(l ? { l } : {}) });
  return btoa(String.fromCharCode(...new TextEncoder().encode(json))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};
export const parseRef = (ref) => {
  try {
    const bin = atob(ref.replace(/-/g, '+').replace(/_/g, '/'));
    return JSON.parse(new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0))));
  } catch { return null; }
};

// "src/a.c:120" / "src/a.c:120-130" / "C:\x\y.md" -> { path, line }
export function splitLine(s) {
  const m = /^(.*?)(?::(\d+)(?:[-:]\d+)?)?$/.exec(s.trim());
  return { path: m[1], line: m[2] ? Number(m[2]) : null };
}

const size = (n) => (n == null ? '' : n < 1024 ? `${n} B` : n < 1 << 20 ? `${(n / 1024).toFixed(0)} KB` : `${(n / (1 << 20)).toFixed(1)} MB`);
function ago(ms) {
  if (!ms) return '';
  const s = (Date.now() - ms) / 1000;
  if (s < 3600) return `${Math.max(1, Math.floor(s / 60))}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  return `${Math.floor(s / 86400)}d`;
}

export function createFiles({ toast, go }) {
  const view = $('#file');
  const body = $('#file-body');
  let cur = null;          // { p, b, l }
  let data = null;
  let rawMd = false;
  let seq = 0;

  const q = (p, b) => `path=${encodeURIComponent(p)}${b ? `&base=${encodeURIComponent(b)}` : ''}`;
  const openPath = (p, b, l) => go(`#/f/${fileRef(p, b, l)}`);

  $('#file-up').addEventListener('click', () => { if (data?.up) openPath(data.up); });
  $('#file-raw').addEventListener('click', () => { if (data && data.kind !== 'dir') window.open(`/api/files/raw?${q(data.path)}`, '_blank'); });

  async function load() {
    const my = ++seq;
    body.replaceChildren(el('p', 'diff-msg', 'Opening…'));
    let r, d;
    try { r = await fetch(`/api/files/view?${q(cur.p, cur.b)}`); d = await r.json(); }
    catch { if (my === seq) body.replaceChildren(el('p', 'diff-msg', 'Offline')); return; }
    if (my !== seq) return;
    if (!r.ok) { body.replaceChildren(el('p', 'diff-msg', `${cur.p}: ${d.error || r.status}`)); data = null; return; }
    data = d;
    const parts = d.path.split(/[\\/]/);
    $('#file-title').textContent = parts.at(-1) || d.path;
    $('#file-sub').textContent = parts.slice(0, -1).join('\\');
    $('#file-up').hidden = !d.up;
    $('#file-raw').hidden = d.kind === 'dir';
    body.replaceChildren();
    if (d.kind === 'dir') return renderDir(d);
    if (d.kind === 'image') return body.append(Object.assign(el('img', 'file-img'), { src: `/api/files/raw?${q(d.path)}`, alt: parts.at(-1) }));
    if (d.kind === 'pdf' || d.kind === 'binary') {
      const box = el('div', 'diff-msg');
      box.append(`${d.kind === 'pdf' ? 'PDF' : 'Binary file'} · ${size(d.size)} `);
      const a = el('button', 'chip', d.kind === 'pdf' ? 'Open' : 'Download'); a.type = 'button';
      a.onclick = () => window.open(`/api/files/raw?${q(d.path)}`, '_blank');
      box.append(a); return body.append(box);
    }
    if (d.kind === 'markdown') {
      const seg = el('div', 'seg');
      for (const [id, label] of [[false, 'Rendered'], [true, 'Raw']]) {
        const b = el('button', '', label); b.type = 'button'; b.classList.toggle('on', rawMd === id);
        b.onclick = () => { rawMd = id; load(); };
        seg.append(b);
      }
      body.append(seg);
      if (!rawMd && !cur.l) { const m = el('div', 'file-md msg assistant'); m.innerHTML = md(d.text); body.append(m); return note(d); }
    }
    renderCode(d);
    note(d);
  }

  function note(d) { if (d.truncated) body.append(el('p', 'diff-msg', `Showing the first 1 MB of ${size(d.size)}.`)); }

  function renderDir(d) {
    if (d.up) {
      const up = el('button', 'file-row'); up.type = 'button';
      up.append(el('span', 'fi', '↰'), el('span', 'fn', '..'));
      up.onclick = () => openPath(d.up);
      body.append(up);
    }
    if (!d.entries.length) body.append(el('p', 'diff-msg', 'Empty folder.'));
    for (const e of d.entries) {
      const row = el('button', 'file-row'); row.type = 'button';
      row.append(el('span', 'fi', e.dir ? '📁' : '📄'), el('span', 'fn', e.name), el('span', 'fm', e.dir ? ago(e.mtime) : `${size(e.size)} · ${ago(e.mtime)}`));
      row.onclick = () => openPath(`${d.path}\\${e.name}`);
      body.append(row);
    }
    if (d.more) body.append(el('p', 'diff-msg', `…and ${d.more} more`));
  }

  function renderCode(d) {
    const lines = d.text.replace(/\n$/, '').split('\n');
    const pre = el('div', 'diff-code file-code');
    const rows = [];
    const shown = Math.min(lines.length, Math.max(MAX_LINES, (cur.l || 0) + 200));
    for (let i = 0; i < shown; i++) {
      const row = el('div', 'dl ctx');
      row.id = `L${i + 1}`;
      const tx = el('span', 'tx', lines[i] || ' ');
      row.append(el('span', 'ln', String(i + 1)), tx);
      if (cur.l && i + 1 === cur.l) row.classList.add('hit');
      rows.push([tx, lines[i]]);
      pre.append(row);
    }
    body.append(pre);
    if (lines.length > shown) body.append(el('p', 'diff-msg', `Showing ${shown} of ${lines.length} lines.`));
    if (cur.l) requestAnimationFrame(() => pre.querySelector(`#L${cur.l}`)?.scrollIntoView({ block: 'center' }));
    const lang = d.kind === 'markdown' ? 'markdown' : langFor(d.path.replace(/\\/g, '/'));
    highlighter(lang).then((hljs) => {
      if (!hljs) return;
      for (const [tx, text] of rows) { if (text) try { tx.innerHTML = hljs.highlight(text, { language: lang, ignoreIllegals: true }).value; } catch {} }
    }).catch(() => {});
  }

  return {
    open(ref) {
      const r = parseRef(ref);
      if (!r?.p) { body.replaceChildren(el('p', 'diff-msg', 'Bad file link')); return; }
      cur = r; rawMd = false;
      view.classList.add('wrap');
      load();
    },
    close() { seq++; },
    openPath,
  };
}
