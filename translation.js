// Translates seller texts to Ukrainian with Chrome's on-device translator.
// Texts are translated sentence by sentence, so the layout never passes through the translator.
(function initEbayLaptopTranslation(global) {
  "use strict";

  const Text = global.EbayLaptopDescriptionText;
  const TARGET_LANGUAGE = "uk";
  const DEFAULT_LANGUAGE = "en";
  const MAX_PIECE_LENGTH = 900;
  const MAX_CACHE_SIZE = 6000;
  const WORKERS = 4;

  const translators = new Map();
  // Sellers repeat the same policies in every listing, so translated sentences are reused.
  const sentenceCache = new Map();

  function translationError(code, message) {
    const error = new Error(message);
    error.code = code;
    return error;
  }

  function report(callback, value) {
    if (typeof callback !== "function") return;
    try {
      callback(value);
    } catch {
      // UI progress must never interrupt the translation itself.
    }
  }

  /* ---------- Language ---------- */

  const STOPWORDS = {
    en: "the and is are with for this that you your not from will have has please all our we be of to in it as on or",
    de: "der die das und ist sind mit für nicht ein eine auf wird werden bitte sie wir ihr ohne zum zur auch oder bei von im den dem des als",
    fr: "le la les et est sont avec pour pas une des du dans vous nous votre sur sans plus au aux ce cette je par ou en",
    es: "el los las y es son con para una del por sin su más este esta muy tiene está como pero",
    it: "il gli e è sono con per una del della non di che si ha ma anche senza più questo nel alla",
    nl: "het een en is zijn met voor niet van op wordt zonder ook deze naar bij maar geen",
    pl: "i jest są z do nie na się w oraz dla bez jak tylko przez stan który"
  };
  const STOPWORD_SETS = Object.entries(STOPWORDS).map(([language, words]) => [language, new Set(words.split(" "))]);

  // Returns the most likely language, or "" when the text is too short to tell.
  function detectLanguage(text) {
    const source = String(text || "").slice(0, 8000).toLowerCase();
    const letters = source.match(/\p{L}/gu)?.length || 0;
    const cyrillic = source.match(/\p{Script=Cyrillic}/gu)?.length || 0;
    if (letters > 3 && cyrillic > letters * 0.5) return /[іїєґ]/.test(source) || !/[ыэъё]/.test(source) ? "uk" : "ru";
    const words = source.match(/\p{L}+/gu) || [];
    const scores = STOPWORD_SETS
      .map(([language, set]) => [language, words.reduce((count, word) => count + (set.has(word) ? 1 : 0), 0)])
      .sort((first, second) => second[1] - first[1]);
    const [[best, score], [, runnerUp]] = scores;
    return score >= 2 && score > runnerUp ? best : "";
  }

  /* ---------- Texts that need no translator ---------- */

  const GLOSSARY = new Map(Object.entries({
    "yes": "Так", "no": "Ні", "none": "Немає", "n/a": "Немає даних", "included": "У комплекті", "not included": "Не входить",
    "ja": "Так", "nein": "Ні", "oui": "Так", "non": "Ні",
    "working": "Працює", "not working": "Не працює", "functional": "Працює", "tested": "Перевірено", "untested": "Не перевірено",
    "good": "Добрий", "very good": "Дуже добрий", "excellent": "Відмінний", "fair": "Задовільний", "poor": "Поганий", "used": "Вживаний",
    "new": "Новий", "like new": "Як новий", "refurbished": "Відновлений", "for parts or not working": "На запчастини або не працює",
    "disabled": "Вимкнено", "enabled": "Увімкнено", "not set": "Не встановлено", "unknown": "Невідомо", "integrated": "Вбудована",
    "processor": "Процесор", "cpu": "Процесор", "processor type": "Тип процесора", "processor model": "Модель процесора",
    "processor speed": "Частота процесора", "processor manufacturer": "Виробник процесора", "graphics": "Графіка", "gpu": "Графіка",
    "graphics card": "Відеокарта", "video card": "Відеокарта", "memory": "Пам'ять", "ram": "Оперативна пам'ять", "ram size": "Обсяг пам'яті",
    "installed ram": "Встановлена пам'ять", "memory size": "Обсяг пам'яті", "storage": "Накопичувач", "hard drive": "Жорсткий диск",
    "storage capacity": "Обсяг накопичувача", "ssd capacity": "Обсяг SSD", "hard drive capacity": "Обсяг жорсткого диска",
    "display": "Дисплей", "screen": "Екран", "screen size": "Діагональ екрана", "resolution": "Роздільність", "screen resolution": "Роздільність екрана",
    "refresh rate": "Частота оновлення", "touchscreen": "Сенсорний екран", "touch screen": "Сенсорний екран", "operating system": "Операційна система", "os": "ОС",
    "battery": "Батарея", "battery health": "Стан батареї", "battery life": "Час роботи від батареї", "cycle count": "Кількість циклів",
    "charger": "Зарядний пристрій", "charger included": "Зарядка в комплекті", "ac adapter included": "Зарядка в комплекті", "includes charger": "Зарядка в комплекті",
    "ac adapter": "Блок живлення", "power adapter": "Блок живлення", "power supply": "Блок живлення", "power cord": "Кабель живлення", "original power cord": "Оригінальний кабель живлення",
    "keyboard": "Клавіатура", "keyboard backlight": "Підсвітка клавіатури", "touchpad": "Тачпад", "trackpad": "Тачпад",
    "webcam": "Вебкамера", "camera": "Камера", "microphone": "Мікрофон", "speakers": "Динаміки", "audio": "Аудіо", "sound": "Звук", "ports": "Порти",
    "connectivity": "Під'єднання", "wireless": "Бездротовий зв'язок", "fingerprint": "Сканер відбитків", "fingerprint reader": "Сканер відбитків",
    "optical drive": "Оптичний привід", "bios password": "Пароль BIOS", "mdm enabled": "MDM увімкнено", "brand": "Бренд", "manufacturer": "Виробник",
    "model": "Модель", "model number": "Номер моделі", "serial number": "Серійний номер", "part number": "Артикул", "mpn": "Артикул виробника",
    "color": "Колір", "colour": "Колір", "weight": "Вага", "dimensions": "Розміри", "height": "Висота", "width": "Ширина", "depth": "Глибина", "length": "Довжина",
    "condition": "Стан", "cosmetic condition": "Зовнішній стан", "cosmetic grade": "Оцінка вигляду", "functional condition": "Технічний стан", "functionality": "Працездатність",
    "grade": "Оцінка", "features": "Особливості", "key features": "Головні особливості", "specifications": "Характеристики", "specs": "Характеристики",
    "key specifications": "Основні характеристики", "technical specifications": "Технічні характеристики", "description": "Опис", "product description": "Опис товару",
    "item description": "Опис товару", "overview": "Огляд", "notes": "Примітки", "seller notes": "Нотатки продавця", "please note": "Зверніть увагу",
    "what's included": "Що в комплекті", "what’s included": "Що в комплекті", "included in the box": "У коробці", "in the box": "У коробці",
    "package contents": "Комплект", "package includes": "Комплект", "package included": "Комплект", "what's not included": "Чого немає в комплекті", "what’s not included": "Чого немає в комплекті",
    "defects": "Дефекти", "known issues": "Відомі проблеми", "shipping": "Доставка", "shipping information": "Доставка", "returns": "Повернення", "return policy": "Умови повернення",
    "payment": "Оплата", "warranty": "Гарантія", "terms of sale": "Умови продажу", "terms and conditions": "Умови", "about us": "Про продавця", "contact us": "Зв'язок із продавцем",
    "laptop": "Ноутбук", "box": "Коробка", "accessories": "Аксесуари", "type": "Тип", "release year": "Рік випуску", "status": "Статус", "warning": "Увага",
    "free shipping": "Безкоштовна доставка", "thanks for looking": "Дякуємо за перегляд", "read more": "Докладніше"
  }));

  // Names and units stay as they are: translators turn "Dell Latitude" and "Apple" into ordinary words.
  const TECHNICAL_WORDS = new Set(("acer alienware amd android apple asus atmos bluetooth bravia celeron chrome chromebook core dell dolby elitebook fujitsu "
    + "geforce gigabyte google hp huawei ideapad inspiron intel iris ios kingston latitude legion lenovo lg linux macbook macos microsoft msi nvidia omen optimus "
    + "optiplex panasonic pavilion pentium precision predator probook quadro radeon razer realtek ryzen samsung sandisk seagate snapdragon sony surface swift "
    + "thinkbook thinkpad thunderbolt toshiba toughbook travelmate tuf ubuntu vaio vivobook vostro windows xe xeon xps yoga zbook zenbook "
    + "ac ai bios cm cpu ddr ddr3 ddr4 ddr5 displayport dvd emmc fhd full gb gen gen. ghz gpu hd hdd hdmi hdr hz ips ir kbps kg lan lb lbs lcd led lpddr m.2 mb mbps mhz mm "
    + "nvme oled pcie pro home max ultra plus elite air mini qhd ram rj-45 rtx gtx sata sdram sd sodimm srgb ssd tb touch tpm type-a type-c uefi uhd usb usb-a usb-c vpro vga vram wh "
    + "w v a wi-fi wifi wuxga wqhd wqxga x64").split(" "));
  const CONNECTORS = /^(?:and|with|x)$/i;
  const ACRONYMS = /^(?:[A-Z]{1,5}\d+\w*|\d\S*|AC|AMD|ASUS|BIOS|CPU|DDR|DHL|DVD|EU|FHD|GB|GPU|HD|HDD|HDMI|HP|IBM|IPS|LAN|LCD|LED|MDM|MSI|NVME|OEM|OS|PC|PSU|RAM|RTX|GTX|SD|SSD|TB|UEFI|UK|US|USA|USB|VGA|WLAN)$/;

  function isTechnical(text) {
    const words = text.split(/[\s,/()[\]|+·:;&@]+/).filter(word => /[\p{L}\p{N}]/u.test(word));
    if (!words.length) return true;
    if (text.length > 140) return false;
    const named = words.filter(word => !CONNECTORS.test(word));
    return named.length > 0 && named.every(word => /\d/.test(word) || TECHNICAL_WORDS.has(word.toLowerCase().replace(/[™®.]+$/g, "")));
  }

  function fromGlossary(text) {
    return GLOSSARY.get(text.toLowerCase().replace(/[\s:.!]+$/, "")) || "";
  }

  // Translators handle "NO CHARGER INCLUDED" poorly, so shouting is turned into a normal sentence.
  function calmCapitals(text) {
    const words = text.split(/\s+/);
    const bare = word => word.replace(/[^\p{L}\p{N}-]/gu, "");
    const loud = words.filter(word => /\p{Lu}{2}/u.test(word) && !/\p{Ll}/u.test(word) && !ACRONYMS.test(bare(word)) && !TECHNICAL_WORDS.has(bare(word).toLowerCase()));
    const plain = words.filter(word => /\p{Ll}/u.test(word));
    if (loud.length < 2 || loud.length <= plain.length) return text;
    const calmed = words.map(word => (loud.includes(word) || /^(?:NO|ON|IN|OF|TO|IS|IT|AT|BY|OR|AS|IF|WE|AN)$/.test(word) ? word.toLowerCase() : word)).join(" ");
    return calmed.replace(/\p{L}/u, letter => letter.toUpperCase());
  }

  // Very long sentences are cut at punctuation or a space, never inside a word.
  function pieces(sentence) {
    const result = [];
    let rest = sentence;
    while (rest.length > MAX_PIECE_LENGTH) {
      const head = rest.slice(0, MAX_PIECE_LENGTH);
      const punctuation = Math.max(head.lastIndexOf("; "), head.lastIndexOf(", "), head.lastIndexOf(" - "), head.lastIndexOf(" – "));
      const space = head.lastIndexOf(" ");
      const cut = punctuation > MAX_PIECE_LENGTH / 3 ? punctuation + 1 : space > 0 ? space : MAX_PIECE_LENGTH;
      result.push(rest.slice(0, cut).trim());
      rest = rest.slice(cut).trim();
    }
    if (rest) result.push(rest);
    return result;
  }

  /* ---------- Chrome Translator ---------- */

  function translatorApi() {
    const api = global.Translator;
    if (!api || typeof api.availability !== "function" || typeof api.create !== "function") {
      throw translationError("api-unavailable", "Chrome Translator API is unavailable");
    }
    return api;
  }

  function getTranslator(sourceLanguage = DEFAULT_LANGUAGE, onDownloadProgress) {
    if (translators.has(sourceLanguage)) return translators.get(sourceLanguage);
    const pair = { sourceLanguage, targetLanguage: TARGET_LANGUAGE };
    const promise = (async () => {
      const api = translatorApi();
      if (await api.availability(pair) === "unavailable") {
        throw translationError("language-pair-unavailable", `Translation from ${sourceLanguage} to Ukrainian is unavailable`);
      }
      const created = await api.create({
        ...pair,
        monitor(monitor) {
          monitor.addEventListener("downloadprogress", event => {
            const loaded = Number(event.loaded);
            report(onDownloadProgress, Number.isFinite(loaded) ? loaded : 0);
          });
        }
      });
      if (!created || typeof created.translate !== "function") {
        throw translationError("creation-failed", "Chrome did not create a translator");
      }
      return created;
    })().catch(error => {
      translators.delete(sourceLanguage);
      throw error;
    });
    translators.set(sourceLanguage, promise);
    return promise;
  }

  // True when translation can start without a click, i.e. nothing has to be downloaded.
  async function isReady(sourceLanguage = DEFAULT_LANGUAGE) {
    try {
      return await translatorApi().availability({ sourceLanguage, targetLanguage: TARGET_LANGUAGE }) === "available";
    } catch {
      return false;
    }
  }

  function remember(key, value) {
    sentenceCache.delete(key);
    sentenceCache.set(key, value);
    while (sentenceCache.size > MAX_CACHE_SIZE) sentenceCache.delete(sentenceCache.keys().next().value);
  }

  /* ---------- Public translation ---------- */

  // Returns translate(text): sentences that are missing from the result stay in the original language.
  function createLookup(translated) {
    return value => {
      const text = String(value || "").trim();
      if (!text) return "";
      const known = fromGlossary(text);
      if (known) return known;
      return Text.mapSentences(text, sentence => fromGlossary(sentence) || translated.get(sentence) || sentence);
    };
  }

  // texts: strings in display order. Options: onProgress({ completed, total }), onDownload(0…1), isCancelled().
  async function translateTexts(texts, { language, onProgress, onDownload, isCancelled = () => false } = {}) {
    const translated = new Map();
    const queue = [];
    const mainLanguage = language || detectLanguage(texts.join("\n")) || DEFAULT_LANGUAGE;
    const seen = new Set();
    for (const text of texts) {
      const source = String(text || "").trim();
      if (!source || fromGlossary(source)) continue;
      for (const sentence of Text.sentences(source)) {
        if (seen.has(sentence)) continue;
        seen.add(sentence);
        if (fromGlossary(sentence) || isTechnical(sentence)) continue;
        // Bilingual listings: a sentence that is clearly in another language gets its own translator.
        const own = sentence.length > 40 ? detectLanguage(sentence) : "";
        const sentenceLanguage = own || mainLanguage;
        if (sentenceLanguage === TARGET_LANGUAGE) continue;
        const cached = sentenceCache.get(`${sentenceLanguage}|${sentence}`);
        if (cached) translated.set(sentence, cached);
        else queue.push({ sentence, language: sentenceLanguage });
      }
    }

    const total = queue.length;
    let completed = 0;
    let failed = 0;
    let lastError = null;
    let next = 0;
    report(onProgress, { completed, total });

    async function translatorFor(sourceLanguage) {
      try {
        return await getTranslator(sourceLanguage, onDownload);
      } catch (error) {
        // A rare language must not block the rest of the description.
        if (sourceLanguage === mainLanguage) throw error;
        return getTranslator(mainLanguage, onDownload);
      }
    }

    async function work() {
      while (next < queue.length && !isCancelled()) {
        const { sentence, language: sentenceLanguage } = queue[next];
        next += 1;
        const translator = await translatorFor(sentenceLanguage);
        try {
          const parts = [];
          for (const piece of pieces(calmCapitals(sentence))) {
            parts.push(String(await translator.translate(piece) || "").replace(/\s+/g, " ").trim() || piece);
          }
          const value = parts.join(" ");
          translated.set(sentence, value);
          remember(`${sentenceLanguage}|${sentence}`, value);
        } catch (error) {
          failed += 1;
          lastError = error;
        }
        completed += 1;
        report(onProgress, { completed, total });
      }
    }

    if (total) {
      // The main translator is created first: a missing API fails at once, and a language pack
      // can only be downloaded while the user's click is still fresh.
      await translatorFor(queue.some(item => item.language === mainLanguage) ? mainLanguage : queue[0].language);
      await Promise.all(Array.from({ length: Math.min(WORKERS, total) }, work));
      if (failed === total) throw lastError || translationError("translation-failed", "No sentence was translated");
    }
    return { translate: createLookup(translated), total, failed, language: mainLanguage, cancelled: isCancelled() };
  }

  global.EbayLaptopTranslation = Object.freeze({
    TARGET_LANGUAGE,
    detectLanguage,
    getTranslator,
    isReady,
    isTechnical,
    translateTexts
  });
})(globalThis);
