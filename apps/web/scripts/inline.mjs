// Turns the Angular build into ONE self-contained index.html: every script
// and stylesheet is inlined and the separate files are removed. Fails if
// any other JS file would still be requested at runtime.
import { readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = fileURLToPath(new URL('../dist/browser', import.meta.url));
const indexPath = join(dir, 'index.html');
let html = readFileSync(indexPath, 'utf8');
const inlined = new Set();

const safeScript = (code) => code.replace(/<\/script/gi, '<\\/script').replace(/<!--/g, '<\\!--');
const safeStyle = (css) => css.replace(/<\/style/gi, '<\\/style');

html = html.replace(/<link\b[^>]*rel="stylesheet"[^>]*href="([^"]+\.css)"[^>]*>/g, (_, href) => {
  inlined.add(href);
  return `<style>${safeStyle(readFileSync(join(dir, href), 'utf8'))}</style>`;
});
html = html.replace(/<script\b([^>]*)src="([^"]+\.js)"([^>]*)><\/script>/g, (_, pre, src, post) => {
  inlined.add(src);
  const type = /type="module"/.test(pre + post) ? ' type="module"' : '';
  return `<script${type}>${safeScript(readFileSync(join(dir, src), 'utf8'))}</script>`;
});
html = html.replace(/<link\b[^>]*rel="modulepreload"[^>]*>/g, () => {
  throw new Error('lazy chunks found: the app must not code-split');
});

for (const f of inlined) rmSync(join(dir, f));
const leftovers = readdirSync(dir).filter((f) => /\.(m?js|css)$/.test(f));
if (leftovers.length) throw new Error(`files still referenced separately: ${leftovers.join(', ')}`);
writeFileSync(indexPath, html);
console.log(`inline: ${[...inlined].join(', ')} -> index.html (${(html.length / 1024).toFixed(1)} KB)`);
