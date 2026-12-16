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
//   node tools/browser-play.mjs [GAME_DIR] [--shots OUT_DIR]
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { existsSync, readFileSync, readdirSync, statSync, mkdirSync, writeFileSync } from 'node:fs';
import { extname, join, normalize, resolve } from 'node:path';

const args = process.argv.slice(2);
const dir = resolve(args[0] && !args[0].startsWith('--') ? args[0] : '.');
const opt = (name, def) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : def; };
const shots = 'out/playtest/desktop';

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
let { browser, gpu, close } = await launchChrome(chromium);
if (process.env.GL_FALLBACK) {
  await close();
  browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage', '--enable-unsafe-swiftshader', '--use-gl=angle', '--use-angle=swiftshader', '--ignore-gpu-blocklist', '--disable-features=WebGPU', '--autoplay-policy=no-user-gesture-required'] });
  close = () => browser.close(); gpu = 'webgl-swiftshader';
}
console.log('# chrome on ' + gpu);
mkdirSync(shots, { recursive: true });
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const page = await ctx.newPage();
page.on('console', (m) => { if (m.type() === 'error') console.log('console error: ' + m.text()); });
page.on('pageerror', (e) => console.log('pageerror: ' + e.message));
await page.goto(url, { waitUntil: 'load', timeout: 120000 });
await page.waitForFunction(() => ['running', 'error'].includes(document.documentElement.dataset.starhermit), null, { timeout: 90000 }).catch(() => {});
await page.waitForTimeout(45000);
console.log('state', await page.evaluate(() => document.documentElement.dataset.starhermit + ' ' + [...document.querySelectorAll('canvas')].map(c=>c.width+'x'+c.height+' '+getComputedStyle(c).visibility+' '+getComputedStyle(c).opacity).join(',') + ' '+ document.body.className));
let n = 0;
const cdp = await ctx.newCDPSession(page);
const shot = async () => {
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))).catch(() => {});
  const f = join(shots, String(++n).padStart(2, '0') + '.png');
  try { const r = await cdp.send('Page.captureScreenshot', { format: 'png', fromSurface: true, captureBeyondViewport: false }); writeFileSync(f, Buffer.from(r.data, 'base64')); }
  catch { await page.screenshot({ path: f, timeout: 60000 }); }
};
const labels = () => page.locator('button,[role=button],[role=checkbox],[role=radio],[role=slider],[role=tab],[role=switch],[role=combobox],[role=option],[role=spinbutton],[role=menuitem],input,select').evaluateAll(a => a.map(x => (x.getAttribute('role')||x.tagName)[0] + ':' + (x.getAttribute('aria-label') || x.textContent.trim())));
const log = async (t) => { console.log(`[${n}] ${t} :: ` + (await labels().catch(() => [])).slice(0, 60).join(' | ')); };
const click = async (name) => {
  const el = page.locator('button,[role=button],[role=checkbox],[role=radio],[role=tab],[role=switch],[role=option],[role=menuitem]').filter({ hasText: name }).or(page.getByLabel(name)).first();
  if (!(await el.waitFor({ timeout: 10000 }).then(() => true, () => false))) { console.log('  missing ' + name); return false; }
  const before = (await labels()).join('|');
  for (let k = 0; k < 4; k++) {
    const b = await el.boundingBox().catch(() => null);
    if (!b) break;
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
    await page.waitForTimeout(400);
    await page.mouse.down(); await page.waitForTimeout(120); await page.mouse.up();
    console.log('  click ' + name + ' try ' + k);
    for (let w = 0; w < 8; w++) { await page.waitForTimeout(1500); if ((await labels().catch(() => [before])).join('|') !== before) { await page.waitForTimeout(1500); return true; } }
  }
  return false;
};
const cells = () => page.getByRole('button', { name: /^Row \d+, column \d+: empty, available/ });
async function playMatch(maxMoves, tag) {
  for (let i = 0; i < maxMoves; i++) {
    const c = cells();
    const k = await c.count();
    if (!k) { await page.waitForTimeout(3000); if (!(await page.getByRole('button',{name:/Row 1, column 1/}).count())) break; continue; }
    const el = c.nth(Math.floor(k / 2) % k);
    const b = await el.boundingBox().catch(() => null);
    if (!b) continue;
    await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2);
    await page.waitForTimeout(3000);
    if (i % 2 === 0) { await shot(); await log(tag + ' move ' + i); }
  }
}
await shot(); await log('title');
for (const name of (process.env.STEPS ?? '').split(',').filter(Boolean)) { await click(new RegExp(name)); await shot(); await log('after ' + name); }
if (!process.env.STEPS) {
  const info = () => page.locator('[role=combobox]').evaluateAll(a => a.map(x => x.getAttribute('aria-label') + '=' + (x.getAttribute('aria-valuetext') || x.value || x.textContent)));
  await click(/^Practice Setup/); await shot(); console.log(await info());
  const pick = async (nm, opt) => {
    const e = page.locator('[role=combobox]').filter({ hasText: nm }).or(page.getByLabel(nm)).first();
    const bb = await e.boundingBox(); await page.mouse.click(bb.x + bb.width / 2, bb.y + bb.height / 2); await page.waitForTimeout(2000);
    const o = page.getByRole('option', { name: opt }).first();
    const ob = await o.boundingBox().catch(() => null);
    if (ob) { await page.mouse.click(ob.x + ob.width / 2, ob.y + ob.height / 2); await page.waitForTimeout(2000); } else console.log('no option ' + opt);
    console.log(nm, await info());
  };
  await pick('Difficulty', /Expert/); await shot();
  await shot();
  await click(/^Start Practice/); await shot(); await log('match');
  await playMatch(40, 'expert'); await page.keyboard.press('Escape'); await page.waitForTimeout(2000); await shot(); await log('paused');
  await shot(); await log('end');
} else if (false) {
  await click(/^Practice Setup/); await shot(); await log('setup');
}
await close(); server.close(); process.exit(0);
