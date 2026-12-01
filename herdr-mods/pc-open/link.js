// pc-open: Ctrl+click on a file path in a terminal opens it the way the phone app does: vault
// notes in Obsidian, other files in VS Code at the clicked line. A path Herdr couldn't resolve
// (a vault-relative note, another repo's file) is looked up with phone-companion's rules
// (scripts/resolve-ref.mjs: the terminal's folder, then the vault, Projects and Notes).
// URLs pass through to Herdr's own opener. Tickets and PR numbers: select them, right-click,
// "Open …" (pc-menu).
import { exec, notify } from "herdr";

const RESOLVE = "C:/path/to/phone-companion/scripts/resolve-ref.mjs";   // your checkout
const NODE = "C:/Program Files/nodejs/node.exe";

async function node(args) {
  const r = await exec(NODE, [RESOLVE, ...args], { timeout: 10000 });
  try { return JSON.parse(r.stdout); } catch { return { error: r.stderr || "no answer" }; }
}

export async function handleLink(click) {
  const { link, source } = click;
  if (link.kind !== "file" || source.machine) return "pass";   // another machine's files: Herdr's way
  let item = link.path ? { kind: "file", path: link.path, line: link.line } : null;
  if (!item) {
    const found = await node(["find", link.raw, source.cwd || ""]);
    item = (found.items || []).find((i) => i.kind === "file") || null;
    if (!item) return "pass";
  }
  const r = await node(["open", JSON.stringify(item)]);
  if (r.error) { notify({ title: "Couldn't open it", body: String(r.error).slice(0, 200), level: "error" }); return "pass"; }
  return "handled";
}
