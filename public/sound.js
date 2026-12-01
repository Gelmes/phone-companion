// Small sound effects, made with Web Audio (no files to download or cache). Off with one setting,
// shared by the phone app, the desk and its panes (same localStorage).
const KEY = 'pc.sound';
let ctx = null;

export function soundOn() { try { return localStorage.getItem(KEY) !== 'off'; } catch { return true; } }
export function setSound(on) {
  try { localStorage.setItem(KEY, on ? 'on' : 'off'); } catch {}
  if (on) play('on');
}

// Browsers only allow audio after a tap or key press: make the context on the first one.
function unlock() {
  if (!ctx) { try { ctx = new (window.AudioContext || window.webkitAudioContext)(); } catch { return; } }
  if (ctx.state === 'suspended') ctx.resume().catch(() => {});
}
for (const ev of ['pointerdown', 'keydown']) window.addEventListener(ev, unlock, { capture: true, passive: true });

// One soft note: a sine (plus a quieter octave for some body) with a quick attack and a decay.
function note(freq, at, dur = 0.14, vol = 0.12, type = 'sine') {
  const t = ctx.currentTime + at;
  const g = ctx.createGain();
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(vol, t + 0.008);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  g.connect(ctx.destination);
  for (const [f, v, ty] of [[freq, 1, type], [freq * 2, 0.25, 'sine']]) {
    const o = ctx.createOscillator();
    const og = ctx.createGain();
    o.type = ty; o.frequency.setValueAtTime(f, t); og.gain.value = v;
    o.connect(og).connect(g);
    o.start(t); o.stop(t + dur + 0.02);
  }
}

// [frequency Hz, start s, duration s, volume]
const SOUNDS = {
  attention: [[880, 0, 0.16, 0.13], [1175, 0.11, 0.22, 0.13]],      // an approval or question is waiting
  done: [[784, 0, 0.12, 0.09], [1047, 0.08, 0.26, 0.09]],           // the open chat's agent finished its turn
  message: [[659, 0, 0.1, 0.1], [988, 0.07, 0.18, 0.1]],            // a peerlink message wants an answer
  send: [[1319, 0, 0.07, 0.06]],                                    // you sent a message
  allow: [[740, 0, 0.08, 0.08], [988, 0.06, 0.14, 0.08]],
  deny: [[494, 0, 0.09, 0.08], [370, 0.07, 0.16, 0.08]],
  error: [[311, 0, 0.12, 0.08], [277, 0.1, 0.2, 0.08]],
  on: [[1047, 0, 0.1, 0.08]],
};

let last = {};
export function play(name) {
  if (!soundOn() || !SOUNDS[name]) return;
  // A tap anywhere on the desk also counts for its panes (same-origin frames share activation).
  if ((!ctx || ctx.state !== 'running') && navigator.userActivation?.hasBeenActive) unlock();
  if (!ctx || ctx.state === 'closed') return;
  // Never stack the same sound (several updates can land at once).
  const now = performance.now();
  if (now - (last[name] || 0) < 400) return;
  last[name] = now;
  const go = () => { try { for (const [f, at, d, v] of SOUNDS[name]) note(f, at, d, v); } catch {} };
  if (ctx.state === 'running') go();
  else ctx.resume().then(() => { if (ctx.state === 'running') go(); }).catch(() => {});
}
