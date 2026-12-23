// End-to-end check: the unpacked extension itself runs in a disposable Chromium profile.
// All network requests are answered locally. Chrome builds that ignore --load-extension
// cannot run it; use Chromium (CHROME_EXECUTABLE).
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const artifacts = path.resolve(process.env.AUDIT_ARTIFACTS || path.join(root, '..', 'audit-artifacts'));
fs.mkdirSync(artifacts, { recursive: true });
const ITEM = '123456789012';
const PANEL = '#ebay-laptop-helper-item-panel';
const READER = '#ebay-laptop-helper-reader';
let passed = 0;
const ok = label => { passed += 1; console.log('PASS: ' + label); };

const itemPage = `<!doctype html><html><head><meta charset="utf-8"></head><body style="font-family:Arial;margin:20px">
  <main id="mainContent" style="width:400px">
    <h1 class="x-item-title__mainTitle">Lenovo ThinkPad T14 Gen 2 i5-1145G7 16GB 256GB SSD</h1>
    <div class="x-price-section"><div class="x-price-primary"><span class="ux-textspans">US $249.99</span></div></div>
    <div class="ux-labels-values--shipping">Shipping: Does not ship to Ukraine. See details</div>
    <div class="ux-labels-values--returns">Returns: Seller does not accept returns. See details</div>
  </main>
  <div id="viTabs_0_is"><dl>
    <dt>Condition</dt><dd><span>Used</span><span class="ux-bubble-help"><span role="tooltip">The item is fully operational, the screen works as intended.</span></span></dd>
    <dt>Seller Notes</dt><dd><span data-testid="text">“Small dent ...</span><button>Read more</button><span data-testid="text">“Small dent near the hinge, see photos”</span></dd>
    <dt>RAM Size</dt><dd>16 GB</dd>
  </dl></div>
  <div style="height:6000px"></div>
  <div class="d-item-description" data-testid="d-item-description"><h2>Item description from the seller</h2>
    <iframe id="desc_ifr" loading="lazy" width="100%" height="600" src="https://itm.ebaydesc.com/itmdesc/${ITEM}?t=0"></iframe></div>
</body></html>`;

(async () => {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'ebay-helper-test-'));
  const context = await chromium.launchPersistentContext(profile, {
    headless: false,
    viewport: { width: 1200, height: 900 },
    ...(process.env.CHROME_EXECUTABLE ? { executablePath: process.env.CHROME_EXECUTABLE } : {}),
    args: ['--headless=new', `--disable-extensions-except=${root}`, `--load-extension=${root}`]
  });
  try {
    const description = fs.readFileSync(path.join(__dirname, 'description-fixture.html'), 'utf8');
    await context.route(/^https?:/, route => {
      const { hostname } = new URL(route.request().url());
      const contentType = 'text/html; charset=utf-8';
      if (hostname === 'itm.ebaydesc.com') return route.fulfill({ contentType, body: description });
      if (hostname === 'www.ebay.com') return route.fulfill({ contentType, body: itemPage });
      return route.abort();
    });
    const errors = [];
    const page = await context.newPage();
    page.on('pageerror', error => errors.push(error.message));
    const cdp = await context.newCDPSession(page);
    const worlds = [];
    cdp.on('Runtime.executionContextCreated', ({ context: world }) => { if (world.auxData?.type === 'isolated' && /eBay Laptop Helper/.test(world.name)) worlds.push(world.id); });
    await cdp.send('Runtime.enable');

    await page.goto(`https://www.ebay.com/itm/${ITEM}`);
    const panel = page.locator(PANEL);
    await panel.locator('[data-section="full-description"]').waitFor({ state: 'attached', timeout: 8000 });
    assert.equal(await page.evaluate(() => scrollY), 0);
    ok('the lazy description is read without scrolling to it');

    const doc = panel.locator('.ebay-helper-doc');
    const pairs = await doc.locator('.ebay-helper-doc-pair').evaluateAll(rows => rows.map(row => Array.from(row.children, cell => cell.textContent)));
    assert.deepEqual(pairs, [
      ['Processor', 'Intel Core i5-1145G7'], ['Memory', '16 GB DDR4 RAM'], ['Storage', '512 GB NVMe SSD'],
      ['Port', 'Status'], ['USB-C', 'Working'], ['HDMI', 'Working'],
      ['charger', 'Not Included'], ['bios password', 'No']
    ]);
    assert.deepEqual(await doc.locator('.ebay-helper-doc-grid tr').evaluateAll(rows => rows.map(row => Array.from(row.cells, cell => cell.textContent))), [
      ['Option', 'RAM', 'Price'], ['Base', '16 GB', 'Included'], ['Upgrade', '32 GB', 'On request']
    ]);
    assert.deepEqual(await doc.locator('.ebay-helper-doc-heading').allTextContents(), ['Lenovo ThinkPad T14 Gen 2', 'Specifications', 'Shipping']);
    assert.deepEqual(await doc.locator('.ebay-helper-doc-item').evaluateAll(items => items.map(item => [item.dataset.depth || '0', item.lastElementChild.textContent])), [
      ['0', 'Condition'], ['1', 'Light scratches on the lid'], ['1', 'Left Alt key does not work'], ['0', 'Battery health is 54%']
    ]);
    assert.equal(await doc.locator('[data-depth="1"]', { hasText: 'Indented remark' }).count(), 1);
    const text = await doc.textContent();
    assert.match(text, /We ship within one business day/);
    assert.equal(text.split('Tested by our technicians.').length, 2);
    assert.doesNotMatch(text, /About Us|Item description from the seller/);
    ok('tables, nested lists, tabs, indentation and hidden tabs keep their structure');

    const chips = (await panel.locator('.ebay-helper-checks .ebay-helper-chip').allTextContents()).join(' | ');
    assert.match(chips, /✕ Батарея \|/);
    assert.match(chips, /✕ Зарядка \|/);
    assert.match(chips, /✓ BIOS \/ MDM: BIOS чистий/);
    assert.match(chips, /\? Екран/);
    assert.match(chips, /✕ Клавіатура й порти$/);
    const attention = await panel.locator('.ebay-helper-attention').textContent();
    assert.match(attention, /Батарея: 54%Battery health is 54%/);
    assert.match(attention, /Зарядка: немаєcharger: Not Included/);
    assert.match(attention, /Left Alt key does not work/);
    assert.match(attention, /Без повернення/);
    assert.doesNotMatch(attention, /damaged in transit/);
    assert.match(await panel.locator('.ebay-helper-conflict').textContent(), /Накопичувач.*256 GB.*512 GB/);
    assert.match(await panel.locator('.ebay-helper-item-breakdown').textContent(), /Україна.*не надсилає/);
    assert.match(await panel.locator('[data-section="facts"]').textContent(), /Small dent near the hinge, see photos/);
    ok('verdicts, warnings, seller notes and the shipping restriction');
    await page.screenshot({ path: path.join(artifacts, 'extension-item.png') });

    // The translator loses all line breaks and tabs, like the real one may do.
    for (const contextId of worlds) {
      await cdp.send('Runtime.evaluate', { contextId, expression: `globalThis.Translator = { availability: async () => 'available', create: async () => ({ translate: async text => 'UA:' + text.replace(/\\s+/g, ' ') }) }; true` }).catch(() => {});
    }
    await panel.getByRole('button', { name: 'Перекласти', exact: true }).click();
    await panel.getByRole('button', { name: 'Оригінал', exact: true }).waitFor();
    assert.deepEqual(await doc.locator('.ebay-helper-doc-pair').evaluateAll(rows => rows.slice(0, 3).map(row => Array.from(row.children, cell => cell.textContent))), [
      ['Процесор', 'Intel Core i5-1145G7'], ["Пам'ять", '16 GB DDR4 RAM'], ['Накопичувач', '512 GB NVMe SSD']
    ]);
    assert.equal(await doc.locator('.ebay-helper-doc-item').count(), 4);
    assert.equal(await doc.locator('.ebay-helper-doc-grid tr').count(), 3);
    assert.match(await doc.textContent(), /UA:We ship within one business day/);
    ok('translation keeps every table, list and line in place');

    await panel.locator('button.ebay-helper-attention-item', { hasText: 'Left Alt key' }).click();
    const reader = page.locator(READER);
    await reader.waitFor();
    assert.equal(await reader.locator('[data-focused]').count(), 1);
    assert.match(await reader.locator('[data-focused]').textContent(), /Left Alt key/);
    await reader.getByRole('button', { name: 'Поруч' }).click();
    const columns = await reader.locator('.ebay-helper-doc-columns').evaluateAll(rows => rows.map(row => {
      const [left, right] = Array.from(row.children, cell => cell.getBoundingClientRect());
      return { level: Math.abs(left.top - right.top) < 1, ordered: left.right <= right.left };
    }));
    assert.ok(columns.length > 10 && columns.every(row => row.level && row.ordered));
    await page.screenshot({ path: path.join(artifacts, 'extension-reader.png') });
    await reader.getByRole('button', { name: 'Оригінал' }).click();
    assert.doesNotMatch(await reader.locator('.ebay-helper-reader-body').textContent(), /UA:/);
    await page.keyboard.press('Escape');
    await reader.waitFor({ state: 'detached' });
    assert.equal(await panel.count(), 1);
    ok('a warning opens its place in the reading window; side-by-side view stays level');

    const manage = await context.newPage();
    await manage.goto('chrome://extensions');
    const id = await manage.evaluate(async () => (await chrome.developerPrivate.getExtensionsInfo()).find(item => item.name === 'eBay Laptop Helper').id);
    const popup = manage;
    popup.on('pageerror', error => errors.push(error.message));
    await popup.setViewportSize({ width: 60, height: 60 });
    await popup.goto(`chrome-extension://${id}/popup.html`);
    await popup.waitForFunction(() => !document.querySelector('#settingsFields').disabled);
    assert.equal(await popup.evaluate(() => Math.round(document.body.getBoundingClientRect().width)), 392);
    await popup.setViewportSize({ width: 392, height: 590 });
    for (const [index, name] of ['Інше', 'Оновлення', 'Список', 'Ціна'].entries()) {
      await popup.getByRole('tab', { name, exact: true }).click();
      // Chrome styles extension pages in its own way, so sizes are checked here and not on a plain page.
      assert.deepEqual(await popup.evaluate(() => {
        const form = document.querySelector('form');
        return [getComputedStyle(document.body).fontSize, getComputedStyle(document.querySelector('.tabs button')).fontSize, document.body.offsetHeight <= 600, form.scrollHeight <= form.clientHeight];
      }), ['13px', '13px', true, true], name);
      await popup.screenshot({ path: path.join(artifacts, `extension-popup-${index}.png`) });
    }
    await popup.getByRole('tab', { name: 'Інше' }).click();
    assert.equal(await popup.locator('#autoTranslate').isChecked(), false);
    await popup.locator('#autoTranslate').check();
    await popup.locator('#showItemPagePanel').uncheck();
    await popup.waitForFunction(async () => {
      const stored = (await chrome.storage.local.get('ebayLaptopHelperSettings')).ebayLaptopHelperSettings;
      return stored?.autoTranslate === true && stored.showItemPagePanel === false;
    });
    await page.bringToFront();
    await panel.waitFor({ state: 'detached' });
    ok('the popup opens at full width and its settings reach the open item page');

    assert.deepEqual(errors, []);
    console.log(`${passed} extension scenarios passed; screenshots: ${artifacts}`);
  } finally {
    await context.close();
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
