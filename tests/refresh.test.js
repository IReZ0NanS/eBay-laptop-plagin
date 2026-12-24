"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
require("../core.js");
require("../page-position.js");
require("../auto-refresh.js");
const Core = globalThis.EbayLaptopCore;
const { agreedAnchor, isWithinScreen } = globalThis.EbayLaptopPagePosition;
const agreedShift = (anchors, currentTop) => agreedAnchor(anchors, currentTop)?.shift ?? null;
const { formatCountdown, badgeCountdown, refreshDelay } = globalThis.EbayLaptopAutoRefresh;

const tops = (values) => (key) => (key in values ? values[key] : null);

test("position is kept and auto refresh is off by default", () => {
  const settings = Core.sanitizeSettings({});
  assert.equal(settings.keepPosition, true);
  assert.equal(settings.autoRefresh, false);
  assert.equal(settings.autoRefreshItems, false);
  assert.equal(Core.refreshIntervalMs(settings), 5 * 60000);
});

test("the refresh interval cannot go below 10 seconds or hold a broken value", () => {
  const interval = (autoRefreshEvery, autoRefreshUnit) => Core.refreshIntervalMs(Core.sanitizeSettings({ autoRefreshEvery, autoRefreshUnit }));
  assert.equal(interval(10, "s"), 10000);
  assert.equal(interval(9, "s"), 300000);
  assert.equal(interval(2, "m"), 120000);
  assert.equal(interval("15", "m"), 900000);
  assert.equal(interval(0, "m"), 300000);
  assert.equal(interval(-5, "m"), 300000);
  assert.equal(interval("abc", "m"), 300000);
  assert.equal(interval(2.4, "m"), 120000);
  assert.equal(interval(10, "hours"), 600000);
  assert.equal(interval(99999, "m"), 300000);
});

test("lists and product pages are told apart; other eBay pages are left alone", () => {
  assert.equal(Core.pageKind("/sch/i.html"), "list");
  assert.equal(Core.pageKind("/b/PC-Laptops-Netbooks/177/bn_317584"), "list");
  assert.equal(Core.pageKind("/itm/123456789012"), "item");
  assert.equal(Core.pageKind("/viewitem"), "item");
  for (const path of ["/", "/mye/myebay", "/splashui/captcha", "/schedule/", "/pay/checkout"]) assert.equal(Core.pageKind(path), null);
});

test("content that moved as a whole gives one shift, taken from the nearest listing", () => {
  const anchors = [["a", 1000], ["b", 1250], ["c", 1500]];
  assert.equal(agreedShift(anchors, tops({ a: 1000, b: 1250, c: 1500 })), 0);
  assert.equal(agreedShift(anchors, tops({ a: 1520, b: 1770, c: 2020 })), 520);
  // Prices added to the cards below push them a little further.
  assert.equal(agreedShift(anchors, tops({ a: 980, b: 1210, c: 1440 })), -20);
});

test("a sold listing does not spoil the shift, a reshuffled list has none", () => {
  const anchors = [["a", 1000], ["b", 1250], ["c", 1500], ["d", 1750]];
  assert.equal(agreedShift(anchors, tops({ b: 1000, c: 1250, d: 1500 })), -250);
  assert.equal(agreedShift(anchors, tops({ a: 5000, b: 1000, c: 1250, d: 1500 })), -250);
  assert.equal(agreedShift(anchors, tops({ a: 5000, b: 900, c: 12000, d: 3000 })), null);
  assert.equal(agreedShift(anchors, tops({ c: 9000 })), null);
  assert.equal(agreedShift(anchors, tops({})), null);
  assert.equal(agreedShift([], tops({})), null);
  assert.equal(agreedShift([["a", 100]], tops({ a: 130 })), 30);
});

test("a laptop is followed only within one screen of listings", () => {
  assert.equal(isWithinScreen(10, 10, 4), true);
  assert.equal(isWithinScreen(10, 14, 4), true);
  assert.equal(isWithinScreen(10, 6, 4), true);
  assert.equal(isWithinScreen(10, 15, 4), false);
  assert.equal(isWithinScreen(10, -1, 4), false);
  // Places without listings, and records of older versions, have no index.
  assert.equal(isWithinScreen(-1, -1, 4), true);
  assert.equal(isWithinScreen(undefined, 30, undefined), true);
});

test("countdown text", () => {
  assert.equal(formatCountdown(300000), "5:00");
  assert.equal(formatCountdown(61000), "1:01");
  assert.equal(formatCountdown(59001), "1:00");
  assert.equal(formatCountdown(900), "0:01");
  assert.equal(formatCountdown(-5), "0:00");
  assert.equal(formatCountdown(3 * 3600000 + 5 * 60000 + 7000), "3:05:07");
});

test("the countdown on the icon never needs more than four characters", () => {
  assert.equal(badgeCountdown(9200), "10");
  assert.equal(badgeCountdown(59000), "59");
  assert.equal(badgeCountdown(60000), "1:00");
  assert.equal(badgeCountdown(272000), "4:32");
  assert.equal(badgeCountdown(599000), "9:59");
  assert.equal(badgeCountdown(600000), "10м");
  assert.equal(badgeCountdown(99 * 60000), "99м");
  assert.equal(badgeCountdown(180 * 60000), "3г");
  assert.equal(badgeCountdown(1440 * 60000), "24г");
  assert.equal(badgeCountdown(-1), "0");
  for (let seconds = 0; seconds <= 86400; seconds += 7) assert.ok(badgeCountdown(seconds * 1000).length <= 4);
});

test("errors on eBay's side make refreshes rarer, never more frequent", () => {
  const minute = 60000;
  assert.equal(refreshDelay(5 * minute, 0), 5 * minute);
  assert.equal(refreshDelay(30000, 1), 5 * minute);
  assert.equal(refreshDelay(5 * minute, 1), 10 * minute);
  assert.equal(refreshDelay(5 * minute, 4), 60 * minute);
  assert.equal(refreshDelay(180 * minute, 3), 180 * minute);
});
