// Text analysis of a listing: hardware facts, contradictions between sources,
// pre-purchase checks with a verdict and a quote, and warnings. No DOM access.
(function initEbayLaptopInspection(global) {
  "use strict";

  const Text = global.EbayLaptopDescriptionText;

  /* ---------- Hardware facts ---------- */

  const CONFLICT_FIELDS = { ram: "RAM", storage: "Накопичувач", cpu: "Процесор", gpu: "Відеокарта" };
  const RAM_MISSING = "Відсутня";
  const STORAGE_MISSING = "Відсутній";

  // Lines about limits, speeds and other memory are not the installed configuration.
  const LIMIT_LINE = /^(?:[^:]{0,40}\b(?:max(?:imum)?|supported|speed|cache|graphics|video|vram|slots?|free|bandwidth|bus|form factor|technology)\b[^:]{0,30}):/i;
  const LIMIT_PHRASE = /\b(?:up\s*to|max(?:imum)?(?:\s+of)?|supports?|expandable\s+to|upgrad\w+\s+to|bis\s+zu|jusqu['’]?\s*(?:à|a))\s+(?:\w+\s+){0,2}\d+(?:\.\d+)?\s*(?:GB|TB|Go|To)\b(?:\s*(?:of\s+)?(?:RAM|DDR\d\w*|memory|SSD|HDD|storage))?/gi;

  function capacityGb(value, unit) {
    return Number(value) * (/^t/i.test(unit) ? 1000 : 1);
  }

  function formatCapacity(gb) {
    return gb >= 1000 ? `${Math.round(gb / 100) / 10} TB` : `${Math.round(gb)} GB`;
  }

  // 954 GB in Windows, 1000 GB and 1024 GB on a label are the same 1 TB drive.
  function capacityClass(text) {
    const match = String(text).match(/([\d.]+)\s*(GB|TB)/);
    if (!match) return String(text);
    const gb = capacityGb(match[1], match[2]);
    const known = [[28, 34, 32], [56, 66, 64], [108, 130, 128], [220, 260, 256], [460, 525, 512], [900, 1050, 1000], [1800, 2100, 2000], [3600, 4200, 4000]];
    const range = known.find(([min, max]) => gb >= min && gb <= max);
    return String(range ? range[2] : gb);
  }

  function findCpu(source) {
    const patterns = [
      [/\b(?:core\s*(?:\(tm\)|™)?\s*)?ultra\s*([3579])\s+(?:processor\s+)?(\d{3}[a-z]{0,2})\b/i, match => `Ultra ${match[1]} ${match[2].toUpperCase()}`],
      [/\bryzen\s*(?:™\s*)?((?:ai\s+)?(?:max\+?\s+)?[3579])\s+(?:pro\s+)?((?:hx\s+)?\d{3,4}[a-z]{0,2}\d?)\b/i, match => `Ryzen ${match[1].toUpperCase().replace(/\s+/g, " ")} ${match[2].toUpperCase()}`],
      [/\bi([3579])[-\s]{0,3}(\d{4,5}[a-z]{0,2}\d?)\b/i, match => (/^20[12]\d$/.test(match[2]) ? "" : `i${match[1]}-${match[2].toUpperCase()}`)],
      [/\bcore\s+([3579])\s+(\d{3}[a-z]{1,2})\b/i, match => `Core ${match[1]} ${match[2].toUpperCase()}`],
      [/\b(celeron|pentium(?:\s+(?:gold|silver))?|athlon(?:\s+(?:gold|silver))?|atom|xeon)\s+((?:[a-z]\d-|[a-z]{1,2})?\d{3,5}[a-z]{0,2})\b/i, match => `${match[1][0].toUpperCase()}${match[1].slice(1).toLowerCase()} ${match[2].toUpperCase()}`],
      [/\bsnapdragon\s+x\d?\s+(elite|plus)\b/i, match => `Snapdragon X ${match[1][0].toUpperCase()}${match[1].slice(1).toLowerCase()}`]
    ];
    for (const [pattern, format] of patterns) {
      const match = source.match(pattern);
      const value = match && format(match);
      if (value) return value;
    }
    if (/\b(?:apple|macbook|mac)\b/i.test(source)) {
      const apple = source.match(/\bM([1-9])\b(?:\s+(pro|max|ultra)\b)?/i);
      if (apple) return `M${apple[1]}${apple[2] ? ` ${apple[2][0].toUpperCase()}${apple[2].slice(1).toLowerCase()}` : ""}`;
    }
    return "";
  }

  function findGpu(source) {
    const match = source.match(/\b(?:(?:rtx|gtx)\s*(?:a|pro\s+)?\d{3,4}(?:\s*ti\b)?(?:\s+ada\b)?|mx\s?\d{3}\b|quadro\s+[a-z]{0,2}\d{3,4}m?\b|radeon\s+rx\s*\d{3,4}[a-z]{0,2}\b)/i);
    return match ? match[0].toUpperCase().replace(/\s+/g, " ").replace(/^(RTX|GTX)\s*(?=[A\d])/, "$1 ").replace(/(\d)TI$/, "$1 TI") : "";
  }

  function findRam(source) {
    const kind = "(?:RAM|LPDDR\\w*|DDR\\d\\w*|(?:unified\\s+|system\\s+|installed\\s+)?memory|SDRAM|SODIMM|M[ée]moire\\s+vive|Arbeitsspeicher)";
    const patterns = [
      new RegExp(`(?<![\\d.])(?:(\\d)\\s*[x×]\\s*)?(\\d{1,3}(?:\\.\\d)?)\\s*(?:GB|Go)\\s*(?:\\([^)]{0,30}\\)\\s*)?(?:of\\s+|de\\s+)?(?:(?:installed|total|dual[- ]channel|fast|high[- ]speed|\\d{4}\\s*mhz)\\s+)?${kind}(?![\\p{L}])`, "iu"),
      new RegExp(`(?<![\\p{L}])(?:installed\\s+|standard\\s+|total\\s+)?${kind}(?:\\s*\\([^)]{0,20}\\))?(?:\\s+(?:size|capacity|installed))?\\s*(?:[:=–-]|is|of)?\\s*(?:(\\d)\\s*[x×]\\s*)?(\\d{1,3}(?:\\.\\d)?)\\s*(?:GB|Go)\\b`, "iu")
    ];
    for (const pattern of patterns) {
      const match = source.match(pattern);
      const size = match ? Number(match[1] || 1) * Number(match[2]) : 0;
      if (size >= 1 && size <= 256) return `${Math.round(size)} GB`;
    }
    return "";
  }

  function findStorage(source) {
    const kind = "(?:SSD|HDD|eMMC|NVMe|PCIe|M\\.2|SATA|hard\\s*(?:disk\\s+)?drive|solid\\s*state|storage|Festplatte|disque\\s+dur|flash)";
    const text = source.replace(/(\d+(?:\.\d+)?)\s*(GB|TB)\s+(?:free\s+)?of\s+(\d+(?:\.\d+)?)\s*(GB|TB)(?:\s+(?:used|free))?/gi, "$3$4");
    const found = [];
    const add = (value, unit) => {
      const gb = capacityGb(value, unit.replace(/^go$/i, "GB").replace(/^to$/i, "TB"));
      if (gb < 16 || gb > 16000) return;
      const label = formatCapacity(gb);
      if (!found.some(item => capacityClass(item) === capacityClass(label))) found.push(label);
    };
    const after = new RegExp(`(?<![\\d.])(\\d+(?:\\.\\d+)?)\\s*(GB|TB|Go|To)\\s*(?:\\([^)]{0,20}\\)\\s*)?(?:of\\s+|de\\s+)?(?:(?!RAM|memory|L?P?DDR|no\\b|without|and\\b|ohne|kein|sans)[A-Z][\\w-]*\\s+){0,2}?${kind}(?![\\p{L}])`, "giu");
    const before = new RegExp(`(?<![\\p{L}])${kind}(?:\\s+(?:${kind}))*(?:\\s+(?:drive|capacity|size|total))*\\s*\\d?\\s*(?:[:=–-]|is|of|de|von)?\\s*(\\d+(?:\\.\\d+)?)\\s*(GB|TB|Go|To)\\b`, "giu");
    for (const match of text.matchAll(after)) add(match[1], match[2]);
    if (!found.length) for (const match of text.matchAll(before)) add(match[1], match[2]);
    return found.slice(0, 3).join(" + ");
  }

  function facts(text) {
    const source = String(text || "")
      .split(/\r?\n/)
      .filter(line => !LIMIT_LINE.test(line.trim()))
      .join("\n")
      .replace(/(\d),(\d{1,2})(?=\s*(?:GB|TB|Go|To|"|″|Zoll|pouces|inch))/gi, "$1.$2")
      .replace(LIMIT_PHRASE, " ")
      .replace(/\b(?:RAM Size|Memory Size)\s*:?\s*/gi, "RAM: ")
      .replace(/\b(?:SSD(?: Hard Drive)? Capacity|(?:Total )?Solid State Drive Capacity|Hard (?:Disk )?Drive(?: Capacity)?|HDD Capacity)\s*:\s*/gi, "Storage: ")
      .replace(/\b(RAM|Memory|Storage|SSD|HDD|Processor|GPU)\s*:?\s*\n\s*/gi, "$1: ")
      .replace(/\s*[\r\n]+\s*/g, "; ");
    const out = {};
    const cpu = findCpu(source);
    const gpu = findGpu(source);
    if (cpu) out.cpu = cpu;
    if (gpu) out.gpu = gpu;

    const memorySource = source
      .replace(/\b(?:rtx|gtx|mx|radeon|geforce|quadro|gpu)\s*[\w\s]{0,16}?\(?\d+\s*GB\)?(?:\s*(?:v?ram|gddr\d\w*|graphics))?/gi, " ")
      .replace(/\b\d+\s*GB\s*(?:v-?ram|gddr\w*|(?:video|graphics)\s+memory)\b/gi, " ");
    const ram = findRam(memorySource);
    const storage = findStorage(memorySource);
    if (ram) out.ram = ram;
    if (storage) out.storage = storage;

    // "16GB 512GB" or "32GB/1TB" in a title: the usual RAM and drive pair.
    const pair = memorySource.match(/(?<![\d.])(\d+)\s*(?:GB|Go)\s*(?:[|/,+]\s*)?(\d+(?:\.\d+)?)\s*(GB|TB|Go|To)\b/i);
    const pairStorage = pair ? capacityGb(pair[2], pair[3]) : 0;
    if (pair && Number(pair[1]) <= 128 && pairStorage >= 120) {
      if (!out.ram) out.ram = `${Number(pair[1])} GB`;
      if (!out.storage) out.storage = formatCapacity(pairStorage);
    }

    const english = toEnglish(source);
    if (/\b(?:no|without|missing)\s+(?:ram|memory)\b(?!\s+card)|\b(?:ram|memory)\s*(?::|is|was|has been|were)?\s*(?:removed|not included|missing|none)\b/.test(english)) out.ram = RAM_MISSING;
    const drive = "(?:ssd|hdd|storage(?: drive)?|hard drive|drive)";
    if (!out.storage && new RegExp(`\\b(?:no|without|missing)\\s+(?:\\w+\\/)?${drive}\\b|\\b${drive}\\s*(?::|is|was|has been)?\\s*(?:removed|not included|missing|none)\\b`).test(english)) out.storage = STORAGE_MISSING;

    // The size must look like a laptop screen, not like a package dimension.
    const screen = source.match(/(?<![\d.])(1[0-8](?:\.\d)?)\s*[-–]?\s*(?:"|″|”|''|inch(?:es)?\b|zoll\b|pouces\b|in\b(?!\s*(?:the|a|good|great|excellent|very)\b))/i);
    if (screen) out.screen = `${Number(screen[1])}″`;
    return out;
  }

  // "i7-8565U" and "Core i7 8565" describe the same chip.
  function sameCpu(first, second) {
    const model = value => (value.match(/\d{3,5}[A-Z]{0,2}\d?$/) || [value])[0];
    const [a, b] = [model(first), model(second)];
    return a.startsWith(b) || b.startsWith(a);
  }

  function valuesAgree(key, first, second) {
    if (key === "cpu") return sameCpu(first, second);
    if (key === "storage") {
      const classes = second.split(" + ").map(capacityClass);
      return first.split(" + ").some(value => classes.includes(capacityClass(value)));
    }
    return first === second;
  }

  /* ---------- Sentence understanding ---------- */

  // Sellers from Germany, France, Italy and Spain list on ebay.com too. Key words are
  // mapped to English for matching only; quotes always keep the original wording.
  const FOREIGN_TERMS = [
    [/(?<!\p{L})(?:funktionier\p{L}*|geht|l[aä]d\p{L}*|h[aä]lt)(?:\s+\p{L}+){0,3}\s+nicht(?!\p{L})|(?<!\p{L})(?:nicht|non)\s+(?:mehr\s+)?(?:funktion\p{L}*|fonctionnel\p{L}*|funzionant\p{L}*)|ne\s+(?:fonctionne|marche|charge|tient)\s+(?:pas|plus)|no\s+funciona|non\s+funziona/gu, " not working "],
    [/(?:startet|bootet)\s+nicht|ne\s+(?:s['’]allume|d[ée]marre)\s+(?:pas|plus)|non\s+si\s+accende|no\s+enciende/gu, " does not turn on "],
    [/(?<!\p{L})nicht\s+(?:im\s+lieferumfang|enthalten|dabei|inklusive|vorhanden)(?:\s+enthalten)?|non\s+(?:inclus\p{L}*|fourni\p{L}*|incluso)|no\s+incluid[oa]s?/gu, " not included "],
    [/(?<!\p{L})(?:ladeger[aä]t\p{L}*|netzteil\p{L}*|ladekabel|netzger[aä]t|chargeurs?|adaptateurs?\s+secteur|alimentatore|caricatore|caricabatterie?|cargador)(?!\p{L})/gu, " charger "],
    [/(?<!\p{L})(?:akkus?|akkuzustand|akkukapazit[aä]t|akkulaufzeit|batterien?|bater[ií]a|batteria)(?!\p{L})/gu, " battery "],
    [/(?<!\p{L})(?:festplatten?|disque\s+dur|disco\s+(?:duro|rigido))(?!\p{L})/gu, " hard drive "],
    [/(?<!\p{L})(?:arbeitsspeicher|m[ée]moire\s+vive)(?!\p{L})/gu, " ram "],
    [/(?<!\p{L})(?:betriebssystem|syst[èe]me\s+d['’]exploitation)(?!\p{L})/gu, " operating system "],
    [/(?<!\p{L})(?:bildschirm\p{L}*|[ée]cran|schermo|pantalla)(?!\p{L})/gu, " screen "],
    [/(?<!\p{L})(?:tastatur|clavier|tastiera|teclado)(?!\p{L})/gu, " keyboard "],
    [/tastaturdefekt/gu, " keyboard broken "],
    [/(?<!\p{L})(?:geh[aä]use\p{L}*|bo[iî]tier|coque|carcasa)(?!\p{L})/gu, " case "],
    [/(?<!\p{L})(?:als\s+defekt|ersatzteil\p{L}*|bastler\p{L}*|pour\s+pi[èe]ces|pi[èe]ces\s+d[ée]tach[ée]es|per\s+(?:pezzi|ricambi)|para\s+(?:piezas|repuestos))(?!\p{L})/gu, " for parts "],
    [/(?<!\p{L})(?:defekt\p{L}*|kaputt\p{L}*|besch[aä]digt\p{L}*|cass[ée]e?s?|endommag[ée]\p{L}*|d[ée]fectueu\p{L}*|rotto|roto)(?!\p{L})/gu, " broken "],
    [/(?<!\p{L})(?:riss\p{L}{0,2}|fissur\p{L}*|gesprungen)(?!\p{L})/gu, " crack "],
    [/(?<!\p{L})(?:kratzer|rayures?|graffi|ara[ñn]azos)(?!\p{L})/gu, " scratches "],
    [/(?<!\p{L})(?:passwort|mot\s+de\s+passe|contrase[ñn]a)(?!\p{L})/gu, " password "],
    [/bios-?sperre/gu, " bios lock "],
    [/(?<!\p{L})(?:gesperrt|verrouill[ée]\p{L}*|verrouillage|sperre|bloqu[ée]\p{L}*|bloccato)(?!\p{L})/gu, " locked "],
    [/lock(?:ed)?\s+d['’]activation/gu, " activation lock "],
    [/(?<!\p{L})(?:kein(?:e[nrms]?)?|ohne|sans|senza|pas\s+de|aucun\p{L}*|sin(?=\s+(?:battery|charger|hard|ram|cargador)))(?!\p{L})/gu, " no "],
    [/(?<!\p{L})(?:nicht|nie)(?!\p{L})/gu, " not "],
    [/(?<!\p{L})(?:enthalten|inklusive|inkl\.?|mitgeliefert|im\s+lieferumfang|inclus\p{L}{0,2}|fourni\p{L}{0,2}|incluso|incluid[oa])(?!\p{L})/gu, " included "],
    [/(?<!\p{L})(?:funktionier\p{L}*|funktionsf[aä]hig\p{L}*|einwandfrei\p{L}*|fonctionn\p{L}*|funziona|funciona)(?!\p{L})/gu, " works "],
    [/(?<!\p{L})(?:gut(?:e[nmrs]?)?|bon(?:ne)?|buon[oae]?)(?!\p{L})/gu, " good "]
  ];

  function wordCount(text) {
    return text.trim().split(/\s+/).length;
  }

  function toEnglish(text) {
    let value = ` ${String(text || "").toLowerCase()} `.replace(/[’‘]/g, "'");
    for (const [pattern, replacement] of FOREIGN_TERMS) value = value.replace(pattern, replacement);
    return value
      .replace(/\b(?:can't|cannot|can not)\b/g, "can not")
      .replace(/\bwon't\b/g, "will not")
      .replace(/\b(do|does|did|is|are|was|were|has|have|would|could|should)n'?t\b/g, "$1 not")
      .replace(/\bw\/o\b/g, "without")
      .replace(/\s+/g, " ")
      .trim();
  }

  const NEGATOR = /(?:^|[\s(,/-])(?:no|not|without|free (?:of|from)|never|zero|none|nor|neither|non)\b([^,;]*)$/;

  // "no scratches on the lid or cracks" negates both; "no charger and the screen has cracks" does not.
  function isNegated(clause, index, length) {
    const between = clause.slice(0, index).match(NEGATOR)?.[1];
    if (between !== undefined && between.trim().split(/\s+/).length <= 8 && !/\b(?:has|have|had|is|are|was|were|shows?|with|does|do)\b/.test(between)) return true;
    return /^[\s-]*(?:free\b|:\s*(?:no|none)\b)/.test(clause.slice(index + length));
  }

  // First occurrence that is actually stated, e.g. skips "no cracks".
  function affirmed(clause, pattern) {
    const global = new RegExp(pattern.source, "g");
    for (const match of clause.matchAll(global)) if (!isNegated(clause, match.index, match[0].length)) return match[0];
    return "";
  }

  const COMPONENTS = [
    ["screen", "Екран", /\b(?:touch ?screens?|screens?|displays?(?! ?ports?| adapters?)|lcd|pixels?|digiti[sz]er)\b/],
    ["keyboard", "Клавіатура", /\b(?:keyboards?|keycaps?|(?:alt|shift|enter|ctrl|space ?bar|arrow|function) key|keys)\b/],
    ["touchpad", "Тачпад", /\b(?:track ?pads?|touch ?pads?|click ?pads?|track ?points?)\b/],
    ["ports", "Порти", /\b(?:(?:usb|hdmi|charging|charge|power|ethernet|audio|headphone|thunderbolt)[\w\s.-]{0,8}(?:ports?|jacks?|sockets?)|ports?|usb(?:-[ac])?|hdmi)\b/],
    ["hinge", "Завіси", /\bhinges?\b/],
    ["camera", "Камера", /\b(?:web ?cams?|cameras?)\b/],
    ["audio", "Звук", /\b(?:speakers?|microphones?|mics?|audio|sound)\b/],
    ["wifi", "Wi-Fi / Bluetooth", /\b(?:wi-?fi|wlan|bluetooth|wireless)\b/],
    ["fan", "Охолодження", /\bfans?\b/],
    ["fingerprint", "Сканер відбитків", /\bfinger ?print\b/],
    ["case", "Корпус", /\b(?:cases?|casings?|chassis|housing|lid|bezels?|palm ?rest|vents?|body|cabinet|bottom cover|back cover)\b/]
  ];
  const HARD_DEFECT = /\b(?:crack(?:s|ed|ing)?|broken|shatter(?:s|ed)?|damag(?:e|es|ed)|missing|defects?|defective|fault(?:s|y)?|fail(?:s|ed|ing)?|dead(?: pixels?)?|stuck|sticky|loose|inoperable|unresponsive|intermittent(?:ly)?|flicker(?:s|ing)?|(?:vertical |horizontal |white |black |colou?red )lines?|(?:light |backlight )?bleed(?:ing)?|delaminat\w+|burn(?:ed|s)?[- ]?in|screen burns?|(?:white|bright|black|pressure|dark) (?:spots?|marks?)|(?:do(?:es)?|did|is|are|will|can) not (?:\w+ ){0,2}(?:work(?:ing)?|function(?:ing|al)?|respond(?:ing)?|register|detected|recogni[sz]ed)|not (?:\w+ )?(?:working|functioning|functional|responding|detected|recogni[sz]ed)|non-?(?:working|functional|functioning)|requires? (?:a )?(?:\w+ )?(?:press|push)|need(?:s|ed)? (?:to be )?(?:repair(?:s|ed)?|replac(?:ed|ing|ement)))\b/;
  const SOFT_DEFECT = /\b(?:signs? of (?:use|wear)|scratch(?:es|ed)?|scuff(?:s|ed|ing)?|dents?|dented|dings?|chips?|chipped|marks?|stains?|discolou?r\w*|blemish(?:es)?|smudges?|worn|wear|dim)\b/;
  const MINOR = /\b(?:minor|light|slight|small|tiny|cosmetic|superficial)\b/;
  // Advertising praises every screen, so soft words count only as a direct statement about the part.
  const WORKS = /\b(?:works?|functional|functions? (?:as|properly|well|perfectly|correctly|fine)|functioning|(?:is|are|fully|all|perfectly) working|working (?:condition|order|properly|perfectly|well|great|fine|as)|flawless|intact|tested|like new|immaculate|undamaged)\b|(?::|^)\s*working$/;
  const PRAISE = "(?:perfect(?:ly)?(?! for)|excellent|great|good|fine|clean|clear|ok(?:ay)?|bright|responsive|beautiful)";
  const STATED_PRAISE = new RegExp(`\\b(?:is|are|looks?|in|still|100%)\\s+(?:\\w+\\s+){0,2}?${PRAISE}\\b`);
  const SHORT_PRAISE = new RegExp(`\\b${PRAISE}\\b`);
  const LIST_VERB = /^(?:(?:and|all|both|also|are|is|do|have been)\s+)*(?:works?|working|functions?|functional|functioning|tested|ok(?:ay)?|fine)\b/;
  const FEATURE_FREE = /\b(?:flicker|glare)[- ]?free\b|\bfunction keys\b/g;
  const EVERYTHING_WORKS = /\b(?:everything|all (?:functions?|features|keys and ports|components|hardware)|100%|fully|completely|perfectly)\s+(?:\w+ ){0,2}(?:works?|working|functional|functions?|tested|functioning)\b|\bfull(?:y)? (?:working|functional) (?:order|condition)\b/;

  // Guarantees, hypotheses and grading legends mention defects without reporting any.
  const HYPOTHETICAL = /\b(?:if|in case|should you|unless|whether)\b|\b(?:warrant(?:y|ies|ed)|guarantee[ds]?|refunds?|liab\w+|responsib\w+|insur\w+|feedback|misuse|buyer'?s remorse|money back|returns? (?:policy|are|will|label)|in transit|during (?:shipping|transit)|any (?:failure|issue|problem|question|defect)s?)\b/;
  const LEGEND_LINE = /^(?:grade\s+[a-f][+-]?|[a-f][+-]?\s+grade|exceptional|excellent|very good|good|fair|poor|acceptable|mint|like new|open box|cracked (?:back|screen)|delam\w*|for parts)\s*(?:[-–—:=(]|\s-\s)\s*\S.{30,}/i;
  const POLICY_HEADING = /\b(?:shipping|postage|deliver(?:y|ies)|dispatch|returns?|refunds?|payments?|warrant(?:y|ies)|guarantee|terms|polic(?:y|ies)|about (?:us|techbuyer|the seller)|feedback|contact|customer (?:service|support)|support scope|how we operate|our (?:goal|promise|mission)|faq|hours of operation|inspection points|why (?:buy|choose)|notes? for buyers|questions|versand|zahlung|garantie|r[üu]ckgabe|widerruf|livraison|paiement|retours?)\b/i;

  function isNear(clause, pattern, afterOnly = false) {
    const stated = affirmed(clause, pattern);
    if (!stated) return false;
    const position = clause.indexOf(stated);
    return COMPONENTS.some(([, , component]) => {
      const match = clause.match(component);
      if (!match) return false;
      const gap = position > match.index ? position - match.index - match[0].length : match.index - position - stated.length;
      return gap <= 45 && (!afterOnly || position > match.index || stated === "clean");
    });
  }

  // Splits a sentence into clauses and finds what is said about each part of the laptop.
  function componentFindings(sentence) {
    const text = toEnglish(sentence);
    if (HYPOTHETICAL.test(text)) return [];
    const clauses = text.split(/\s*[,;•|()]\s*|\s+[–—-]\s+|\.\s+|\s+(?:but|however|although|though|except)\s+/).filter(Boolean);
    const findings = [];
    let subjects = [];
    let subjectsClosed = true;
    let negatedList = false;
    let nounList = false;
    for (const clause of clauses) {
      const cleaned = clause.replace(FEATURE_FREE, " ").replace(/\bkey (?:spec|feature|highlight|detail|point)\w*/g, " ").replace(/\b(?:product|license|windows) keys?\b/g, " ");
      const named = COMPONENTS.filter(([, , pattern]) => pattern.test(cleaned)).map(([key]) => key);
      if (named.length) subjects = subjectsClosed ? named : subjects.concat(named);
      const hardStated = affirmed(cleaned, HARD_DEFECT);
      const softStated = affirmed(cleaned, SOFT_DEFECT);
      const mentionsDefect = HARD_DEFECT.test(cleaned) || SOFT_DEFECT.test(cleaned);
      // "no scratches, dents or cracks": the negation covers the rest of the list.
      const continuesList = !named.length || /^(?:or|nor)\b/.test(cleaned);
      const bareDefect = mentionsDefect && continuesList && COMPONENTS.reduce((rest, [, , pattern]) => rest.replace(pattern, " "), cleaned).replace(HARD_DEFECT, " ").replace(SOFT_DEFECT, " ").replace(/\b(?:and|or|nor|any|major|visible|noticeable|deep|heavy|other|no|signs?|of|on|in|the|its)\b/g, " ").trim() === "";
      const negated = mentionsDefect && !hardStated && !softStated;
      const listNegation = negatedList && bareDefect;
      const shortClause = wordCount(cleaned) <= 6;
      // Praise must stand next to the part; "excellent keyboard" alone is advertising, "keyboard: excellent" is not.
      const praised = named.length
        ? isNear(cleaned, WORKS) || isNear(cleaned, STATED_PRAISE) || (shortClause && isNear(cleaned, SHORT_PRAISE, true))
        // "keyboard, trackpad and ports, all work" covers the whole list.
        : nounList && LIST_VERB.test(cleaned);
      const kind = listNegation || negated ? "good"
        : hardStated ? (MINOR.test(cleaned) ? "warn" : "bad")
          : softStated ? "warn"
            : praised ? "good" : "";
      negatedList = negated || listNegation;
      nounList = !kind && (named.length > 0 || nounList) && shortClause;
      if (!kind) { subjectsClosed = false; continue; }
      for (const subject of new Set(subjects)) findings.push({ component: subject, status: kind });
      subjectsClosed = true;
    }
    return findings;
  }

  /* ---------- Checks ---------- */

  const RANK = { good: 1, warn: 2, bad: 3 };

  function worst(findings) {
    return findings.reduce((result, item) => (!result || RANK[item.status] > RANK[result.status] ? item : result), null);
  }

  const CHARGER = "(?:chargers?|charging (?:cable|cord|brick|adapter)|(?:ac|power|charging|mains)(?: ac)?(?: power)? (?:adap[t]?[eo]rs?|cords?|supply|supplies|bricks?|cables?)|ac cord|adap[t]?[eo]r|psu)";

  function chargerStatus(sentence, { title = false, section = "" } = {}) {
    let text = toEnglish(sentence);
    if (title) text = text.replace(/\b(no|without|with|w\/)\s+ac\b/g, "$1 charger");
    if (!new RegExp(`\\b${CHARGER}\\b`).test(text) || /\bif\b|\busb adap|\bmini mouse\b.*\badap/.test(text)) return null;
    const rx = source => new RegExp(source.replace(/CH/g, CHARGER));
    const missing = [
      "\\b(?:no|without|missing|lacks?)\\s+(?:[\\w/&-]+\\s+){0,4}?CH\\b",
      "\\bCH\\b(?:\\s+(?!and\\b)[\\w/]+){0,4}?[\\s:–-]*(?:is |are )?(?:not (?:\\w+ )?(?:included|provided|supplied|available)|missing|sold separately|excluded)",
      "\\bnot (?:\\w+ ){0,2}?(?:include|come|have|ship|supplied|sold)\\b[^.;]{0,60}?\\bCH\\b",
      "\\bCH\\b\\s*(?:included)?\\s*[:=?]\\s*(?:no\\b|not\\b|none|n/a)"
    ];
    if (missing.some(pattern => rx(pattern).test(text))) return { status: "bad", value: "немає" };
    const included = [
      "\\bCH\\b[^.;]{0,50}\\b(?:included|provided|supplied)\\b",
      "\\b(?:included|includes?|including|comes? with|supplied with|sold with|ships? with|along with|complete with|original|genuine|oem)\\b[^.;]{0,80}\\bCH\\b",
      "\\bCH\\b\\s*(?:included)?\\s*[:=?]\\s*(?:yes|included|✓|[\\w ]{0,20}\\d{2,3}\\s*w\\b)",
      "^(?:\\d\\s*x?\\s+)?(?:with\\s+|\\+\\s*)?(?:\\w+\\s+){0,2}CH$"
    ];
    if (section === "notIncluded") return { status: "bad", value: "немає" };
    if (section !== "included" && !included.some(pattern => rx(pattern).test(text)) && !(title && rx("\\bwith\\b[^.;]{0,20}\\bCH\\b|\\bCH\\b").test(text))) return null;
    const watts = text.match(/\b(\d{2,3})\s*w\b/);
    return { status: "good", value: watts ? `${watts[1]} W` : "у комплекті" };
  }

  function batteryStatus(sentence) {
    const text = toEnglish(sentence).replace(/\b(?:bios|cmos|rtc|backup)\s+batter(?:y|ies)[^,.;]*/g, " ");
    const cycles = text.match(/\b(\d{1,4})\s*(?:(?:full|charge|charging|battery)\s+)*cycles?\b/) || text.match(/\bcycles?(?:\s+count)?\s*(?:is|of|at|:|-)?\s*(\d{1,4})\b/);
    const isBattery = /\bbatter(?:y|ies)\b/.test(text);
    if (!isBattery && !cycles) return null;
    const result = { status: "", value: "", cycles: cycles ? Number(cycles[1]) : null, percent: null };

    const percent = /(?:(at least|min(?:imum)?\.?|over|above|more than|≥|>)\s*)?(\d{1,3})(?:\s*%?\s*[-–]\s*(\d{1,3}))?\s*%(\s*\+|\s+(?:or|and)\s+(?:better|higher|more|above|greater))?/g;
    for (const match of text.matchAll(percent)) {
      const tail = text.slice(match.index + match[0].length, match.index + match[0].length + 24);
      const [low, high] = [Number(match[2]), match[3] ? Number(match[3]) : null];
      if (low > 100 || (high && high > 100)) continue;
      if (/^\s*(?:charged?\s+(?:shown|level|now)|charged\b|functional|working|works|tested|genuine|original|new\b|satisf|positive|srgb|dci|ntsc)/.test(tail)) continue;
      result.percent = high ? high < 60 ? high : low : low;
      result.value = high ? `${low}–${high}%` : match[1] || match[4] ? `від ${low}%` : `${low}%`;
      break;
    }

    const explicitlyBad = [
      /\b(?:no|without|missing)\s+(?:\w+\s+){0,2}?batter(?:y|ies)\b(?!\s+(?:issues?|problems?|report|warranty|info|test|life|health|swelling))/,
      /\bbatter(?:y|ies)\b(?:\s+(?:is|are|was|has|have|been|pack|completely|totally|also)){0,3}\s*[:-]?\s*(?:not (?:\w+ )?(?:included|installed|present|working|charging|holding|good)|none\b|missing|removed|dead|bad|swollen|bloated|broken|defective|faulty|failed|shot|gone|kaput|(?:\w+ )?degraded)/,
      /\b(?:dead|bad|swollen|bloated|failing|failed|defective|faulty|broken|non-?working)\s+(?:\w+\s+)?batter(?:y|ies)\b/,
      /\bnot (?:\w+ ){0,4}(?:hold(?:ing)?|take|keep)\b[^.;]{0,16}\bcharge\b/,
      /\bbatter(?:y|ies)\b[^.;,]{0,30}\b(?:will|do|does|can|is|are) not (?:\w+ )?(?:charge|charging|work|hold)/,
      /\bbatter(?:y|ies)\b[^.;]{0,30}\b(?:needs?|requires?|should be)\s+(?:a\s+)?(?:to be\s+)?(?:new\b|replac\w+)/,
      /\bneeds? (?:a )?(?:new|replacement) batter/,
      /\bbattery (?:issues?|problems?|failure|error)\b/
    ];
    if (isBattery && /\bmay not\b/.test(text) && result.percent === null) return { ...result, status: "warn", value: "без гарантії" };
    if (isBattery && explicitlyBad.some(pattern => pattern.test(text)) && !/\bno (?:known )?battery (?:issues?|problems?)\b/.test(text)) {
      const absent = /\b(?:no|without|missing)\s+(?:\w+\s+){0,2}?batter|\bbatter(?:y|ies)\b(?:\s+\w+){0,2}\s*[:-]?\s*(?:not (?:\w+ )?(?:included|installed|present)|none\b|missing|removed)/.test(text);
      return { ...result, status: "bad", value: absent ? "немає" : result.value || "зношена або несправна" };
    }
    if (result.percent !== null) return { ...result, status: result.percent >= 80 ? "good" : result.percent >= 60 ? "warn" : "bad" };
    if (result.cycles !== null) return { ...result, status: result.cycles > 500 ? "warn" : "good", value: `${result.cycles} циклів` };
    if (/\b(?:not guaranteed|no guarantee|not warrant\w+|(?:not|un) ?tested|unknown|moderate|fair|weak|poor|worn|short|limited|low|flat|may (?:need|require|have)|(?:used|as is) condition)\b/.test(text)) return { ...result, status: "warn", value: "без гарантії" };
    if (/\b(?:hold(?:s|ing)?\s+(?:a\s+|its\s+)?(?:\w+\s+){0,2}charge|good|great|excellent|strong|healthy|perfect|works?|working|functional|new|decent|ok(?:ay)?|fine|tested|normal|optimal)\b/.test(text)) return { ...result, status: "good", value: "працює" };
    return null;
  }

  // Battery reports list both capacities, often on separate lines.
  function capacityHealth(text) {
    const number = value => Number(String(value).replace(/[\s,.](?=\d{3})/g, "").replace(",", "."));
    const design = text.match(/\b(?:design|original|factory)\s+(?:charge\s+)?capacity\s*[:=]?\s*([\d][\d.,]*)/i);
    const full = text.match(/\b(?:full\s+charge|current(?:\s+full)?|battery)\s+capacity\s*[:=]?\s*([\d][\d.,]*)/i);
    if (!design || !full) return null;
    const percent = Math.round((number(full[1]) / number(design[1])) * 100);
    return percent > 5 && percent <= 110 ? Math.min(percent, 100) : null;
  }

  const BIOS_TERM = "(?:(?:bios|uefi|supervisor|firmware|efi)(?:\\s*\\/\\s*(?:bios|uefi))?\\s*(?:is\\s+|are\\s+)?(?:admin\\w*\\s+)?(?:pass(?:word|code)s?|pw|lock(?:ed|s)?|protected|password[- ]protected))";
  const MDM_TERM = "(?:mdm|autopilot|intune|computrace|absolute(?=\\s*(?:persistence|software|:|$))|activation[- ]?lock(?:ed)?|i ?cloud(?: lock(?:ed)?)?|remote management|find my mac)";
  const LOCK_OFF = "(?:no|none|not|off|disabled|clear(?:ed)?|clean|unlocked|removed|free|inactive|deactivated|n/a)";

  function lockStatus(sentence, term) {
    const text = toEnglish(sentence);
    if (/\bif\b/.test(text)) return null;
    const mention = new RegExp(`\\b${term}`).exec(text);
    if (!mention) return null;
    const before = text.slice(0, mention.index);
    const after = text.slice(mention.index + mention[0].length);
    const clear = /\b(?:no|not|without|free (?:of|from)|never|removed|unlocked|un-?enrolled from)\b(?:[\s,/&]+[\w-]+){0,6}[\s,/&]*$/.test(before)
      || new RegExp(`^s?\\s*(?:enabled|status|lock(?:ed)?|password)?\\s*[:=?-]\\s*${LOCK_OFF}\\b`).test(after)
      || new RegExp(`^s?\\s*(?:locks?\\s+)?(?:is|are|has been|have been|was)?\\s*(?:fully\\s+)?${LOCK_OFF}\\b`).test(after)
      || /^\s*(?:lock )?free\b/.test(after);
    return { status: clear ? "good" : "bad" };
  }

  function assessLocks(lines) {
    const bios = [];
    const mdm = [];
    for (const line of lines) {
      const biosStatus = /\bbios\b[^.;]{0,20}\bunlocked\b|\bunlocked bios\b/i.test(line.text) ? { status: "good" } : lockStatus(line.text, BIOS_TERM);
      if (biosStatus) bios.push({ ...biosStatus, evidence: line });
      const mdmStatus = lockStatus(line.text, MDM_TERM);
      if (mdmStatus) mdm.push({ ...mdmStatus, evidence: line });
    }
    const worstBios = worst(bios);
    const worstMdm = worst(mdm);
    const locked = [worstBios, worstMdm].find(item => item?.status === "bad");
    if (locked) return { status: "bad", value: locked === worstBios ? "BIOS заблоковано" : "є прив'язка", evidence: locked.evidence };
    if (worstBios && worstMdm) return { status: "good", value: "чисто", evidence: worstBios.evidence };
    if (worstBios) return { status: "partial", value: "BIOS чистий", evidence: worstBios.evidence, question: "Is this laptop free of MDM, Windows Autopilot, Computrace and activation locks?" };
    if (worstMdm) return { status: "partial", value: "MDM немає", evidence: worstMdm.evidence, question: "Is the BIOS/UEFI free of any supervisor or administrator password?" };
    return null;
  }

  const QUESTIONS = {
    battery: "Could you share the battery health percentage and cycle count, or a battery report?",
    charger: "Is a compatible charger included, and what is its wattage?",
    locks: "Is this laptop free of BIOS/UEFI passwords, MDM, Windows Autopilot and activation locks?",
    screen: "Does the screen have any cracks, dead pixels, bright spots or lines?",
    input: "Have all keys, USB ports and charging ports been tested and confirmed working?"
  };

  function check(key, label, finding) {
    return {
      key,
      label,
      status: finding?.status || "unknown",
      value: finding?.value || "",
      evidence: finding?.evidence || null,
      question: finding ? finding.question || "" : QUESTIONS[key]
    };
  }

  /* ---------- Warnings ---------- */

  const WARNINGS = [
    ["parts", "bad", "На запчастини або під ремонт", /\b(?:for|as)\s+(?:spare\s+|replacement\s+)?parts\b|\bspares (?:or|and|\/|&) repairs?\b|\bparts\s+(?:only|or\s+(?:repair|not working)|\/\s*repair)\b|\brepair (?:candidate|only)\b|\bnot working\s*$|\bsold (?:as )?(?:broken|not working|defective)\b/],
    ["power", "bad", "Не вмикається або не завантажується", /\b(?:do|does|did|will|can) not (?:(?:even|always|fully|properly) )?(?:power|turn on|turn up|boot|start up|start\b|post\b)|\bfails? to (?:power|turn on|boot|start)|\bno (?:power(?! ?(?:cables?|cords?|supply|adap\w+|bricks?|leads?))|post|signs? of life)\b|\bnot (?:powering|turning|booting)\b/],
    ["board", "bad", "Проблема з материнською платою", /\b(?:mother|main|logic|system) ?board\b[^.;]{0,30}\b(?:issues?|faults?|faulty|fail\w*|problems?|dead|bad|missing|damag\w+|broken)\b/],
    ["liquid", "bad", "Залиття рідиною", /\b(?:water|liquid|coffee|spill|moisture)\s*(?:damaged?|spill(?:ed|age)?|exposure|ingress)\b|\bspilled\b/],
    ["errors", "warn", "Збої в роботі", /\b(?:blue ?screens?|bsod|random(?:ly)? (?:shuts?|restarts?|reboots?|freez)\w*|shuts? (?:down|off) (?:random|by itself|after)|overheat\w*|artifacts?|(?:device manager shows?|shows?) (?:a |an )?(?:warning|error))\b/],
    ["untested", "warn", "Не перевірено або «як є»", /\b(?:un-?tested|not (?:been )?(?:fully )?tested|sold (?:strictly )?as[- ]is|as[- ]is(?:,| condition| where|$)|unable to (?:test|verify)|no way to test|can not (?:test|verify|be tested))\b/],
    ["os", "warn", "Без операційної системи", /\b(?:no|without)\s+(?:os|operating system|windows)\b|\b(?:os|operating system)(?: and software)?\s*(?::|is|are)?\s*(?:not (?:included|installed)|none|missing|removed)\b|\bwindows (?:is )?not activated\b/],
    ["photo", "warn", "Фото може бути не цього ноутбука", /\bstock (?:photos?|images?|pictures?)\b|\b(?:example|sample|representative|reference) (?:photos?|images?|pictures?)\b|\b(?:photos?|images?|pictures?) (?:is|are|above are|shown are) (?:a |an |for )?(?:\w+ )?(?:stock|examples?|samples?|representative|reference|illustration)\b/],
    ["returns", "warn", "Без повернення", /\bno returns?\b|\breturns? (?:are |is )?not accepted\b|\b(?:do|does|will) not accept (?:any )?returns?\b|\b(?:all )?sales? (?:is |are )?(?:strictly |considered )?final\b/]
  ];
  // These are valid even inside policy sections and next to the word "return".
  const POLICY_WARNINGS = new Set(["returns", "photo", "parts", "untested"]);

  function collectWarnings(lines, storage) {
    const warnings = [];
    const add = (key, status, label, line) => {
      if (!warnings.some(item => item.key === key)) warnings.push({ key, status, label, evidence: line });
    };
    for (const line of lines) {
      const text = toEnglish(line.text);
      const hypothetical = HYPOTHETICAL.test(text);
      for (const [key, status, label, pattern] of WARNINGS) {
        if (line.policy && !POLICY_WARNINGS.has(key)) continue;
        if (hypothetical && key !== "returns" && key !== "photo") continue;
        if (key === "parts" && /\b(?:replacement|harvest\w*|no|free of|missing) (?:\w+ )?parts\b|\bgreat for\b/.test(text)) continue;
        const stated = key === "liquid" || key === "errors" || key === "board" ? affirmed(text, pattern) : pattern.test(text);
        if (stated) add(key, status, label, line);
      }
      if (/\b(?:no|without|missing)\s+(?:ram|memory)\b(?!\s+card)|\b(?:ram|memory)\s*(?::|is)?\s*(?:not included|removed|missing|none)\b/.test(text)) add("ram", "warn", "Без оперативної пам'яті", line);
      if (storage === STORAGE_MISSING && /\b(?:no|without|missing)\s+(?:\w+\/)?(?:ssd|hdd|storage|hard drive|drive)\b|\b(?:ssd|hdd|storage|drive)\s*(?::|is)?\s*(?:not included|removed|missing|none)\b/.test(text)) add("storage", "warn", "Без накопичувача", line);
    }
    return warnings;
  }

  /* ---------- Lines ---------- */

  function sectionOf(heading) {
    if (NOT_INCLUDED_HEADING.test(heading)) return "notIncluded";
    if (INCLUDED_HEADING.test(heading)) return "included";
    if (POLICY_HEADING.test(heading)) return "policy";
    return CONDITION_LABEL.test(heading) ? "condition" : "";
  }

  // Three or more "Good - …" lines are a grading legend that does not describe this unit.
  function legendRange(blocks) {
    const indexes = blocks.map((block, index) => (block.t !== "gap" && LEGEND_LINE.test(Text.blockText(block)) ? index : -1)).filter(index => index >= 0);
    return indexes.length >= 3 ? [indexes[0], indexes[indexes.length - 1]] : [Infinity, -Infinity];
  }

  // Walks the blocks with the section they belong to. The grading legend is left out.
  function annotate(blocks) {
    const legend = legendRange(blocks);
    const result = [];
    let section = "";
    let sectionIsEmpty = false;
    blocks.forEach((block, index) => {
      if (block.t === "gap" || (index >= legend[0] && index <= legend[1])) return;
      if (block.t === "h") {
        const next = sectionOf(block.x);
        // "Package included" / "Laptop, battery, charger": the second bold line is the content.
        const isContent = !next && sectionIsEmpty && (section === "included" || section === "notIncluded");
        if (!isContent) {
          section = next;
          sectionIsEmpty = true;
          result.push({ block, index, section, heading: true });
          return;
        }
      }
      // An unrelated "Label: value" line means that the list of accessories is over.
      if (block.t === "kv" && (section === "included" || section === "notIncluded") && !ACCESSORY.test(block.k)) section = "";
      sectionIsEmpty = false;
      result.push({ block, index, section: (block.k && sectionOf(block.k)) || section, heading: false });
    });
    return result;
  }

  // Flattens blocks to sentences, remembering whether they belong to a seller policy.
  function blockLines(blocks, source) {
    const lines = [];
    for (const { block, index, section } of annotate(blocks)) {
      const parts = block.t === "row" ? block.c.filter(Boolean) : Text.sentences(block.x);
      parts.forEach((sentence, part) => {
        // The label belongs to the first sentence: "Battery: does not hold a charge".
        const label = part ? "" : block.k || "";
        lines.push({ text: label ? `${label}: ${sentence}` : sentence, label, quote: sentence, source, section, policy: section === "policy", block: index });
      });
    }
    return lines;
  }

  function sourceLines(source) {
    if (source.blocks) return blockLines(source.blocks, source.label);
    return String(source.text || "").split("\n").flatMap(line => {
      const [, label = "", value = line] = line.match(/^([^:]{2,45}):\s+(\S.*)$/) || [];
      return Text.sentences(value).map(sentence => ({
        text: label ? `${label}: ${sentence}` : sentence,
        label,
        quote: sentence,
        source: source.label,
        section: "",
        policy: false
      }));
    });
  }

  // sources: [{ kind: "title" | "specifics" | "notes" | "description", label, text, blocks? }]
  function inspect(sources, { variations = false } = {}) {
    const parsed = sources.map(source => ({ ...source, facts: facts(source.text) }));
    const conflicts = [];
    for (const [key, label] of Object.entries(CONFLICT_FIELDS)) {
      if (variations && (key === "ram" || key === "storage")) continue;
      const values = parsed.filter(source => source.facts[key]).map(source => ({ source: source.label, value: source.facts[key] }));
      const disagree = values.some((first, index) => values.slice(index + 1).some(second => !valuesAgree(key, first.value, second.value)));
      if (disagree) conflicts.push({ key, label, values });
    }

    const config = {};
    // eBay's own fields and the description are more precise than a title.
    for (const kind of ["specifics", "description", "notes", "title"]) {
      const source = parsed.find(item => item.kind === kind);
      for (const [key, value] of Object.entries(source?.facts || {})) if (!config[key]) config[key] = value;
    }

    const titleLines = sources.filter(source => source.kind === "title").flatMap(sourceLines);
    const allLines = sources.filter(source => source.kind !== "title").flatMap(sourceLines);
    const lines = allLines.filter(line => !line.policy);
    // The description explains more than the title, so its words are quoted first.
    const everything = lines.concat(titleLines);

    const batteryFindings = everything.map(line => ({ line, finding: batteryStatus(line.text) })).filter(item => item.finding?.status)
      .map(({ line, finding }) => ({ ...finding, evidence: line }));
    let battery = null;
    if (batteryFindings.length) {
      const measured = batteryFindings.filter(item => item.percent !== null);
      const broken = batteryFindings.find(item => item.status === "bad" && item.percent === null);
      battery = broken || measured.find(item => !/–|від/.test(item.value)) || measured[0] || worst(batteryFindings);
      const cycles = batteryFindings.find(item => item.cycles !== null)?.cycles;
      if (cycles !== undefined && battery.percent !== null) battery = { ...battery, value: `${battery.value}, ${cycles} циклів` };
    }
    const health = capacityHealth(allLines.map(line => line.text).join("\n"));
    if (health !== null && (!battery || (battery.percent === null && battery.value !== "немає"))) {
      battery = {
        status: health >= 80 ? "good" : health >= 60 ? "warn" : "bad",
        value: `${health}%`,
        evidence: lines.find(line => /\b(?:full charge|battery) capacity\b/i.test(line.text)) || battery?.evidence
      };
    }

    const chargerFindings = [
      ...lines.map(line => ({ line, finding: chargerStatus(line.text, line) })),
      ...titleLines.map(line => ({ line, finding: chargerStatus(line.text, { title: true }) }))
    ].filter(item => item.finding).map(({ line, finding }) => ({ ...finding, evidence: line }));
    let charger = worst(chargerFindings);
    if (charger?.status === "bad" && chargerFindings.some(item => item.status === "good")) {
      charger = { ...charger, status: "warn", value: "дані різняться", question: QUESTIONS.charger };
    }

    const components = new Map();
    const general = [];
    for (const line of everything) {
      for (const finding of componentFindings(line.text)) {
        if (!components.has(finding.component)) components.set(finding.component, []);
        components.get(finding.component).push({ ...finding, evidence: line });
      }
      const text = toEnglish(line.text);
      const aboutPart = COMPONENTS.some(([, , pattern]) => pattern.test(text)) && !/\b(?:everything|all functions?)\b/.test(text);
      if (EVERYTHING_WORKS.test(text) && !aboutPart && !HYPOTHETICAL.test(text) && !/\bnot (?:\w+ )?(?:fully|everything|all)\b/.test(text)) {
        general.push({ status: "good", evidence: line });
      }
    }
    const componentCheck = (keys, words) => {
      const result = worst(keys.flatMap(key => components.get(key) || []));
      return result ? { ...result, value: words[result.status] } : null;
    };
    const screen = componentCheck(["screen"], { good: "цілий", warn: "є сліди", bad: "пошкоджено" });
    const input = componentCheck(["keyboard", "touchpad", "ports"], { good: "працюють", warn: "є сліди", bad: "є несправність" })
      || (general[0] ? { ...general[0], value: "працюють" } : null);

    const checks = [
      check("battery", "Батарея", battery),
      check("charger", "Зарядка", charger),
      check("locks", "BIOS / MDM", assessLocks(everything)),
      check("screen", "Екран", screen),
      check("input", "Клавіатура й порти", input)
    ];

    const attention = checks
      .filter(item => item.status === "bad" || item.status === "warn")
      .map(({ key, label, status, value, evidence }) => ({ key, label: value ? `${label}: ${value}` : label, status, evidence }));
    for (const [key, label] of COMPONENTS) {
      if (["screen", "keyboard", "touchpad", "ports"].includes(key)) continue;
      const problem = (components.get(key) || []).find(item => item.status === "bad");
      if (problem) attention.push({ key, label: `${label}: пошкодження`, status: key === "case" ? "warn" : "bad", evidence: problem.evidence });
    }
    attention.push(...collectWarnings(allLines.concat(titleLines), config.storage));
    attention.sort((first, second) => RANK[second.status] - RANK[first.status]);

    const questions = checks.map(item => item.question).filter(Boolean);
    for (const conflict of conflicts) {
      questions.push(`Could you confirm the actual ${conflict.key.toUpperCase()} configuration? The listing contains conflicting values: ${conflict.values.map(value => value.value.replace(RAM_MISSING, "none").replace(STORAGE_MISSING, "none")).join(" / ")}.`);
    }
    return { config, conflicts, checks, attention, questions };
  }

  /* ---------- Facts from the description ---------- */

  const SPEC_LABELS = [
    ["model", "Модель", /^(?:(?:laptop )?model(?: name)?|modell|mod[èe]le)$/i],
    ["cpu", "Процесор", /^(?:processors?|cpu(?: model| type)?|processor (?:type|model|name)|prozessor|processeur)$/i],
    ["ram", "Пам'ять", /^(?:(?:installed |standard |system )?(?:memory|ram)(?: \(ram\)| size| capacity)?|arbeitsspeicher|m[ée]moire(?: vive)?)$/i],
    ["storage", "Накопичувач", /^(?:storage(?: capacity| drive)?|ssd(?: capacity)?|hdd|hard (?:disk )?drive(?: \d)?|(?:total )?solid state drive capacity|drive|festplatte|stockage)$/i],
    ["gpu", "Графіка", /^(?:graphics(?: card| module| controller model)?|gpu|video(?: card)?|grafik(?:karte)?|carte graphique)$/i],
    ["screen", "Дисплей", /^(?:display|screen(?: size)?|bildschirm|anzeige|[ée]cran)$/i],
    ["resolution", "Роздільність", /^(?:(?:screen |maximum |display )?resolution)$/i],
    ["os", "ОС", /^(?:operating system|os|windows edition|betriebssystem|syst[èe]me d['’]exploitation)$/i],
    ["battery", "Батарея", /^(?:battery(?: health| life| condition)?|akku(?:zustand)?|batterie)$/i],
    ["keyboard", "Клавіатура", /^(?:keyboard(?: localization| layout| language)?|tastatur|clavier)$/i],
    ["ports", "Порти", /^(?:ports?(?: & connectivity)?|connectivity|anschl[üu]sse|connectique)$/i],
    ["wireless", "Зв'язок", /^(?:wi-?fi(?: type| generation)?|wireless(?: card| lan)?|bluetooth|kabellos)$/i],
    ["webcam", "Камера", /^(?:web ?cam|camera)$/i],
    ["audio", "Аудіо", /^(?:audio|sound|speakers?)$/i],
    ["bios", "BIOS", /^(?:bios(?: version)?)$/i],
    ["weight", "Вага", /^(?:weight(?: \(approximate\))?|gewicht|poids)$/i],
    ["grade", "Оцінка", /^(?:(?:cosmetic |physical |r2 physical|r2 functional|overall |functionality )?grade|r2 (?:physical|functional))$/i]
  ];
  const INCLUDED_HEADING = /^(?:(?:what['’]?s|what is) (?:included|in the box)|included(?: (?:items|accessories|in (?:the )?(?:box|sale)))?|in the box|package (?:contents?|includes?|included)|contents|lieferumfang|contenu(?: du colis)?)$/i;
  const NOT_INCLUDED_HEADING = /^(?:(?:what['’]?s|what is) not included|not included|not in the box|nicht (?:enthalten|im lieferumfang)|non inclus)$/i;
  const ACCESSORY = /\b(?:charg\w+|adap\w+|power|cables?|cords?|battery|laptop|notebook|unit|box|manuals?|bag|case|mouse|dock\w*|stylus|pen|extras?|accessor\w+|\d+x?)\b/i;
  const PLAIN_CONDITION_LABEL = /^(?:(?:item )?condition|(?:additional )?notes?|please note|zustand|[ée]tat)$/i;
  const EMPTY_VALUE = /^(?:yes|no|ja|nein|oui|non|n\/a|none|-+)$/i;
  const CONDITION_LABEL = /^(?:(?:cosmetic |physical |overall |item )?condition(?: notes?| details?| description)?|cosmetics?|functionality|known (?:issues?|defects?)|defects?|issues?|flaws|exterior|(?:additional )?notes?|please note|zustand|[ée]tat|d[ée]fauts?(?: constat[ée]s)?)$/i;
  const CONDITION_FACT = /\b(?:fully functional|works?|working|functional|tested|wear|worn|scratch\w*|scuff\w*|dents?|dented|dings?|damag\w+|crack\w*|broken|missing|dead pixels?|loose|sticky|stuck|repair\w*|replac\w+|refurbished|flaws?|defects?|defective|issues?|blemish\w*|like new|(?:good|great|excellent|fair|poor|used|mint|perfect) (?:\w+ )?(?:condition|shape)|not included)\b/;

  function specField(label) {
    return SPEC_LABELS.find(([, , pattern]) => pattern.test(String(label).trim()))?.slice(0, 2) || null;
  }

  // Skips repeats and shorter versions of a statement that is already listed.
  function addUnique(list, value, limit) {
    const cleaned = String(value || "").trim();
    if (!cleaned || cleaned.length > 700) return;
    const key = text => text.toLowerCase().replace(/[^\p{L}\p{N}%]+/gu, " ").trim();
    const added = key(cleaned);
    if (!added || list.some(item => key(item).includes(added))) return;
    const shorter = list.findIndex(item => added.includes(key(item)));
    if (shorter >= 0) list[shorter] = cleaned;
    else if (list.length < limit) list.push(cleaned);
  }

  function sellerInfo(blocks) {
    const info = { condition: [], battery: [], power: [], included: [], notIncluded: [], specs: [] };

    function addSpec(label, value) {
      const field = specField(label);
      if (!field) return "";
      if (EMPTY_VALUE.test(value)) return field[0];
      const existing = info.specs.find(spec => spec.key === field[0]);
      if (!existing) info.specs.push({ key: field[0], label: field[1], values: [value] });
      else addUnique(existing.values, value, 2);
      return field[0];
    }

    function classify(sentence, quote, isCondition) {
      const text = toEnglish(sentence);
      if (/\b(?:if|unless)\b/.test(text)) return;
      const battery = batteryStatus(sentence);
      const charger = chargerStatus(sentence);
      if (battery?.status) addUnique(info.battery, quote, 3);
      if (charger) addUnique(info.power, quote, 2);
      if (HYPOTHETICAL.test(text)) return;
      const findings = componentFindings(sentence);
      // A sentence only about the battery or charger already has its own row.
      if (findings.length || ((isCondition || CONDITION_FACT.test(text)) && !battery?.status && !charger && sentence.length <= 320)) {
        addUnique(info.condition, quote, 8);
      }
    }

    for (const { block, section, heading } of annotate(blocks)) {
      if (section === "policy") continue;
      if (heading) {
        if (!section && !block.x.includes("&")) classify(block.x, block.x, false);
        continue;
      }
      if (block.t === "row") {
        if (!block.hd) addSpec(block.c[0], block.c.slice(1).filter(Boolean).join(" · "));
        continue;
      }
      if (section === "included" || section === "notIncluded") {
        const ownLabel = block.k && sectionOf(block.k) === section;
        addUnique(info[section], block.k && !ownLabel ? `${block.k}: ${block.x}` : block.x, 12);
        continue;
      }
      const spec = block.k ? addSpec(block.k, block.x) : "";
      if (spec && !["battery", "keyboard", "screen", "webcam", "audio", "ports"].includes(spec)) continue;
      Text.sentences(block.x).forEach((sentence, index) => {
        const labelled = block.k && !index ? `${block.k}: ${sentence}` : sentence;
        const plain = PLAIN_CONDITION_LABEL.test(block.k || "");
        classify(labelled, plain ? sentence : labelled, section === "condition" && !spec);
      });
    }
    const order = SPEC_LABELS.map(([key]) => key);
    // Battery statements have their own row; the spec is shown only when there are none.
    info.specs = info.specs
      .filter(spec => spec.key !== "battery" || !info.battery.length)
      .sort((first, second) => order.indexOf(first.key) - order.indexOf(second.key))
      .map(({ key, label, values }) => ({ key, label, value: values.join(" · ") }));
    return info;
  }

  global.EbayLaptopInspection = Object.freeze({ facts, inspect, sellerInfo, componentFindings, batteryStatus, chargerStatus });
})(globalThis);
