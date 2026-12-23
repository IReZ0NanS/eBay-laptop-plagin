(function initEbayLaptopDom(global) {
  "use strict";

  const Core = global.EbayLaptopCore;
  const OWNED_SELECTOR = "[data-ebay-helper-owned='true']";
  const DOCK_ID = "ebay-laptop-helper-dock";

  function normalizedText(element) {
    return String(element?.textContent || "").replace(/\s+/g, " ").trim();
  }

  function isOwned(element) {
    return Boolean(element?.closest?.(OWNED_SELECTOR));
  }

  function metadataCurrency(element, fallbackScope) {
    const scope = element.closest("[itemscope]") || fallbackScope;
    const currency = scope.querySelector("[itemprop='priceCurrency']");
    return String(currency?.getAttribute("content") || currency?.textContent || "").trim().toUpperCase();
  }

  // Reads a USD price from visible text, aria-label or metadata that declares USD.
  function priceFromElement(element, scope) {
    const visibleText = normalizedText(element);
    const ariaText = String(element.getAttribute("aria-label") || "").trim();
    const contentValue = String(element.getAttribute("content") || "").trim();
    const price = Core.parseUsdPrice(visibleText)
      || Core.parseUsdPrice(ariaText)
      || (contentValue && metadataCurrency(element, scope) === "USD" ? Core.parseUsdPrice(`$${contentValue}`) : null);
    return { price, text: visibleText || ariaText || contentValue };
  }

  function shippingInfo(found) {
    return found
      ? { usd: found.shipping.usd, isFree: found.shipping.isFree, known: true }
      : { usd: 0, isFree: false, known: false };
  }

  function createLink(label, href, className, title) {
    const link = document.createElement("a");
    link.className = className;
    if (href) link.href = href;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    link.textContent = label;
    if (title) link.title = title;
    link.addEventListener("click", (event) => event.stopPropagation());
    return link;
  }

  // Badges share one corner of the page and are stacked, so they never cover each other.
  function addToDock(element) {
    let dock = document.getElementById(DOCK_ID);
    if (!dock) {
      dock = document.createElement("div");
      dock.id = DOCK_ID;
      dock.dataset.ebayHelperOwned = "true";
      document.body.append(dock);
    }
    dock.append(element);
  }

  function removeFromDock(element) {
    element?.remove();
    const dock = document.getElementById(DOCK_ID);
    if (dock && !dock.childElementCount) dock.remove();
  }

  global.EbayLaptopDom = Object.freeze({
    OWNED_SELECTOR,
    normalizedText,
    isOwned,
    priceFromElement,
    shippingInfo,
    createLink,
    addToDock,
    removeFromDock
  });
})(globalThis);
