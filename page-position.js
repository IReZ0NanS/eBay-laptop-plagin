// Runs before the page is drawn. After a reload the page appears at the place where it was left:
// the scroll position is set while the page is still loading, not after it has been shown at the top.
(function initEbayLaptopPagePosition(global) {
  "use strict";

  // The second copy of this script, see core.js.
  if (global.EbayLaptopPagePosition) return;

  const Core = global.EbayLaptopCore;
  const RECORD_KEY = "ebay-laptop-helper:position";
  const FILTERED_ATTRIBUTE = "data-ebay-helper-filtered";
  const REVEAL_CLASS = "ebay-helper-reveal-filtered";
  const LISTING_SELECTOR = "li.s-card, li.su-grid__item, li.s-item, li.brwrvr__item-card, .s-card";
  const MAX_ANCHORS = 14;
  const MAX_HIDDEN = 40;
  // Neighbouring anchors that moved by about the same distance moved together.
  const SAME_SHIFT_PX = 40;
  // The page is never kept invisible longer than this, whatever happens.
  const CONCEAL_LIMIT = 2500;
  const PLACE_INTERVAL = 40;
  const CHECK_INTERVAL = 100;
  // Corrections end when nothing has moved for this long after loading.
  const QUIET_TIME = 1200;
  const RESTORE_LIMIT = 15000;
  const RELOAD_KEYS = new Set(["F5", "Control", "Shift", "Alt", "Meta"]);

  // Anchors are [key, top] pairs, nearest to the top of the window first. Returns how far the
  // content has moved, or null when the anchors are gone or were shuffled (eBay reorders "Best Match").
  function agreedShift(anchors, currentTop) {
    const found = [];
    anchors.forEach(([key, top], order) => {
      const now = currentTop(key);
      if (now !== null) found.push({ order, shift: now - top });
    });
    const needed = Math.min(2, anchors.length);
    if (!needed || found.length < needed) return null;

    found.sort((a, b) => a.shift - b.shift);
    const groups = [];
    for (const item of found) {
      const group = groups[groups.length - 1];
      if (group && item.shift - group[group.length - 1].shift <= SAME_SHIFT_PX) group.push(item);
      else groups.push([item]);
    }
    const nearest = (group) => Math.min(...group.map(item => item.order));
    const best = groups.reduce((a, b) => (b.length > a.length || (b.length === a.length && nearest(b) < nearest(a)) ? b : a));
    if (best.length < needed || best.length * 2 < found.length) return null;
    return best.find(item => item.order === nearest(best)).shift;
  }

  function pageAddress() {
    return location.href.split("#")[0];
  }

  function readRecord() {
    try {
      const record = JSON.parse(sessionStorage.getItem(RECORD_KEY));
      return record && record.url === pageAddress() && Number.isFinite(record.y) && Array.isArray(record.anchors) ? record : null;
    } catch {
      return null;
    }
  }

  function writeRecord(record) {
    try {
      if (record) sessionStorage.setItem(RECORD_KEY, JSON.stringify(record));
      else sessionStorage.removeItem(RECORD_KEY);
    } catch {
      // Without session storage Chrome restores the position in its own way.
    }
  }

  // A listing is found by its number, any other place by the id of its element.
  function anchorElement(key) {
    if (key.startsWith("#")) return document.getElementById(key.slice(1));
    const link = document.querySelector(`a[href*="${key}"]`);
    return link && (link.closest(LISTING_SELECTOR) || link);
  }

  function documentTop(key) {
    const element = anchorElement(key);
    return element?.getClientRects().length ? element.getBoundingClientRect().top + scrollY : null;
  }

  function isVisible(rect) {
    return rect.height > 0 && rect.bottom > 0 && rect.top < innerHeight;
  }

  function listingKeys() {
    const keys = new Set();
    for (const link of document.querySelectorAll("a[href*='/itm/'], a[href*='itemid=' i]")) {
      if (isVisible(link.getBoundingClientRect())) keys.add(Core.extractItemId(link.href));
    }
    keys.delete(null);
    return Array.from(keys);
  }

  // eBay's header sticks to the window. It is always "in place", so it says nothing about the page.
  function isPinned(element) {
    for (let parent = element; parent && parent !== document.body; parent = parent.parentElement) {
      if (/fixed|sticky/.test(getComputedStyle(parent).position)) return true;
    }
    return false;
  }

  function elementKeys() {
    const nearest = Array.from(document.querySelectorAll("[id]"))
      // "nid-" ids are generated anew on every load.
      .filter(element => element.id && !element.id.startsWith("nid-") && !element.closest("[data-ebay-helper-owned]"))
      .map(element => ({ element, rect: element.getBoundingClientRect() }))
      .filter(({ rect }) => rect.height > 0 && rect.width > 0 && Math.abs(rect.top) <= innerHeight)
      .sort((a, b) => Math.abs(a.rect.top) - Math.abs(b.rect.top));
    const keys = [];
    for (const { element } of nearest) {
      if (keys.length >= MAX_ANCHORS) break;
      if (!isPinned(element)) keys.push(`#${element.id}`);
    }
    return keys;
  }

  function collectAnchors() {
    // Listings next to a product are a random selection, so only lists are tied to listings.
    const listings = Core.pageKind(location.pathname) === "list" ? listingKeys() : [];
    const keys = listings.length ? listings : elementKeys();
    return keys
      .map(key => [key, documentTop(key)])
      .filter(([, top]) => top !== null)
      // A listing cut by the top edge comes after the ones that are fully in view.
      .sort((a, b) => {
        const [first, second] = [a[1] - scrollY, b[1] - scrollY];
        return (first < 0) - (second < 0) || Math.abs(first) - Math.abs(second);
      })
      .slice(0, MAX_ANCHORS)
      .map(([key, top]) => [key, Math.round(top * 10) / 10]);
  }

  // Listings the filter had hidden in view and right below it. They are hidden again at once,
  // so the page does not have to wait for the scan of the whole list.
  function collectHidden(anchors) {
    if (!anchors.length || document.documentElement.classList.contains(REVEAL_CLASS)) return [];
    const first = anchors
      .map(([key]) => anchorElement(key))
      .reduce((a, b) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_PRECEDING ? b : a));
    const keys = [];
    for (const element of document.querySelectorAll(`[${FILTERED_ATTRIBUTE}]`)) {
      if (keys.length >= MAX_HIDDEN) break;
      if (!(first.compareDocumentPosition(element) & Node.DOCUMENT_POSITION_FOLLOWING)) continue;
      const key = Core.extractItemId(element.querySelector("a[href*='/itm/']")?.href);
      if (key && anchorElement(key) === element) keys.push(key);
    }
    return keys;
  }

  function restore(record) {
    const root = document.documentElement;
    const hidden = new Set(Array.isArray(record.hidden) ? record.hidden : []);
    const startedAt = performance.now();
    let concealed = true;
    let following = true;
    let scanned = false;
    let loadedAt = 0;
    let visibleSince = document.hidden ? 0 : startedAt;
    let movedAt = startedAt;
    let placedAt = 0;
    let observedBody = null;
    let timer = null;

    const previousRestoration = history.scrollRestoration;
    history.scrollRestoration = "manual";
    // The page is as tall as before from the start, so there is somewhere to scroll to.
    reserve(record.height);
    root.style.setProperty("visibility", "hidden", "important");
    // Chrome keeps the old picture on the screen while the new page waits for this element.
    const curtain = document.createElement("link");
    curtain.rel = "expect";
    curtain.setAttribute("blocking", "render");
    curtain.href = "#ebay-laptop-helper-curtain";
    root.append(curtain);

    function reserve(height) {
      root.style.setProperty("min-height", `${Math.ceil(height)}px`, "important");
    }

    // Only until the first scan: it checks the current price of every listing itself.
    function hideAgain() {
      if (scanned || !hidden.size) return;
      const selector = Array.from(hidden, key => `a[href*="${key}"]`).join(",");
      for (const link of document.querySelectorAll(selector)) {
        const key = Core.extractItemId(link.href);
        if (hidden.delete(key)) anchorElement(key).setAttribute(FILTERED_ATTRIBUTE, "");
      }
    }

    function place() {
      placedAt = performance.now();
      hideAgain();
      const shift = agreedShift(record.anchors, documentTop);
      const target = Math.max(0, record.y + (shift || 0));
      if (root.scrollHeight < target + innerHeight) reserve(target + innerHeight);
      if (Math.abs(scrollY - target) > 0.75) {
        const before = scrollY;
        global.scrollTo({ left: record.x, top: target, behavior: "instant" });
        if (scrollY !== before) movedAt = performance.now();
      }
      return shift !== null;
    }

    function reveal() {
      concealed = false;
      curtain.remove();
      root.style.removeProperty("visibility");
    }

    function update() {
      if (!following) return;
      const placed = place();
      if (concealed && (placed || document.readyState !== "loading")) reveal();
    }

    function onChange() {
      if (document.body && observedBody !== document.body) {
        observedBody = document.body;
        resizes.observe(observedBody);
      }
      // While the page is still arriving there is no hurry; later every change is corrected before it is drawn.
      const arriving = concealed && document.readyState === "loading";
      if (!arriving || performance.now() - placedAt >= PLACE_INTERVAL) update();
    }

    function check() {
      const now = performance.now();
      if (!loadedAt && document.readyState === "complete") loadedAt = now;
      if (document.hidden) {
        visibleSince = 0;
        return;
      }
      if (!visibleSince) visibleSince = now;
      if (concealed) {
        update();
        if (concealed && now - startedAt > CONCEAL_LIMIT) reveal();
      }
      const quietSince = Math.max(loadedAt, movedAt, visibleSince);
      const settled = loadedAt && now - quietSince > QUIET_TIME && (scanned || now - quietSince > QUIET_TIME * 3);
      if (following ? settled || now - visibleSince > RESTORE_LIMIT : loadedAt) finish();
    }

    // As soon as the person scrolls or clicks, the page is theirs. Pressing reload is not that.
    function onUserInput(event) {
      if (concealed || !event.isTrusted) return;
      if (event.type === "keydown" && (RELOAD_KEYS.has(event.key) || (event.code === "KeyR" && (event.ctrlKey || event.metaKey)))) return;
      following = false;
      disconnect();
    }

    const mutations = new MutationObserver(onChange);
    const resizes = new ResizeObserver(onChange);
    const inputEvents = ["wheel", "touchstart", "pointerdown", "keydown"];

    function disconnect() {
      document.removeEventListener("readystatechange", onChange);
      mutations.disconnect();
      resizes.disconnect();
      inputEvents.forEach(type => global.removeEventListener(type, onUserInput, true));
    }

    function finish() {
      if (following) place();
      clearInterval(timer);
      disconnect();
      if (concealed) reveal();
      root.style.removeProperty("min-height");
      history.scrollRestoration = previousRestoration;
      restoration = null;
    }

    mutations.observe(document, { childList: true, subtree: true, attributes: true, attributeFilter: [FILTERED_ATTRIBUTE] });
    document.addEventListener("readystatechange", onChange);
    inputEvents.forEach(type => global.addEventListener(type, onUserInput, { capture: true, passive: true }));
    timer = setInterval(check, CHECK_INTERVAL);
    update();

    return {
      finish,
      isFollowing: () => following,
      onScanned() {
        scanned = true;
        update();
      }
    };
  }

  // null until the settings are read; then whether the position is remembered on this tab.
  let allowed = null;
  let restoration = null;
  let revealed = false;
  let leaving = false;

  function save() {
    if (allowed === null) return;
    // A reload during a restoration must return to the original place, not to a half-loaded one.
    if (allowed && restoration?.isFollowing()) return;
    if (!allowed || !Core.pageKind(location.pathname)) {
      writeRecord(null);
      return;
    }
    const anchors = scrollY > 0 ? collectAnchors() : [];
    writeRecord({
      url: pageAddress(),
      x: scrollX,
      y: scrollY,
      height: document.documentElement.scrollHeight,
      hidden: collectHidden(anchors),
      revealed: document.documentElement.classList.contains(REVEAL_CLASS),
      anchors
    });
  }

  function start() {
    const navigation = performance.getEntriesByType("navigation")[0];
    const record = navigation?.type === "reload" ? readRecord() : null;
    if (record) {
      revealed = record.revealed === true;
      // Started late, the page is already on the screen and moving it would only disturb.
      if (record.y > 0 && document.readyState === "loading") restoration = restore(record);
    }

    const allow = (stored) => {
      const settings = Core.sanitizeSettings(stored);
      allowed = settings.enabled && settings.keepPosition;
    };
    chrome.storage.local.get([Core.SETTINGS_KEY], (stored) => allow(stored?.[Core.SETTINGS_KEY]));
    chrome.storage.onChanged.addListener((changes, areaName) => {
      if (areaName === "local" && changes[Core.SETTINGS_KEY]) allow(changes[Core.SETTINGS_KEY].newValue);
    });

    global.addEventListener("pagehide", () => {
      save();
      leaving = true;
      restoration?.finish();
    });
    global.addEventListener("pageshow", () => { leaving = false; });
    // Chrome may discard a background tab without any further notice.
    document.addEventListener("visibilitychange", () => { if (document.hidden && !leaving) save(); });
  }

  global.EbayLaptopPagePosition = Object.freeze({
    agreedShift,
    // Whether the hidden listings were being shown before the reload.
    wasRevealed: () => revealed,
    // The page got its colours, prices and hidden listings.
    notifyScanned: () => restoration?.onScanned()
  });

  if (global.document) start();
})(globalThis);
