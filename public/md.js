// Tiny Markdown renderer for assistant messages. Escapes first, so output is safe.
export const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function inline(s) {
  return s
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^*])\*([^*\s][^*]*)\*/g, '$1<em>$2</em>')
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>')
    // Bare URLs: a short label (host + start of the path), so a long link doesn't fill the screen.
    .replace(/(^|[\s(])(https?:\/\/[^\s<)]+)/g, (_, pre, url) => `${pre}<a href="${url}" target="_blank" rel="noopener" title="${url}">${shortUrl(url)}</a>`);
}

function shortUrl(u) {
  const m = u.match(/^https?:\/\/(?:www\.)?([^/?#]+)([^?#]*)/);
  if (!m) return u;
  const p = m[2].replace(/\/$/, '');
  return m[1] + (p.length > 24 ? `${p.slice(0, 22)}…` : p);
}

export function md(src) {
  const out = [];
  const lines = esc(src).split('\n');
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const fence = line.match(/^\s*```(\S*)/);
    if (fence) {
      const body = [];
      i++;
      while (i < lines.length && !/^\s*```/.test(lines[i])) body.push(lines[i++]);
      i++;
      out.push(`<pre data-lang="${fence[1].replace(/[^\w+-]/g, '')}"><code>${body.join('\n')}</code></pre>`);
      continue;
    }
    if (/^\s*\|.*\|\s*$/.test(line)) {
      const rows = [];
      while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i])) {
        if (!/^\s*\|[\s:|-]+\|\s*$/.test(lines[i])) rows.push(lines[i].trim().slice(1, -1).split('|').map((c) => inline(c.trim())));
        i++;
      }
      // A cell short enough to read on one line (a PR number, a ticket, a date) never wraps.
      const cell = (c, tag) => `<${tag}${c.replace(/<[^>]*>/g, '').length <= 18 ? ' class="nw"' : ''}>${c}</${tag}>`;
      out.push(`<div class="tbl"><table>${rows.map((r, n) => `<tr>${r.map((c) => cell(c, n ? 'td' : 'th')).join('')}</tr>`).join('')}</table></div>`);
      continue;
    }
    const h = line.match(/^(#{1,6})\s+(.*)/);
    if (h) { out.push(`<p class="h">${inline(h[2])}</p>`); i++; continue; }
    if (/^\s*([-*]|\d+\.)\s+/.test(line)) {
      const ordered = /^\s*\d+\./.test(line);
      const items = [];
      while (i < lines.length && /^\s*([-*]|\d+\.)\s+/.test(lines[i])) {
        const indent = lines[i].match(/^\s*/)[0].length;
        items.push(`<li${indent >= 2 ? ' class="sub"' : ''}>${inline(lines[i].replace(/^\s*([-*]|\d+\.)\s+/, ''))}</li>`);
        i++;
      }
      out.push(ordered ? `<ol>${items.join('')}</ol>` : `<ul>${items.join('')}</ul>`);
      continue;
    }
    if (!line.trim()) { i++; continue; }
    const para = [];
    while (i < lines.length && lines[i].trim() && !/^\s*(```|#{1,6}\s|([-*]|\d+\.)\s|\|)/.test(lines[i])) para.push(inline(lines[i++]));
    out.push(`<p>${para.join('<br>')}</p>`);
  }
  return out.join('');
}

// Inline code that looks like a file path ("server/a.js:12", "C:\x\notes.md", "~/.claude/x.json")
// becomes tappable: open(path, line). Bare names need a known extension, so `v0.5.0` stays text.
const EXT = /\.(c|h|cc|cpp|hpp|ino|js|mjs|cjs|ts|tsx|jsx|json|jsonl|md|txt|log|py|ps1|psm1|sh|bat|cmd|yml|yaml|toml|ini|cfg|conf|css|html|xml|svg|csv|tsv|png|jpe?g|gif|webp|pdf|ld|s|asm|mk|cmake|rs|go|java|cs|sql|lua|hex|map)$/i;
// Absolute paths may contain spaces ("C:\...\Github Reviews\x.md"); relative ones may not, and
// need a known extension or a slash, so commands like `node scripts/x.mjs` stay plain text.
const ABS = /^(?:[A-Za-z]:[\\/]|~[\\/]|\/[a-z]\/)[^<>:"|?*\n]*$/;
const REL = /^(?:\.{1,2}[\\/])?[\w@.+()-]+(?:[\\/][\w@.+()-]+)*[\\/]?$/;
// A relative path with spaces ("Daily\2026-11-25 Daily Summary.md"): spaces only after the first
// slash, plus a known extension, so `node scripts/x.mjs` (a space before the slash) stays a command.
const REL_SP = /^[\w@.+()-]+(?:[\\/][\w@.+() ,'&-]+)+$/;
export function isPathLike(t) {
  const bare = t.replace(/:\d+(?:[-:]\d+)?$/, '');
  if (t.length > 260) return null;
  if (ABS.test(bare)) return bare;
  if (REL.test(bare) && (EXT.test(bare) || /[\\/]/.test(bare))) return bare;
  if (REL_SP.test(bare) && EXT.test(bare)) return bare;
  return null;
}
export function linkPaths(root, open) {
  for (const code of root.querySelectorAll('code')) {
    if (code.closest('pre')) continue;
    const t = code.textContent.trim();
    const bare = isPathLike(t);
    if (!bare) continue;
    const m = /:(\d+)(?:[-:]\d+)?$/.exec(t);
    code.classList.add('pathlink');
    code.addEventListener('click', (e) => { e.stopPropagation(); open(bare, m ? Number(m[1]) : null); });
  }
}
