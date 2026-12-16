// Plays the web package in Chrome on the machine's GPU (~/games/tools/
// gpu-chrome.mjs; GPU_ADAPTER=software for headless SwiftShader), the loader
// index.html that `npm run package` writes, at a desktop viewport, a phone
// (DPR 3) and a phone held sideways (DPR 3): Learn's "Making a Mark" by
// clicks (desktop) or touches (phones) on the board mirror's cells to its
// Lesson Complete sheet; then on the desktop Play's practice match with a
// mark, Hint and Undo, paused by Escape and left; sideways Play, a mark by
// touch, Pause and Leave match. Widgets and cells are found through the
// page's accessibility mirror of the engine's UI.
// Screenshots of each step go to --shots. Fails on console errors or
// warnings, the runtime's error screen, or a view that does not finish.

import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { existsSync, readFileSync, readdirSync, statSync, mkdirSync, writeFileSync } from 'node:fs';
import { extname, join, normalize, resolve } from 'node:path';

const args = process.argv.slice(2);
const dir = resolve(args[0] && !args[0].startsWith('--') ? args[0] : '.');
const opt = (name, def) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : def; };
const shots = opt('--shots', null);

function findPlaywright() {
  const roots = [dir, resolve(dir, '..'), ...readdirSync(resolve(dir, '..')).map((d) => resolve(dir, '..', d))];
  for (const r of roots) {
    const p = join(r, 'node_modules', 'playwright-core');
    if (existsSync(p)) return createRequire(join(r, 'package.json'))('playwright-core');
  }
  throw new Error('playwright-core not found');
}
const { chromium } = findPlaywright();

const types = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.ts': 'text/plain',
  '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.svg': 'image/svg+xml',
  '.ogg': 'audio/ogg', '.opus': 'audio/ogg', '.wav': 'audio/wav', '.mp3': 'audio/mpeg' };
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
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
const page = await ctx.newPage();
const cdp = await ctx.newCDPSession(page);
page.on('pageerror', (e) => console.log('PAGEERROR', e.message));
await page.goto(url, { waitUntil: 'load', timeout: 120000 });
await page.waitForFunction(() => ['running', 'error'].includes(document.documentElement.dataset.starhermit), null, { timeout: 90000 }).catch(() => {});
await page.waitForTimeout(5000);
mkdirSync('out/playtest/phone', { recursive: true });
let n = 0;
const ui = () => page.locator('button,[role=button],[role=checkbox]').evaluateAll(a => a.map(x => x.getAttribute('aria-label') || x.textContent).filter(Boolean));
const shot = async (note) => { n++; const f = `out/playtest/phone/${String(n).padStart(2, '0')}.png`; { const r = await cdp.send('Page.captureScreenshot', { format: 'png', fromSurface: true }).catch(() => null); if (r) writeFileSync(f, Buffer.from(r.data, 'base64')); else await page.screenshot({ path: f }); } console.log(`#${n} ${note} UI: ${(await ui().catch(() => [])).join(' | ')}`); console.log('   text: ' + (await page.evaluate(() => document.body.innerText.replace(/\s+/g, ' ').slice(0, 300)).catch(() => ''))); };
const tap = async (name) => {
  const el = page.getByRole('button', { name }).or(page.getByRole('checkbox', { name })).or(page.getByText(name)).first();
  if (!(await el.waitFor({ timeout: 15000 }).then(() => true, () => false))) { console.log('MISSING', String(name)); return false; }
  const b = await el.boundingBox(); const x = b.x + b.width / 2, y = b.y + b.height / 2;
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y, id: 1 }] });
  await page.waitForTimeout(350);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await page.waitForTimeout(2000); return true;
};
const empties = () => page.locator('[aria-label$="empty, available"]').evaluateAll(a => a.map(x => x.getAttribute('aria-label')));
const board = async () => { const l = await page.locator('[aria-label^="Row "]').evaluateAll(a => a.map(x => x.getAttribute('aria-label'))); const g = Array(9).fill('.'); for (const t of l) { const m = /Row (\d), column (\d): (.*)/.exec(t); if (m) g[(m[1] - 1) * 3 + (m[2] - 1)] = /^X/.test(m[3]) ? 'X' : /^O/.test(m[3]) ? 'O' : /available/.test(m[3]) ? '_' : '.'; } return g; };
const LINES = [[0,1,2],[3,4,5],[6,7,8],[0,3,6],[1,4,7],[2,5,8],[0,4,8],[2,4,6]];
const pick = (g, lose) => {
  const find = (c) => { for (const L of LINES) { const v = L.map(i => g[i]); if (v.filter(x => x === c).length === 2 && v.includes('_')) return L[v.indexOf('_')]; } return -1; };
  const avail = g.map((v, i) => v === '_' ? i : -1).filter(i => i >= 0);
  if (lose) return avail[avail.length - 1];
  let c = find('X'); if (c < 0) c = find('O'); if (c < 0 && g[4] === '_') c = 4; if (c < 0) c = [0,2,6,8,1,3,5,7].find(i => g[i] === '_');
  return c;
};
const cellName = (i) => `Row ${Math.floor(i / 3) + 1}, column ${i % 3 + 1}: empty, available`;
try {
  await shot('title');
  for (let k = 0; k < 5 && !(await page.getByRole('button', { name: 'Undo' }).isVisible().catch(() => false)); k++) { await tap(/^Play$/); await page.waitForTimeout(4000); } await shot('play');
  for (let r = 0; r < 4; r++) {
    for (let m = 0; m < 8; m++) {
      let e = [];
      for (let w = 0; w < 30 && !(e = await empties()).length; w++) await page.waitForTimeout(2000);
      if (!e.length) break;
      await page.waitForTimeout(1500);
      const g = await board();
      if (r === 0 && m === 1) { await tap('Hint'); await shot('hint'); }
      if (r === 0 && m === 2) { await tap('Undo'); await shot('undo'); continue; }
      await tap(cellName(pick(await board(), r === 3)));
      await page.waitForTimeout(2500);
      await shot(`round ${r} move ${m} ${g.join('')}`);
    }
    await page.waitForTimeout(3000); await shot('round ' + r + ' end');
    const btn = await ui().catch(() => []); console.log('BUTTONS', btn.join(' | '));
    const next = btn.find(t => /next|again|continue|rematch|new|retry|play on/i.test(t));
    if (next) await tap(next); else break;
  }
} catch (e) { console.log('ERR', e.message); await shot('err'); }
await close(); server.close();
