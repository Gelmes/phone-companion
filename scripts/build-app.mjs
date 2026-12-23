// Writes the app as plain files, ready for any static server (a Crewbell hub serves it: Devices, option A of
// PHONE-DIRECT). Same bytes the server would send: public/, the vendor modules from node_modules, and the build
// stamp in index.html and sw.js (so a new build refreshes phones' caches).
//
//   node scripts/build-app.mjs [outDir]      default: dist/app
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.resolve(process.argv[2] || path.join(ROOT, 'dist', 'app'));
const PUBLIC = path.join(ROOT, 'public');

// Keep in step with VENDOR and HLJS_LANGS in server/index.js.
const VENDOR = {
  'vendor/xterm.mjs': 'node_modules/@xterm/xterm/lib/xterm.mjs',
  'vendor/xterm.css': 'node_modules/@xterm/xterm/css/xterm.css',
  'vendor/addon-fit.mjs': 'node_modules/@xterm/addon-fit/lib/addon-fit.mjs',
  'vendor/hljs/core.mjs': 'node_modules/@highlightjs/cdn-assets/es/core.min.js',
  'vendor/hljs/github-dark.css': 'node_modules/@highlightjs/cdn-assets/styles/github-dark.min.css',
  'vendor/jsqr.js': 'node_modules/jsqr/dist/jsQR.js',
};
const index = fs.readFileSync(path.join(ROOT, 'server', 'index.js'), 'utf8');
const langs = (/HLJS_LANGS = new Set\(\[([^\]]+)\]/.exec(index)?.[1] || '').match(/'([\w-]+)'/g)?.map((s) => s.slice(1, -1)) || [];
for (const l of langs) VENDOR[`vendor/hljs/lang/${l}.mjs`] = `node_modules/@highlightjs/cdn-assets/es/languages/${l}.min.js`;

const version = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;
let commit = '';
try { commit = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: ROOT }).toString().trim(); } catch {}
let dirty = false;
try { dirty = execFileSync('git', ['status', '--porcelain'], { cwd: ROOT }).toString().trim() !== ''; } catch {}
const build = `${version} ${commit}${dirty ? '+' : ''}`.trim();

fs.rmSync(OUT, { recursive: true, force: true });
fs.cpSync(PUBLIC, OUT, { recursive: true });
for (const [to, from] of Object.entries(VENDOR)) {
  fs.mkdirSync(path.dirname(path.join(OUT, to)), { recursive: true });
  fs.copyFileSync(path.join(ROOT, from), path.join(OUT, to));
}
const stamp = (rel, fn) => { const p = path.join(OUT, rel); fs.writeFileSync(p, fn(fs.readFileSync(p, 'utf8'))); };
stamp('index.html', (s) => s.replace('%%PC_BUILD%%', build));
stamp('sw.js', (s) => s.replace(/const SHELL = '[^']*';/, `const SHELL = 'pc-shell-${build.replace(/[^\w.+-]/g, '_')}';`));
console.log(`app ${build} -> ${OUT} (${Object.keys(VENDOR).length} vendor files)`);
