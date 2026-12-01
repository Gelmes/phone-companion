// Links PR/issue numbers and Jira keys in rendered text:
//   "api PR #79", "web #101", "owner/repo#12"  -> that repo's PR on GitHub
//   "#76-#78", "merge #101"   -> the repo named last in the same text, else the writer's repo
//   "ABC-445"                 -> the Jira ticket
// The repo names come from /api/repos (the Projects folders' git remotes, plus short names).
let map = null;
let loading = null;
function load() {
  loading ||= fetch('/api/repos').then((r) => r.json()).then((m) => { map = m; }).catch(() => { loading = null; });
  return loading;
}

const SKIP = new Set(['A', 'CODE', 'PRE', 'BUTTON', 'TEXTAREA', 'INPUT']);
// [repo name] [PR|pull request|issue] #N  |  owner/repo#N  |  KEY-123
const RE = /(?:\b([\w.-]+\/[\w.-]+)#(\d{1,6})\b)|(?:(?:\b([A-Za-z][\w.-]*)(?:'s)?\s+)?(?:(?:PRs?|pull requests?|issues?)\s+)?#(\d{1,6})\b)|(?:\b([A-Z][A-Z0-9]{1,9})-(\d{1,6})\b)/g;

// fromFolder: the writer's folder (path or name), used for a bare "#N" with no repo named before it.
export function linkRefs(root, fromFolder) {
  if (!root) return;
  if (!map) { load().then(() => map && linkRefs(root, fromFolder)); return; }
  const aliases = map.aliases || {};
  const folderName = String(fromFolder || '').split(/[\\/]/).filter(Boolean).pop()?.toLowerCase();
  let last = (folderName && (map.folders?.[folderName] || aliases[folderName])) || null;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode: (n) => {
      for (let p = n.parentElement; p && p !== root; p = p.parentElement) if (SKIP.has(p.tagName) || p.classList.contains('ref')) return NodeFilter.FILTER_REJECT;
      return /#\d|[A-Z]-\d/.test(n.nodeValue) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP;
    },
  });
  const nodes = [];
  while (walker.nextNode()) nodes.push(walker.currentNode);
  const state = { last };
  for (const node of nodes) {
    const parts = refsIn(node.nodeValue, map, state);
    if (parts.length === 1 && typeof parts[0] === 'string') continue;
    const frag = document.createDocumentFragment();
    for (const p of parts) {
      if (typeof p === 'string') { frag.append(p); continue; }
      const a = document.createElement('a');
      a.className = 'ref'; a.href = p.href; a.target = '_blank'; a.rel = 'noopener'; a.textContent = p.label;
      a.addEventListener('click', (e) => e.stopPropagation());
      frag.append(a);
    }
    node.replaceWith(frag);
  }
}

// Splits text into strings and { label, href } links. state.last carries the repo named last.
export function refsIn(text, map, state = {}) {
  const aliases = map.aliases || {};
  const jiraKeys = new Set(map.jiraKeys || []);
  const out = [];
  let at = 0;
  for (const m of text.matchAll(RE)) {
    let href = null, start = m.index, label = m[0];
    if (m[1]) {
      const slug = aliases[m[1].toLowerCase()] || (/^[\w.-]+\/[\w.-]+$/.test(m[1]) ? m[1] : null);
      if (slug) { state.last = slug; href = `https://github.com/${slug}/issues/${m[2]}`; }
    } else if (m[4]) {
      const named = m[3] && aliases[m[3].toLowerCase()];
      if (named) state.last = named;
      if (state.last) {
        href = `https://github.com/${state.last}/issues/${m[4]}`;
        // With no repo named ("merge #101"), link "#101" alone and leave the word before it plain.
        if (!named) { start = m.index + m[0].lastIndexOf('#'); label = `#${m[4]}`; }
      }
    } else if (m[5] && jiraKeys.has(m[5]) && map.jira) {
      href = `${map.jira}/browse/${m[5]}-${m[6]}`;
    }
    if (!href) continue;
    if (start > at) out.push(text.slice(at, start));
    out.push({ label, href });
    at = start + label.length;
  }
  if (at < text.length || !out.length) out.push(text.slice(at));
  return out;
}

if (typeof document !== 'undefined') load();
