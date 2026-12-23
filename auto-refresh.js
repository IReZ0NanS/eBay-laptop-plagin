// Reloads the page on a timer. The countdown, "refresh now" and pause are shown in the corner of the page.
(function initEbayLaptopAutoRefresh(global) {
  "use strict";

  const Core = global.EbayLaptopCore;
  const Dom = global.EbayLaptopDom;
  const Catalog = global.EbayLaptopCatalog;

  const PILL_ID = "ebay-laptop-helper-refresh";
  const SESSION_KEY = "ebay-laptop-helper:refresh";
  const TICK = 1000;
  // A due refresh waits until the person has stopped scrolling, typing or reading a window.
  const ACTIVE_HOLD = 3000;
  const TYPING_HOLD = 60000;
  // After the computer wakes up the network needs a moment. Hidden tabs tick once a minute, so the gap is longer.
  const WAKE_GAP = 90000;
  const WAKE_GRACE = 10000;
  const ASSESS_AFTER = 5000;
  const RELOAD_TIMEOUT = 30000;
  const MAX_FAILURES = 4;
  const RETRY_MIN = 5 * 60000;
  const RETRY_MAX = 60 * 60000;
  const DIALOG_SELECTOR = "dialog[open], [role='dialog'][aria-modal='true']";
  // Present on real eBay pages, also when a search finds nothing; absent on its error and check pages.
  const HEALTHY_SELECTORS = {
    list: "#srp-river-results, .srp-river, .srp-controls, .su-grid, [class*='brwrvr']",
    item: ".x-item-title, .x-item-title__mainTitle, #mainContent"
  };

  function formatCountdown(ms) {
    const total = Math.max(0, Math.ceil(ms / 1000));
    const hours = Math.floor(total / 3600);
    const minutes = Math.floor(total / 60) % 60;
    const seconds = String(total % 60).padStart(2, "0");
    return hours ? `${hours}:${String(minutes).padStart(2, "0")}:${seconds}` : `${minutes}:${seconds}`;
  }

  // While eBay answers with an error, it is asked less and less often.
  function refreshDelay(intervalMs, failures) {
    if (!failures) return intervalMs;
    return Math.min(Math.max(intervalMs * 2 ** failures, RETRY_MIN), Math.max(intervalMs, RETRY_MAX));
  }

  function intervalLabel(settings) {
    return `кожні ${settings.autoRefreshEvery} ${settings.autoRefreshUnit === "s" ? "с" : "хв"}`;
  }

  // Pause and failures belong to the tab and outlive a reload.
  function readSession() {
    try {
      const stored = JSON.parse(sessionStorage.getItem(SESSION_KEY)) || {};
      const failures = Math.floor(Number(stored.failures)) || 0;
      return { paused: stored.paused === true, failures: Math.min(MAX_FAILURES, Math.max(0, failures)) };
    } catch {
      return { paused: false, failures: 0 };
    }
  }

  function isEditable(element) {
    return Boolean(element?.isContentEditable || element?.matches?.("textarea, select, input:not([type='checkbox']):not([type='radio']):not([type='button']):not([type='submit'])"));
  }

  function hasOpenDialog() {
    return Array.from(document.querySelectorAll(DIALOG_SELECTOR)).some(dialog => dialog.getClientRects().length > 0);
  }

  function create({ getSettings }) {
    const session = readSession();
    let scope = null;
    let intervalMs = 0;
    let startedAt = 0;
    let deadline = 0;
    let lastTick = 0;
    let assessed = false;
    let reloadingSince = 0;
    let timer = null;
    let lastActivity = -Infinity;
    let lastTyping = -Infinity;
    let draft = null;
    let pill = null;

    function saveSession() {
      try {
        sessionStorage.setItem(SESSION_KEY, JSON.stringify(session));
      } catch {
        // The pause then lasts until the next reload.
      }
    }

    // Zero when this page must not be refreshed.
    function wantedInterval() {
      const settings = getSettings();
      const kind = Core.pageKind(location.pathname);
      const applies = settings.enabled && settings.autoRefresh && (kind === "list" || (kind === "item" && settings.autoRefreshItems));
      return applies ? Core.refreshIntervalMs(settings) : 0;
    }

    function restart(now) {
      startedAt = now;
      deadline = now + refreshDelay(intervalMs, session.failures);
      reloadingSince = 0;
    }

    function sync() {
      const wanted = wantedInterval();
      if (!wanted) {
        stop();
        return;
      }
      // Changing a colour in the settings must not start the countdown over.
      const nextScope = `${location.href.split("#")[0]}|${wanted}`;
      if (nextScope !== scope) {
        scope = nextScope;
        intervalMs = wanted;
        assessed = false;
        restart(Date.now());
      }
      if (timer === null) {
        lastTick = Date.now();
        timer = setInterval(tick, TICK);
      }
      render();
    }

    function stop() {
      clearInterval(timer);
      timer = null;
      scope = null;
      if (pill) Dom.removeFromDock(pill.root);
      pill = null;
    }

    function assess() {
      assessed = true;
      const healthy = Catalog.productCards().length > 0
        || Boolean(document.querySelector(HEALTHY_SELECTORS[Core.pageKind(location.pathname)] || "body"));
      const failures = healthy ? 0 : Math.min(MAX_FAILURES, session.failures + 1);
      if (failures === session.failures) return;
      session.failures = failures;
      saveSession();
      deadline = startedAt + refreshDelay(intervalMs, failures);
    }

    // Why a due refresh has to wait, or an empty string.
    function holdReason(now) {
      if (navigator.onLine === false) return "Немає мережі";
      if (draft?.isConnected && String(draft.value ?? draft.textContent).trim()) return "На сторінці є набраний вами текст";
      if (now - lastTyping < TYPING_HOLD && isEditable(document.activeElement)) return "Ви друкуєте";
      if (hasOpenDialog()) return "Відкрите вікно";
      if (now - lastActivity < ACTIVE_HOLD) return "Ви працюєте зі сторінкою";
      if (now - lastActivity < TYPING_HOLD && global.getSelection()?.isCollapsed === false) return "Виділено текст";
      return "";
    }

    function refresh() {
      reloadingSince = Date.now();
      render();
      location.reload();
    }

    function tick() {
      const now = Date.now();
      if (now - lastTick > WAKE_GAP) deadline = Math.max(deadline, now + WAKE_GRACE);
      lastTick = now;
      if (!wantedInterval()) {
        stop();
        return;
      }
      if (!assessed && document.readyState === "complete" && now - startedAt >= ASSESS_AFTER) assess();
      if (reloadingSince) {
        if (now - reloadingSince > RELOAD_TIMEOUT) restart(now);
      } else if (!session.paused && now >= deadline && !holdReason(now)) {
        refresh();
        return;
      }
      render();
    }

    function togglePause() {
      session.paused = !session.paused;
      saveSession();
      if (!session.paused) restart(Date.now());
      render();
    }

    function createPill() {
      const root = document.createElement("div");
      root.id = PILL_ID;
      root.dataset.ebayHelperOwned = "true";
      root.setAttribute("role", "group");
      root.setAttribute("aria-label", "Автооновлення сторінки");
      const button = (onClick) => {
        const element = document.createElement("button");
        element.type = "button";
        element.addEventListener("click", (event) => {
          event.stopPropagation();
          onClick();
        });
        root.append(element);
        return element;
      };
      return { root, now: button(refresh), pause: button(togglePause) };
    }

    function describe(now) {
      const every = `Автооновлення ${intervalLabel(getSettings())}.`;
      if (reloadingSince) return { state: "running", text: "↻ Оновлюю…", title: every };
      if (session.paused) return { state: "paused", text: "↻ Пауза", title: `${every} У цій вкладці призупинено. Натисніть, щоб оновити зараз.` };
      if (now >= deadline) return { state: "waiting", text: "↻ Чекаю", title: `${holdReason(now) || "Оновлюю"}. Натисніть, щоб оновити зараз.` };
      const text = `↻ ${formatCountdown(deadline - now)}`;
      return session.failures
        ? { state: "problem", text, title: "eBay не показав товари, тому наступна спроба буде пізніше. Натисніть, щоб оновити зараз." }
        : { state: "running", text, title: `${every} Натисніть, щоб оновити зараз.` };
    }

    function render() {
      if (document.hidden || !document.body) return;
      if (!pill) pill = createPill();
      if (!pill.root.isConnected) Dom.addToDock(pill.root);
      const { state, text, title } = describe(Date.now());
      const pauseText = session.paused ? "Продовжити" : "Пауза";
      if (pill.root.dataset.state !== state) pill.root.dataset.state = state;
      if (pill.now.textContent !== text) pill.now.textContent = text;
      if (pill.now.title !== title) pill.now.title = title;
      if (pill.pause.textContent !== pauseText) pill.pause.textContent = pauseText;
    }

    function onActivity(event) {
      if (event.isTrusted) lastActivity = Date.now();
    }

    for (const type of ["pointerdown", "wheel", "touchmove", "keydown"]) {
      global.addEventListener(type, onActivity, { capture: true, passive: true });
    }
    global.addEventListener("input", (event) => {
      if (!event.isTrusted || !isEditable(event.target)) return;
      lastTyping = Date.now();
      // A message to the seller would be lost; a search phrase is quickly typed again.
      if (event.target.matches("textarea") || event.target.isContentEditable) draft = event.target;
    }, { capture: true, passive: true });
    document.addEventListener("visibilitychange", () => {
      // Do not pull the page away at the very moment the person returns to the tab.
      if (!document.hidden) lastActivity = Date.now();
    });
    global.addEventListener("pageshow", (event) => {
      // Returning with the Back button shows the page as it was left; it gets a full interval.
      if (!event.persisted || timer === null) return;
      lastTick = Date.now();
      restart(lastTick);
      render();
    });

    return { sync };
  }

  global.EbayLaptopAutoRefresh = Object.freeze({ create, formatCountdown, refreshDelay });
})(globalThis);
