// Fills an approval box (inbox card or chat approval bar): tool, short summary, and the full
// details behind a tap. Plans get no Allow/Deny ("Allow" would press 1 and pick the first
// option); they offer the terminal instead. Questions (AskUserQuestion) get a form: options to
// pick, a free answer, Send; the server drives the dialog's keys.
const drafts = new Map();   // approval id -> [{ pick: Set<number>, text }]
const sent = new Set();     // approval ids answered from this phone

export function fillApproval(box, a, { openTerminal, toast, submit } = {}) {
  const ask = box.querySelector('.ask');
  const kind = a.kind || 'permission';
  const form = kind === 'question' && a.questions?.length;
  box.dataset.kind = kind;
  box.classList.toggle('has-form', !!form);
  box.querySelector('.tool').textContent = kind === 'question' ? 'Question' : kind === 'plan' ? 'Plan' : (a.tool || 'Permission');
  // desk: peerlink's own question (a rule change to confirm), answered only on that machine's screen.
  box.querySelector('.summary').textContent = a.summary || '';

  let pre = ask.querySelector('.ap-detail');
  if (!pre) { pre = document.createElement('pre'); pre.className = 'ap-detail'; ask.appendChild(pre); }
  const detail = (a.detail || '').trim();
  const more = !form && !!detail && detail !== (a.summary || '').trim();
  pre.textContent = more ? detail : '';
  ask.classList.toggle('has-detail', more);
  // Plans and unreadable questions: always show everything.
  ask.classList.toggle('expanded', more && kind !== 'permission' ? true : ask.dataset.for === a.id && ask.classList.contains('expanded'));
  ask.dataset.for = a.id;
  ask.onclick = (e) => { e.stopPropagation(); if (more) ask.classList.toggle('expanded'); };

  let qs = box.querySelector('.ap-qs');
  if (form) {
    // Built once per question, so picks and a half-typed answer survive re-renders.
    if (!qs || qs.dataset.for !== a.id) {
      qs?.remove();
      qs = questionForm(a, toast, submit);
      box.querySelector('.buttons').after(qs);
    }
  } else qs?.remove();

  let term = box.querySelector('.ap-term');
  if (kind !== 'permission') {
    if (!term) {
      term = document.createElement('button');
      term.type = 'button'; term.className = 'ap-term';
      (box.querySelector('.ap-qs') || box.querySelector('.buttons')).after(term);
    }
    term.classList.toggle('quiet', !!form);
    term.textContent = kind === 'plan' ? 'Open the terminal to approve the plan' : kind === 'desk' ? 'Answer it on that computer\'s screen' : form ? 'Answer in the terminal instead' : 'Open the terminal to answer';
    term.onclick = (e) => { e.stopPropagation(); openTerminal?.(a.terminal); };
  } else term?.remove();
}

// submit(answers) -> fetch Response; by default this PC's /api/answer.
const answerHere = (a, answers) => fetch('/api/answer', {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ id: a.id, answers }),
});
function questionForm(a, toast, submit = (answers) => answerHere(a, answers)) {
  const el = document.createElement('div');
  el.className = 'ap-qs';
  el.dataset.for = a.id;
  el.addEventListener('click', (e) => e.stopPropagation());
  const state = drafts.get(a.id) || a.questions.map(() => ({ pick: new Set(), text: '' }));
  drafts.set(a.id, state);

  const send = document.createElement('button');
  send.type = 'button'; send.className = 'ap-send';
  const ready = () => a.questions.every((q, i) => state[i].pick.size || (!q.multiSelect && state[i].text.trim()));
  const sync = () => {
    send.disabled = sent.has(a.id) || !ready();
    send.textContent = sent.has(a.id) ? 'Sent' : a.questions.length > 1 ? 'Send answers' : 'Send answer';
  };

  a.questions.forEach((q, i) => {
    const s = state[i];
    const sec = document.createElement('section');
    sec.className = 'ap-q';
    const h = document.createElement('div'); h.className = 'ap-qh';
    if (q.header) { const t = document.createElement('span'); t.className = 'ap-qtag'; t.textContent = q.header; h.appendChild(t); }
    const qt = document.createElement('span'); qt.textContent = q.question; h.appendChild(qt);
    if (q.multiSelect) { const m = document.createElement('span'); m.className = 'ap-qmulti'; m.textContent = 'pick any'; h.appendChild(m); }
    sec.appendChild(h);

    const opts = document.createElement('div'); opts.className = 'ap-opts';
    const input = document.createElement('input');
    const paint = () => opts.querySelectorAll('.ap-opt').forEach((b, j) => b.classList.toggle('on', s.pick.has(j)));
    q.options.forEach((o, j) => {
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'ap-opt';
      b.setAttribute('role', q.multiSelect ? 'checkbox' : 'radio');
      const l = document.createElement('span'); l.className = 'l'; l.textContent = o.label; b.appendChild(l);
      if (o.description && o.description !== o.label) { const d = document.createElement('span'); d.className = 'd'; d.textContent = o.description; b.appendChild(d); }
      b.onclick = () => {
        navigator.vibrate?.(6);
        if (q.multiSelect) { if (s.pick.has(j)) s.pick.delete(j); else s.pick.add(j); }
        else { s.pick = new Set(s.pick.has(j) ? [] : [j]); s.text = ''; input.value = ''; }
        paint(); sync();
      };
      opts.appendChild(b);
    });
    sec.appendChild(opts);
    // A free answer ("Type something" in the terminal); the dialog offers it for single choice.
    if (!q.multiSelect) {
      input.type = 'text'; input.className = 'ap-other'; input.placeholder = 'Or type an answer…';
      input.enterKeyHint = 'done';
      input.value = s.text;
      input.oninput = () => { s.text = input.value; if (s.text.trim() && s.pick.size) { s.pick.clear(); paint(); } sync(); };
      sec.appendChild(input);
    }
    paint();
    el.appendChild(sec);
  });

  send.onclick = async () => {
    if (!ready() || sent.has(a.id)) return;
    sent.add(a.id); sync();
    navigator.vibrate?.(18);
    document.activeElement?.blur?.();
    const answers = a.questions.map((q, i) => (state[i].pick.size ? { pick: [...state[i].pick].sort((x, y) => x - y) } : { text: state[i].text.trim() }));
    try {
      const r = await submit(answers);
      const body = await r.json().catch(() => ({}));
      if (r.ok) { drafts.delete(a.id); toast?.('Answered'); }
      else if (r.status === 409) toast?.('Already answered at the desk');
      else { sent.delete(a.id); sync(); toast?.(body.error || 'Failed'); }
    } catch {
      sent.delete(a.id); sync(); toast?.('Offline — not sent');
    }
  };
  sync();
  el.appendChild(send);
  return el;
}
