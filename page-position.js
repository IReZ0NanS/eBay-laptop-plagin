// Runs before the page is drawn. After a reload the page appears at the place where it was left:
// the scroll position is set while the page is still loading, not after it has been shown at the top.
// The place is the one the person scrolled to. Where the page slid by itself is never remembered.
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
  const INPUT_EVENTS = ["wheel", "touchstart", "pointerdown", "keydown"];
  const RELOAD_KEYS = new Set(["F5", "Control", "Shift", "Alt", "Meta"]);

  // Anchors are [key, top, ...] tuples, nearest to the top of the window first. Returns the nearest one that
  // most of them agree with and how far it has moved, or null when the anchors are gone or were shuffled
  // (eBay reorders "Best Match").
  function agreedAnchor(anchors, currentTop) {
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
    const { order, shift } = best.find(item => item.order === nearest(best));
    return { anchor: anchors[order], shift };
  }

  // On a busy search new listings come every few seconds. Following the same laptop then carries the page
  // to its very end, so it is followed only while the list has moved by no more than one screen of listings.
  function isWithinScreen(index, currentIndex, screen) {
    return !(index >= 0) || (currentIndex >= 0 && Math.abs(currentIndex - index) <= screen);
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
    // The same laptop may also be in an advertising row somewhere on the page; its card in the list counts.
    const links = Array.from(document.querySelectorAll(`a[href*="${key}"]`));
    return links.map(link => link.closest(LISTING_SELECTOR)).find(Boolean) || links[0] || null;
  }

  function listingIndex(key) {
    return key.startsWith("#") ? -1 : Array.from(document.querySelectorAll(LISTING_SELECTOR)).indexOf(anchorElement(key));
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
      .map(([key, top]) => [key, Math.round(top * 10) / 10, listingIndex(key)]);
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
    const hadHidden = hidden.size > 0;
    const startedAt = performance.now();
    let concealed = true;
    let reserved = false;
    let reached = false;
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
      reserved = true;
      root.style.setProperty("min-height", `${Math.ceil(height)}px`, "important");
    }

    function release() {
      reserved = false;
      root.style.removeProperty("min-height");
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
      const agreed = agreedAnchor(record.anchors, documentTop);
      const follow = agreed && isWithinScreen(agreed.anchor[2], listingIndex(agreed.anchor[0]), record.screen);
      const target = Math.max(0, record.y + (follow ? agreed.shift : 0));
      if (reserved && root.scrollHeight < target + innerHeight) reserve(target + innerHeight);
      if (Math.abs(scrollY - target) > 0.75) {
        const before = scrollY;
        global.scrollTo({ left: record.x, top: target, behavior: "instant" });
        if (scrollY !== before) movedAt = performance.now();
      }
      restingY = scrollY;
      // A page that is too short for now stops at its end and is moved on when the rest arrives.
      reached = Math.abs(scrollY - target) <= 2;
      if (follow) return true;
      // Hidden listings above change what is seen at this height, so their check is awaited.
      if (hadHidden && !scanned) return false;
      return document.readyState !== "loading" || Boolean(agreed && document.body?.getBoundingClientRect().bottom >= innerHeight);
    }

    function reveal() {
      concealed = false;
      curtain.remove();
      root.style.removeProperty("visibility");
    }

    function update() {
      if (!following) return;
      const ready = place();
      if (concealed && ready) reveal();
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
      if (!following) {
        if (loadedAt) finish();
        return;
      }
      if (settled && reserved) {
        release();
        place();
      }
      if ((settled && reached) || now - visibleSince > RESTORE_LIMIT) finish();
    }

    const mutations = new MutationObserver(onChange);
    const resizes = new ResizeObserver(onChange);

    function disconnect() {
      document.removeEventListener("readystatechange", onChange);
      mutations.disconnect();
      resizes.disconnect();
    }

    function finish() {
      if (following) place();
      clearInterval(timer);
      disconnect();
      if (concealed) reveal();
      release();
      history.scrollRestoration = previousRestoration;
      restoration = null;
    }

    mutations.observe(document, { childList: true, subtree: true, attributes: true, attributeFilter: [FILTERED_ATTRIBUTE] });
    document.addEventListener("readystatechange", onChange);
    timer = setInterval(check, CHECK_INTERVAL);
    update();

    return {
      finish,
      isFollowing: () => following,
      isConcealed: () => concealed,
      // As soon as the person scrolls or clicks, the page is theirs.
      handOver() {
        following = false;
        disconnect();
      },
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
  // The place chosen by the person: null until the page is left for the first time.
  let home = null;
  let touched = false;
  // Where the page rests without the person: late advertising may still push it.
  let restingY = 0;

  function onUserInput(event) {
    if (!event.isTrusted || restoration?.isConcealed()) return;
    // Pressing reload is not scrolling.
    if (event.type === "keydown" && (RELOAD_KEYS.has(event.key) || (event.code === "KeyR" && (event.ctrlKey || event.metaKey)))) return;
    touched = true;
    restoration?.handOver();
  }

  function currentPlace(showsHidden) {
    const anchors = scrollY > 0 ? collectAnchors() : [];
    return { x: scrollX, y: scrollY, anchors, screen: Math.max(3, anchors.length), revealed: showsHidden };
  }

  function save() {
    if (allowed === null) return;
    // A reload during a restoration must return to the original place, not to a half-loaded one.
    if (allowed && restoration?.isFollowing()) return;
    if (!allowed || !Core.pageKind(location.pathname)) {
      writeRecord(null);
      return;
    }
    const showsHidden = document.documentElement.classList.contains(REVEAL_CLASS);
    const here = currentPlace(showsHidden);
    const scrolled = touched && Math.abs(scrollY - restingY) > 4;
    // Without the person the old place stays, even if this page came too short or its listings have moved on.
    if (!home || home.url !== pageAddress() || scrolled || home.place.revealed !== showsHidden) home = { url: pageAddress(), place: here };
    writeRecord({ url: home.url, ...home.place, height: document.documentElement.scrollHeight, hidden: collectHidden(here.anchors) });
  }

  function start() {
    const navigation = performance.getEntriesByType("navigation")[0];
    const record = navigation?.type === "reload" ? readRecord() : null;
    if (record) {
      revealed = record.revealed === true;
      const { x, y, anchors, screen } = record;
      home = { url: record.url, place: { x, y, anchors, screen, revealed } };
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

    INPUT_EVENTS.forEach(type => global.addEventListener(type, onUserInput, { capture: true, passive: true }));
    global.addEventListener("scroll", () => { if (!touched) restingY = scrollY; }, { passive: true });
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
    agreedAnchor,
    isWithinScreen,
    // Whether the hidden listings were being shown before the reload.
    wasRevealed: () => revealed,
    // The page got its colours, prices and hidden listings.
    notifyScanned: () => restoration?.onScanned()
  });

  if (global.document) start();
})(globalThis);
