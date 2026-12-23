"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");
require("../description-text.js");

const Text = globalThis.EbayLaptopDescriptionText;
const frameSources = ["description-text.js", "description.js"].map(name => fs.readFileSync(path.join(__dirname, "..", name), "utf8"));

function runFrame({ href, referrer, innerText }) {
  const posted = [];
  const events = {};
  const parent = { postMessage(data, origin) { posted.push({ data, origin }); } };
  const url = new URL(href);
  const sandbox = {
    URL,
    console: { warn() {} },
    window: { top: parent, addEventListener(type, listener) { events[type] = listener; } },
    location: { href, pathname: url.pathname },
    // A body without DOM nodes exercises the plain-text fallback.
    document: { referrer, readyState: "complete", documentElement: {}, body: { innerText } },
    MutationObserver: class { observe() {} },
    clearTimeout() {},
    setTimeout(callback) { callback(); return 1; }
  };
  for (const source of frameSources) vm.runInNewContext(source, sandbox);
  return { posted, events, parent };
}

test("reads the ebaydesc iframe and posts the seller description to the item page", () => {
  const { posted } = runFrame({
    href: "https://vi.vipr.ebaydesc.com/ws/eBayISAPI.dll?ViewItemDescV4&item=800390980621",
    referrer: "https://www.ebay.com/itm/800390980621",
    innerText: "Battery report shows 90%.\nOriginal power cord included."
  });
  const [{ data, origin }] = posted;
  assert.equal(data.source, "ebay-laptop-helper");
  assert.equal(data.type, "EBAY_LAPTOP_HELPER_SELLER_DESCRIPTION");
  assert.equal(data.itemId, "800390980621");
  assert.equal(JSON.stringify(data.blocks), JSON.stringify([
    { t: "p", x: "Battery report shows 90%." },
    { t: "p", x: "Original power cord included." }
  ]));
  assert.equal(origin, "https://www.ebay.com");
});

test("recovers short descriptions without referrer only for a trusted parent request", () => {
  const { posted, events, parent } = runFrame({ href: "https://itm.ebaydesc.com/itmdesc/123456789012?t=0", referrer: "", innerText: "MDM locked" });
  assert.equal(posted.length, 0);
  const request = { type: "EBAY_HELPER_REQUEST_DESCRIPTION" };
  events.message({ source: parent, origin: "https://other.example", data: request });
  events.message({ source: {}, origin: "https://www.ebay.com", data: request });
  assert.equal(posted.length, 0);
  events.message({ source: parent, origin: "https://www.ebay.com", data: request });
  assert.equal(posted.length, 1);
  assert.equal(posted[0].data.blocks[0].x, "MDM locked");
  assert.equal(posted[0].origin, "https://www.ebay.com");
});

test("plain text becomes headings, lists, pairs and table rows", () => {
  const blocks = Text.fromText([
    "TERMS OF SALE", "Everything is sold as described.", "", "Key Specifications:",
    "• Model: HP 15", "- Webcam", "   - indented item", "1. First step", "✓ Tested ✓ Cleaned ✓ Ready",
    "Processor: Intel Core i5", "Model\tRAM\tSSD", "Starts at 8:00 AM"
  ].join("\n"));
  assert.deepEqual(blocks, [
    { t: "h", x: "TERMS OF SALE" },
    { t: "p", x: "Everything is sold as described." },
    { t: "gap" },
    { t: "h", x: "Key Specifications" },
    { t: "li", x: "HP 15", k: "Model" },
    { t: "li", x: "Webcam" },
    { t: "li", x: "indented item", d: 1 },
    { t: "li", x: "First step", n: "1" },
    { t: "li", x: "Tested", m: "ok" },
    { t: "li", x: "Cleaned", m: "ok" },
    { t: "li", x: "Ready", m: "ok" },
    { t: "kv", k: "Processor", x: "Intel Core i5" },
    { t: "row", c: ["Model", "RAM", "SSD"] },
    { t: "p", x: "Starts at 8:00 AM" }
  ]);
});

test("text copied from the Windows About window becomes a table", () => {
  const blocks = Text.fromText("Processor Intel(R) Core(TM) i9-14900HX\nInstalled RAM 32.0 GB (31.7 GB usable)\nStorage 557 GB of 954 GB used");
  assert.deepEqual(blocks.map(block => block.k), ["Processor", "Installed RAM", "Storage"]);
});

test("sentences are not cut at abbreviations, decimals or model numbers", () => {
  assert.deepEqual(Text.sentences("Works well. Battery is ok (approx. 80% left). See item No. 5 for 15.6 in. screens! Thanks"), [
    "Works well.", "Battery is ok (approx. 80% left).", "See item No. 5 for 15.6 in. screens!", "Thanks"
  ]);
  assert.equal(Text.mapSentences("One. Two | Three · Four", value => value.toUpperCase()), "ONE. TWO | THREE · FOUR");
});

test("blocks from the frame are validated before use", () => {
  const dirty = [
    { t: "script", x: "alert(1)" }, { t: "p", x: 5 }, { t: "p", x: "ok", onclick: "x", d: 99 }, null, "text",
    { t: "kv", k: "", x: "value" }, { t: "row", c: ["a", { b: 1 }, "c"] }, { t: "li", x: "item", n: "<b>", m: "evil" }, { t: "gap", x: "y" }
  ];
  assert.deepEqual(Text.sanitize(dirty), [
    { t: "p", x: "ok", d: 4 }, { t: "p", x: "value" }, { t: "row", c: ["a", "", "c"] }, { t: "li", x: "item" }, { t: "gap" }
  ]);
  assert.deepEqual(Text.sanitize("text"), []);
  assert.equal(Text.sanitize(Array.from({ length: 5000 }, () => ({ t: "p", x: "line" }))).length, 3000);
});
