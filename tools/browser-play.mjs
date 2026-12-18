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
import { existsSync, readFileSync, readdirSync, statSync, mkdirSync } from 'node:fs';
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

const views = [
  { name: 'desktop', viewport: { width: 1280, height: 800 } },
  { name: 'phone', viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 3 },
  { name: 'landscape', viewport: { width: 844, height: 390 }, isMobile: true, hasTouch: true, deviceScaleFactor: 3 },
];

const { launchChrome } = await import('/home/albert/games/tools/gpu-chrome.mjs');
const { browser, gpu, close } = await launchChrome(chromium);
console.log(`# chrome on ${gpu}`);
let failed = false;
for (const v of views) {
  const ctx = await browser.newContext({ viewport: v.viewport, isMobile: v.isMobile, hasTouch: v.hasTouch, deviceScaleFactor: v.deviceScaleFactor });
  const page = await ctx.newPage();
  const cdp = v.hasTouch ? await ctx.newCDPSession(page) : null;
  const problems = [];
  const environment = /^No available adapters\.$|GL Driver Message/;
  page.on('console', (m) => {
    const platformRoute = /\/api\//.test(m.location()?.url ?? '');
    if ((m.type() === 'error' || m.type() === 'warning') && !environment.test(m.text()) && !platformRoute) problems.push(`${m.type()}: ${m.text()}`);
  });
  page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
  page.on('response', (r) => { if (r.status() >= 400 && !/\/api\//.test(r.url())) problems.push(`http ${r.status()}: ${r.url()}`); });
  await page.goto(url, { waitUntil: 'load', timeout: 120000 });
  const started = await page.waitForFunction(() => ['running', 'error'].includes(document.documentElement.dataset.starhermit), null, { timeout: 90000 }).then(() => true, () => false);
  await page.waitForTimeout(4000);
  const shot = async (name) => { if (shots) { mkdirSync(shots, { recursive: true }); await page.screenshot({ path: join(shots, `${v.name}-${name}.png`) }); } };
  const find = (name) => page.getByRole('button', { name, exact: true }).or(page.getByRole('checkbox', { name, exact: true })).or(page.getByText(name, { exact: true })).first();
  /** A tap / click at window coordinates (CSS px). */
  const tapAt = async (x, y) => {
    if (cdp) {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y, id: 1 }] });
      await page.waitForTimeout(350);
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    } else await page.mouse.click(x, y);
    await page.waitForTimeout(250);
  };
  /** A press on a widget (or a table target): the mouse on the desktop, a finger on the phones. */
  const press = async (name) => {
    lastStep = String(name);
    const el = find(name);
    await el.waitFor({ timeout: 15000 });
    let b = await el.boundingBox();
    for (let k = 0; k < 8; k++) { await page.waitForTimeout(400); const c = await el.boundingBox(); const same = c && Math.abs(c.x - b.x) < 1 && Math.abs(c.y - b.y) < 1; b = c ?? b; if (same) break; }
    const x = b.x + b.width / 2, y = b.y + b.height / 2;
    if (cdp) {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y, id: 1 }] });
      await page.waitForTimeout(350);
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    } else await page.mouse.click(x, y);
    await page.waitForTimeout(900);
  };
  let reached = false, lastStep = '';
  const swipe = async (dx, dy) => {
    const vp = page.viewportSize();
    const x = vp.width / 2, y = vp.height / 2;
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y, id: 1 }] });
    for (let k = 1; k <= 4; k++) {
      await page.waitForTimeout(16);
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x + (dx * k) / 4, y: y + (dy * k) / 4, id: 1 }] });
    }
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await page.waitForTimeout(300);
  };
  /** Press, and press again while the next screen's control has not appeared (slow software frames drop taps). */
  const pressTo = async (name, next) => {
    for (let k = 0; k < 4; k++) {
      if (await find(next).isVisible().catch(() => false)) return;
      if (k === 0 || await find(name).isVisible().catch(() => false)) await press(name).catch((e) => { if (k === 3) throw e; });
      if (await find(next).waitFor({ timeout: 12000 }).then(() => true, () => false)) return;
    }
    throw new Error(`${name} did not lead to ${next}`);
  };
  const waitText = (t, timeout = 60000) => page.getByText(t).first().waitFor({ timeout });
  try {
    await shot('title');
    await pressTo(/^All Modes/, /^Learn\. Interactive/);
    await pressTo(/^Learn\. Interactive/, /^Making a Mark/);
    await press(/^Making a Mark/);
    await find('Your move').waitFor({ timeout: 30000 });
    await page.waitForTimeout(1500);
    await shot('lesson');
    await press('Row 1, column 1: empty, available');
    await page.waitForTimeout(1200);
    await press('Row 2, column 2: empty, available');
    await waitText('Lesson Complete', 30000);
    await page.waitForTimeout(600);
    await shot('lesson-done');
    await press('All lessons');
    for (let k = 0; k < 4 && await find('All lessons').isVisible().catch(() => false); k++) { await page.waitForTimeout(2000); await press('All lessons').catch(() => {}); }
    for (let k = 0; k < 6 && !(await find('Play').isVisible().catch(() => false)); k++) { await page.waitForTimeout(1200); await press('Back').catch(() => {}); await page.waitForTimeout(1200); }
    await page.waitForTimeout(1200);
    for (let k = 0; k < 4 && !(await find('Undo').isVisible().catch(() => false)); k++) {
      if (await find('Play').isVisible().catch(() => false)) await press('Play').catch(() => {});
      await find('Undo').waitFor({ timeout: 10000 }).catch(() => {});
    }
    await find('Undo').waitFor({ timeout: 30000 });
    await page.waitForTimeout(2500);
    if (await find(/empty, available$/).isVisible().catch(() => false) && !(await find(/: X mark$/).isVisible().catch(() => false))) await press(/^Row 2, column 2: empty, available$/).catch(() => {});
    await page.waitForTimeout(2500);
    await shot('practice');
    if (v.name === 'desktop') {
      for (let k = 0; k < 4; k++) {
        await find('Your move').waitFor({ timeout: 30000 }).catch(() => {});
        if (await find('Play anyway').isVisible().catch(() => false)) await press('Play anyway').catch(() => {});
        await press('Hint');
        if (await find('Play anyway').waitFor({ timeout: 4000 }).then(() => true, () => false)) await press('Play anyway').catch(() => {});
        if (await waitText(/^Hint: consider/, 25000).then(() => true, () => false)) break;
        if (k === 3) throw new Error('no hint toast');
      }
      await shot('hint');
      await press('Undo');
      await page.waitForTimeout(500);
      await page.keyboard.press('Escape');
    } else await press('Pause');
    await find('Resume').waitFor({ timeout: 15000 });
    await page.waitForTimeout(400);
    await shot('pause');
    await press('Leave match');
    await waitText('Choose a Mode');
    await shot('modes');
    reached = true;
  } catch (e) { problems.push(`play: ${String(e.message || e).split('\n')[0]}`); problems.push('step: ' + lastStep); problems.push('ui: ' + (await page.locator('button,[role=button],[role=checkbox]').evaluateAll(a => a.map(x => x.getAttribute('aria-label') || x.textContent).slice(0, 40).join(' | ')).catch(() => '?'))); await shot('failed'); }
  const state = await page.evaluate(() => document.documentElement.dataset.starhermit ?? '');
  const ok = started && state === 'running' && problems.length === 0 && reached;
  failed ||= !ok;
  console.log(`${ok ? 'ok' : 'not ok'} - ${v.name} played: started=${started} state=${state || '-'} played=${reached}`);
  for (const p of problems) console.log(`  ${p}`);
  await ctx.close();
}
await close();
server.close();
process.exit(failed ? 1 : 0);
