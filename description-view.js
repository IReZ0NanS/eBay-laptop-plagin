// Shows a structured seller description: inside the item panel and in a large reading window.
(function initEbayLaptopDescriptionView(global) {
  "use strict";

  const Text = global.EbayLaptopDescriptionText;
  const READER_ID = "ebay-laptop-helper-reader";
  const MARK_ICONS = { ok: "✓", no: "✕", warn: "⚠" };

  function element(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function button(label, className = "ebay-helper-button") {
    const node = element("button", className, label);
    node.type = "button";
    return node;
  }

  async function copyText(text, container) {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      // Older or restricted contexts: copy through a temporary field.
      const field = element("textarea");
      field.value = text;
      field.style.position = "fixed";
      field.style.opacity = "0";
      container.append(field);
      field.select();
      document.execCommand("copy");
      field.remove();
    }
  }

  function copyButton(label, getText) {
    const node = button(label);
    node.addEventListener("click", async event => {
      event.stopPropagation();
      await copyText(getText(), node.parentElement);
      node.textContent = "Скопійовано ✓";
      setTimeout(() => { node.textContent = label; }, 1500);
    });
    return node;
  }

  // Neighbouring list items, table rows and tight lines are shown as one list, table or paragraph group.
  function groupBlocks(blocks) {
    const groups = [];
    let current = null;
    blocks.forEach((block, index) => {
      if (block.t === "gap") {
        // Blank lines between items of one list or table do not break it.
        if (current && current.type === "p") current = null;
        return;
      }
      if (!current || current.type !== block.t || block.t === "h") {
        current = { type: block.t, items: [] };
        groups.push(current);
      }
      current.items.push({ block, index });
    });
    return groups;
  }

  // translate: value => value. showOriginal adds the original text as a tooltip.
  // marks: Map(block index -> "bad" | "warn") highlights the lines behind the warnings.
  function renderGroup(group, { translate, showOriginal, marks }) {
    const decorate = (node, { block, index }) => {
      node.dataset.block = String(index);
      if (block.d) node.dataset.depth = String(block.d);
      const mark = marks?.get(index);
      if (mark) node.dataset.mark = mark;
      if (showOriginal) node.title = Text.blockText(block);
      return node;
    };
    const labelled = (node, block) => {
      if (block.k) node.append(element("strong", "ebay-helper-doc-label", `${translate(block.k)}: `));
      node.append(translate(block.x));
      return node;
    };

    if (group.type === "h") {
      const [item] = group.items;
      const heading = element("div", "ebay-helper-doc-heading", translate(item.block.x));
      heading.setAttribute("role", "heading");
      heading.setAttribute("aria-level", "4");
      return decorate(heading, item);
    }

    if (group.type === "li") {
      const list = element("div", "ebay-helper-doc-list");
      list.setAttribute("role", "list");
      for (const item of group.items) {
        const { block } = item;
        const row = element("div", "ebay-helper-doc-item");
        row.setAttribute("role", "listitem");
        const marker = element("span", "ebay-helper-doc-marker", block.n ? `${block.n}.` : MARK_ICONS[block.m] || "•");
        if (block.m) marker.dataset.kind = block.m;
        row.append(marker, labelled(element("span", "ebay-helper-doc-text"), block));
        list.append(decorate(row, item));
      }
      return list;
    }

    if (group.type === "kv") {
      const table = element("div", "ebay-helper-doc-table");
      for (const item of group.items) {
        const row = element("div", "ebay-helper-doc-pair");
        row.append(
          element("div", "ebay-helper-doc-key", translate(item.block.k)),
          element("div", "ebay-helper-doc-value", translate(item.block.x))
        );
        table.append(decorate(row, item));
      }
      return table;
    }

    if (group.type === "row") {
      const scroller = element("div", "ebay-helper-doc-scroll");
      const table = element("table", "ebay-helper-doc-grid");
      const columns = Math.max(...group.items.map(({ block }) => block.c.length));
      for (const item of group.items) {
        const row = element("tr");
        for (let column = 0; column < columns; column += 1) {
          const value = item.block.c[column] || "";
          row.append(element(item.block.hd ? "th" : "td", "", value ? translate(value) : ""));
        }
        table.append(decorate(row, item));
      }
      scroller.append(table);
      return scroller;
    }

    const paragraph = element("div", "ebay-helper-doc-paragraph");
    for (const item of group.items) paragraph.append(decorate(element("p", "ebay-helper-doc-line", translate(item.block.x)), item));
    return paragraph;
  }

  // options.sideBySide shows the original on the left and options.translate on the right.
  function renderDescription(blocks, { translate = null, sideBySide = false, marks } = {}) {
    const root = element("div", "ebay-helper-doc");
    const original = value => value;
    const both = sideBySide && translate;
    if (both) root.dataset.columns = "2";
    for (const group of groupBlocks(blocks)) {
      if (!both) {
        root.append(renderGroup(group, { translate: translate || original, showOriginal: Boolean(translate), marks }));
        continue;
      }
      // Every line gets its own pair, so the translation always stays level with the original.
      const lines = group.type === "row" ? [group] : group.items.map(item => ({ type: group.type, items: [item] }));
      lines.forEach((line, index) => {
        const row = element("div", "ebay-helper-doc-columns");
        row.dataset.kind = group.type;
        if (index) row.dataset.joined = "true";
        row.append(
          renderGroup(line, { translate: original, showOriginal: false, marks }),
          renderGroup(line, { translate, showOriginal: false, marks })
        );
        root.append(row);
      });
    }
    return root;
  }

  const MODES = [["translated", "Переклад"], ["original", "Оригінал"], ["both", "Поруч"]];

  // A modal reading window. data: { itemId, title, blocks, translate, job, marks, key }
  function createReader({ onTranslate }) {
    let dialog = null;
    let data = null;
    let mode = "";
    let renderedKey = "";

    function currentMode() {
      if (!data.translate) return "original";
      return mode || "translated";
    }

    function select(nextMode) {
      mode = nextMode;
      if (nextMode !== "original" && !data.translate && data.job?.state !== "loading") onTranslate(data.itemId);
      render();
    }

    function build() {
      dialog = element("dialog");
      dialog.id = READER_ID;
      dialog.dataset.ebayHelperOwned = "true";
      dialog.setAttribute("aria-label", "Опис продавця");
      const bar = element("div", "ebay-helper-reader-bar");
      const heading = element("div", "ebay-helper-reader-title");
      const modes = element("div", "ebay-helper-reader-modes");
      modes.setAttribute("role", "group");
      modes.setAttribute("aria-label", "Мова опису");
      for (const [key, label] of MODES) {
        const node = button(label, "ebay-helper-reader-mode");
        node.dataset.mode = key;
        node.addEventListener("click", () => select(key));
        modes.append(node);
      }
      const copy = copyButton("Копіювати", () => Text.toText(data.blocks, currentMode() === "original" ? undefined : data.translate));
      const close = button("✕", "ebay-helper-button ebay-helper-reader-close");
      close.setAttribute("aria-label", "Закрити");
      close.addEventListener("click", () => dialog.close());
      const status = element("div", "ebay-helper-reader-status");
      status.setAttribute("role", "status");
      bar.append(heading, modes, copy, close);
      dialog.append(bar, status, element("div", "ebay-helper-reader-body"));
      // Clicking the darkened page around the window closes it.
      dialog.addEventListener("click", event => {
        event.stopPropagation();
        if (event.target === dialog) dialog.close();
      });
      dialog.addEventListener("close", () => {
        dialog?.remove();
        dialog = null;
        renderedKey = "";
      });
      document.body.append(dialog);
    }

    function render() {
      if (!dialog || !data) return;
      const active = currentMode();
      const key = `${data.key}|${active}`;
      dialog.querySelector(".ebay-helper-reader-title").textContent = data.title;
      const wanted = data.job?.state === "loading" && mode !== "original" ? mode || "translated" : active;
      dialog.querySelectorAll(".ebay-helper-reader-mode").forEach(node => {
        node.setAttribute("aria-pressed", String(node.dataset.mode === wanted));
      });
      showStatus(data.job?.message || "", data.job?.state === "error");
      if (key === renderedKey) return;
      renderedKey = key;
      const body = dialog.querySelector(".ebay-helper-reader-body");
      const position = body.scrollHeight > body.clientHeight ? body.scrollTop / body.scrollHeight : 0;
      dialog.dataset.wide = String(active === "both");
      body.replaceChildren(renderDescription(data.blocks, {
        translate: active === "original" ? null : data.translate,
        sideBySide: active === "both",
        marks: data.marks
      }));
      body.scrollTop = position * body.scrollHeight;
    }

    function showStatus(message, isError = false) {
      const status = dialog?.querySelector(".ebay-helper-reader-status");
      if (!status) return;
      if (status.textContent !== message) status.textContent = message;
      status.dataset.error = String(isError);
    }

    function focusBlock(index) {
      const target = dialog?.querySelector(`[data-block="${Number(index)}"]`);
      if (!target) return;
      target.scrollIntoView({ block: "center" });
      target.dataset.focused = "true";
      setTimeout(() => { delete target.dataset.focused; }, 2500);
    }

    return {
      open(nextData, blockIndex) {
        data = nextData;
        if (!dialog) build();
        render();
        if (!dialog.open) dialog.showModal();
        if (Number.isInteger(blockIndex)) focusBlock(blockIndex);
      },
      update(nextData) {
        if (!dialog) return;
        if (data && nextData.itemId !== data.itemId) { dialog.close(); return; }
        data = nextData;
        render();
      },
      showStatus,
      close() { dialog?.close(); }
    };
  }

  global.EbayLaptopDescriptionView = Object.freeze({ element, button, copyButton, renderDescription, createReader });
})(globalThis);
