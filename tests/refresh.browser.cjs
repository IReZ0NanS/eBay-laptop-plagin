// Reloading a page: the place is kept and the top of the page is never drawn; the refresh timer works.
// A copy of the unpacked extension runs in a disposable Chromium profile against a local server that
// sends a page in parts, like eBay does. Optional first argument: another version, for comparison.
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

const root = path.resolve(process.argv[2] || path.join(__dirname, '..'));
const compareOnly = Boolean(process.argv[2]);
const artifacts = path.resolve(process.env.AUDIT_ARTIFACTS || path.join(__dirname, '..', '..', 'audit-artifacts'));
fs.mkdirSync(artifacts, { recursive: true });
const SETTINGS_KEY = 'ebayLaptopHelperSettings';
const FIRST_ID = 400000000000;
let passed = 0;
const ok = label => { passed += 1; console.log('PASS: ' + label); };
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

// Every seventh laptop is expensive, so it is hidden when "hide red" is on.
const card = (id, index) => `<li class="s-card" data-listingid="${id}" style="background:${index % 2 ? '#1040ff' : '#2060ff'}">
  <a class="s-card__link" href="/itm/${id}?_skw=laptop"><div style="height:150px;width:200px;background:#fff"></div></a>
  <a class="s-card__link" href="/itm/${id}?_skw=laptop"><div role="heading" class="s-card__title">Lenovo ThinkPad T14 number ${id}</div></a>
  <div class="s-card__subtitle">Pre-Owned</div><span class="s-card__price">$${id % 7 === 0 ? 900 : 150}.00</span><span class="s-card__shipping">Free delivery</span></li>`;

const head = `<!doctype html><html><head><meta charset="utf-8"><title>laptops</title><style>
  body{margin:0;font-family:Arial;background:#fff} ul{margin:0;padding:0;list-style:none} li.s-card{box-sizing:border-box;padding:10px;color:#fff}
  header{height:2600px;background:#e00000;color:#fff}</style></head><body><header id="gh">eBay header</header><div class="srp-controls">controls</div>`;

async function sendList(server, response, name) {
  const write = html => new Promise(resolve => response.write(html, resolve));
  await write(head);
  let ids = Array.from({ length: 60 }, (_, index) => FIRST_ID + index);
  if (server.order) ids = server.order(ids);
  if (server.added) ids = [...Array.from({ length: server.added }, (_, index) => FIRST_ID + 900 + index), ...ids];
  // "Newly listed": the newest come first and push the oldest off the page.
  if (server.fresh) ids = [...Array.from({ length: server.fresh }, (_, index) => FIRST_ID + 1000 + server.fresh - index), ...ids].slice(0, 60);
  if (server.limit) ids = ids.slice(0, server.limit);
  if (server.banner) await write(`<div id="ad"></div><script>addEventListener('load', () => setTimeout(() => { document.getElementById('ad').style.height = '${server.banner}px'; }, 1700));</script>`);
  if (server.late) {
    response.end(`<div id="srp-river-results"><ul class="srp-results"></ul></div><template>${ids.map(card).join('')}</template><script>addEventListener('load', () => setTimeout(() => document.querySelector('.srp-results').append(document.querySelector('template').content), ${server.late}));</script></body></html>`);
    return;
  }
  await write('<div id="srp-river-results"><ul class="srp-results">');
  for (let index = 0; index < ids.length; index += 10) {
    await delay(40 + server.slow);
    await write(ids.slice(index, index + 10).map((id, offset) => card(id, index + offset)).join(''));
  }
  await delay(40);
  response.end(`</ul></div><footer style="height:500px">${name}</footer></body></html>`);
}

// The late block above the sections is different on every load, like the advertising of eBay.
const itemPage = load => `<!doctype html><html><head><meta charset="utf-8"><title>item</title></head><body style="margin:0;font-family:Arial">
  <div id="gh-bar" style="position:sticky;top:0;height:60px;background:#fff">${Array.from({ length: 9 }, (_, index) => `<span id="gh-${index}">${index}</span>`).join('')}</div>
  <header id="gh" style="height:900px;background:#e00000"></header>
  <main id="mainContent" style="width:420px"><h1 class="x-item-title__mainTitle">Lenovo ThinkPad T14 i5-1145G7 16GB 512GB SSD</h1>
  <div class="x-price-section"><div class="x-price-primary"><span>US $249.99</span></div></div><textarea id="note"></textarea></main>
  <div id="late"></div><section id="specs" style="height:900px;background:#2060ff">Specifications</section>
  <section id="seller" style="height:900px;background:#1040ff">Seller</section><section id="returns" style="height:1500px;background:#2060ff">Returns</section>
  <script>setTimeout(() => { document.getElementById('late').style.cssText = 'height:${load % 2 ? 640 : 380}px;background:#1040ff'; }, 500);</script></body></html>`;

// A server whose answers can be changed during a test.
async function startServer() {
  const server = { added: 0, order: null, requests: {}, slow: 0 };
  const httpServer = http.createServer(async (request, response) => {
    const url = new URL(request.url, 'http://localhost');
    if (url.pathname === '/favicon.ico') { response.writeHead(204); response.end(); return; }
    const name = url.searchParams.get('_nkw') || url.pathname;
    server.requests[name] = (server.requests[name] || 0) + 1;
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    if (url.pathname.startsWith('/itm/')) response.end(itemPage(server.requests[name]));
    else if (name === 'broken') response.end('<!doctype html><title>Error Page | eBay</title><p>Something went wrong</p>');
    else await sendList(server, response, name);
  });
  await new Promise(resolve => httpServer.listen(0, '127.0.0.1', resolve));
  const close = () => { httpServer.closeAllConnections(); httpServer.close(); };
  return { server, close, origin: `http://localhost:${httpServer.address().port}` };
}

const chromeFlags = extension => [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`, '--host-resolver-rules=MAP localhost 127.0.0.1'];

// A browser with the extension, and access to its settings.
async function launch(errors) {
  const { server, origin, close: closeServer } = await startServer();
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'ebay-helper-test-'));
  const extension = testCopy();
  const context = await chromium.launchPersistentContext(profile, {
    headless: false,
    viewport: { width: 1000, height: 800 },
    ...(process.env.CHROME_EXECUTABLE ? { executablePath: process.env.CHROME_EXECUTABLE } : {}),
    args: ['--headless=new', ...chromeFlags(extension)]
  });

  const control = await context.newPage();
  await control.goto('chrome://extensions');
  const id = await control.evaluate(async () => (await chrome.developerPrivate.getExtensionsInfo()).find(item => item.name === 'eBay Laptop Helper').id);
  await control.goto(`chrome-extension://${id}/popup.html`);
  return {
    server, origin, context, control,
    // Settings are written through the extension's own page.
    configure: settings => control.evaluate(([key, value]) => chrome.storage.local.set({ [key]: value }), [SETTINGS_KEY, settings]),
    async open(address) {
      const page = await context.newPage();
      page.on('pageerror', error => errors.push(error.message));
      await page.goto(origin + address);
      return page;
    },
    async close() {
      await context.close();
      closeServer();
      for (const folder of [profile, extension]) fs.rmSync(folder, { recursive: true, force: true, maxRetries: 5 });
    }
  };
}

// The same extension, allowed on the local test server as well.
function testCopy() {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'ebay-helper-copy-'));
  for (const name of fs.readdirSync(root)) if (/\.(?:js|css|html)$/.test(name)) fs.copyFileSync(path.join(root, name), path.join(folder, name));
  if (fs.existsSync(path.join(root, 'icons'))) fs.cpSync(path.join(root, 'icons'), path.join(folder, 'icons'), { recursive: true });
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'));
  for (const entry of manifest.content_scripts) if (entry.matches[0].includes('.ebay.com/')) entry.matches.push('http://localhost/*');
  fs.writeFileSync(path.join(folder, 'manifest.json'), JSON.stringify(manifest));
  return folder;
}

const listing = (page, listingId) => page.evaluate(value => {
  const element = document.querySelector(`[data-listingid="${value}"]`);
  return element ? Math.round(element.getBoundingClientRect().top) : null;
}, listingId);
const decorated = page => page.waitForFunction(() => document.querySelectorAll('[data-ebay-helper-converted]').length >= 60);
const settled = page => page.waitForFunction(() => document.readyState === 'complete' && !document.documentElement.style.minHeight && !document.documentElement.style.visibility, null, { timeout: 8000 });

// Reloads and returns the colour in the middle of every frame that was drawn meanwhile.
async function reloadAndWatch({ context, control }, page) {
  await page.bringToFront();
  const session = await context.newCDPSession(page);
  const frames = [];
  session.on('Page.screencastFrame', ({ data, sessionId }) => { frames.push(data); session.send('Page.screencastFrameAck', { sessionId }).catch(() => {}); });
  await session.send('Page.startScreencast', { format: 'png', maxWidth: 250, maxHeight: 200, everyNthFrame: 1 });
  await delay(200);
  const before = frames.length;
  await page.reload({ waitUntil: 'load' });
  await delay(700);
  await session.send('Page.stopScreencast');
  await session.detach();
  return control.evaluate(async images => {
    const colours = [];
    for (const image of images) {
      const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${image}`)).blob());
      const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
      const drawing = canvas.getContext('2d');
      drawing.drawImage(bitmap, 0, 0);
      const [red, green, blue] = drawing.getImageData(Math.floor(bitmap.width * 0.8), Math.floor(bitmap.height / 2), 1, 1).data;
      colours.push(red > 180 && green < 60 && blue < 60 ? 'top' : blue > 200 && red < 80 ? 'place' : 'blank');
    }
    return colours;
  }, frames.slice(before));
}

async function positionScenarios(browser) {
  const { server, origin, configure, open } = browser;
  await configure({ hideRed: true });
  const page = await open('/sch/i.html?_nkw=laptop');
  await decorated(page);
  assert.ok(await page.locator('[data-ebay-helper-filtered]').count() >= 8);
  await page.evaluate(() => scrollTo(0, 9000));
  await delay(300);
  const target = await page.evaluate(() => Array.from(document.querySelectorAll('.s-card')).find(item => item.getClientRects().length && item.getBoundingClientRect().top >= 0).dataset.listingid);
  const before = { top: await listing(page, target), y: await page.evaluate(() => scrollY) };
  const colours = await reloadAndWatch(browser, page);
  const summary = colours.reduce((counts, colour) => ({ ...counts, [colour]: (counts[colour] || 0) + 1 }), {});
  console.log(`frames drawn during a reload: ${JSON.stringify(summary)}; listing moved by ${await listing(page, target) - before.top}px`);
  if (compareOnly) return;
  assert.deepEqual(Object.keys(summary), ['place']);
  await decorated(page);
  await settled(page);
  assert.ok(Math.abs(await listing(page, target) - before.top) <= 1);
  assert.equal(await page.evaluate(() => history.scrollRestoration), 'auto');
  ok('after a reload the first drawn frame already shows the same listing, with hidden cards taken into account');

  server.added = 3;
  assert.ok((await reloadAndWatch(browser, page)).every(colour => colour === 'place'));
  await decorated(page);
  await settled(page);
  assert.ok(Math.abs(await listing(page, target) - before.top) <= 1);
  assert.ok(await page.evaluate(() => scrollY) > before.y + 500);
  ok('new listings above do not push the page away from the listing in view');
  server.added = 0;

  server.order = ids => ids.map((value, index) => ids[(index * 23) % ids.length]);
  await page.reload();
  await decorated(page);
  await settled(page);
  assert.ok(Math.abs(await page.evaluate(() => scrollY) - before.y) <= 1);
  ok('a reshuffled list returns to the height chosen by the person');
  server.order = null;

  // Reload again while the previous reload is still in progress.
  await page.reload();
  await decorated(page);
  await settled(page);
  const steady = await page.evaluate(() => Array.from(document.querySelectorAll('.s-card')).find(item => item.getClientRects().length && item.getBoundingClientRect().top >= 0).dataset.listingid);
  const steadyTop = await listing(page, steady);
  server.slow = 60;
  for (let count = 0; count < 3; count += 1) {
    page.evaluate(() => location.reload()).catch(() => {});
    await delay(330);
  }
  server.slow = 0;
  await page.waitForLoadState('load');
  await decorated(page);
  await settled(page);
  assert.ok(Math.abs(await listing(page, steady) - steadyTop) <= 1);
  ok('several quick reloads in a row end at the original place');

  await page.locator('#ebay-laptop-helper-filter').click();
  const revealedTop = await listing(page, steady);
  await page.reload();
  await decorated(page);
  await settled(page);
  assert.match(await page.locator('#ebay-laptop-helper-filter').textContent(), /Показано приховані/);
  assert.ok(Math.abs(await listing(page, steady) - revealedTop) <= 1);
  ok('cards shown by hand stay shown after a reload');

  // The person scrolls right after the page appears: it must not be pulled back.
  await page.reload({ waitUntil: 'commit' });
  await page.waitForFunction(() => document.querySelectorAll('.s-card').length > 50 && !document.documentElement.style.visibility);
  const own = await page.evaluate(() => scrollY);
  await page.mouse.move(400, 400);
  await page.mouse.wheel(0, -1500);
  await page.waitForFunction(value => scrollY < value - 1000, own);
  const chosen = await page.evaluate(() => scrollY);
  await delay(2200);
  assert.ok(Math.abs(await page.evaluate(() => scrollY) - chosen) < 400);
  assert.equal(await page.evaluate(() => document.documentElement.style.minHeight), '');
  ok('scrolling by hand takes over at once');

  await page.keyboard.press('Home');
  await page.waitForFunction(() => scrollY === 0);
  await page.reload();
  await decorated(page);
  assert.equal(await page.evaluate(() => scrollY), 0);
  await page.goto(`${origin}/sch/i.html?_nkw=other`);
  await decorated(page);
  assert.equal(await page.evaluate(() => scrollY), 0);
  ok('the top stays the top, and another search opens from its beginning');

  await configure({ keepPosition: false });
  await page.evaluate(() => scrollTo(0, 5000));
  await delay(200);
  await page.reload({ waitUntil: 'commit' });
  assert.equal(await page.evaluate(() => sessionStorage.getItem('ebay-laptop-helper:position')), null);
  await decorated(page);
  ok('switched off, nothing is stored and Chrome restores the page itself');

  await configure({});
  const item = await open('/itm/400000000001');
  await item.locator('#ebay-laptop-helper-item-panel').waitFor();
  await delay(700);
  await item.evaluate(() => scrollTo(0, document.getElementById('seller').getBoundingClientRect().top + scrollY - 120));
  await delay(200);
  const itemColours = await reloadAndWatch(browser, item);
  await item.locator('#ebay-laptop-helper-item-panel').waitFor();
  await settled(item);
  assert.ok(itemColours.length && itemColours.every(colour => colour === 'place'));
  assert.ok(Math.abs(await item.evaluate(() => document.getElementById('seller').getBoundingClientRect().top) - 120) <= 1);
  ok('a product page returns to its place although the panel and a late block are added above');
}

// The shortest interval in real time, without moving any clock.
async function shortestInterval({ server, context, control, configure, open }) {
  await configure({ autoRefresh: true, autoRefreshEvery: 10, autoRefreshUnit: 's' });
  const page = await open('/sch/i.html?_nkw=short');
  await page.bringToFront();
  await page.evaluate(() => scrollTo(0, 7000));
  const tabId = await control.evaluate(async () => (await chrome.tabs.query({ active: true, lastFocusedWindow: true }))[0].id);
  const seen = [];
  const started = Date.now();
  while (server.requests.short < 3 && Date.now() - started < 30000) {
    const text = await control.evaluate(id => chrome.action.getBadgeText({ tabId: id }), tabId);
    if (seen[seen.length - 1] !== text) seen.push(text);
    await delay(200);
  }
  const spent = (Date.now() - started) / 1000;
  assert.equal(server.requests.short, 3);
  assert.ok(spent > 18 && spent < 27, `two refreshes took ${spent} s`);
  for (const text of ['10', '7', '5', '2']) assert.ok(seen.includes(text), `badge ${text} in ${seen.join(' ')}`);
  await decorated(page);
  await settled(page);
  assert.ok(await page.evaluate(() => scrollY) > 6000);
  ok('every 10 seconds: the page refreshes on time and the icon counts the seconds down');
}

async function timerScenarios({ server, origin, context, control, configure, open }) {
  // Auto refresh. The clock of the extension is moved forward instead of waiting for minutes.
  const worlds = new WeakMap();
  async function advance(target, ms) {
    if (!worlds.has(target)) {
      const session = await context.newCDPSession(target);
      const known = { session, ids: new Set() };
      session.on('Runtime.executionContextCreated', ({ context: world }) => { if (world.name === 'eBay Laptop Helper') known.ids.add(world.id); });
      session.on('Runtime.executionContextDestroyed', ({ executionContextId }) => known.ids.delete(executionContextId));
      session.on('Runtime.executionContextsCleared', () => known.ids.clear());
      worlds.set(target, known);
      await session.send('Runtime.enable');
      await delay(100);
    }
    const { session, ids } = worlds.get(target);
    // Steps are shorter than the gap that means "the computer has slept".
    for (let left = ms; left > 0; left -= 80000) {
      const step = Math.min(left, 80000);
      for (const contextId of ids) {
        await session.send('Runtime.evaluate', { contextId, expression: `globalThis.realNow ||= Date.now.bind(Date); globalThis.movedBy = (globalThis.movedBy || 0) + ${step}; Date.now = () => realNow() + movedBy; true` }).catch(() => {});
      }
      await delay(1100);
    }
  }
  const requests = name => server.requests[name] || 0;
  const nextRequest = async (name, count, timeout = 6000) => {
    const until = Date.now() + timeout;
    while (requests(name) <= count) {
      if (Date.now() > until) throw new Error(`${name} was not refreshed`);
      await delay(50);
    }
  };

  // The page is asked the same way as the settings menu does it.
  const tabOf = async target => {
    await target.bringToFront();
    return control.evaluate(async () => (await chrome.tabs.query({ active: true, lastFocusedWindow: true }))[0].id);
  };
  const timerOf = (tab, command = 'status') => control.evaluate(([id, name]) => chrome.tabs.sendMessage(id, { type: 'EBAY_LAPTOP_HELPER_REFRESH', command: name }, { frameId: 0 }).catch(() => null), [tab, command]);
  const timerStarts = async tab => {
    for (const until = Date.now() + 8000; Date.now() < until; await delay(100)) {
      const timer = await timerOf(tab);
      if (timer?.active) return timer;
    }
    throw new Error('The timer did not start');
  };

  const item = await open('/itm/400000000001');
  await item.locator('#ebay-laptop-helper-item-panel').waitFor();
  const itemTab = await tabOf(item);
  const page = await open('/sch/i.html?_nkw=timer');
  await decorated(page);
  const tabId = await tabOf(page);
  assert.equal((await timerOf(tabId)).active, false);
  await configure({ autoRefresh: true, autoRefreshEvery: 2, autoRefreshUnit: 'm' });
  assert.match((await timerStarts(tabId)).text, /^(?:2:00|1:5\d)$/);
  assert.deepEqual(await timerOf(itemTab), { active: false, kind: 'item' });
  // The countdown lives on the icon; the page itself stays free of it.
  assert.equal(await page.evaluate(() => Array.from(document.querySelectorAll('body > [data-ebay-helper-owned]')).length), 0);
  await page.evaluate(() => scrollTo(0, 7000));
  await delay(3200);
  const timed = await page.evaluate(() => Array.from(document.querySelectorAll('.s-card')).find(entry => entry.getBoundingClientRect().top >= 0).dataset.listingid);
  const timedTop = await listing(page, timed);
  // Another setting must not start the countdown over.
  await advance(page, 60000);
  await configure({ autoRefresh: true, autoRefreshEvery: 2, autoRefreshUnit: 'm', usdRate: 47 });
  await delay(300);
  assert.match((await timerOf(tabId)).text, /^0:5\d$/);
  let count = requests('timer');
  await advance(page, 59000);
  await nextRequest('timer', count);
  await page.waitForLoadState('load');
  await decorated(page);
  await settled(page);
  assert.ok(Math.abs(await listing(page, timed) - timedTop) <= 1);
  assert.match((await timerStarts(tabId)).text, /^(?:2:00|1:5\d)$/);
  ok('the list refreshes itself on time, stays in place and starts a new countdown');

  count = requests('timer');
  assert.equal((await timerOf(tabId, 'pause')).state, 'paused');
  await advance(page, 180000);
  assert.equal(requests('timer'), count);
  await timerOf(tabId, 'refresh');
  await nextRequest('timer', count);
  await page.waitForLoadState('load');
  assert.equal((await timerStarts(tabId)).state, 'paused');
  const resumed = await timerOf(tabId, 'resume');
  assert.equal(resumed.state, 'running');
  assert.match(resumed.text, /^(?:2:00|1:5\d)$/);
  ok('pause outlives a reload; "refresh now" and "continue" work');

  // The same countdown on the icon and in the settings menu.
  const badge = () => control.evaluate(async id => [await chrome.action.getBadgeText({ tabId: id }), await chrome.action.getTitle({ tabId: id })], tabId);
  const menu = await context.newPage();
  menu.on('pageerror', error => { throw error; });
  await menu.addInitScript(id => { chrome.tabs.query = async () => [{ id }]; }, tabId);
  await menu.setViewportSize({ width: 392, height: 590 });
  await menu.goto(control.url());
  await menu.waitForFunction(() => /^(?:2:00|1:[0-5]\d)$/.test(document.querySelector('#timerValue').textContent));
  const [badgeText, badgeTitle] = await badge();
  assert.match(badgeText, /^(?:2:00|1:[0-5]\d)$/);
  assert.match(badgeTitle, /кожні\s2\sхв/);
  await menu.screenshot({ path: path.join(artifacts, 'menu-timer.png') });
  await menu.getByRole('button', { name: 'Пауза' }).click();
  await menu.getByRole('button', { name: 'Продовжити' }).waitFor();
  assert.equal((await badge())[0], 'II');
  assert.equal((await timerOf(tabId)).state, 'paused');
  await menu.getByRole('button', { name: 'Продовжити' }).click();
  await menu.getByRole('button', { name: 'Пауза' }).waitFor();
  count = requests('timer');
  await menu.getByRole('button', { name: 'Оновити' }).click();
  await nextRequest('timer', count);
  await menu.waitForFunction(() => /^(?:2:00|1:[0-5]\d)$/.test(document.querySelector('#timerValue').textContent));
  await menu.getByRole('tab', { name: 'Оновлення' }).click();
  await menu.locator('#autoRefresh').uncheck();
  await menu.getByRole('button', { name: 'Увімкнути' }).waitFor();
  assert.equal((await timerOf(tabId)).active, false);
  assert.deepEqual(await badge(), ['', 'Налаштування eBay Laptop Helper']);
  await menu.getByRole('button', { name: 'Увімкнути' }).click();
  await timerStarts(tabId);
  await menu.close();
  await page.bringToFront();
  ok('the countdown is on the icon and in the menu; pause, refresh and switching on work from the menu');

  // A window over the page and lost network hold the refresh.
  count = requests('timer');
  await page.evaluate(() => { const dialog = document.createElement('dialog'); dialog.id = 'offer'; dialog.textContent = 'Offer'; document.body.append(dialog); dialog.showModal(); });
  await advance(page, 121000);
  assert.equal(requests('timer'), count);
  const held = await timerOf(tabId);
  assert.deepEqual([held.state, held.note], ['waiting', 'Відкрите вікно']);
  assert.equal((await badge())[0], '…');
  await context.setOffline(true);
  await page.evaluate(() => document.getElementById('offer').remove());
  await delay(1500);
  assert.equal(requests('timer'), count);
  assert.equal((await timerOf(tabId)).note, 'Немає мережі');
  await context.setOffline(false);
  await nextRequest('timer', count);
  ok('a due refresh waits for an open window and for the network');

  // eBay answers with an error page: the next attempts come later, then everything returns to normal.
  await page.goto(`${origin}/sch/i.html?_nkw=broken`);
  await timerStarts(tabId);
  await advance(page, 6000);
  const failing = await timerOf(tabId);
  assert.equal(failing.state, 'problem');
  assert.match(failing.text, /^4:\d\d$/);
  await page.goto(`${origin}/sch/i.html?_nkw=timer`);
  await decorated(page);
  await advance(page, 6000);
  const healthy = await timerOf(tabId);
  assert.equal(healthy.state, 'running');
  assert.match(healthy.text, /^1:\d\d$/);
  ok('an error page from eBay makes refreshes rarer until the list is back');

  // Product pages only on request, and never over a typed message.
  await configure({ autoRefresh: true, autoRefreshEvery: 30, autoRefreshUnit: 's', autoRefreshItems: true });
  await item.bringToFront();
  await timerStarts(itemTab);
  await item.locator('#note').fill('');
  await item.locator('#note').pressSequentially('Hello');
  count = requests('/itm/400000000001');
  await advance(item, 120000);
  assert.equal(requests('/itm/400000000001'), count);
  assert.match((await timerOf(itemTab)).note, /набраний вами текст/);
  await item.locator('#note').fill('');
  await advance(item, 60000);
  await nextRequest('/itm/400000000001', count, 8000);
  ok('product pages refresh only when allowed and never lose a typed message');

  await configure({ autoRefresh: false });
  await item.waitForLoadState('load');
  await delay(700);
  assert.deepEqual(await timerOf(itemTab), { active: false, kind: 'item' });
  ok('switching the timer off stops it on the open page');
}

const place = page => page.evaluate(() => Math.round(scrollY));
async function scrollByWheel(page, distance) {
  await page.bringToFront();
  await page.mouse.move(500, 400);
  await page.mouse.wheel(0, distance);
  await delay(500);
}

// Nobody touches the page while it refreshes, and the list keeps changing.
async function flowingList({ server, configure, open }) {
  await configure({ hideRed: true });
  const page = await open('/sch/i.html?_nkw=flow');
  await decorated(page);
  await scrollByWheel(page, 4200);
  const chosen = await place(page);
  const first = await page.evaluate(() => Array.from(document.querySelectorAll('.s-card')).find(card => card.getClientRects().length && card.getBoundingClientRect().top >= 0).dataset.listingid);
  const top = await listing(page, first);
  const places = [];
  for (let round = 1; round <= 9; round += 1) {
    server.fresh = round * 3;
    await page.reload();
    await decorated(page);
    await settled(page);
    places.push(await place(page));
    if (round === 1 && !compareOnly) assert.ok(Math.abs(await listing(page, first) - top) <= 1);
  }
  console.log(`new listings on every refresh: ${chosen} -> ${places.join(' ')}`);
  if (compareOnly) return;
  assert.ok(places.every(value => Math.abs(value - chosen) <= 800));
  assert.deepEqual(places.slice(-5).map(value => Math.abs(value - chosen) <= 1), [true, true, true, true, true]);
  ok('a list that keeps growing from the top does not carry the page to its end');
}

// A page that comes short, late or with a late banner must not become the new place.
async function troubledPages({ server, configure, open }) {
  await configure({});
  const page = await open('/sch/i.html?_nkw=trouble');
  await decorated(page);
  await scrollByWheel(page, 6000);
  const chosen = await place(page);
  const results = {};
  server.limit = 6;
  await page.reload();
  await delay(2200);
  results.short = await place(page);
  server.limit = 0;
  await page.reload();
  await decorated(page);
  await settled(page);
  results.afterShort = await place(page);
  if (!compareOnly) assert.ok(Math.abs(results.afterShort - chosen) <= 1, JSON.stringify(results));

  server.late = 2600;
  await page.reload();
  await decorated(page);
  await delay(300);
  results.late = await place(page);
  server.late = 0;
  await page.reload();
  await decorated(page);
  await settled(page);
  results.afterLate = await place(page);

  server.banner = 300;
  results.banner = [];
  for (let round = 0; round < 4; round += 1) {
    const step = 7 + round * 4;
    server.order = ids => ids.map((value, index) => ids[(index * step) % ids.length]);
    await page.reload();
    await decorated(page);
    await settled(page);
    results.banner.push(await place(page));
    await delay(900);
  }
  server.banner = 0;
  server.order = null;
  console.log(`troubled pages: ${chosen} -> ${JSON.stringify(results)}`);
  if (compareOnly) return;
  assert.ok([results.late, results.afterLate, ...results.banner].every(value => Math.abs(value - chosen) <= 1), JSON.stringify(results));
  ok('a short page, late listings and a late banner do not move the chosen place');

  // Every way of scrolling by hand chooses a new place.
  const survives = async () => {
    const own = await place(page);
    await page.reload();
    await decorated(page);
    await settled(page);
    assert.ok(Math.abs(await place(page) - own) <= 1, `${own} -> ${await place(page)}`);
    return own;
  };
  await scrollByWheel(page, -2500);
  const byWheel = await survives();
  await page.keyboard.press('PageDown');
  await delay(500);
  const byKey = await survives();
  assert.ok(byKey > byWheel + 300);
  const thumb = await page.evaluate(() => (scrollY + innerHeight / 2) / document.documentElement.scrollHeight * innerHeight);
  await page.mouse.move(992, thumb);
  await page.mouse.down();
  await page.mouse.move(992, thumb + 200, { steps: 5 });
  await page.mouse.up();
  await delay(300);
  const byScrollbar = await survives();
  assert.ok(byScrollbar > byKey + 1000);
  ok('scrolling by wheel, keyboard and scrollbar chooses a new place');
}

// Chrome runs only the scripts of the second group on a page that was loading when the extension was reloaded.
async function reloadedExtension({ server, context, control, open }) {
  await control.goto('chrome://extensions');
  await control.evaluate(() => chrome.developerPrivate.updateProfileConfiguration({ inDeveloperMode: true }));
  const information = () => control.evaluate(async () => (await chrome.developerPrivate.getExtensionsInfo()).find(item => item.name === 'eBay Laptop Helper'));
  const { id } = await information();
  await control.evaluate(extensionId => chrome.developerPrivate.updateExtensionConfiguration({ extensionId, errorCollection: true }), id);
  server.slow = 160;
  for (const moment of [60, 600]) {
    const opening = open('/sch/i.html?_nkw=reloaded');
    await delay(moment);
    await control.evaluate(extensionId => chrome.developerPrivate.reload(extensionId, { failQuietly: true }), id);
    const page = await opening;
    await decorated(page);
    assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).visibility), 'visible');
  }
  assert.deepEqual((await information()).runtimeErrors.map(error => error.message), []);
  ok('a page that was loading while the extension was reloaded works and reports no errors');
}

// Playwright makes every tab look visible, so a real background tab is driven through Chrome's own protocol.
async function backgroundScenario() {
  const { server, origin, close: closeServer } = await startServer();
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'ebay-helper-test-'));
  const extension = testCopy();
  const chrome = spawn(process.env.CHROME_EXECUTABLE || chromium.executablePath(), ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run', '--window-size=1000,800', ...chromeFlags(extension), 'about:blank'], { stdio: 'ignore' });
  const until = async (what, check, timeout = 10000) => {
    for (const end = Date.now() + timeout; Date.now() < end; await delay(100)) {
      const value = await check();
      if (value) return value;
    }
    throw new Error(`Timed out: ${what}`);
  };
  let socket = null;
  try {
    const portFile = path.join(profile, 'DevToolsActivePort');
    const [port, address] = await until('browser start', () => fs.existsSync(portFile) && fs.readFileSync(portFile, 'utf8').split('\n').length > 1 && fs.readFileSync(portFile, 'utf8').split('\n'));
    socket = new WebSocket(`ws://127.0.0.1:${port}${address}`);
    await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
    const waiting = new Map();
    const worlds = new Set();
    let sequence = 0;
    socket.onmessage = ({ data }) => {
      const message = JSON.parse(data);
      if (message.id) {
        const { resolve, reject } = waiting.get(message.id);
        waiting.delete(message.id);
        if (message.error) reject(new Error(message.error.message)); else resolve(message.result);
      } else if (message.method === 'Runtime.executionContextCreated' && message.params.context.name === 'eBay Laptop Helper') worlds.add(message.params.context.id);
      else if (message.method === 'Runtime.executionContextsCleared') worlds.clear();
    };
    const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
      sequence += 1;
      waiting.set(sequence, { resolve, reject });
      socket.send(JSON.stringify({ id: sequence, method, params, sessionId }));
    });
    const { targetInfos } = await send('Target.getTargets');
    const tab = targetInfos.find(target => target.type === 'page').targetId;
    const { sessionId } = await send('Target.attachToTarget', { targetId: tab, flatten: true });
    const evaluate = async (expression, contextId) => {
      const { result, exceptionDetails } = await send('Runtime.evaluate', { expression, contextId, awaitPromise: true, returnByValue: true }, sessionId);
      if (exceptionDetails) throw new Error(exceptionDetails.exception?.description || exceptionDetails.text);
      return result.value;
    };
    const safely = expression => evaluate(expression).catch(() => null);
    const inExtension = expression => evaluate(expression, Array.from(worlds)[0]);
    const topOf = id => evaluate(`Math.round(document.querySelector('[data-listingid="${id}"]').getBoundingClientRect().top)`);
    await send('Runtime.enable', {}, sessionId);
    await send('Page.enable', {}, sessionId);
    await send('Page.navigate', { url: `${origin}/sch/i.html?_nkw=background` }, sessionId);
    const ready = "document.readyState === 'complete' && document.querySelectorAll('[data-ebay-helper-converted]').length >= 60 && !document.documentElement.style.minHeight && !document.documentElement.style.visibility";
    await until('first load', () => safely(ready));
    await inExtension(`chrome.storage.local.set({ ${SETTINGS_KEY}: { autoRefresh: true, autoRefreshEvery: 1, autoRefreshUnit: 'm' } })`);
    await evaluate('scrollTo(0, 7000)');
    await delay(300);
    const id = await evaluate("Array.from(document.querySelectorAll('.s-card')).find(card => card.getBoundingClientRect().top >= 0).dataset.listingid");
    const top = await topOf(id);

    const other = await send('Target.createTarget', { url: 'about:blank' });
    await send('Target.activateTarget', { targetId: other.targetId });
    await until('the tab to go to the background', () => evaluate('document.hidden'));
    server.added = 3;
    for (let round = 0; round < 2; round += 1) {
      const count = server.requests.background;
      await delay(1200);
      await inExtension('{ const now = Date.now.bind(Date); Date.now = () => now() + 61000; } true');
      await until('a refresh in the background', () => server.requests.background > count);
      await until('the page to load', () => safely("document.readyState === 'complete'"));
      await until('the extension on the new page', () => worlds.size > 0);
    }
    assert.equal(await evaluate('document.hidden'), true);
    await send('Target.activateTarget', { targetId: tab });
    await until('the page to come back', () => safely(ready));
    assert.equal(await evaluate(`document.querySelectorAll('[data-listingid="${FIRST_ID + 900}"]').length`), 1);
    assert.ok(Math.abs(await topOf(id) - top) <= 1);
    ok('a background tab keeps refreshing and is found at the same listing');
    await send('Browser.close').catch(() => {});
  } finally {
    socket?.close();
    const exited = new Promise(resolve => (chrome.exitCode === null ? chrome.once('exit', resolve) : resolve()));
    chrome.kill();
    await exited;
    closeServer();
    for (const folder of [profile, extension]) fs.rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
}

(async () => {
  const errors = [];
  const run = async scenarios => {
    const browser = await launch(errors);
    try { await scenarios(browser); } finally { await browser.close(); }
  };
  await Promise.all(compareOnly ? [run(positionScenarios), run(flowingList), run(troubledPages)] : [run(positionScenarios), run(flowingList), run(troubledPages), run(timerScenarios), run(shortestInterval), run(reloadedExtension), backgroundScenario()]);
  assert.deepEqual(errors, []);
  if (!compareOnly) console.log(`${passed} refresh scenarios passed; screenshots: ${artifacts}`);
})().catch(error => { console.error(error); process.exitCode = 1; });
