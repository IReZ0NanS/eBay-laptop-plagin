// Turns a seller description into structured blocks, so that tables, lists,
// headings and indentation survive reading, analysis, translation and display.
//
// Block types:
//   { t: "h",   x }              heading
//   { t: "p",   x, d? }          line or paragraph, d = indent level
//   { t: "li",  x, d?, k?, n?, m? }  list item: k = bold label, n = number, m = "ok" | "no" | "warn"
//   { t: "kv",  k, x }           "Label: value" line or a two-column table row
//   { t: "row", c, hd? }         table row with three or more cells, hd = header row
//   { t: "gap" }                 blank line
(function initEbayLaptopDescriptionText(global) {
  "use strict";

  const MAX_BLOCKS = 3000;
  const MAX_LINE = 6000;
  const MAX_TOTAL = 150000;
  const MAX_DEPTH = 4;
  const MAX_CELLS = 12;

  const SKIPPED_TAGS = new Set([
    "SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE", "LINK", "META", "HEAD", "TITLE", "IFRAME", "OBJECT", "EMBED",
    "SVG", "CANVAS", "VIDEO", "AUDIO", "MAP", "INPUT", "SELECT", "TEXTAREA", "BUTTON", "DATALIST"
  ]);
  const BLOCK_TAGS = new Set([
    "ADDRESS", "ARTICLE", "ASIDE", "BLOCKQUOTE", "BODY", "CENTER", "DD", "DETAILS", "DIV", "DL", "DT", "FIELDSET",
    "FIGCAPTION", "FIGURE", "FOOTER", "FORM", "H1", "H2", "H3", "H4", "H5", "H6", "HEADER", "HR", "HTML", "LABEL",
    "LEGEND", "LI", "MAIN", "MENU", "NAV", "OL", "P", "PRE", "SECTION", "SUMMARY", "TABLE", "TBODY", "TD", "TFOOT",
    "TH", "THEAD", "TR", "UL"
  ]);
  // Blocks that browsers separate with a margin; plain <div> lines stay tight.
  const SPACED_TAGS = new Set(["P", "UL", "OL", "DL", "TABLE", "BLOCKQUOTE", "PRE", "HR", "FIGURE"]);
  const BOLD_TAGS = new Set(["B", "STRONG", "TH"]);

  const OK_MARKS = "✓✔✅☑";
  const NO_MARKS = "✗✘❌☒⛔✖";
  const WARN_MARKS = "⚠";
  const DOT_MARKS = "•●▪◦‣∙·►▸▶➤➢➔→■□◆❖★☆♦⦁⚡";
  const BULLET_PATTERN = new RegExp(`^(?:[${OK_MARKS}${NO_MARKS}${WARN_MARKS}${DOT_MARKS}]\\uFE0F?\\s*|[-–—*+>»]\\s+|[-*](?=\\p{L}))`, "u");
  // "·" and "→" are common separators inside a sentence, so they never split a line.
  const INLINE_BULLETS = new RegExp(`(?=[${OK_MARKS}${NO_MARKS}•●▪►])`, "u");
  const NUMBER_PATTERN = /^(\d{1,2})[.)]\s+(?=\p{L})/u;
  const BOILERPLATE = /^(?:item description from the seller|seller assumes all responsibility for this listing\.?|see full description|ebay item number:?.*|(?:back to )?top)$/i;

  // Labels whose value sellers often put on the next line ("RAM:" / "16GB").
  const VALUE_LABEL = /^(?:cpu|processor|ram|memory|storage|ssd|hdd|hard drive|display|screen|screen size|gpu|graphics|video|battery|os|operating system|model|brand|color|colour|condition|webcam|ports|weight)$/i;

  function cleanText(value) {
    return String(value || "")
      .replace(/[\u200b\u2060\ufeff\u00ad]/g, "")
      .replace(/[\u00a0\u202f\u2000-\u200a\u3000]/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  }

  function hasWordCharacters(text) {
    return /[\p{L}\p{N}]/u.test(text);
  }

  function clip(text) {
    return text.length > MAX_LINE ? text.slice(0, MAX_LINE) : text;
  }

  function wordCount(text) {
    return text.split(/\s+/).filter(Boolean).length;
  }

  // Splits "Label: value"; times ("8:00"), ratios ("16:9"), URLs and whole sentences are not labels.
  function splitLabel(text) {
    const match = text.match(/^([\p{L}\d][^:]{0,48}?)\s*:[\s:]*([^\s:].*)$/u);
    if (!match) return null;
    const [, label, value] = match;
    if (!/\p{L}{2}|^\p{L}\//u.test(label) || value.startsWith("//")) return null;
    if (/\d$/.test(label) && /^\d/.test(value)) return null;
    if (wordCount(label) > 6 || /[.!?]\s/.test(label)) return null;
    return { k: label, x: value };
  }

  function markerKind(marker) {
    if (OK_MARKS.includes(marker)) return "ok";
    if (NO_MARKS.includes(marker)) return "no";
    if (WARN_MARKS.includes(marker)) return "warn";
    return "";
  }

  function isShortTitle(text) {
    return text.length <= 90 && wordCount(text) <= 12 && !/[.!?;,]$/.test(text);
  }

  function isAllCaps(text) {
    return text.length <= 70
      && wordCount(text) <= 8
      && (text.match(/\p{L}/gu) || []).length >= 5
      && !/\p{Ll}|\d/u.test(text);
  }

  // Leading spaces and tabs become indent levels.
  function leadingDepth(raw) {
    const lead = raw.match(/^[ \t\u00a0\u2000-\u200a\u3000]*/)[0];
    const tabs = (lead.match(/\t/g) || []).length;
    return Math.min(MAX_DEPTH, tabs + Math.floor((lead.length - tabs) / 3));
  }

  // meta: { bold, heading, list, number, depth }. "weak" marks headings that are only guessed.
  function lineBlocks(raw, meta = {}) {
    const text = clip(cleanText(raw));
    if (!text) return [];
    if (!hasWordCharacters(text)) return [{ t: "gap" }];
    if (BOILERPLATE.test(text)) return [];

    // Tabs inside preformatted text are columns.
    const body = String(raw).replace(/^\s+|\s+$/g, "");
    if (body.includes("\t")) {
      const cells = body.split(/\t+/).map(cleanText).filter(Boolean);
      if (cells.length > 1) return [rowBlock(cells)];
    }

    const pieces = text.split(INLINE_BULLETS).map(piece => piece.trim()).filter(Boolean);
    if (pieces.length > 2 || (pieces.length === 2 && BULLET_PATTERN.test(pieces[0]))) {
      return pieces.flatMap(piece => lineBlocks(piece, { ...meta, bold: false, heading: false }));
    }

    const depth = Math.min(MAX_DEPTH, (meta.depth || 0) + leadingDepth(String(raw)));
    const withDepth = block => {
      if (depth) block.d = depth;
      return block;
    };

    if (/^\/\/\s*\S/.test(text)) return [{ t: "h", x: text.replace(/^\/+\s*/, "") }];
    const decorated = text.match(/^([-=*~_#]{1,})\s*([^\s].*?)\s*[-=*~_#]{1,}$/);
    if (decorated && isShortTitle(decorated[2]) && !splitLabel(decorated[2])) return [{ t: "h", x: decorated[2], weak: "decor" }];
    if (meta.heading && text.length <= 160) return [{ t: "h", x: text.replace(/\s*:$/, ""), weak: "tag" }];

    const bullet = text.match(BULLET_PATTERN);
    const numbered = bullet ? null : text.match(NUMBER_PATTERN);
    if (meta.list || bullet || numbered) {
      const content = text.slice((bullet || numbered || [""])[0].length).trim();
      if (!content) return [];
      const block = { t: "li", x: content };
      const labelled = splitLabel(content);
      if (labelled && labelled.x.length) Object.assign(block, labelled);
      const number = meta.number || numbered?.[1];
      if (number) block.n = String(number);
      const mark = bullet ? markerKind(bullet[0].trim().charAt(0)) : "";
      if (mark) block.m = mark;
      return [withDepth(block)];
    }

    const line = text.replace(/^#\s+/, "");
    if (/:$/.test(line) && isShortTitle(line.replace(/\s*:$/, ""))) return [{ t: "h", x: line.replace(/\s*:$/, ""), weak: "colon" }];
    const labelled = splitLabel(line);
    if (labelled && labelled.x.length <= 400) return [{ t: "kv", ...labelled }];
    if (isShortTitle(line)) {
      if (meta.bold) return [{ t: "h", x: line, weak: "bold" }];
      if (isAllCaps(line)) return [{ t: "h", x: line, weak: "caps" }];
    }
    return [withDepth({ t: "p", x: line })];
  }

  function rowBlock(cells, header = false) {
    if (cells.length === 2 && cells[0].length <= 60 && !header) {
      return { t: "kv", k: cells[0].replace(/\s*:$/, ""), x: cells[1] };
    }
    const block = { t: "row", c: cells.slice(0, MAX_CELLS) };
    if (header) block.hd = 1;
    return block;
  }

  function blockText(block) {
    if (block.t === "gap") return "";
    if (block.t === "row") return block.c.filter(Boolean).join(" | ");
    return block.k ? `${block.k}: ${block.x}` : block.x;
  }

  // Rows pasted from the Windows "About" window have no separator between label and value.
  const WINDOWS_ABOUT = /^(Device name|Processor|Installed RAM|Graphics card|Storage|Device ID|Product ID|System type|Pen and touch)\s+(\S.*)$/;

  function splitWindowsAbout(blocks) {
    const matches = blocks.map(block => (block.t === "p" ? block.x.match(WINDOWS_ABOUT) : null));
    if (matches.filter(Boolean).length < 3) return blocks;
    return blocks.map((block, index) => (matches[index] ? { t: "kv", k: matches[index][1], x: matches[index][2] } : block));
  }

  function demote(block) {
    block.t = "p";
    delete block.weak;
  }

  // Sellers often make every line bold or put the whole text into <h2>. Such lines are not headings.
  function settleHeadings(blocks) {
    const lines = blocks.filter(block => block.t !== "gap");
    const guessed = kind => lines.filter(block => block.t === "h" && kind.includes(block.weak));
    for (const kinds of [["bold", "decor"], ["caps"], ["tag"]]) {
      const headings = guessed(kinds);
      if (headings.length > 2 && headings.length > lines.length * 0.5) headings.forEach(demote);
    }

    let run = [];
    const closeRun = () => {
      if (run.length > 3) run.filter(block => block.weak && block.weak !== "colon").forEach(demote);
      run = [];
    };
    for (const block of lines) {
      if (block.t === "h") run.push(block);
      else closeRun();
    }
    // Nothing follows the last headings, so they are ordinary closing lines.
    run.filter(block => block.weak).forEach(demote);

    const result = [];
    for (let index = 0; index < blocks.length; index += 1) {
      const block = blocks[index];
      if (block.t === "h" && VALUE_LABEL.test(block.x)) {
        let next = index + 1;
        while (blocks[next]?.t === "gap") next += 1;
        const value = blocks[next];
        const after = blocks.slice(next + 1).find(item => item.t !== "gap");
        if (value?.t === "p" && value.x.length <= 100 && (!after || after.t !== "p")) {
          result.push({ t: "kv", k: block.x, x: value.x });
          index = next;
          continue;
        }
      }
      result.push(block);
    }
    result.forEach(block => { delete block.weak; });
    return result;
  }

  // Templates repeat the same fragment for desktop and mobile; keep one copy.
  function dropRepeats(blocks) {
    const result = [];
    const keys = [];
    for (const block of blocks) {
      if (block.t === "gap") {
        if (result.length && result[result.length - 1].t !== "gap") { result.push(block); keys.push(""); }
        continue;
      }
      result.push(block);
      keys.push(blockText(block).toLowerCase());
      for (let size = 1; size <= 4; size += 1) {
        const positions = [];
        for (let index = keys.length - 1; index >= 0 && positions.length < size * 2; index -= 1) if (keys[index]) positions.unshift(index);
        if (positions.length < size * 2) break;
        const same = positions.slice(0, size).every((position, offset) => keys[position] === keys[positions[size + offset]]);
        if (same) {
          result.length = positions[size];
          keys.length = positions[size];
          break;
        }
      }
    }
    while (result.length && result[result.length - 1].t === "gap") result.pop();
    return result;
  }

  function finalize(blocks) {
    let total = 0;
    const limited = [];
    for (const block of blocks) {
      total += blockText(block).length;
      if (limited.length >= MAX_BLOCKS || total > MAX_TOTAL) break;
      limited.push(block);
    }
    return dropRepeats(splitWindowsAbout(settleHeadings(limited)));
  }

  // Plain text (e.g. saved notes): line breaks, tabs, bullets and "Label: value" pairs are recognised.
  function fromText(text) {
    const lines = String(text || "").replace(/\r\n?/g, "\n").split("\n");
    return finalize(lines.flatMap(line => (line.trim() ? lineBlocks(line) : [{ t: "gap" }])));
  }

  function createStyleReader(root) {
    const view = root.ownerDocument?.defaultView;
    if (!view || typeof view.getComputedStyle !== "function") return () => null;
    const cache = new Map();
    return element => {
      if (!cache.has(element)) {
        let style = null;
        try { style = view.getComputedStyle(element); } catch { /* detached or restricted element */ }
        cache.set(element, style && style.display ? style : null);
      }
      return cache.get(element);
    };
  }

  function fromElement(root) {
    const styleOf = createStyleReader(root);
    const hiddenBlocks = new Set();
    let visited = 0;

    function isSkipped(element) {
      const tag = element.tagName.toUpperCase();
      return SKIPPED_TAGS.has(tag) || element.dataset?.ebayHelperOwned === "true";
    }

    function isBlock(element) {
      const display = styleOf(element)?.display || "";
      if (display && display !== "none") return !/^(?:inline|contents|ruby)/.test(display);
      return BLOCK_TAGS.has(element.tagName.toUpperCase());
    }

    function elementChildren(element) {
      return Array.from(element.children).filter(child => !isSkipped(child) && child.tagName !== "BR");
    }

    function isLeafLine(element) {
      return !Array.from(element.querySelectorAll("*")).some(child => child.tagName === "BR" || (!isSkipped(child) && isBlock(child)));
    }

    // <div><div>cpu</div><div>i7-1185G7</div></div> repeated for several fields is a label/value grid.
    function labelGroup(element) {
      const children = elementChildren(element);
      if (children.length < 2 || children.length > 4) return null;
      if (Array.from(element.childNodes).some(node => node.nodeType === 3 && node.textContent.trim())) return null;
      if (!children.every(child => isBlock(child) && isLeafLine(child) && !/^H[1-6]$/.test(child.tagName))) return null;
      const texts = children.map(child => cleanText(child.textContent));
      const [label, ...values] = texts;
      const filled = values.filter(Boolean);
      if (!label || !filled.length || label.length > 32 || wordCount(label) > 4 || !/\p{L}{2}|\//u.test(label)) return null;
      if (/[.!?]$/.test(label)) return null;
      const value = clip(filled.join(" · "));
      // Cards often show the value first: "8 GB" / "Memory".
      if (/\d/.test(label) && !/\d/.test(value) && value.length <= 24) return { t: "kv", k: value, x: label };
      return { t: "kv", k: label.replace(/\s*:$/, ""), x: value };
    }

    function labelGroups(element) {
      const children = elementChildren(element);
      if (children.length < 2 || children.length > 60) return null;
      const groups = children.map(labelGroup);
      return groups.filter(Boolean).length >= 2 ? groups : null;
    }

    // "CPU | i5 | Battery | 80%": four columns that are really two label/value pairs.
    function isPairedTable(rows) {
      const wide = rows.filter(row => row.cells.length === 4 && !row.querySelector("th"));
      if (wide.length < 3) return false;
      const labels = wide.flatMap(row => [row.cells[0], row.cells[2]]).map(cell => cleanText(cell.textContent)).filter(Boolean);
      const plain = labels.filter(label => label.length <= 32 && wordCount(label) <= 4 && !/\d/.test(label));
      return plain.length >= labels.length * 0.7;
    }

    function isNavigation(list) {
      const items = Array.from(list.children).filter(child => child.tagName === "LI");
      return items.length >= 3 && items.every(item => {
        const link = item.querySelector("a[href]");
        const text = cleanText(item.textContent);
        return link && text.length <= 40 && cleanText(link.textContent) === text;
      });
    }

    function collect(element, context) {
      const out = [];
      let buffer = "";
      let boldLength = 0;
      let textLength = 0;
      // List markers belong to the first line of an item; later lines are indented text.
      let pendingItem = context.item || null;

      function push(blocks, hidden) {
        for (const block of blocks) {
          if (hidden) hiddenBlocks.add(block);
          out.push(block);
        }
      }

      function flush(state) {
        const raw = buffer;
        const bold = textLength > 0 && boldLength >= textLength;
        buffer = "";
        boldLength = 0;
        textLength = 0;
        if (!raw.replace(/[\s\u00a0]/g, "")) return false;
        const item = pendingItem;
        pendingItem = null;
        push(lineBlocks(raw, {
          bold,
          heading: state.heading,
          list: Boolean(item),
          number: item?.number,
          depth: item ? item.depth : state.depth
        }), state.hidden);
        return true;
      }

      function gap() {
        if (out.length && out[out.length - 1].t !== "gap") out.push({ t: "gap" });
      }

      function addText(node, state) {
        const value = node.nodeValue || "";
        if (!value) return;
        const append = part => {
          buffer += part;
          const length = part.replace(/[\s\u00a0]/g, "").length;
          textLength += length;
          if (state.bold) boldLength += length;
        };
        if (state.pre) {
          value.replace(/\r\n?/g, "\n").split("\n").forEach((line, index) => {
            if (index && !flush(state)) gap();
            append(line);
          });
          return;
        }
        // Collapse ordinary whitespace like a browser does; non-breaking spaces are kept as indentation.
        const collapsed = value.replace(/[ \t\r\n\f]+/g, " ");
        append(!buffer || /[ ]$/.test(buffer) ? collapsed.replace(/^ /, "") : collapsed);
      }

      function visitTable(table, state) {
        const rows = Array.from(table.rows || []);
        const paired = isPairedTable(rows);
        for (const row of rows) {
          const cells = Array.from(row.cells).map(cell => ({
            header: cell.tagName === "TH",
            blocks: collect(cell, { ...state, depth: 0, item: null, heading: false })
          }));
          const filled = cells.filter(cell => cell.blocks.some(block => block.t !== "gap"));
          if (!filled.length) continue;
          const textOf = cell => cell.blocks.filter(block => block.t !== "gap").map(blockText).join(" · ");
          const isSimple = cell => {
            const lines = cell.blocks.filter(block => block.t !== "gap");
            return lines.length <= 3 && lines.every(block => block.t !== "row" && block.t !== "li") && textOf(cell).length <= 400;
          };

          if (filled.length === 1) {
            push(filled[0].blocks, state.hidden);
          } else if (filled.every(isSimple)) {
            const texts = cells.map(textOf);
            const compact = filled.map(textOf);
            if (compact.length === 4 && (paired || (/:$/.test(compact[0]) && /:$/.test(compact[2])))) {
              push([rowBlock(compact.slice(0, 2)), rowBlock(compact.slice(2))], state.hidden);
            } else if (compact.length === 2 && compact[0].length > 60) {
              filled.forEach(cell => push(cell.blocks, state.hidden));
            } else {
              push([rowBlock(compact.length === 2 ? compact : texts, filled.length > 2 && filled.every(cell => cell.header))], state.hidden);
            }
          } else if (filled.length === 2 && isSimple(filled[0]) && textOf(filled[0]).length <= 45) {
            push([{ t: "h", x: textOf(filled[0]).replace(/\s*:$/, "") }, ...filled[1].blocks], state.hidden);
          } else {
            filled.forEach(cell => { push(cell.blocks, state.hidden); gap(); });
          }
        }
      }

      function visitDefinitions(list, state) {
        let label = "";
        for (const child of elementChildren(list)) {
          const parts = child.tagName === "DIV" ? elementChildren(child) : [child];
          for (const part of parts) {
            const text = cleanText(part.textContent);
            if (part.tagName === "DT") label = text;
            else if (label && text) { push([rowBlock([label, clip(text)])], state.hidden); label = ""; }
            else if (text) push(collect(part, state), state.hidden);
          }
        }
      }

      function visit(node, state) {
        if (node.nodeType === 3) { addText(node, state); return; }
        if (node.nodeType !== 1 || isSkipped(node)) return;
        visited += 1;
        if (visited > 20000) return;
        const tag = node.tagName.toUpperCase();
        if (tag === "BR") {
          if (!flush(state)) gap();
          return;
        }

        const style = styleOf(node);
        const weight = Number(style?.fontWeight);
        const next = {
          ...state,
          bold: Number.isFinite(weight) && weight ? weight >= 600 : state.bold || BOLD_TAGS.has(tag),
          pre: style?.whiteSpace ? /^(?:pre|break-spaces)/.test(style.whiteSpace) : state.pre || tag === "PRE",
          hidden: state.hidden || style?.display === "none" || style?.visibility === "hidden",
          heading: state.heading || /^H[1-6]$/.test(tag)
        };

        if (!isBlock(node)) {
          node.childNodes.forEach(child => visit(child, next));
          return;
        }

        flush(state);
        if (SPACED_TAGS.has(tag) && !next.inItem) gap();
        if (tag === "TABLE") {
          visitTable(node, next);
        } else if (tag === "DL" && node.querySelector("dt")) {
          visitDefinitions(node, next);
        } else if (tag === "UL" || tag === "OL" || tag === "MENU") {
          if (!isNavigation(node)) visitList(node, next, tag === "OL");
        } else if (tag === "LI") {
          push(collect(node, { ...next, item: { depth: next.listDepth || 0 }, depth: (next.listDepth || 0) + 1, inItem: true }), next.hidden);
        } else {
          const groups = labelGroups(node);
          if (groups) {
            elementChildren(node).forEach((child, index) => {
              if (groups[index]) push([groups[index]], next.hidden);
              else { visit(child, next); flush(next); }
            });
          } else {
            node.childNodes.forEach(child => visit(child, next));
          }
        }
        flush(next);
        if (SPACED_TAGS.has(tag) && !next.inItem) gap();
      }

      function visitList(list, state, ordered) {
        const depth = state.inItem ? (state.listDepth || 0) + 1 : state.listDepth || 0;
        let number = Number(list.getAttribute("start")) || 1;
        for (const child of list.childNodes) {
          if (child.nodeType === 1 && child.tagName === "LI") {
            const childStyle = styleOf(child);
            const itemState = {
              ...state,
              hidden: state.hidden || childStyle?.display === "none",
              heading: false,
              listDepth: depth,
              inItem: true,
              item: { depth: Math.min(MAX_DEPTH, depth), number: ordered ? number : null },
              depth: Math.min(MAX_DEPTH, depth + 1)
            };
            push(collect(child, itemState), itemState.hidden);
            number += 1;
          } else {
            visit(child, { ...state, listDepth: depth });
            flush(state);
          }
        }
      }

      const state = { ...context, item: null };
      element.childNodes.forEach(child => visit(child, state));
      flush(state);
      while (out.length && out[out.length - 1].t === "gap") out.pop();
      return out;
    }

    const rootStyle = styleOf(root);
    const collected = collect(root, {
      bold: Number(rootStyle?.fontWeight) >= 600,
      pre: /^(?:pre|break-spaces)/.test(rootStyle?.whiteSpace || ""),
      hidden: false,
      heading: false,
      depth: 0,
      listDepth: 0,
      inItem: false
    });

    // Text of closed tabs is kept; hidden copies of visible text are not.
    const visible = new Set(collected.filter(block => !hiddenBlocks.has(block)).map(block => blockText(block).toLowerCase()));
    const seenHidden = new Set();
    return finalize(collected.filter(block => {
      if (block.t === "gap" || !hiddenBlocks.has(block)) return true;
      const key = blockText(block).toLowerCase();
      if (visible.has(key) || seenHidden.has(key)) return false;
      seenHidden.add(key);
      return true;
    }));
  }

  // Content images may carry text that cannot be read; icons and spacers do not count.
  function countImages(root) {
    return Array.from(root.querySelectorAll?.("img") || []).filter(image => {
      const width = image.naturalWidth || Number(image.getAttribute("width")) || image.clientWidth;
      const height = image.naturalHeight || Number(image.getAttribute("height")) || image.clientHeight;
      return width >= 300 && height >= 150;
    }).length;
  }

  // Blocks arrive through postMessage, so only known fields with sane sizes are accepted.
  function sanitize(value) {
    if (!Array.isArray(value)) return [];
    const string = (input, limit = MAX_LINE) => (typeof input === "string" ? cleanText(input).slice(0, limit) : "");
    const result = [];
    for (const item of value.slice(0, MAX_BLOCKS)) {
      if (!item || typeof item !== "object") continue;
      if (item.t === "gap") { result.push({ t: "gap" }); continue; }
      if (item.t === "row") {
        const cells = Array.isArray(item.c) ? item.c.slice(0, MAX_CELLS).map(cell => string(cell)) : [];
        if (cells.some(Boolean)) result.push(item.hd ? { t: "row", c: cells, hd: 1 } : { t: "row", c: cells });
        continue;
      }
      const x = string(item.x);
      if (!x || !["h", "p", "li", "kv"].includes(item.t)) continue;
      const block = { t: item.t, x };
      const label = string(item.k, 80);
      if (item.t === "kv" && !label) block.t = "p";
      else if (label && (item.t === "kv" || item.t === "li")) block.k = label;
      const depth = Math.floor(Number(item.d));
      if (depth > 0) block.d = Math.min(MAX_DEPTH, depth);
      if (item.t === "li" && /^\d{1,3}$/.test(String(item.n || ""))) block.n = String(item.n);
      if (item.t === "li" && ["ok", "no", "warn"].includes(item.m)) block.m = item.m;
      result.push(block);
    }
    return result;
  }

  // Readable plain text for copying and for change detection. translate is optional.
  function toText(blocks, translate = value => value) {
    const marks = { ok: "✓", no: "✗", warn: "⚠" };
    const lines = [];
    for (const block of blocks) {
      if (block.t === "gap") {
        if (lines.length && lines[lines.length - 1]) lines.push("");
        continue;
      }
      if (block.t === "h") {
        if (lines.length && lines[lines.length - 1]) lines.push("");
        lines.push(translate(block.x));
        continue;
      }
      if (block.t === "row") {
        lines.push(block.c.map(cell => (cell ? translate(cell) : "")).join("\t"));
        continue;
      }
      const label = block.k ? `${translate(block.k)}: ` : "";
      const indent = "    ".repeat(block.d || 0);
      const bullet = block.t === "li" ? `${block.n ? `${block.n}.` : marks[block.m] || "•"} ` : "";
      lines.push(`${indent}${bullet}${label}${translate(block.x)}`);
    }
    return lines.join("\n").trim();
  }

  const ABBREVIATION = /(?:^|[\s(])(?:e\.g|i\.e|vs|approx|ca|mr|mrs|dr|inc|ltd|co|gen|incl|max|min|ver|rev|qty|ref|bzw|z\.\s?b|u\.a|ggf|inkl|zzgl|env|n°)\.$/i;

  const SEPARATOR = /(\s*\n+\s*|\s+[|·]\s+)/;

  function splitSentences(part) {
    const result = [];
    for (const piece of part.split(/(?<=[.!?…]["”’)]?)\s+(?=["“‘(]?[\p{Lu}\p{N}])/u)) {
      const text = piece.trim();
      const previous = result[result.length - 1];
      const glue = previous !== undefined
        && (ABBREVIATION.test(previous) || (/(?:^|\s)(?:no|nr)\.$/i.test(previous) && /^\d/.test(text)));
      if (glue) result[result.length - 1] = `${previous} ${text}`;
      else if (text) result.push(text);
    }
    return result;
  }

  // Sentences are the unit of analysis and translation, so both always agree on the same pieces.
  function sentences(text) {
    return String(text || "").split(SEPARATOR).filter((_, index) => index % 2 === 0).flatMap(splitSentences);
  }

  // Replaces every sentence and keeps separators such as " | " and " · " in place.
  function mapSentences(text, callback) {
    return String(text || "").split(SEPARATOR)
      .map((part, index) => (index % 2 ? part : splitSentences(part).map(callback).join(" ")))
      .join("");
  }

  global.EbayLaptopDescriptionText = Object.freeze({
    fromElement,
    fromText,
    sanitize,
    toText,
    blockText,
    sentences,
    mapSentences,
    countImages,
    cleanText
  });
})(globalThis);
