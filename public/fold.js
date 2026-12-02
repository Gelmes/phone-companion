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

// <div class="pl-space-head [level]"><button class="ws-name pl-space">chevron, name, count</button>[extra]</div>
export function foldHead({ label, folded, onToggle, total, working = 0, needs = 0, level = '', extra = null }) {
  const h = document.createElement('div');
  h.className = `pl-space-head${level ? ` ${level}` : ''}`;
  const b = document.createElement('button');
  b.type = 'button';
  b.className = `ws-name pl-space${folded ? ' folded' : ''}`;
  b.setAttribute('aria-expanded', String(!folded));
  const chev = document.createElement('span'); chev.className = 'chev'; chev.innerHTML = CHEV;
  const nm = document.createElement('span'); nm.className = 'nm'; nm.textContent = label;
  const cnt = document.createElement('span'); cnt.className = `cnt${working ? ' busy' : ''}`;
  if (working) cnt.innerHTML = '<span class="bars"><i></i><i></i><i></i></span>';
  cnt.append(working ? `${working} of ${total} working` : `${total} idle`);
  b.append(chev, nm);
  if (needs) { const n = document.createElement('span'); n.className = 'fold-needs'; n.textContent = `${needs} needs you`; b.append(n); }
  b.append(cnt);
  b.onclick = onToggle;
  h.append(b);
  if (extra) h.append(extra);
  return h;
}
