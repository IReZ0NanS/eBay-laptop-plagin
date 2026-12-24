(function initPopup() {
  "use strict";

  const Core = globalThis.EbayLaptopCore;
  const SETTINGS_KEY = Core.SETTINGS_KEY;
  const SAVE_DELAY = 400;
  const RESET_CONFIRM_TIMEOUT = 3000;
  const TIMER_POLL = 500;
  // While the page reloads there is nobody to answer; that is not "no timer here".
  const RELOAD_SILENCE = 8000;
  const OPEN_TAB_KEY = "openTab";

  const byId = (id) => document.getElementById(id);
  const form = byId("settingsForm");
  const status = byId("status");
  const enabledToggle = byId("enabled");
  const resetButton = byId("resetButton");
  const refreshEvery = byId("autoRefreshEvery");
  const refreshUnit = byId("autoRefreshUnit");
  const intervalButtons = Array.from(document.querySelectorAll(".interval button"));
  const tabs = Array.from(document.querySelectorAll("[role='tab']"));
  const controls = [enabledToggle, byId("settingsFields")];
  let loaded = false;
  let writing = false;
  let pendingWrite = false;
  let saveTimer = null;
  let resetTimer = null;

  const fields = [
    "enabled",
    "usdRate",
    "markupPercent",
    "fixedFeeUsd",
    "greenMaxUah",
    "yellowMaxUah",
    "colorTitles",
    "greenTitleColor",
    "yellowTitleColor",
    "redTitleColor",
    "preferredKeywords",
    "excludedKeywords",
    "showConvertedPrice",
    "showSoldSearch",
    "showItemPagePanel",
    "autoTranslate",
    "hideRed",
    "hideExcluded",
    "keepPosition",
    "autoRefresh",
    "autoRefreshEvery",
    "autoRefreshUnit",
    "autoRefreshItems"
  ];

  function report(message, state = "") {
    status.textContent = message;
    status.dataset.state = state;
  }

  /* Sections */

  function openTab(tab, focus = false) {
    for (const item of tabs) {
      const selected = item === tab;
      item.setAttribute("aria-selected", String(selected));
      item.tabIndex = selected ? 0 : -1;
      byId(item.getAttribute("aria-controls")).hidden = !selected;
    }
    form.scrollTop = 0;
    if (focus) tab.focus();
    try {
      localStorage.setItem(OPEN_TAB_KEY, tab.id);
    } catch {
      // The menu then opens on the first section.
    }
  }

  function rememberedTab() {
    try {
      return tabs.find(tab => tab.id === localStorage.getItem(OPEN_TAB_KEY)) || tabs[0];
    } catch {
      return tabs[0];
    }
  }

  tabs.forEach((tab, index) => {
    tab.addEventListener("click", () => openTab(tab));
    tab.addEventListener("keydown", (event) => {
      const next = { ArrowRight: index + 1, ArrowLeft: index - 1, Home: 0, End: tabs.length - 1 }[event.key];
      if (next === undefined) return;
      event.preventDefault();
      openTab(tabs[(next + tabs.length) % tabs.length], true);
    });
  });

  /* Lists of words: every word is a tag that can be removed on its own */

  function createWords(card) {
    const input = byId(card.dataset.words);
    const box = document.createElement("div");
    const entry = document.createElement("input");
    let words = [];
    box.className = "tags";
    entry.className = "tag-input";
    entry.type = "text";
    entry.maxLength = 200;
    entry.setAttribute("aria-label", card.dataset.label);
    box.append(entry);
    card.append(box);

    function render() {
      box.querySelectorAll(".tag").forEach(tag => tag.remove());
      words.forEach((word, index) => {
        const tag = document.createElement("span");
        const text = document.createElement("span");
        const remove = document.createElement("button");
        tag.className = "tag";
        text.textContent = word;
        remove.type = "button";
        remove.textContent = "×";
        remove.setAttribute("aria-label", `Прибрати «${word}»`);
        remove.addEventListener("click", () => {
          change(words.filter((_, position) => position !== index));
          entry.focus();
        });
        tag.append(text, remove);
        entry.before(tag);
      });
      entry.placeholder = words.length ? "Додати…" : "Слово й Enter";
    }

    function parse(value) {
      const seen = new Set();
      return value.split(/[,;\n]/).map(word => word.trim()).filter(word => {
        const key = word.toLocaleLowerCase();
        return word && !seen.has(key) && seen.add(key);
      });
    }

    function change(next) {
      words = next;
      input.value = words.join(", ");
      render();
      input.dispatchEvent(new Event("input", { bubbles: true }));
    }

    // Returns whether there was anything to add.
    function commit() {
      const typed = entry.value;
      entry.value = "";
      if (!typed.trim()) return false;
      change(parse([...words, typed].join(",")));
      return true;
    }

    // Typing is not a change yet: half of a word must not hide listings.
    entry.addEventListener("input", (event) => {
      event.stopPropagation();
      if (/[,;\n]/.test(entry.value)) commit();
    });
    entry.addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        event.preventDefault();
        commit();
      } else if (event.key === "Backspace" && !entry.value && words.length) {
        change(words.slice(0, -1));
      }
    });
    entry.addEventListener("blur", commit);
    box.addEventListener("click", (event) => { if (event.target === box) entry.focus(); });

    return {
      commit,
      show() {
        words = parse(input.value);
        entry.value = "";
        render();
      }
    };
  }

  const wordLists = Array.from(document.querySelectorAll("[data-words]"), createWords);

  /* Form */

  function setFormValues(values) {
    const safe = Core.sanitizeSettings(values);
    for (const fieldName of fields) {
      const element = byId(fieldName);
      if (element.type === "checkbox") element.checked = safe[fieldName];
      else element.value = safe[fieldName];
    }
    wordLists.forEach(list => list.show());
    updateView();
  }

  function readFormValues() {
    const raw = {};
    for (const fieldName of fields) {
      const element = byId(fieldName);
      raw[fieldName] = element.type === "checkbox" ? element.checked : element.value;
    }
    return Core.sanitizeSettings(raw);
  }

  function updateRefreshOptions() {
    const on = byId("autoRefresh").checked;
    const limits = Core.REFRESH_UNITS[refreshUnit.value];
    refreshEvery.min = limits.min;
    refreshEvery.max = limits.max;
    byId("refreshOptions").dataset.off = String(!on);
    for (const element of [refreshEvery, refreshUnit, byId("autoRefreshItems"), ...intervalButtons]) element.disabled = !on;
    const seconds = Number(refreshEvery.value) * limits.ms / 1000;
    for (const button of intervalButtons) {
      const own = Number(button.dataset.every) * Core.REFRESH_UNITS[button.dataset.unit].ms / 1000;
      button.setAttribute("aria-pressed", String(on && own === seconds));
    }
  }

  function setRefreshInterval(every, unit) {
    refreshUnit.value = unit;
    refreshEvery.value = every;
    refreshEvery.dispatchEvent(new Event("input", { bubbles: true }));
  }

  // The number is usually typed first and the unit chosen after it, so the number stays if it can.
  function fitRefreshInterval() {
    const { min, max, fallback } = Core.REFRESH_UNITS[refreshUnit.value];
    refreshEvery.value = Math.min(max, Math.max(min, Math.round(Number(refreshEvery.value)) || fallback));
  }

  function updatePrice(values) {
    const number = (value, options) => value.toLocaleString("uk-UA", options);
    const amount = (id) => Math.max(0, Number(byId(id).value) || 0);
    const total = Core.calculateTotalUah(amount("samplePrice"), values, amount("sampleShipping"));
    const tier = Core.classifyTotalUah(total, values);
    const colors = { green: values.greenTitleColor, yellow: values.yellowTitleColor, red: values.redTitleColor };
    for (const [name, color] of Object.entries(colors)) document.documentElement.style.setProperty(`--${name}`, color);

    byId("sampleTotal").textContent = Core.formatUah(total);
    byId("sampleTotal").style.color = colors[tier];
    byId("redFrom").textContent = `${number(values.yellowMaxUah)} грн`;
    const factor = number(1 + values.markupPercent / 100, { minimumFractionDigits: 2, maximumFractionDigits: 3 });
    byId("formula").textContent = `((ціна + доставка) × ${factor} + $${number(values.fixedFeeUsd)}) × ${number(values.usdRate)}`;

    // The scale ends a bit after the last border, so the expensive zone is visible too.
    const end = Math.max(values.yellowMaxUah * 1.4, 1);
    const share = (value) => `${Math.min(100, Math.max(0, value / end * 100))}%`;
    byId("scaleGreen").style.width = share(values.greenMaxUah);
    byId("scaleYellow").style.width = share(values.yellowMaxUah - values.greenMaxUah);
    byId("scaleRed").style.width = share(end - values.yellowMaxUah);
    byId("scaleMarker").style.left = share(total);
  }

  function updateView() {
    const green = byId("greenMaxUah");
    const yellow = byId("yellowMaxUah");
    yellow.setCustomValidity(Number(yellow.value) < Number(green.value) ? "Середня зона має закінчуватися не раніше за дешеву." : "");
    byId("enabledText").textContent = enabledToggle.checked ? "Увімкнено" : "Вимкнено";
    updateRefreshOptions();
    // The colours are used for titles only.
    document.querySelectorAll(".zone input[type='color']").forEach(input => { input.disabled = !byId("colorTitles").checked; });
    updatePrice(readFormValues());
    // A wrong value may be in a section that is not open now.
    for (const tab of tabs) {
      const panel = byId(tab.getAttribute("aria-controls"));
      tab.toggleAttribute("data-invalid", Boolean(invalidField(panel)));
    }
  }

  function invalidField(scope) {
    return Array.from(scope.querySelectorAll("input:invalid, select:invalid")).find(element => !element.closest("[data-local]")) || null;
  }

  function invalidFieldMessage() {
    const invalid = invalidField(form);
    return invalid ? invalid.validationMessage || "Перевірте значення." : "";
  }

  // Writes are serialized; a change made while a write is in flight is saved right after it.
  function save(successMessage = "Збережено й застосовано до eBay") {
    clearTimeout(saveTimer);
    saveTimer = null;
    if (!loaded) return;
    const invalid = invalidFieldMessage();
    if (invalid) {
      report(`Не збережено: ${invalid}`, "error");
      return;
    }
    if (writing) {
      pendingWrite = true;
      return;
    }

    writing = true;
    chrome.storage.local.set({ [SETTINGS_KEY]: readFormValues() }, () => {
      writing = false;
      if (chrome.runtime.lastError) {
        pendingWrite = false;
        report("Не вдалося зберегти: " + chrome.runtime.lastError.message, "error");
        return;
      }
      if (pendingWrite) {
        pendingWrite = false;
        save(successMessage);
        return;
      }
      report(successMessage, "saved");
      updateTimer();
    });
  }

  function scheduleSave() {
    if (!loaded) return;
    clearTimeout(saveTimer);
    const invalid = invalidFieldMessage();
    if (invalid) {
      saveTimer = null;
      report(`Не збережено: ${invalid}`, "error");
      return;
    }
    report("Зберігаю…");
    saveTimer = setTimeout(() => save(), SAVE_DELAY);
  }

  refreshUnit.addEventListener("input", fitRefreshInterval);
  intervalButtons.forEach(button => button.addEventListener("click", () => setRefreshInterval(button.dataset.every, button.dataset.unit)));
  form.addEventListener("input", (event) => {
    updateView();
    if (!event.target.closest("[data-local]")) scheduleSave();
  });

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    save();
  });

  enabledToggle.addEventListener("change", () => {
    updateView();
    save(enabledToggle.checked ? "Розширення увімкнено" : "Розширення вимкнено");
  });

  // The popup closes as soon as it loses focus; do not lose a change that is still waiting.
  window.addEventListener("pagehide", () => {
    const added = wordLists.map(list => list.commit()).some(Boolean);
    if (added || saveTimer !== null) save();
  });

  /* The countdown of the tab under the menu */

  const timer = byId("timer");
  const timerMain = byId("timerMain");
  const timerPause = byId("timerPause");
  let pageTabId = null;
  let lastAnswer = null;
  let lastAnswerAt = 0;

  async function askPage(command) {
    if (pageTabId === null) return null;
    try {
      return await chrome.tabs.sendMessage(pageTabId, { type: Core.REFRESH_MESSAGE, command }, { frameId: 0 }) || null;
    } catch {
      return null;
    }
  }

  function setButton(button, label, action) {
    button.hidden = !label;
    if (button.textContent !== label) button.textContent = label;
    button.onclick = action;
  }

  function turnOn(fieldName) {
    byId(fieldName).checked = true;
    updateView();
    save("Автооновлення увімкнено");
  }

  function showTimer({ state = "none", value = "", note, progress = 0, main = ["", null], pause = ["", null] }) {
    timer.dataset.state = state;
    if (byId("timerValue").textContent !== value) byId("timerValue").textContent = value;
    if (byId("timerNote").textContent !== note) byId("timerNote").textContent = note;
    byId("timerBar").style.transform = `scaleX(${progress})`;
    setButton(timerMain, ...main);
    setButton(timerPause, ...pause);
  }

  async function command(name) {
    const answer = await askPage(name);
    if (answer) renderTimer(answer);
  }

  function renderTimer(answer) {
    const settings = readFormValues();
    if (answer) {
      lastAnswer = answer;
      lastAnswerAt = Date.now();
    }
    if (!settings.enabled) {
      showTimer({ note: "Розширення вимкнено: сторінки eBay лишаються без змін." });
    } else if (!settings.autoRefresh) {
      showTimer({ note: "Автооновлення списків вимкнено.", main: ["Увімкнути", () => turnOn("autoRefresh")] });
    } else if (answer?.active) {
      const paused = answer.state === "paused";
      showTimer({
        state: answer.state,
        value: answer.text,
        note: answer.note,
        progress: paused ? 1 : answer.progress,
        main: answer.state === "refreshing" ? undefined : ["Оновити", () => command("refresh")],
        pause: answer.state === "refreshing" ? undefined : [paused ? "Продовжити" : "Пауза", () => command(paused ? "resume" : "pause")]
      });
    } else if (answer?.kind === "item" && !settings.autoRefreshItems) {
      showTimer({ note: "Сторінка товару не оновлюється.", main: ["Оновлювати й тут", () => turnOn("autoRefreshItems")] });
    } else if (!answer && lastAnswer?.active && Date.now() - lastAnswerAt < RELOAD_SILENCE) {
      showTimer({ state: "refreshing", value: "Оновлюю…", note: "" });
    } else {
      showTimer({ note: "Відкрийте список товарів на eBay (або оновіть сторінку), і тут з'явиться відлік." });
    }
  }

  async function updateTimer() {
    if (loaded) renderTimer(await askPage("status"));
  }

  async function startTimer() {
    try {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      pageTabId = tab?.id ?? null;
    } catch {
      pageTabId = null;
    }
    await updateTimer();
    requestAnimationFrame(() => document.body.classList.add("ready"));
    setInterval(updateTimer, TIMER_POLL);
  }

  /* Reset, export and import */

  function cancelResetConfirmation() {
    clearTimeout(resetTimer);
    resetTimer = null;
    resetButton.textContent = "Повернути типові значення";
    delete resetButton.dataset.confirm;
  }

  resetButton.addEventListener("click", () => {
    if (!resetButton.dataset.confirm) {
      resetButton.dataset.confirm = "true";
      resetButton.textContent = "Скинути все? Натисніть ще раз";
      resetTimer = setTimeout(cancelResetConfirmation, RESET_CONFIRM_TIMEOUT);
      return;
    }
    cancelResetConfirmation();
    setFormValues({ ...Core.DEFAULTS, enabled: enabledToggle.checked });
    save("Повернуто типові значення");
  });

  byId("exportButton").addEventListener("click", () => {
    const blob = new Blob([JSON.stringify({ version: 1, settings: readFormValues() }, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "ebay-helper-settings.json";
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });

  const importFile = byId("importFile");
  byId("importButton").addEventListener("click", () => importFile.click());
  importFile.addEventListener("change", async () => {
    const file = importFile.files[0];
    if (!file) return;
    try {
      if (file.size > 100000) throw new Error("Завеликий файл");
      const imported = JSON.parse(await file.text());
      if (imported.version !== 1 || !imported.settings || typeof imported.settings !== "object" || Array.isArray(imported.settings)) throw new Error("Невідомий формат");
      setFormValues(imported.settings);
      save("Налаштування з файлу застосовано");
    } catch {
      report("Не вдалося прочитати файл налаштувань", "error");
    }
    importFile.value = "";
  });

  openTab(rememberedTab());
  const version = chrome.runtime.getManifest?.().version;
  byId("version").textContent = version || "";
  chrome.storage.local.get([SETTINGS_KEY], (stored) => {
    if (chrome.runtime.lastError) {
      report("Не вдалося прочитати налаштування. Закрийте меню й відкрийте знову.", "error");
      return;
    }
    setFormValues(stored[SETTINGS_KEY] || Core.DEFAULTS);
    loaded = true;
    controls.forEach(element => { element.disabled = false; });
    report("Зміни зберігаються автоматично");
    startTimer();
  });
})();
