// Runs inside eBay's description frame (ebaydesc.com) and hands the seller text to the item page.
(function initEbaySellerDescriptionReader() {
  "use strict";

  if (window.top === window) return;

  const Text = globalThis.EbayLaptopDescriptionText;
  const MESSAGE_TYPE = "EBAY_LAPTOP_HELPER_SELLER_DESCRIPTION";
  const EBAY_ORIGIN = /^https:\/\/(?:[a-z0-9-]+\.)*ebay\.com$/i;
  let sendTimer = null;
  let lastSignature = "";
  let active = true;

  function itemIdFromLocation() {
    const queryMatch = location.href.match(/[?&](?:item|itemid|item_id|_itemid)=([0-9]{9,15})(?:[&#]|$)/i);
    if (queryMatch) return queryMatch[1];
    const pathMatch = location.pathname.match(/(?:^|\/)([0-9]{9,15})(?:[/?#]|$)/);
    return pathMatch ? pathMatch[1] : null;
  }

  function readDescription() {
    const body = document.body;
    if (!body) return null;
    // If the seller's markup breaks the structured reader, the plain text is still delivered.
    try {
      const blocks = Text.fromElement(body);
      if (blocks.length) return { blocks, images: Text.countImages(body) };
    } catch (error) {
      console.warn("eBay Laptop Helper could not read the description structure", error);
    }
    return { blocks: Text.fromText(body.innerText || body.textContent || ""), images: Text.countImages(body) };
  }

  function sendDescription(force = false, requestedOrigin = "") {
    if (!active || document.hidden) return;
    const itemId = itemIdFromLocation();
    const description = itemId && readDescription();
    if (!description) return;
    // An empty description is reported only when nothing more can load.
    if (!description.blocks.length && document.readyState !== "complete") return;

    const signature = `${itemId}|${JSON.stringify(description)}`;
    if (!force && signature === lastSignature) return;

    let targetOrigin;
    try {
      targetOrigin = requestedOrigin || new URL(document.referrer).origin;
    } catch { return; }
    if (!EBAY_ORIGIN.test(targetOrigin)) return;
    window.top.postMessage({ source: "ebay-laptop-helper", type: MESSAGE_TYPE, itemId, ...description }, targetOrigin);
    lastSignature = signature;
  }

  function scheduleSend(delay = 250) {
    if (!active || document.hidden) return;
    if (sendTimer !== null) return;
    sendTimer = setTimeout(() => { sendTimer = null; sendDescription(); }, delay);
  }

  window.addEventListener("message", event => {
    if (event.source !== window.top || event.data?.type !== "EBAY_HELPER_REQUEST_DESCRIPTION") return;
    if (!EBAY_ORIGIN.test(event.origin)) return;
    sendDescription(true, event.origin);
  });

  const observer = new MutationObserver(() => scheduleSend());
  function syncObservation() {
    observer.disconnect?.();
    clearTimeout(sendTimer);
    sendTimer = null;
    if (!active || document.hidden) return;
    observer.observe(document.documentElement, { childList: true, subtree: true, characterData: true });
    scheduleSend(0);
  }

  function applySettings(stored) {
    const settings = stored || {};
    active = settings.enabled !== false && settings.showItemPagePanel !== false;
    syncObservation();
  }

  const storage = globalThis.chrome?.storage;
  if (storage?.local) {
    active = false;
    storage.local.get(["ebayLaptopHelperSettings"], stored => {
      if (!chrome.runtime.lastError) applySettings(stored.ebayLaptopHelperSettings);
    });
    storage.onChanged.addListener((changes, area) => {
      if (area === "local" && changes.ebayLaptopHelperSettings) applySettings(changes.ebayLaptopHelperSettings.newValue);
    });
  } else syncObservation();

  document.addEventListener?.("visibilitychange", syncObservation);
  // Images get their size only after loading, which matters for picture-only descriptions.
  if (document.readyState !== "complete") window.addEventListener("load", () => scheduleSend(0), { once: true });
})();
