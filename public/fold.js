// Foldable section headers (a machine, a space): tap the name to fold or unfold. The open/closed
// state is kept per key on this phone. Shared by the Sessions tab and the Peerlink Agents view.
export const CHEV = '<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="M4 6l4 4 4-4" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';

export function foldStore(storageKey) {
  const read = () => { try { return new Set(JSON.parse(localStorage.getItem(storageKey) || '[]')); } catch { return new Set(); } };
  return {
    has: (k) => read().has(k),
    toggle(k) {
      const f = read();
      if (f.has(k)) f.delete(k); else f.add(k);
      try { localStorage.setItem(storageKey, JSON.stringify([...f])); } catch {}
    },
  };
}

// Folding slides: what's under a header grows down into place when it opens, and shrinks up before it closes.
// The lists are rebuilt on every toggle, so an opening header is found again after the redraw by its key.
const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const EASE = 'cubic-bezier(.2,.8,.2,1)';
// Everything under a header, up to the next header of its level or higher (a machine holds its spaces).
function bodyOf(head) {
  const rank = (h) => (h.classList.contains('machine') ? 2 : 1);
  const out = [];
  for (let n = head.nextElementSibling; n; n = n.nextElementSibling) {
    if (n.classList.contains('pl-space-head') && rank(n) >= rank(head)) break;
    out.push(n);
  }
  return out;
}
function slide(els, open) {
  const anims = [];
  els.forEach((el, i) => {
    const h = el.offsetHeight;
    const cs = getComputedStyle(el);
    const full = { height: `${h}px`, opacity: 1, marginTop: cs.marginTop, marginBottom: cs.marginBottom, transform: 'translateY(0)' };
    const none = { height: '0px', opacity: 0, marginTop: '0px', marginBottom: '0px', transform: 'translateY(-6px)' };
    el.style.overflow = 'hidden';
    const a = el.animate(open ? [none, full] : [full, none], { duration: open ? 220 : 160, delay: open ? Math.min(i, 8) * 18 : 0, easing: EASE, fill: 'backwards' });
    a.finished.finally(() => { el.style.overflow = ''; });
    anims.push(a.finished);
  });
  return Promise.allSettled(anims);
}
// One block (an agent card's details): grow it in, or shrink it out; resolves when done (at once with reduced motion).
export function slideBlock(el, open) {
  if (!el || reduced()) return Promise.resolve();
  return slide([el], open);
}
let opening = null;
// After a redraw: slide in what the header just opened shows.
export function afterFold(root = document) {
  if (!opening) return;
  const key = opening; opening = null;
  const head = [...root.querySelectorAll('.pl-space-head[data-fold]')].find((h) => h.dataset.fold === key);
  if (!head) return;
  head.querySelector('.chev')?.animate([{ transform: 'rotate(-90deg)' }, { transform: 'rotate(0deg)' }], { duration: 180, easing: EASE });
  slide(bodyOf(head), true);
}
// A header's toggle: close = shrink first, then redraw; open = redraw, then grow.
function runToggle(head, folded, onToggle) {
  if (reduced() || !head.dataset.fold) return onToggle();
  if (folded) {
    opening = head.dataset.fold;
    onToggle();
    requestAnimationFrame(() => afterFold());
    return;
  }
  const body = bodyOf(head);
  if (!body.length) return onToggle();
  head.querySelector('.chev')?.animate([{ transform: 'rotate(0deg)' }, { transform: 'rotate(-90deg)' }], { duration: 160, easing: EASE, fill: 'forwards' });
  slide(body, false).then(() => onToggle());
}

// <div class="pl-space-head [level]"><button class="ws-name pl-space">chevron, name, count</button>[extra]</div>
export function foldHead({ label, folded, onToggle, total, working = 0, needs = 0, level = '', extra = null, key = '' }) {
  const h = document.createElement('div');
  h.className = `pl-space-head${level ? ` ${level}` : ''}`;
  if (key) h.dataset.fold = key;
  const b = document.createElement('button');
  b.type = 'button';
  b.className = `ws-name pl-space${folded ? ' folded' : ''}`;
  b.setAttribute('aria-expanded', String(!folded));
  const chev = document.createElement('span'); chev.className = 'chev'; chev.innerHTML = CHEV;
  const nm = document.createElement('span'); nm.className = 'nm'; nm.textContent = label;
  const cnt = document.createElement('span'); cnt.className = `cnt${working ? ' busy' : ''}`;
  if (working) cnt.innerHTML = '<span class="bars"><i></i><i></i><i></i></span>';
  cnt.append(working ? `${working} of ${total} working` : `${total} idle`);
  // A machine: a computer icon before its name, so it reads apart from its spaces at a glance.
  if (level === 'machine') {
    const ic = document.createElement('span'); ic.className = 'mach-ic';
    ic.innerHTML = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4"/></svg>';
    b.append(chev, ic, nm);
  } else b.append(chev, nm);
  if (needs) { const n = document.createElement('span'); n.className = 'fold-needs'; n.textContent = `${needs} needs you`; b.append(n); }
  b.append(cnt);
  b.onclick = () => runToggle(h, folded, onToggle);
  h.append(b);
  if (extra) h.append(extra);
  return h;
}

// For headers built elsewhere (the Agents view): the same slide on their toggle.
export function foldToggle(head, folded, onToggle) { runToggle(head, folded, onToggle); }
