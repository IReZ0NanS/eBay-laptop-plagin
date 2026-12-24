(function initEbayLaptopCore(global) {
  "use strict";

  // Listed in both groups of page scripts: when the extension is reloaded while a page is loading,
  // Chrome runs only the second group there. Normally the first copy is already in place.
  if (global.EbayLaptopCore) return;

  const SETTINGS_KEY = "ebayLaptopHelperSettings";
  // eBay may show Canadian/Australian dollars and other currencies. The user
  // formula is USD-only, so those amounts are never treated as USD.
  const NON_USD_PATTERN = /(?:\bC\s*\$|\bCA\s*\$|\bAU\s*\$|\bA\s*\$|\bNZ\s*\$|CAD|AUD|GBP|EUR|£|€)/i;
  // With a foreign currency present, only eBay's own conversion counts:
  // "EUR 259.00 Approximately US $290.08".
  const APPROX_USD_PATTERN = /approx(?:imately|\.)?\s*(?:US\s*\$|USD)\s*([0-9][0-9\s.,]*)/i;

  const DEFAULTS = Object.freeze({
    enabled: true,
    usdRate: 46,
    markupPercent: 10,
    fixedFeeUsd: 30,
    greenMaxUah: 15000,
    yellowMaxUah: 25000,
    colorTitles: true,
    greenTitleColor: "#14853b",
    yellowTitleColor: "#c17d00",
    redTitleColor: "#c62828",
    preferredKeywords: "",
    excludedKeywords: "parts, repair, broken, as is, for parts",
    showConvertedPrice: true,
    showSoldSearch: true,
    showItemPagePanel: true,
    autoTranslate: false,
    hideRed: false,
    hideExcluded: false,
    keepPosition: true,
    autoRefresh: false,
    autoRefreshEvery: 5,
    autoRefreshUnit: "m",
    autoRefreshItems: false
  });

  // The settings menu asks the open tab about its countdown with this message.
  const REFRESH_MESSAGE = "EBAY_LAPTOP_HELPER_REFRESH";
  const REFRESH_UNITS = Object.freeze({
    s: Object.freeze({ ms: 1000, min: 10, max: 3600, fallback: 300 }),
    m: Object.freeze({ ms: 60000, min: 1, max: 1440, fallback: DEFAULTS.autoRefreshEvery })
  });

  function boundedNumber(value, fallback, min, max) {
    if (value === null || value === undefined || value === "" || typeof value === "boolean") return fallback;
    const number = Number(value);
    return Number.isFinite(number) && number >= min && number <= max
      ? number
      : fallback;
  }

  function sanitizeColor(value, fallback) {
    const color = String(value || "").trim();
    return /^#[0-9a-f]{6}$/i.test(color) ? color.toLowerCase() : fallback;
  }

  function sanitizeSettings(input) {
    const source = input && typeof input === "object" ? input : {};
    const greenMaxUah = boundedNumber(source.greenMaxUah, DEFAULTS.greenMaxUah, 0, 10000000);
    const yellowMaxUah = Math.max(
      greenMaxUah,
      boundedNumber(source.yellowMaxUah, DEFAULTS.yellowMaxUah, 0, 10000000)
    );
    const autoRefreshUnit = source.autoRefreshUnit === "s" ? "s" : DEFAULTS.autoRefreshUnit;
    const refreshLimits = REFRESH_UNITS[autoRefreshUnit];

    return {
      enabled: source.enabled !== false,
      usdRate: boundedNumber(source.usdRate, DEFAULTS.usdRate, 0.01, 1000),
      markupPercent: boundedNumber(source.markupPercent, DEFAULTS.markupPercent, 0, 500),
      fixedFeeUsd: boundedNumber(source.fixedFeeUsd, DEFAULTS.fixedFeeUsd, 0, 100000),
      greenMaxUah,
      yellowMaxUah,
      colorTitles: source.colorTitles !== false,
      greenTitleColor: sanitizeColor(source.greenTitleColor, DEFAULTS.greenTitleColor),
      yellowTitleColor: sanitizeColor(source.yellowTitleColor, DEFAULTS.yellowTitleColor),
      redTitleColor: sanitizeColor(source.redTitleColor, DEFAULTS.redTitleColor),
      preferredKeywords: typeof source.preferredKeywords === "string"
        ? source.preferredKeywords.trim().slice(0, 2000)
        : DEFAULTS.preferredKeywords,
      excludedKeywords: typeof source.excludedKeywords === "string"
        ? source.excludedKeywords.trim().slice(0, 2000)
        : DEFAULTS.excludedKeywords,
      showConvertedPrice: source.showConvertedPrice !== false,
      showSoldSearch: source.showSoldSearch !== false,
      showItemPagePanel: source.showItemPagePanel !== false,
      autoTranslate: source.autoTranslate === true,
      hideRed: source.hideRed === true,
      hideExcluded: source.hideExcluded === true,
      keepPosition: source.keepPosition !== false,
      autoRefresh: source.autoRefresh === true,
      autoRefreshEvery: Math.round(boundedNumber(source.autoRefreshEvery, refreshLimits.fallback, refreshLimits.min, refreshLimits.max)),
      autoRefreshUnit,
      autoRefreshItems: source.autoRefreshItems === true
    };
  }

  function refreshIntervalMs(settings) {
    return settings.autoRefreshEvery * REFRESH_UNITS[settings.autoRefreshUnit].ms;
  }

  // The kind of eBay page the extension works on: a list of listings, one listing, or neither.
  function pageKind(pathname) {
    if (/^\/(?:itm\/|viewitem(?:\/|$))/i.test(pathname)) return "item";
    return /^\/(?:sch|b)\//i.test(pathname) ? "list" : null;
  }

  // A single separator followed by one or two digits is a decimal point;
  // three digits (or repeated separators) are thousands.
  function isDecimalPart(value, separator, decimalDigits) {
    return (decimalDigits === 1 || decimalDigits === 2) && value.indexOf(separator) === value.lastIndexOf(separator);
  }

  function parseLocalizedNumber(rawValue) {
    let value = String(rawValue || "").replace(/[\s\u00a0\u202f]/g, "");
    if (!value) return null;

    const commaIndex = value.lastIndexOf(",");
    const dotIndex = value.lastIndexOf(".");

    if (commaIndex !== -1 && dotIndex !== -1) {
      if (commaIndex > dotIndex) {
        value = value.replace(/\./g, "").replace(",", ".");
      } else {
        value = value.replace(/,/g, "");
      }
    } else if (commaIndex !== -1) {
      const decimalDigits = value.length - commaIndex - 1;
      value = isDecimalPart(value, ",", decimalDigits)
        ? value.replace(",", ".")
        : value.replace(/,/g, "");
    } else if (dotIndex !== -1) {
      const decimalDigits = value.length - dotIndex - 1;
      if (!isDecimalPart(value, ".", decimalDigits)) value = value.replace(/\./g, "");
    }

    const number = Number(value);
    return Number.isFinite(number) && number >= 0 ? number : null;
  }

  function parseUsdPrice(text) {
    const sourceText = String(text || "")
      .replace(/[\u00a0\u202f]/g, " ")
      .replace(/\s+/g, " ")
      .trim();

    if (!sourceText) return null;

    if (NON_USD_PATTERN.test(sourceText)) {
      const approx = sourceText.match(APPROX_USD_PATTERN);
      const number = approx ? parseLocalizedNumber(approx[1]) : null;
      return number === null ? null : { minUsd: number, maxUsd: number, isRange: false, sourceText };
    }

    const amounts = [];
    const pricePattern = /(?:US\s*\$|U\.S\.\s*\$|USD\s*|\$)\s*([0-9][0-9\s.,]*)/gi;
    let match;

    while ((match = pricePattern.exec(sourceText)) !== null && amounts.length < 3) {
      const number = parseLocalizedNumber(match[1]);
      if (number !== null && !amounts.includes(number)) amounts.push(number);
    }

    if (!amounts.length) return null;

    const shortRange = sourceText.match(/(?:US\s*\$|U\.S\.\s*\$|USD\s*|\$)\s*([0-9][0-9\s.,]*)\s*(?:to|through|[-–—])\s*([0-9][0-9\s.,]*)/i);
    if (shortRange && amounts.length === 1) {
      const end = parseLocalizedNumber(shortRange[2]);
      if (end !== null && end !== amounts[0]) amounts.push(end);
    }
    const hasRangeLanguage = /\b(?:to|through)\b|[-–—]/i.test(sourceText);
    const range = hasRangeLanguage && amounts.length > 1 ? amounts.slice(0, 2) : [amounts[0]];
    return {
      minUsd: Math.min(...range),
      maxUsd: Math.max(...range),
      isRange: range.length > 1,
      sourceText
    };
  }

  function parseShippingUsd(text) {
    const sourceText = String(text || "")
      .replace(/[\u00a0\u202f]/g, " ")
      .replace(/\s+/g, " ")
      .trim();

    if (!sourceText || !/\b(?:shipping|delivery|postage)\b/i.test(sourceText)) return null;

    if (/\bfree\s+(?:(?:international|standard|economy|expedited|domestic)\s+)?(?:shipping|delivery|postage)\b|\b(?:shipping|delivery|postage)\s*:?\s*free\b/i.test(sourceText)) {
      return { usd: 0, isFree: true, sourceText };
    }

    // Ignore non-US dollar amounts instead of treating every "$" as USD.
    if (NON_USD_PATTERN.test(sourceText)) {
      const approx = sourceText.match(APPROX_USD_PATTERN);
      const number = approx ? parseLocalizedNumber(approx[1]) : null;
      return number === null ? null : { usd: number, isFree: false, sourceText };
    }

    const amountPattern = "([0-9][0-9\\s.,]*)";
    const usdPattern = "(?:US\\s*\\$|U\\.S\\.\\s*\\$|USD\\s*|\\$)";
    const labelPattern = "(?:shipping|delivery|postage)";
    const patterns = [
      new RegExp(`${usdPattern}\\s*${amountPattern}[^a-z0-9]{0,12}${labelPattern}`, "i"),
      new RegExp(`${labelPattern}[^$0-9]{0,28}${usdPattern}\\s*${amountPattern}`, "i")
    ];

    for (const pattern of patterns) {
      const match = sourceText.match(pattern);
      const number = match ? parseLocalizedNumber(match[1]) : null;
      if (number !== null) return { usd: number, isFree: false, sourceText };
    }

    return null;
  }

  // "Does not ship to Ukraine. See details" -> { place: "Ukraine", certain: true }
  function parseShippingRestriction(text) {
    const match = String(text || "").replace(/\s+/g, " ")
      .match(/\b([Dd]oes not|[Dd]oesn['’]t|[Mm]ay not) (?:ship|deliver|post) to ([\p{Lu}][\p{L}'’ -]{2,40}?)(?=\s*(?:\.|,|$)|\s+See\b)/u);
    return match ? { place: match[2].trim(), certain: match[1].toLowerCase() !== "may not" } : null;
  }

  function calculateTotalUah(usdPrice, settings, shippingUsd = 0) {
    const safe = sanitizeSettings(settings);
    const safePrice = Number(usdPrice);
    const safeShipping = Number(shippingUsd);
    const price = Number.isFinite(safePrice) ? safePrice : 0;
    const shipping = Number.isFinite(safeShipping) && safeShipping >= 0 ? safeShipping : 0;
    return ((price + shipping) * (1 + safe.markupPercent / 100) + safe.fixedFeeUsd) * safe.usdRate;
  }

  function classifyTotalUah(totalUah, settings) {
    const safe = sanitizeSettings(settings);
    if (totalUah <= safe.greenMaxUah) return "green";
    if (totalUah <= safe.yellowMaxUah) return "yellow";
    return "red";
  }

  function formatUah(value) {
    return `${new Intl.NumberFormat("uk-UA", { maximumFractionDigits: 0 }).format(value)} грн`;
  }

  function formatConvertedPrice(price, settings, shippingUsd = 0) {
    const min = calculateTotalUah(price.minUsd, settings, shippingUsd);
    const max = calculateTotalUah(price.maxUsd, settings, shippingUsd);
    return price.isRange ? `≈ ${formatUah(min)} – ${formatUah(max)}` : `≈ ${formatUah(max)}`;
  }

  // Whole dollars stay short ("$30"); cents always have two digits ("$16.50").
  function formatUsd(value) {
    const digits = Number.isInteger(value) ? 0 : 2;
    return new Intl.NumberFormat("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(value);
  }

  function formatUsdPrice(price) {
    const min = `$${formatUsd(price.minUsd)}`;
    const max = `$${formatUsd(price.maxUsd)}`;
    return price.isRange ? `${min} – ${max}` : max;
  }

  function shippingLabel(shipping, unknownLabel = "доставку не знайдено — у формулі використано $0") {
    if (!shipping?.known && shipping?.restriction) {
      const { place, certain } = shipping.restriction;
      return `доставка невідома: сюди (${place === "Ukraine" ? "Україна" : place}) ${certain ? "продавець не надсилає" : "можуть не надіслати"}`;
    }
    if (!shipping?.known) return unknownLabel;
    return shipping.isFree ? "безкоштовна доставка" : `доставка $${formatUsd(shipping.usd)}`;
  }

  function formulaTitle(settings) {
    const safe = sanitizeSettings(settings);
    return `Формула: ((ціна + доставка) × ${1 + safe.markupPercent / 100} + $${safe.fixedFeeUsd}) × ${safe.usdRate}`;
  }

  // Price tier and keyword signals shared by catalog cards and the item panel.
  // condition is eBay's own line on a card, e.g. "Parts Only"; it can only exclude a listing.
  function evaluateListing(title, price, shipping, settings, condition = "") {
    const totalUah = calculateTotalUah(price.maxUsd, settings, shipping?.usd || 0);
    return {
      tier: classifyTotalUah(totalUah, settings),
      preferred: matchesKeywords(title, settings.preferredKeywords),
      excluded: matchesKeywords(title, settings.excludedKeywords) || matchesKeywords(condition, settings.excludedKeywords)
    };
  }

  function cleanTitle(title) {
    return String(title || "")
      .replace(/\s*Opens in a new window or tab\s*/gi, " ")
      .replace(/^\s*New Listing\s*/i, "")
      .replace(/\s+/g, " ")
      .trim();
  }

  function stableHash(value) {
    let hash = 2166136261;
    for (let index = 0; index < value.length; index += 1) {
      hash ^= value.charCodeAt(index);
      hash = Math.imul(hash, 16777619);
    }
    return (hash >>> 0).toString(36);
  }

  function buildOlxSearchQuery(title, includeProcessor = true) {
    let query = cleanTitle(title)
      .replace(/[([{]\s*#?\d+\s*[)\]}]/g, " ")
      .replace(/#\d+\b/g, " ")
      .replace(/^\s*(?:lot\s+(?:of\s+)?)?\d{1,3}\s*[x×]?\s+(?=(?:acer|apple|asus|dell|fujitsu|gigabyte|hp|lenovo|microsoft|msi|panasonic|razer|samsung|sony|toshiba)\b)/i, "")
      .replace(/\b(?:free|fast)\s+shipping\b/gi, " ")
      .replace(/\b(?:seller\s+)?refurbished\b/gi, " ")
      .replace(/\b(?:grade|condition)\s*[abc][+-]?\b/gi, " ")
      .replace(/\b(?:read(?: the)? description|see description)\b/gi, " ")
      .replace(/\b(?:lot(?:\s+of)?|laptops?|notebooks?|ultrabooks?|computers?|pcs?)\b/gi, " ")
      .replace(/\b(?:for\s+parts|parts\s+only|as\s+is|no\s+charger|no\s+battery|no\s+os)\b/gi, " ")
      .replace(/\b(?:windows\s*(?:10|11)?(?:\s+pro)?|win\s*(?:10|11)|chrome\s*os)\b/gi, " ")
      .replace(/\b\d+(?:\.\d+)?\s*(?:gb|tb)\b/gi, " ")
      .replace(/\b\d{1,2}(?:\.\d)?\s*(?:inch(?:es)?|in\.?|[\"″])/gi, " ")
      .replace(/\b(?:\d{3,4}\s*[x×]\s*\d{3,4}|4k|2k|1080p|1440p|2160p|hd|fhd|qhd|uhd|ips|oled|touchscreen|touch)\b/gi, " ")
      .replace(/\b(?:ram|memory|ssd|hdd|nvme|emmc|ddr[345]|pcie)\b/gi, " ")
      .replace(/\b(?:nvidia\s+)?(?:geforce\s+)?(?:rtx|gtx)\s*\d{3,4}(?:\s*ti)?\b/gi, " ")
      .replace(/\b(?:amd\s+)?radeon\s+(?:rx\s*)?\d{3,4}[a-z]*\b/gi, " ")
      .replace(/[|•]+/g, " ")
      .replace(/[;,]+/g, " ")
      .replace(/\s+/g, " ")
      .trim();

    const processorPattern = /\b(?:(?:intel\s+)?core\s+ultra\s+[3579]\s+\d{3,5}[a-z0-9]{0,4}|(?:intel\s+)?core\s+i[3579](?:[-\s]\d{3,5}[a-z0-9]{0,4})?|i[3579]-\d{3,5}[a-z0-9]{0,4}|(?:amd\s+)?ryzen\s+[3579](?:\s+pro)?\s+\d{3,5}[a-z0-9]{0,4}|(?:intel\s+)?(?:celeron|pentium)\s+[a-z]?\d{3,5}[a-z0-9]{0,3}|(?:apple\s+)?m[1-5](?:\s+(?:pro|max|ultra))?|(?:qualcomm\s+)?snapdragon\s+x\s+(?:elite|plus))\b/i;
    const processor = query.match(processorPattern);
    if (processor && typeof processor.index === "number") {
      const tail = query.slice(processor.index + processor[0].length);
      if (!/\b(?:acer|apple|asus|dell|hp|lenovo|microsoft|msi|razer|samsung|toshiba)\b/i.test(tail)) {
        query = query.slice(0, processor.index + processor[0].length).trim();
      }
    }

    if (!includeProcessor && processor) query = query.replace(processor[0], " ").replace(/\s+/g, " ").trim();
    return (query || "ноутбук").slice(0, 140).trim();
  }

  function buildOlxSearchUrlFromQuery(query) {
    const pathQuery = encodeURIComponent(String(query || "").trim()).replace(/%20/g, "-");
    return `https://www.olx.ua/uk/elektronika/noutbuki-i-aksesuary/noutbuki/q-${pathQuery}/`;
  }

  function buildOlxSearchUrl(title) {
    return buildOlxSearchUrlFromQuery(buildOlxSearchQuery(title));
  }

  function buildEbaySoldSearchQuery(title) {
    const source = String(title || "");
    const baseQuery = buildOlxSearchQuery(source);
    const additions = [];

    // The OLX query intentionally stops after the processor. For sold eBay
    // comparisons, keep the first two capacities as the usual RAM/SSD pair.
    const capacitySource = source.replace(/\b(?:rtx|gtx|radeon(?:\s+rx)?)\s*\d{3,4}[a-z]*(?:\s*ti)?\s+\d+\s*gb\b/gi, " ");
    const capacities = capacitySource.match(/\b\d+(?:\.\d+)?\s*(?:gb|tb)\b/gi) || [];
    for (const capacity of capacities) {
      const normalized = capacity.replace(/\s+/g, "").toUpperCase();
      if (!additions.some((value) => value.toUpperCase() === normalized)) additions.push(normalized);
      if (additions.length === 2) break;
    }

    const gpu = source.match(/\b(?:(?:nvidia\s+)?(?:geforce\s+)?(?:rtx|gtx)\s*\d{3,4}(?:\s*ti)?|(?:amd\s+)?radeon\s+(?:rx\s*)?\d{3,4}[a-z]*)\b/i);
    if (gpu) additions.push(gpu[0].replace(/\s+/g, " ").trim());

    return [baseQuery, ...additions]
      .join(" ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 180);
  }

  function buildEbaySoldSearchUrlFromQuery(query) {
    const encoded = encodeURIComponent(String(query || "").trim());
    return `https://www.ebay.com/sch/i.html?_nkw=${encoded}&_sacat=177&LH_Sold=1&LH_Complete=1&_sop=13`;
  }

  function buildEbaySoldSearchUrl(title) {
    return buildEbaySoldSearchUrlFromQuery(buildEbaySoldSearchQuery(title));
  }

  function keywordList(value) {
    return String(value || "")
      .split(/[,;\n]/)
      .map((keyword) => keyword.trim().toLocaleLowerCase())
      .filter(Boolean);
  }

  let keywordCache = { source: null, pattern: null };

  // A keyword must start at a word boundary ("as is" must not match "has issues"),
  // but may continue into a longer word ("RTX 30" matches "RTX 3060").
  function keywordPattern(keywords) {
    const source = String(keywords || "");
    if (keywordCache.source !== source) {
      const alternatives = keywordList(source)
        .map((keyword) => keyword.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+"));
      keywordCache = {
        source,
        pattern: alternatives.length ? new RegExp(`(?<![\\p{L}\\p{N}])(?:${alternatives.join("|")})`, "iu") : null
      };
    }
    return keywordCache.pattern;
  }

  function matchesKeywords(title, keywords) {
    const pattern = keywordPattern(keywords);
    return Boolean(pattern && pattern.test(String(title || "")));
  }

  function extractItemId(url) {
    const value = String(url || "");
    const pathMatch = value.match(/\/itm\/(?:[^/?#]+\/)?([0-9]{9,15})(?:[/?#]|$)/i);
    if (pathMatch) return pathMatch[1];

    const queryMatch = value.match(/[?&](?:item|itemid|item_id|_itemid)=([0-9]{9,15})(?:[&#]|$)/i);
    return queryMatch ? queryMatch[1] : null;
  }

  global.EbayLaptopCore = Object.freeze({
    SETTINGS_KEY,
    DEFAULTS,
    REFRESH_MESSAGE,
    REFRESH_UNITS,
    sanitizeSettings,
    refreshIntervalMs,
    pageKind,
    parseLocalizedNumber,
    parseUsdPrice,
    parseShippingUsd,
    parseShippingRestriction,
    calculateTotalUah,
    classifyTotalUah,
    formatUah,
    formatConvertedPrice,
    formatUsd,
    formatUsdPrice,
    shippingLabel,
    formulaTitle,
    evaluateListing,
    cleanTitle,
    stableHash,
    buildOlxSearchQuery,
    buildOlxSearchUrl,
    buildOlxSearchUrlFromQuery,
    buildEbaySoldSearchQuery,
    buildEbaySoldSearchUrl,
    buildEbaySoldSearchUrlFromQuery,
    keywordList,
    matchesKeywords,
    extractItemId
  });
})(globalThis);
