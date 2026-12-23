(function initEbayLaptopItemPanel(global) {
  "use strict";

  const Core = global.EbayLaptopCore;
  const Dom = global.EbayLaptopDom;
  const Inspection = global.EbayLaptopInspection;
  const Translation = global.EbayLaptopTranslation;
  const DescriptionText = global.EbayLaptopDescriptionText;
  const View = global.EbayLaptopDescriptionView;
  const { element, button } = View;

  const PANEL_ID = "ebay-laptop-helper-item-panel";
  const DESCRIPTION_MESSAGE_TYPE = "EBAY_LAPTOP_HELPER_SELLER_DESCRIPTION";
  const MAX_CACHED_ITEMS = 10;
  const DESCRIPTION_REQUEST_INTERVAL = 2000;

  const TITLE_SELECTORS = [
    "[data-testid='x-item-title'] h1",
    "h1.x-item-title__mainTitle",
    ".x-item-title__mainTitle",
    "h1[itemprop='name']",
    "#mainContent h1",
    "main h1"
  ];

  // Listings in EUR/GBP show eBay's own USD conversion in .x-price-approx.
  const APPROX_PRICE_SELECTOR = ".x-price-approx, [data-testid='x-price-approx']";
  const PRICE_SELECTORS = [
    ".x-price-primary span.ux-textspans",
    ".x-price-primary",
    "[data-testid='x-price-primary']",
    "[data-testid*='price-primary']",
    "[data-testid='x-bin-price']",
    ".x-bin-price__display-price",
    ".x-price-section [itemprop='price']",
    "#mainContent [itemprop='price']",
    "main [itemprop='price']",
    ".x-price-approx__price",
    "[data-testid='x-price-approx']"
  ];

  const PANEL_ANCHOR_SELECTOR = [
    ".x-price-section",
    ".x-price-primary",
    ".x-buybox__price-section",
    "[data-testid='x-price-primary']",
    "[data-testid*='price-primary']",
    APPROX_PRICE_SELECTOR
  ].join(",");

  const SHIPPING_SELECTORS = [
    ".ux-labels-values--shipping",
    ".ux-labels-values--delivery",
    ".x-shipping-minview",
    ".ux-layout-section__item--shipping",
    "[data-testid*='shipping']",
    "[data-testid*='delivery']",
    "#mainContent [class*='shipping']",
    "#mainContent [class*='Shipping']"
  ];

  const DESCRIPTION_SELECTORS = [
    "[data-testid='x-item-description']",
    "[data-testid*='item-description']",
    ".x-item-description",
    ".d-item-description",
    "#desc_div"
  ];

  const SPECIFICS_SELECTOR = "#viTabs_0_is, .x-about-this-item, .ux-layout-section-evo__item--itemSpecifics, .ux-layout-section__item--itemSpecifics, [data-testid='ux-layout-section-evo__item--itemSpecifics']";

  function currentItemPageId() {
    const looksLikeItemPage = /\/itm\//i.test(location.pathname)
      || /[?&](?:item|itemid|item_id|_itemid)=/i.test(location.search);
    return looksLikeItemPage ? Core.extractItemId(location.href) : null;
  }

  function firstMatch(selectors, limit, read) {
    for (const selector of selectors) {
      const candidates = Array.from(document.querySelectorAll(selector)).slice(0, limit);
      for (const element of candidates) {
        if (Dom.isOwned(element)) continue;
        const found = read(element);
        if (found) return found;
      }
    }
    return null;
  }

  function findTitle() {
    return firstMatch(TITLE_SELECTORS, 8, (element) => {
      const text = Core.cleanTitle(Dom.normalizedText(element).replace(/^Details\s+about\s+/i, ""));
      return text.length >= 4 && text.length <= 500 && !/^shop\s+on\s+ebay$/i.test(text) ? { element, text } : null;
    });
  }

  function findPrice() {
    return firstMatch(PRICE_SELECTORS, 12, (element) => {
      const { price } = Dom.priceFromElement(element, document);
      if (!price) return null;
      const approximate = Boolean(element.closest(APPROX_PRICE_SELECTOR));
      const sellerPrice = approximate
        ? Dom.normalizedText(document.querySelector(".x-price-primary__price") || document.querySelector(".x-price-primary"))
        : "";
      return { element, price, approximate, sellerPrice };
    });
  }

  function findShipping() {
    return firstMatch(SHIPPING_SELECTORS, 30, (element) => {
      const text = Dom.normalizedText(element);
      if (!text || text.length > 500) return null;
      const shipping = Core.parseShippingUsd(text);
      return shipping ? { element, shipping } : null;
    });
  }

  // Read only when no shipping price was found: eBay says why.
  function findShippingRestriction() {
    return firstMatch([".ux-labels-values--shipping", ".ux-labels-values--deliverto"], 4, element => Core.parseShippingRestriction(Dom.normalizedText(element)));
  }

  // Reads the seller text placed directly on the item page; modern listings keep it in a frame instead.
  function readInlineDescription() {
    let best = null;
    const seen = new Set();
    for (const element of document.querySelectorAll(DESCRIPTION_SELECTORS.join(","))) {
      if (seen.size >= 12) break;
      if (seen.has(element) || Dom.isOwned(element)) continue;
      seen.add(element);
      const length = Dom.normalizedText(element).length;
      if (length > (best?.length || 0)) best = { element, length };
    }
    return best ? DescriptionText.fromElement(best.element) : [];
  }

  function inlineDescriptionKey() {
    const elements = Array.from(document.querySelectorAll(DESCRIPTION_SELECTORS.join(","))).slice(0, 12);
    return Core.stableHash(elements.map(element => element.textContent || "").join("|"));
  }

  // Value of an item-specifics row without eBay's help bubbles, buttons and shortened duplicates.
  function specificValue(cell) {
    const copy = cell.cloneNode(true);
    const full = Array.from(copy.querySelectorAll("[data-testid='text']")).map(Dom.normalizedText).sort((first, second) => second.length - first.length)[0];
    if (full) return full;
    copy.querySelectorAll(".ux-bubble-help, [role='tooltip'], .clipped, button").forEach(element => element.remove());
    return Dom.normalizedText(copy);
  }

  // Returns eBay's structured fields and, separately, the seller notes.
  function readSpecifics() {
    const sections = Array.from(document.querySelectorAll(SPECIFICS_SELECTOR));
    const labels = new Set(sections.flatMap(section => Array.from(section.querySelectorAll("dl dt"))));
    const rows = [];
    let notes = "";
    for (const label of labels) {
      const cell = label.nextElementSibling;
      if (cell?.tagName !== "DD") continue;
      const name = Dom.normalizedText(label).replace(/\s*:$/, "");
      const value = specificValue(cell);
      if (!name || !value) continue;
      if (/^seller notes$/i.test(name)) notes = value.replace(/^[“"]|[”"]$/g, "").trim();
      else rows.push(`${name}: ${value}`);
    }
    if (!labels.size) return { text: sections.map(section => section.innerText || section.textContent || "").join("\n"), notes };
    return { text: rows.join("\n"), notes };
  }

  // eBay's own return terms matter only when the seller refuses returns.
  function readReturnTerms() {
    const text = Dom.normalizedText(document.querySelector(".ux-labels-values--returns"));
    return /\b(?:does not accept returns|no returns|returns not accepted)\b/i.test(text) ? "Seller does not accept returns" : "";
  }

  // A listing with a RAM/SSD selector has no single configuration to compare.
  function hasVariations() {
    return Boolean(document.querySelector(".x-msku-evo, .x-msku__select-box, .x-sku, [data-testid='x-msku'], [data-testid='x-sku']"));
  }

  function isTrustedDescriptionOrigin(origin) {
    try {
      const url = new URL(origin);
      const hostname = url.hostname.toLocaleLowerCase();
      return url.protocol === "https:" && (hostname === "ebaydesc.com" || hostname.endsWith(".ebaydesc.com"));
    } catch {
      return false;
    }
  }

  const ERROR_MESSAGES = {
    "api-unavailable": "Вбудований перекладач недоступний у цьому браузері або контексті сторінки. Перевірте оновлення Chrome; оригінал опису залишився.",
    "language-pair-unavailable": "Chrome не вміє перекладати з мови цього опису на українську на цьому комп'ютері."
  };

  function translationErrorMessage(error) {
    return ERROR_MESSAGES[error?.code] || "Не вдалося перекласти опис. Оригінал залишився без змін — спробуйте ще раз.";
  }

  // Ukrainian plural: forms are [1 факт, 2 факти, 5 фактів].
  function plural(count, [one, few, many]) {
    const mod10 = count % 10;
    const mod100 = count % 100;
    if (mod10 === 1 && mod100 !== 11) return `${count} ${one}`;
    if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return `${count} ${few}`;
    return `${count} ${many}`;
  }

  // One value is a line of text, several values are a list.
  function appendRow(container, label, values, extraClass = "") {
    const list = Array.isArray(values) ? values : [values];
    const row = element("div", `ebay-helper-item-row${extraClass ? ` ${extraClass}` : ""}`);
    const value = element("div", "ebay-helper-item-row-value");
    if (list.length === 1) value.textContent = list[0];
    else for (const text of list) value.append(element("div", "ebay-helper-item-row-entry", text));
    row.append(element("div", "ebay-helper-item-row-label", label), value);
    container.append(row);
  }

  function appendNotice(container, text, extraClass = "") {
    const notice = element("div", `ebay-helper-item-notice${extraClass ? ` ${extraClass}` : ""}`, text);
    container.append(notice);
    return notice;
  }

  function createSection(section, summaryText) {
    const details = element("details", "ebay-helper-review");
    details.dataset.section = section;
    details.append(element("summary", "", summaryText));
    return details;
  }

  const TIER_LABELS = { green: "Зелена зона", yellow: "Жовта зона", red: "Червона зона" };
  const CHECK_ICONS = { good: "✓", partial: "✓", warn: "!", bad: "✕", unknown: "?" };
  const VISIBLE_WARNINGS = 4;

  function create({ getSettings, requestScan }) {
    // itemId -> { blocks, images, signature, fromFrame }
    const descriptions = new Map();
    // itemId -> { signature, translate, complete, failed }; the shown mode and a running job are separate.
    const translations = new Map();
    const translationModes = new Map();
    const translationJobs = new Map();
    const autoTranslated = new Set();
    let analysisCache = { key: "", value: null };
    let inlineCache = { key: "" };
    let lastDescriptionRequest = 0;
    let currentResult = null;

    const reader = View.createReader({
      onTranslate: itemId => { if (currentResult?.itemId === itemId) void translate(currentResult); }
    });

    function forgetTranslation(itemId) {
      translations.delete(itemId);
      translationModes.delete(itemId);
      translationJobs.delete(itemId);
      autoTranslated.delete(itemId);
    }

    function rememberDescription(itemId, description) {
      const text = DescriptionText.toText(description.blocks);
      const signature = `${text.length}|${Core.stableHash(text)}|${description.images}`;
      const previous = descriptions.get(itemId);
      descriptions.set(itemId, { ...description, signature });
      while (descriptions.size > MAX_CACHED_ITEMS) {
        const oldest = descriptions.keys().next().value;
        descriptions.delete(oldest);
        forgetTranslation(oldest);
      }
      if (previous && previous.signature !== signature) forgetTranslation(itemId);
      return previous?.signature !== signature;
    }

    function descriptionForItem(itemId) {
      const cached = descriptions.get(itemId);
      if (cached?.fromFrame) return cached;
      const key = `${itemId}|${inlineDescriptionKey()}`;
      if (inlineCache.key !== key) {
        inlineCache = { key };
        const blocks = readInlineDescription();
        if (blocks.length) rememberDescription(itemId, { blocks, images: 0, fromFrame: false });
      }
      return descriptions.get(itemId) || null;
    }

    function receiveSellerDescription(event) {
      const settings = getSettings();
      if (!settings.enabled || !settings.showItemPagePanel) return;
      const data = event.data;
      if (!isTrustedDescriptionOrigin(event.origin)) return;
      if (!Array.from(document.querySelectorAll("iframe")).some(frame => frame.contentWindow === event.source)) return;
      if (!data || data.source !== "ebay-laptop-helper" || data.type !== DESCRIPTION_MESSAGE_TYPE) return;

      const itemId = String(data.itemId || "");
      if (!/^[0-9]{9,15}$/.test(itemId) || itemId !== currentItemPageId()) return;
      const images = Math.min(99, Math.max(0, Math.floor(Number(data.images)) || 0));
      const wasFrame = descriptions.get(itemId)?.fromFrame;
      const changed = rememberDescription(itemId, { blocks: DescriptionText.sanitize(data.blocks), images, fromFrame: true });
      if (changed || !wasFrame) requestScan(0);
    }

    window.addEventListener("message", receiveSellerDescription);

    function requestDescription(itemId) {
      const now = Date.now();
      if (!getSettings().showItemPagePanel || descriptions.get(itemId)?.fromFrame || now - lastDescriptionRequest <= DESCRIPTION_REQUEST_INTERVAL) return;
      lastDescriptionRequest = now;
      document.querySelectorAll("iframe").forEach(frame => {
        try {
          const origin = new URL(frame.src).origin;
          if (!isTrustedDescriptionOrigin(origin)) return;
          // eBay loads this frame only after scrolling to it; the panel needs the text right away.
          if (frame.loading === "lazy") frame.loading = "eager";
          // The frame's src is its destination, not necessarily its current origin:
          // a lazy/loading frame can still be about:blank (inheriting ebay.com).
          // This data-free request may cross that transition. Responses remain
          // restricted to ebaydesc.com, this frame's window and the current item ID.
          frame.contentWindow?.postMessage({ type: "EBAY_HELPER_REQUEST_DESCRIPTION" }, "*");
        } catch {}
      });
    }

    // The page is scanned often, the analysis runs only when its input changes.
    function analyse(title, description) {
      const specifics = readSpecifics();
      const returns = readReturnTerms();
      const variations = hasVariations();
      const key = JSON.stringify([title, specifics, returns, variations, description?.signature || ""]);
      if (analysisCache.key !== key) {
        const blocks = description?.blocks || [];
        analysisCache = {
          key,
          value: {
            id: Core.stableHash(key),
            notes: specifics.notes,
            info: Inspection.sellerInfo(blocks),
            inspection: Inspection.inspect([
              { kind: "title", label: "Назва", text: title },
              { kind: "specifics", label: "Характеристики eBay", text: specifics.text },
              { kind: "notes", label: "Нотатки продавця", text: specifics.notes },
              { kind: "description", label: "Опис продавця", text: DescriptionText.toText(blocks), blocks },
              { kind: "terms", label: "Умови eBay", text: returns }
            ], { variations })
          }
        };
      }
      return analysisCache.value;
    }

    function collect(itemId) {
      const titleResult = findTitle();
      const priceResult = findPrice();
      if (!titleResult || !priceResult) return null;

      const description = descriptionForItem(itemId);
      const shipping = Dom.shippingInfo(findShipping());
      if (!shipping.known) shipping.restriction = findShippingRestriction();
      return {
        itemId,
        title: titleResult.text,
        price: priceResult.price,
        priceElement: priceResult.element,
        approximatePrice: priceResult.approximate,
        sellerPrice: priceResult.sellerPrice,
        shipping,
        description,
        analysis: analyse(titleResult.text, description)
      };
    }

    /* ---------- Translation ---------- */

    function sourceKey(result) {
      return `${result.description?.signature || ""}|${result.analysis.id}`;
    }

    function translationView(result) {
      const key = sourceKey(result);
      const cached = translations.get(result.itemId);
      const valid = cached?.key === key ? cached : null;
      const job = translationJobs.get(result.itemId);
      const shown = translationModes.get(result.itemId) === "translated" && Boolean(valid);
      return {
        available: valid,
        translated: shown,
        translate: shown ? valid.translate : value => value,
        job: job?.key === key ? job : null
      };
    }

    function marksOf(result) {
      const marks = new Map();
      for (const item of result.analysis.inspection.attention) {
        const index = item.evidence?.block;
        if (Number.isInteger(index) && marks.get(index) !== "bad") marks.set(index, item.status);
      }
      return marks;
    }

    // Short facts come first, so the useful part is readable while a long description is still in progress.
    function factTexts(result) {
      const { info, inspection, notes } = result.analysis;
      return [
        ...inspection.attention.flatMap(item => [item.evidence?.label, item.evidence?.quote]),
        ...info.condition, ...info.battery, ...info.power, ...info.included, ...info.notIncluded,
        ...info.specs.map(spec => spec.value),
        notes
      ].filter(Boolean);
    }

    function descriptionTexts(result) {
      return (result.description?.blocks || []).flatMap(block => (block.t === "gap" ? [] : block.t === "row" ? block.c : [block.k, block.x])).filter(Boolean);
    }

    // Progress changes many times a second, so it only touches the visible labels.
    function showProgress(itemId, job, message) {
      job.message = message;
      if (translationJobs.get(itemId) !== job) return;
      const label = document.querySelector(`#${PANEL_ID} .ebay-helper-translation-toggle`);
      if (label && label.textContent !== message) label.textContent = message;
      reader.showStatus(message);
    }

    function isTranslatable(result) {
      return Boolean(result.description?.blocks.length || result.analysis.notes);
    }

    async function translate(result) {
      const itemId = result.itemId;
      const key = sourceKey(result);
      const running = translationJobs.get(itemId);
      if (running?.key === key && running.state === "loading") return;

      const facts = factTexts(result);
      const texts = descriptionTexts(result);
      const job = { key, state: "loading", message: "Готую перекладач…" };
      const isCurrent = () => itemId === currentItemPageId() && translationJobs.get(itemId) === job;
      const options = label => ({
        language: Translation.detectLanguage(texts.concat(facts).join("\n")),
        isCancelled: () => !isCurrent(),
        onDownload: loaded => showProgress(itemId, job, `Завантаження мови ${Math.max(0, Math.min(100, Math.round(loaded * 100)))}%`),
        onProgress: ({ completed, total }) => { if (total) showProgress(itemId, job, `${label} ${completed}/${total}`); }
      });
      translationJobs.set(itemId, job);
      requestScan(0);

      try {
        const first = await Translation.translateTexts(facts, options("Факти"));
        if (!isCurrent()) return;
        translations.set(itemId, { key, translate: first.translate, stage: "facts", failed: first.failed });
        translationModes.set(itemId, "translated");
        requestScan(0);

        const full = await Translation.translateTexts(texts.concat(facts), options("Опис"));
        if (!isCurrent()) return;
        translations.set(itemId, { key, translate: full.translate, stage: "full", failed: full.failed });
        translationJobs.delete(itemId);
      } catch (error) {
        console.warn("eBay Laptop Helper translation failed", error);
        if (!isCurrent()) return;
        // Facts that are already translated stay available.
        if (!translations.has(itemId)) translationModes.set(itemId, "original");
        translationJobs.set(itemId, { key, state: "error", message: translationErrorMessage(error) });
      }
      requestScan(0);
    }

    function toggleTranslation(result) {
      const cached = translationView(result).available;
      if (!cached || cached.stage !== "full") {
        void translate(result);
        return;
      }
      translationModes.set(result.itemId, translationModes.get(result.itemId) === "translated" ? "original" : "translated");
      requestScan(0);
    }

    // An inline text can be a fragment while the description frame is still loading.
    function isDescriptionFinal(description) {
      return Boolean(description) && (description.fromFrame || !document.querySelector("iframe[src*='ebaydesc.com']"));
    }

    // Runs once per item and only when the language pack is already on this computer.
    async function autoTranslate(result) {
      if (!getSettings().autoTranslate || !isDescriptionFinal(result.description) || !isTranslatable(result) || autoTranslated.has(result.itemId)) return;
      autoTranslated.add(result.itemId);
      const language = Translation.detectLanguage(descriptionTexts(result).join("\n")) || "en";
      if (language === Translation.TARGET_LANGUAGE || !await Translation.isReady(language)) return;
      if (currentResult?.itemId === result.itemId && !translationView(currentResult).available) void translate(currentResult);
    }

    function translationButton(result, view) {
      const node = button("", "ebay-helper-button ebay-helper-translation-toggle");
      const loading = view.job?.state === "loading";
      node.setAttribute("aria-pressed", String(view.translated));
      node.disabled = loading;
      node.textContent = loading ? view.job.message : view.translated ? "Оригінал" : "Перекласти";
      node.title = view.translated
        ? "Повернути опис продавця мовою оригіналу"
        : "Перекласти факти й повний опис продавця українською за допомогою Chrome";
      node.addEventListener("click", (event) => {
        event.stopPropagation();
        toggleTranslation(result);
      });
      return node;
    }

    /* ---------- Panel ---------- */

    function appendHeader(panel, result, settings, tier) {
      const header = element("div", "ebay-helper-item-header");
      if (settings.showConvertedPrice) {
        const total = element("div", "ebay-helper-item-total", Core.formatConvertedPrice(result.price, settings, result.shipping.usd));
        total.title = Core.formulaTitle(settings);
        header.append(total);
      } else {
        header.append(element("div", "ebay-helper-item-brand", "eBay Laptop Helper"));
      }
      const tierBadge = element("span", "ebay-helper-item-tier", TIER_LABELS[tier]);
      tierBadge.title = tier === "green"
        ? `Повна ціна до ${Core.formatUah(settings.greenMaxUah)}`
        : tier === "yellow"
          ? `Повна ціна до ${Core.formatUah(settings.yellowMaxUah)}`
          : `Повна ціна вище ${Core.formatUah(settings.yellowMaxUah)}`;
      header.append(tierBadge);
      panel.append(header);

      if (!settings.showConvertedPrice) return;
      const usdPrice = `${result.approximatePrice ? "≈ " : ""}${Core.formatUsdPrice(result.price)}`;
      const sellerPrice = result.sellerPrice ? ` (ціна продавця ${result.sellerPrice})` : "";
      const shipping = Core.shippingLabel(result.shipping, "доставку не знайдено, враховано $0");
      const breakdown = element("div", "ebay-helper-item-breakdown", `${usdPrice}${sellerPrice} + ${shipping}`);
      breakdown.title = `${Core.formulaTitle(settings)}${result.shipping.known ? "" : ". Перевірте доставку вручну: eBay міг ще не показати її для вашої адреси."}`;
      if (!result.shipping.known) breakdown.dataset.warning = "true";
      panel.append(breakdown);
    }

    function chip(text, kind, title) {
      const node = element("span", "ebay-helper-chip", text);
      node.dataset.kind = kind;
      node.title = title;
      return node;
    }

    function appendKeywordSignals(panel, preferred, excluded) {
      if (!preferred && !excluded) return;
      const signals = element("div", "ebay-helper-chips");
      if (preferred) signals.append(chip("✓ Бажане слово", "preferred", "У назві є слово зі списку бажаних"));
      if (excluded) signals.append(chip("! Небажане слово", "excluded", "У назві є слово зі списку небажаних"));
      panel.append(signals);
    }

    function appendActions(panel, result, settings, view) {
      const actions = element("div", "ebay-helper-item-actions");
      const olxQuery = Core.buildOlxSearchQuery(result.title);
      actions.append(Dom.createLink(
        "OLX",
        Core.buildOlxSearchUrlFromQuery(olxQuery),
        "ebay-helper-item-action ebay-helper-item-action-olx",
        `Знайти на OLX: ${olxQuery}`
      ));
      if (settings.showSoldSearch) {
        const soldQuery = Core.buildEbaySoldSearchQuery(result.title);
        actions.append(Dom.createLink(
          "Продані на eBay",
          Core.buildEbaySoldSearchUrlFromQuery(soldQuery),
          "ebay-helper-item-action ebay-helper-item-action-sold",
          `Завершені продажі eBay: ${soldQuery}`
        ));
      }
      if (isTranslatable(result)) actions.append(translationButton(result, view));
      panel.append(actions);
      if (view.job?.state === "error") {
        appendNotice(panel, view.job.message, "ebay-helper-translation-error").setAttribute("role", "status");
      } else if (view.translated && view.available.failed && view.available.stage === "full") {
        appendNotice(panel, `Не вдалося перекласти ${plural(view.available.failed, ["речення", "речення", "речень"])} — вони залишилися мовою оригіналу.`);
      }
    }

    function appendAnalogSearch(panel, result, settings) {
      const search = createSection("search", "✎ Змінити запит пошуку");
      search.classList.add("ebay-helper-search");
      const input = element("input");
      input.type = "text";
      input.setAttribute("aria-label", "Запит для пошуку аналогів");
      input.value = Core.buildEbaySoldSearchQuery(result.title);
      const model = button("Лише модель");
      const config = button("Комплектація");
      const olx = Dom.createLink("OLX", "", "ebay-helper-item-action ebay-helper-item-action-olx", "Пошук за введеним запитом");
      const sold = Dom.createLink("SOLD", "", "ebay-helper-item-action ebay-helper-item-action-sold", "Пошук за введеним запитом");
      const update = () => {
        olx.href = Core.buildOlxSearchUrlFromQuery(input.value);
        sold.href = Core.buildEbaySoldSearchUrlFromQuery(input.value);
      };
      input.addEventListener("input", update);
      model.addEventListener("click", () => { input.value = Core.buildOlxSearchQuery(result.title, false); update(); });
      config.addEventListener("click", () => { input.value = Core.buildEbaySoldSearchQuery(result.title); update(); });
      update();
      const presets = element("div", "ebay-helper-inline");
      presets.append(element("span", "ebay-helper-muted", "Підставити:"), model, config);
      const links = element("div", "ebay-helper-inline");
      links.append(olx);
      if (settings.showSoldSearch) links.append(sold);
      search.append(presets, input, links);
      panel.append(search);
    }

    function quoteOf(evidence, translateText) {
      if (!evidence) return "";
      return evidence.label ? `${translateText(evidence.label)}: ${translateText(evidence.quote)}` : translateText(evidence.quote);
    }

    function appendConfiguration(panel, result) {
      const { config } = result.analysis.inspection;
      const parts = [config.cpu, config.ram && (/\d/.test(config.ram) ? `RAM ${config.ram}` : "без RAM"), config.storage && (/\d/.test(config.storage) ? config.storage : "без накопичувача"), config.gpu, config.screen].filter(Boolean);
      if (parts.length < 2) return;
      const facts = element("div", "ebay-helper-key-facts");
      appendRow(facts, "Комплектація", parts.join(" · "));
      panel.append(facts);
    }

    function appendChecks(panel, result) {
      const chips = element("div", "ebay-helper-chips ebay-helper-checks");
      chips.setAttribute("aria-label", "Перевірка перед купівлею");
      for (const check of result.analysis.inspection.checks) {
        // Problems are explained right below, so their chips stay short.
        const detailed = check.value && (check.status === "good" || check.status === "partial");
        const text = `${CHECK_ICONS[check.status]} ${check.label}${detailed ? `: ${check.value}` : ""}`;
        const quote = quoteOf(check.evidence, value => value);
        const title = check.status === "unknown"
          ? "Продавець цього не вказав — варто спитати"
          : `${check.evidence?.source || "Опис"}: «${quote}»${check.status === "partial" ? ". Решту варто уточнити" : ""}`;
        chips.append(chip(text, check.status, title));
      }
      panel.append(chips);
    }

    // Warnings always show the seller's words, so every verdict can be verified.
    function appendAttention(panel, result, view) {
      const { attention, conflicts } = result.analysis.inspection;
      for (const conflict of conflicts) {
        appendNotice(panel, `Суперечність — ${conflict.label}: ` + conflict.values.map(value => `${value.source}: ${value.value}`).join("; "), "ebay-helper-conflict");
      }
      if (!attention.length) return;
      const box = element("div", "ebay-helper-attention");
      box.dataset.level = attention[0].status;
      box.append(element("div", "ebay-helper-attention-title", `Зверніть увагу · ${attention.length}`));
      const row = item => {
        const canOpen = Number.isInteger(item.evidence?.block);
        const node = canOpen ? button("", "ebay-helper-attention-item") : element("div", "ebay-helper-attention-item");
        node.dataset.kind = item.status;
        node.append(element("strong", "", item.label));
        const quote = quoteOf(item.evidence, view.translate);
        if (quote) node.append(element("span", "ebay-helper-attention-quote", quote));
        node.title = canOpen ? "Показати це місце в описі" : item.evidence?.source || "";
        if (canOpen) node.addEventListener("click", event => {
          event.stopPropagation();
          reader.open(readerData(result), item.evidence.block);
        });
        return node;
      };
      box.append(...attention.slice(0, VISIBLE_WARNINGS).map(row));
      if (attention.length > VISIBLE_WARNINGS) {
        const more = createSection("attention", `Ще ${attention.length - VISIBLE_WARNINGS}`);
        more.append(...attention.slice(VISIBLE_WARNINGS).map(row));
        box.append(more);
      }
      panel.append(box);
    }

    function appendQuestions(panel, result) {
      const questions = result.analysis.inspection.questions;
      if (!questions.length) return;
      const details = createSection("questions", `Питання продавцю англійською · ${plural(questions.length, ["пункт", "пункти", "пунктів"])}`);
      const draft = element("textarea");
      draft.rows = Math.min(14, questions.length * 3 + 5);
      draft.setAttribute("aria-label", "Питання продавцю — можна редагувати й скопіювати");
      draft.value = `Hello! I am interested in this laptop (item ${result.itemId}). Could you please clarify:\n\n`
        + questions.map((question, index) => `${index + 1}. ${question}`).join("\n")
        + "\n\nThank you!";
      draft.addEventListener("input", () => { draft.dataset.edited = "true"; });
      details.append(draft, View.copyButton("Копіювати", () => draft.value));
      panel.append(details);
    }

    function appendFacts(panel, result, view) {
      const { info, notes } = result.analysis;
      const say = view.translate;
      const lists = [["Стан", info.condition], ["Батарея", info.battery], ["Живлення", info.power], ["У комплекті", info.included], ["Не входить", info.notIncluded]];
      const count = lists.reduce((sum, [, values]) => sum + values.length, 0) + info.specs.length + (notes ? 1 : 0);
      if (!count) return;
      const facts = createSection("facts", `Факти від продавця · ${plural(count, ["факт", "факти", "фактів"])}`);
      if (notes) appendRow(facts, "Нотатки", DescriptionText.sentences(notes).map(say));
      for (const [label, values] of lists) if (values.length) appendRow(facts, label, values.map(say));
      for (const spec of info.specs) appendRow(facts, spec.label, say(spec.value));
      panel.append(facts);
    }

    function readerData(result) {
      const view = translationView(result);
      const full = view.available?.stage === "full" ? view.available : null;
      return {
        itemId: result.itemId,
        title: result.title,
        blocks: result.description?.blocks || [],
        translate: full?.translate || null,
        job: view.job,
        marks: marksOf(result),
        key: `${sourceKey(result)}|${full ? "full" : ""}`
      };
    }

    function appendDescription(panel, result, view) {
      const description = result.description;
      if (!description) {
        appendNotice(panel, "Опис продавця завантажується…", "ebay-helper-description-loading");
        return;
      }
      const { blocks, images } = description;
      const pictures = plural(images, ["зображення", "зображення", "зображень"]);
      if (!blocks.length) {
        appendNotice(panel, images
          ? `Опис складається лише з картинок (${pictures}). Текст на них плагін не читає — перегляньте їх на сторінці.`
          : "Продавець не додав тексту до опису.", "ebay-helper-description-loading");
        return;
      }

      const full = createSection("full-description", "Повний опис продавця");
      const tools = element("div", "ebay-helper-inline");
      const read = button("⤢ Читати у вікні");
      read.addEventListener("click", event => {
        event.stopPropagation();
        reader.open(readerData(result));
      });
      tools.append(read, View.copyButton("Копіювати", () => DescriptionText.toText(blocks, view.translate)));
      const body = element("div", "ebay-helper-full-description");
      body.append(View.renderDescription(blocks, { translate: view.translated ? view.translate : null, marks: marksOf(result) }));
      full.append(tools, body);
      if (images && DescriptionText.toText(blocks).length < 300) {
        full.append(element("div", "ebay-helper-muted", `Частина опису — на картинках (${pictures}); текст із них плагін не читає.`));
      }
      panel.append(full);
    }

    function buildPanel(result, settings, evaluation, view, signature) {
      const panel = element("aside");
      panel.id = PANEL_ID;
      panel.dataset.ebayHelperOwned = "true";
      panel.dataset.itemId = result.itemId;
      panel.dataset.signature = signature;
      panel.dataset.tier = evaluation.tier;
      panel.setAttribute("aria-label", "Інформація eBay Laptop Helper про товар");

      appendHeader(panel, result, settings, evaluation.tier);
      appendKeywordSignals(panel, evaluation.preferred, evaluation.excluded);
      appendActions(panel, result, settings, view);
      appendAnalogSearch(panel, result, settings);
      appendConfiguration(panel, result);
      appendChecks(panel, result);
      appendAttention(panel, result, view);
      appendFacts(panel, result, view);
      appendDescription(panel, result, view);
      appendQuestions(panel, result);
      return panel;
    }

    // Carries open sections, an edited question draft and the edited search query over to a rebuilt panel.
    function restoreState(panel, existing) {
      const previousDetails = Array.from(existing.querySelectorAll("details"));
      panel.querySelectorAll("details").forEach((details) => {
        const previous = previousDetails.find(old => old.dataset.section === details.dataset.section);
        if (!previous) return;
        details.open = previous.open;
        const draft = previous.querySelector("textarea");
        const replacementDraft = details.querySelector("textarea");
        if (draft?.dataset.edited && replacementDraft) {
          replacementDraft.value = draft.value;
          replacementDraft.dataset.edited = "true";
        }
        const input = previous.querySelector("input");
        const replacement = details.querySelector("input");
        if (input && replacement) {
          replacement.value = input.value;
          replacement.dispatchEvent(new Event("input"));
        }
      });
    }

    function renderPanel(result) {
      const settings = getSettings();
      const evaluation = Core.evaluateListing(result.title, result.price, result.shipping, settings);
      const view = translationView(result);
      const signature = JSON.stringify({
        itemId: result.itemId,
        title: result.title,
        price: result.price,
        sellerPrice: result.sellerPrice,
        shipping: result.shipping,
        source: sourceKey(result),
        loaded: Boolean(result.description),
        view: { translated: view.translated, stage: view.available?.stage, job: view.job?.state },
        evaluation,
        settings
      });
      const existing = document.getElementById(PANEL_ID);
      if (existing?.dataset.signature === signature) return;

      let anchor = result.priceElement.closest(PANEL_ANCHOR_SELECTOR);
      if (!anchor || anchor.tagName === "META") anchor = result.priceElement.parentElement;
      if (!anchor?.parentElement) return;

      const panel = buildPanel(result, settings, evaluation, view, signature);
      const focused = existing?.contains(document.activeElement) ? document.activeElement : null;
      const focusLabel = focused?.getAttribute("aria-label");
      const selection = focused && "selectionStart" in focused ? [focused.selectionStart, focused.selectionEnd] : null;
      const scrolled = existing?.querySelector(".ebay-helper-full-description")?.scrollTop || 0;
      const sameItem = existing?.dataset.itemId === result.itemId;
      if (sameItem) restoreState(panel, existing);
      existing?.remove();
      anchor.insertAdjacentElement("afterend", panel);
      if (sameItem && scrolled) {
        const body = panel.querySelector(".ebay-helper-full-description");
        if (body) body.scrollTop = scrolled;
      }
      if (focusLabel) {
        const replacement = Array.from(panel.querySelectorAll("input, textarea")).find(node => node.getAttribute("aria-label") === focusLabel);
        replacement?.focus({ preventScroll: true });
        if (replacement && selection) replacement.setSelectionRange(...selection);
      }
      reader.update(readerData(result));
    }

    function clear() {
      document.getElementById(PANEL_ID)?.remove();
      reader.close();
      currentResult = null;
    }

    // Returns the item page state for the status badge: "disabled", "ready" or "loading".
    function render(itemId) {
      if (!getSettings().showItemPagePanel) {
        clear();
        return "disabled";
      }
      const result = collect(itemId);
      requestDescription(itemId);
      if (!result) {
        clear();
        return "loading";
      }
      currentResult = result;
      renderPanel(result);
      void autoTranslate(result);
      return "ready";
    }

    return { render, clear };
  }

  global.EbayLaptopItemPanel = Object.freeze({
    currentItemPageId,
    create
  });
})(globalThis);
