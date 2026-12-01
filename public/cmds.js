// Commands in agents' messages, easy to use: every code block gets Copy, and in a chat a one-line
// shell command also gets Run (in that agent's own session, as a "!" command: the output goes
// into its conversation). Inline code that isn't a file path copies on tap; a `! command` inline
// offers Run too.
const SHELL = new Set(['', 'sh', 'bash', 'shell', 'console', 'zsh', 'ps', 'ps1', 'powershell', 'pwsh', 'cmd', 'bat']);

export async function copyText(text, toast) {
  try { await navigator.clipboard.writeText(text); }
  catch {
    // Older browsers, or no clipboard permission: a hidden textarea and the old command.
    const ta = document.createElement('textarea');
    ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
    document.body.append(ta); ta.select();
    try { document.execCommand('copy'); } catch {}
    ta.remove();
  }
  navigator.vibrate?.(8);
  toast?.('Copied');
}

// The command a block holds: one line, without a "$ " or "> " prompt in front.
function oneLine(text) {
  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
  if (lines.length !== 1) return null;
  return lines[0].replace(/^(?:\$|>|PS [^>]*>)\s+/, '');
}

const btn = (label, cls, fn) => {
  const b = document.createElement('button');
  b.type = 'button'; b.className = `chip code-btn ${cls}`; b.textContent = label;
  b.addEventListener('click', (e) => { e.stopPropagation(); fn(); });
  return b;
};

// run(command) is given only where running makes sense (a chat with a live session).
export function addCodeTools(root, { toast, run } = {}) {
  for (const pre of root.querySelectorAll('pre')) {
    if (pre.parentElement?.classList.contains('code-wrap')) continue;
    const code = pre.querySelector('code') || pre;
    const text = code.textContent.replace(/\n$/, '');
    const wrap = document.createElement('div');
    wrap.className = 'code-wrap';
    pre.replaceWith(wrap);
    const bar = document.createElement('div');
    bar.className = 'code-bar';
    const cmd = run && SHELL.has((pre.dataset.lang || '').toLowerCase()) ? oneLine(text) : null;
    if (cmd) bar.append(btn('▶ Run', 'run', () => run(cmd)));
    bar.append(btn('Copy', 'copy', () => copyText(text, toast)));
    wrap.append(bar, pre);
  }
  for (const code of root.querySelectorAll('code')) {
    if (code.closest('pre') || code.classList.contains('pathlink') || code.dataset.copy) continue;
    const text = code.textContent.trim();
    if (text.length < 3) continue;
    code.dataset.copy = '1';
    code.classList.add('copyable');
    code.title = 'Tap to copy';
    if (run && /^!\s*\S/.test(text)) {
      code.classList.add('runnable');
      code.addEventListener('click', (e) => { e.stopPropagation(); run(text.replace(/^!\s*/, '')); });
    } else code.addEventListener('click', (e) => { e.stopPropagation(); copyText(text, toast); });
  }
}

// Asks first: shows the command (editable), then runs it in the session.
export function confirmRun(command, { name, toast, send }) {
  const d = document.createElement('dialog');
  d.className = 'sheet ag-sheet run-sheet';
  d.innerHTML = '<h2>Run this command?</h2><p class="hint-l"></p><textarea class="ag-task run-cmd" rows="3" spellcheck="false" autocapitalize="off" autocomplete="off"></textarea><div class="sheet-actions"><button type="button" class="chip cancel">Cancel</button><button type="button" class="chip copy">Copy</button><button type="button" class="chip go">▶ Run</button></div>';
  d.querySelector('.hint-l').textContent = `It runs in ${name || 'this agent'}’s session on the PC, as a ! command (Claude Code’s shell mode). The output goes into its conversation, and the agent sees it.`;
  const ta = d.querySelector('textarea');
  ta.value = command;
  d.addEventListener('click', (e) => { if (e.target === d) d.close(); });
  d.addEventListener('close', () => d.remove());
  d.querySelector('.cancel').onclick = () => d.close();
  d.querySelector('.copy').onclick = () => copyText(ta.value.trim(), toast);
  const go = d.querySelector('.go');
  go.onclick = async () => {
    const cmd = ta.value.trim();
    if (!cmd) return;
    go.disabled = true; go.textContent = 'Running…';
    try { await send(cmd); toast?.('Sent to its shell'); d.close(); }
    catch (e) { toast?.(e.message); go.disabled = false; go.textContent = '▶ Run'; }
  };
  document.body.append(d);
  d.showModal();
}
