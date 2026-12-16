// Casual 2-minute playtest via the accessibility mirror. node tests/playtest/casual.mjs [--shots DIR]
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { existsSync, readFileSync, readdirSync, statSync, mkdirSync } from 'node:fs';
import { extname, join, normalize, resolve } from 'node:path';
const dir = resolve('.');
const args = process.argv.slice(2);
const shots = args.includes('--shots') ? args[args.indexOf('--shots') + 1] : 'out/playtest/casual';
mkdirSync(shots, { recursive: true });
function findPlaywright() {
  const roots = [dir, resolve(dir, '..'), ...readdirSync(resolve(dir, '..')).map((d) => resolve(dir, '..', d))];
  for (const r of roots) { const p = join(r, 'node_modules', 'playwright-core'); if (existsSync(p)) return createRequire(join(r, 'package.json'))('playwright-core'); }
  throw new Error('playwright-core not found');
}
const { chromium } = findPlaywright();
const types = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.ts': 'text/plain', '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.ogg': 'audio/ogg', '.opus': 'audio/ogg', '.wav': 'audio/wav', '.mp3': 'audio/mpeg' };
const server = createServer((req, res) => {
  const path = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname)).replace(/^\/+/, '') || 'index.html';
  if (path === 'api/v1/time') { res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ serverTime: Date.now(), serverTimeIso: new Date().toISOString() })); return; }
  const parts = path.split('/');
  if (parts.some((p) => p.startsWith('.') || p === '..') || ['tests', 'tools', 'node_modules'].includes(parts[0])) { res.writeHead(404).end(); return; }
  const file = join(dir, path);
  if (!existsSync(file) || !statSync(file).isFile()) { res.writeHead(404).end(); return; }
  res.writeHead(200, { 'content-type': types[extname(file)] ?? 'application/octet-stream' }).end(readFileSync(file));
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const url = `http://127.0.0.1:${server.address().port}/`;
const { launchChrome } = await import('/home/albert/games/tools/gpu-chrome.mjs');
const { browser, close } = await launchChrome(chromium);
const ctx = await browser.newContext({ viewport: { width: 390, height: 780 }, deviceScaleFactor: 1, hasTouch: true, isMobile: true });
const page = await ctx.newPage();
page.on('console', (m) => { if (['error', 'warning'].includes(m.type())) console.log('console', m.type(), m.text().slice(0, 150)); });
page.on('pageerror', (e) => console.log('pageerror', e.message));
await page.goto(url, { waitUntil: 'load', timeout: 120000 });
await page.waitForFunction(() => ['running', 'error'].includes(document.documentElement.dataset.starhermit), null, { timeout: 90000 }).catch(() => {});
await page.waitForTimeout(5000);
let n = 0;
const shot = async (tag = '') => { n++; await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))).catch(() => {}); await page.screenshot({ path: join(shots, `${String(n).padStart(2, '0')}.png`), timeout: 60000 }).catch((e) => console.log('shot fail', e.message.split('\n')[0])); };
const ui = () => page.locator('button,[role=button],[role=checkbox]').evaluateAll((a) => a.map((x) => x.getAttribute('aria-label') || x.textContent).filter(Boolean));
const text = () => page.evaluate(() => document.body.innerText.replace(/\s+/g, ' ').slice(0, 700));
const log = async (w) => console.log(`[${n}] ${w}\n  buttons: ${(await ui().catch(() => [])).join(' | ')}\n  text: ${await text().catch(() => '')}`);
const press = async (name) => {
  const el = page.getByRole('button', { name }).first();
  await el.waitFor({ timeout: 15000 });
  const b = await el.boundingBox();
  await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2);
  await page.waitForTimeout(1800);
};
const has = (name) => page.getByRole('button', { name }).first().isVisible().catch(() => false);
try {
  await shot(); await log('title');
  const pressRetry = async (name, gone) => {
    for (let k = 0; k < 4; k++) { if (k && !(await has(gone))) return; await press(name); if (!(await has(gone))) return; await page.waitForTimeout(3000); }
  };
  await pressRetry(/^Daily Challenge/, /^Daily Challenge/); await shot(); await log('daily');
  for (let k = 0; k < 3 && !(await has(/Row 1, column 1/)); k++) {
    if (!(await has(/^Start$/))) break;
    const b = (await ui()).find((x) => /^Start$/.test(x));
    if (!b) break;
    await pressRetry(/^Start$/, /^Nothing$/); await shot(); await log('start ' + b);
  }
  for (let g = 0; g < 2; g++) {
  if (g) { if (!(await has(/Play again/))) break; await press(/Play again/); }
  for (let i = 0; i < 40; i++) {
    await page.waitForFunction(() => /Your move/.test(document.body.innerText) || /win|lose|draw|over|defeat|victory/i.test(document.body.innerText), null, { timeout: 120000 }).catch(() => {});
    const cells = page.getByRole('button', { name: /: empty/ });
    if (!(await cells.first().waitFor({ timeout: i ? 8000 : 40000 }).then(() => true, () => false))) break;
    const bb = await cells.nth(i % 2 ? 0 : Math.min(4, (await cells.count()) - 1)).boundingBox();
    if (bb) await page.mouse.click(bb.x + bb.width / 2, bb.y + bb.height / 2);
    await page.waitForTimeout(2500);
    await shot(); if (i % 3 == 0) await log('move ' + i);
  }
  }
  await page.waitForTimeout(3000); await shot(); await log('end');
  for (const nm of [/next|continue|again|rematch|ok/i, /menu|back|home|leave/i]) if (await has(nm)) { await press(nm); await shot(); await log('post ' + nm); }
} catch (e) { console.log('ERR', e.message.split('\n')[0]); await shot(); await log('fail'); }
await close(); server.close();
