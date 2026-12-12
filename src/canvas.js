"use strict";

const { WIDTH, ROW, GRID, PALETTE, STICKY_COLOR, accentColor, cardOrder, positions, domainPalette } = require("./layout");
const { highlight } = require("./highlight");
const { planArrangement } = require("./auto-layout");

const { endpointColumns, endpointLabel, wireFields, keyGroups, inferredReverse, relationViews, wireGeometry, wirePath } = require("./wires");
const { uniqueColumns } = require("./schema");
const { writeName, domainOf } = require("./names");
const { primaryColumns, formatIndexColumns } = require("./indexes");

function element(parent, tag, cls, text) {
  const el = parent.ownerDocument.createElement(tag);
  if (cls) el.className = cls;
  if (text !== undefined) el.textContent = text;
  parent.appendChild(el);
  return el;
}
function button(parent, cls, text, title, action) {
  const el = element(parent, "button", cls, text);
  el.type = "button"; el.title = title; el.setAttribute("aria-label", title);
  el.addEventListener("click", e => { e.stopPropagation(); action(e); });
  return el;
}
function svg(parent, tag, attrs = {}) {
  const el = parent.ownerDocument.createElementNS("http://www.w3.org/2000/svg", tag);
  for (const [k,v] of Object.entries(attrs)) el.setAttribute(k, v);
  parent.appendChild(el);
  return el;
}
function setAccent(el, color) {
  el.style.setProperty("--dbd-accent-light",color);
  el.style.setProperty("--dbd-accent-dark",accentColor(color,true));
  return el;
}
function fresh(base, names) {
  if (!names.includes(base)) return base;
  let n = 2;
  while (names.includes(base + "_" + n)) n++;
  return base + "_" + n;
}
function gesture(e, move, end, cancel = () => {}) {
  const target = e.currentTarget;
  const id = e.pointerId;
  e.preventDefault();
  target.setPointerCapture(id);
  const onMove = ev => { if (ev.pointerId === id) move(ev); };
  const stop = ev => {
    if (ev.pointerId !== id) return;
    target.removeEventListener("pointermove", onMove);
    target.removeEventListener("pointerup", stop);
    target.removeEventListener("lostpointercapture", stop);
    if (ev.type === "pointerup") end(ev);
    else cancel();
  };
  target.addEventListener("pointermove", onMove);
  target.addEventListener("pointerup", stop);
  target.addEventListener("lostpointercapture", stop);
}
function renderCanvas(root, options) {
  const { doc, layout, onEdit:save, onOpen, onSource, onUndo, onRedo, onMenu, focus, scroll } = options;
  const preview = !save;
  const viewState = options.viewState ?? { lod: "full" };
  let finishStickyText;
  function onEdit(op, position, nextFocus) {
    save(op, position, nextFocus, finishStickyText?.());
  }
  const stickyMinHeight = 55;
  let pos = positions(doc, layout);
  const layers = new Map(cardOrder(doc, layout.stack).map((key, i) => [key, String(i + 1)]));
  const cards = new Map(), rows = new Map();
  const scrollLists = [];
  const domains = domainPalette(doc,layout);
  const enumMap = new Map((doc.enums ?? []).map(e => [e.name, e]));
  const problems = preview ? [] : doc.diagnostics;
  const byObject = new Map();
  const problemKey = (table,column) => JSON.stringify([table,column]);
  for (const { table, column, level, message } of problems) {
    const key = problemKey(table,column);
    if (!byObject.has(key)) byObject.set(key, { level, messages:[] });
    const entry = byObject.get(key);
    if (level === "error") entry.level = level;
    entry.messages.push(message);
  }
  function markProblem(el, table, column) {
    const issue = byObject.get(problemKey(table,column));
    if (issue) {
      el.dataset.problem = issue.level;
      el.title = issue.messages.join("\n");
    }
  }
  const primary = new Map(doc.tables.map(t => [t.name, primaryColumns(t)]));
  const uniqueKeys = uniqueColumns(doc), compoundKeys = keyGroups(doc);
  const relations = relationViews(doc, layout, uniqueKeys, compoundKeys);
  const foreign = new Set(relations.flatMap(({ child }) =>
    endpointColumns(child).map(column => problemKey(child.table,column))));
  const relColumns = new Set(relations.flatMap(({ ref }) =>
    [ref.from, ref.to].flatMap(end => endpointColumns(end).map(column => problemKey(end.table, column)))));
  const filter = options.filter ?? {};
  if (filter.table && !primary.has(filter.table)) filter.table = null;
  if (filter.domain && !domains.has(filter.domain)) filter.domain = null;
  let selection = highlight(doc,relations,preview ? {} : filter);
  let resultIndex = -1;
  const camera = options.camera || { x: 0, y: 0, z: 1 };
  root.replaceChildren();
  const host = element(root, "div", "dbd " + (preview ? "dbd-preview" : "dbd-editor"));
  host.style.setProperty("--dbd-row-height", ROW + "px");
  host.style.setProperty("--dbd-sticky-width", WIDTH + "px");
  host.style.setProperty("--dbd-sticky-height", stickyMinHeight + "px");
  host.tabIndex = 0;
  const bar = element(host, "div", "dbd-bar");
  const icon = element(bar, "span", "dbd-dbicon");
  icon.setAttribute("aria-hidden", "true");
  element(bar, "strong", "dbd-filename", options.title);
  let search, searchStatus, previousResult, nextResult, clearSearch;
  if (!preview) {
    const searchBox = element(bar, "div", "dbd-search-inline");
    search = element(searchBox, "input", "dbd-search-input");
    search.type = "search"; search.placeholder = "Найти… (⌘F)";
    search.setAttribute("aria-label", "Найти таблицу или колонку");
    search.value = filter.query ?? "";
    search.oninput = () => { filter.query = search.value; filter.table = null; filter.domain = null; refreshHighlight(); };
    search.onkeydown = e => {
      if (e.isComposing) return;
      if (e.key === "Enter" || e.key === "Escape") {
        e.preventDefault(); e.stopPropagation();
        if (e.key === "Escape") { clearHighlight(); host.focus({ preventScroll:true }); }
        else goToResult(e.shiftKey ? -1 : 1);
      }
    };
    searchStatus = element(searchBox, "span", "dbd-search-status");
    searchStatus.setAttribute("aria-live", "polite");
    previousResult = button(searchBox, "", "↑", "Предыдущий результат", () => goToResult(-1));
    nextResult = button(searchBox, "", "↓", "Следующий результат", () => goToResult(1));
    clearSearch = button(searchBox, "", "×", "Сбросить выделение", clearHighlight);
  }
  const tail = element(bar, "div", "dbd-actions");
  if (preview) {
    const expand = button(tail, "", "⤢", "Развернуть или свернуть превью", () => {
      const next = host.classList.toggle("dbd-preview-expanded");
      expand.textContent = next ? "⤡" : "⤢";
      requestAnimationFrame(() => fit());
    });
    button(tail, "", "Открыть ↗", "Открыть редактор схемы", onOpen);
  }
  else {
    button(tail, "dbd-source", "DBML", "Открыть исходный текст", onSource);
    const properties = button(tail, "", "Свойства", "Свойства холста", () => {
      const change = finishStickyText?.();
      if (change) onEdit(change);
      options.onProperties(onEdit);
    });
    button(tail, "", "SQL", "Импорт и экспорт SQL", e => onMenu(e, [
      ["Импорт SQL…", () => options.onSQL(true)], ["Экспорт SQL…", () => options.onSQL(false)]
    ]));
    const undo = button(tail, "", "↶", "Отменить последнее изменение (⌘Z)", onUndo);
    undo.disabled = !options.canUndo;
    const redo = button(tail, "", "↷", "Повторить отменённое изменение (⌘⇧Z)", onRedo);
    redo.disabled = !options.canRedo;
    const newNote = button(tail, "", "+ Заметка", "Добавить заметку", () => {
      const r = viewport.getBoundingClientRect();
      const center = local(r.left + r.width / 2, r.top + r.height / 2);
      addSticky({ x:center.x - WIDTH / 2, y:center.y - stickyMinHeight / 2 });
    });
    const newTable = button(tail, "dbd-primary", "+ Таблица", "Добавить таблицу", () => addTable(nextPosition()));
    // Keep the typed text and the toolbar click together in the same edit.
    for (const control of [newNote, newTable, properties]) control.onpointerdown = e => {
      if (finishStickyText && e.button === 0) e.preventDefault();
    };
  }
  const workspace = element(host, "div", "dbd-workspace");
  const viewport = element(workspace, "div", "dbd-viewport");
  const world = element(viewport, "div", "dbd-world");
  const wires = svg(world, "svg", { class: "dbd-wires", width: "1", height: "1", "aria-hidden": "true" });
  let zoomReadout, updateMinimapVp, drawMinimap, renderZones;
  function transform() {
    world.style.transform = "translate(" + camera.x + "px," + camera.y + "px) scale(" + camera.z + ")";
    if (zoomReadout) zoomReadout.textContent = Math.round(camera.z * 100) + "%";
    updateMinimapVp?.();
  }
  function local(x, y) {
    const r = viewport.getBoundingClientRect();
    return { x: (x - r.left - camera.x) / camera.z, y: (y - r.top - camera.y) / camera.z };
  }
  function zoom(z, x, y) {
    const p = local(x, y), r = viewport.getBoundingClientRect();
    camera.z = Math.max(0.12, Math.min(2.5, z));
    camera.x = x - r.left - p.x * camera.z;
    camera.y = y - r.top - p.y * camera.z;
    transform();
  }
  function fit() {
    if (!cards.size || !viewport.clientWidth || !viewport.clientHeight) return;
    const bounds = [...cards].map(([key, card]) => {
      const p = pos.get(key);
      return { ...p, right: p.x + card.offsetWidth, bottom: p.y + card.offsetHeight };
    });
    for (const { settings } of relations) {
      if (settings?.via) {
        const { x,y } = settings.via;
        bounds.push({ x, y, right:x, bottom:y });
      }
    }
    const left = Math.min(...bounds.map(p => p.x)), top = Math.min(...bounds.map(p => p.y));
    const w = Math.max(...bounds.map(p => p.right)) - left;
    const h = Math.max(...bounds.map(p => p.bottom)) - top;
    const pad = preview ? 20 : 36;
    camera.z = Math.max(0.05, Math.min(1, (viewport.clientWidth - pad * 2) / w, (viewport.clientHeight - pad * 2) / h));
    camera.x = (viewport.clientWidth - w * camera.z) / 2 - left * camera.z;
    camera.y = (viewport.clientHeight - h * camera.z) / 2 - top * camera.z;
    transform();
  }
  function locate(endpoint, right) {
    const points = endpointColumns(endpoint).map(column => locateRow(endpoint.table,column,right));
    return { x:points[0].x, y:points.reduce((sum,p) => sum+p.y,0)/points.length };
  }
  function locateRow(table, column, right) {
    const row = rows.get(table).get(column), p = pos.get(table);
    const card = cards.get(table), list = row.parentElement;
    if (host.dataset.dbdLod === "compact" || row.hidden) {
      return { x: p.x + (right ? card.offsetWidth : 0), y: p.y + Math.min(card.offsetHeight, 46) / 2 };
    }
    let y = row.offsetTop + ROW / 2;
    if (list !== card) {
      y = list.offsetTop + Math.max(0, Math.min(list.clientHeight, y - list.scrollTop));
    }
    return { x: p.x + (right ? card.offsetWidth : 0), y: p.y + y };
  }
  function openProblem(issue) {
    const card = cards.get(issue.table);
    if (!card) { onSource(); return; }
    const row = rows.get(issue.table)?.get(issue.column);
    if (row && row.parentElement !== card) {
      const list = row.parentElement;
      list.scrollTop = Math.max(0,row.offsetTop + ROW / 2 - list.clientHeight / 2);
    }
    const p = pos.get(issue.table);
    const y = row ? locate(issue,false).y : p.y + Math.min(card.offsetHeight,46) / 2;
    camera.z = Math.max(camera.z,0.75);
    camera.x = viewport.clientWidth / 2 - (p.x + card.offsetWidth / 2) * camera.z;
    camera.y = viewport.clientHeight / 2 - y * camera.z;
    transform();
    if (row) drawWires();
  }
  function showHighlight() {
    for (const [name,card] of cards) {
      card.dataset.emphasis = selection.active ? (selection.cards.has(name) ? "strong" : "dim") : "";
      if (typeof name !== "string") continue;
      for (const [column,row] of rows.get(name)) {
        const found = selection.rows.get(name)?.has(column);
        row.dataset.emphasis = found ? "strong" : selection.active && selection.cards.has(name) &&
          !selection.full.has(name) ? "dim" : "";
      }
    }
    if (!searchStatus) return;
    const count = selection.matches.length;
    const hasQuery = Boolean(filter.query?.trim());
    searchStatus.textContent = hasQuery ? (count ? `Результаты: ${resultIndex < 0 ? count : (resultIndex+1) + "/" + count}` : "Совпадений нет")
      : filter.table ? "Связи · " + filter.table : filter.domain ? "Домен · " + filter.domain : "";
    previousResult.hidden = nextResult.hidden = !hasQuery;
    previousResult.disabled = nextResult.disabled = !count;
    clearSearch.hidden = !selection.active && !search.value;
  }
  function refreshHighlight() {
    selection = highlight(doc,relations,filter);
    resultIndex = -1;
    showHighlight(); drawWires();
  }
  function clearHighlight() {
    filter.query = ""; filter.table = null; filter.domain = null; search.value = "";
    refreshHighlight();
  }
  function goToResult(step) {
    const count = selection.matches.length;
    if (!count) return;
    resultIndex = (resultIndex < 0 ? (step > 0 ? 0 : count-1) : (resultIndex+step+count)%count);
    showHighlight();
    openProblem(selection.matches[resultIndex]);
  }
  let hoverClear;
  function clearWireHover() {
    hoverClear?.();
    hoverClear = null;
  }
  function drawWires() {
    clearWireHover();
    const draft = wires.querySelector(".dbd-draft");
    wires.replaceChildren();
    const wireEls = [];
    for (const {ref, settings, child, parent, one} of relations) {
      const source = pos.get(ref.from.table);
      const target = pos.get(ref.to.table);
      const from = { ...source, width:cards.get(ref.from.table).offsetWidth };
      const to = { ...target, width:cards.get(ref.to.table).offsetWidth };
      const wireColor = domains.get(domainOf(ref.from.table)) || source.color;
      const line = setAccent(svg(wires, "path", { class:"dbd-wire" }), wireColor);
      const arrow = one && layout.notation !== "crowsfoot" ? null : setAccent(svg(wires, "path", { class:"dbd-wire dbd-arrow" }), wireColor);
      const hit = preview ? null : svg(wires, "path", { class:"dbd-hit" });
      for (const path of [line,arrow]) if (path) {
        path.dataset.emphasis = selection.active ? (selection.wires.has(ref) ? "strong" : "dim") : "";
        wireEls.push(path);
      }
      function updatePath(via) {
        const { path, tip } = wireGeometry(from, to, locate(ref.from, false).y, locate(ref.to, false).y,
          via, one ? null : child === ref.from, layout.notation);
        line.setAttribute("d", path);
        hit?.setAttribute("d", path);
        if (arrow) arrow.setAttribute("d", tip);
      }
      updatePath(settings?.via);
      if (preview) continue;
      const label = endpointLabel;
      svg(hit,"title").textContent = (one ? "Один к одному" : "Один ко многим") + " · " + label(parent) + " → " +
        label(child) + "\nПотяните линию, чтобы изменить изгиб" + (settings?.via ? "\nДвойной щелчок сбрасывает изгиб" : "");
      hit.addEventListener("pointerenter", () => {
        if (selection.active) return;
        clearWireHover();
        const touched = [];
        for (const el of wireEls) {
          el.dataset.hover = el === line || el === arrow ? "strong" : "dim";
          touched.push(el);
        }
        for (const end of [ref.from, ref.to]) {
          const card = cards.get(end.table);
          if (card) { card.dataset.hover = "strong"; touched.push(card); }
          for (const col of endpointColumns(end)) {
            const r = rows.get(end.table)?.get(col);
            if (r) { r.dataset.hover = "strong"; touched.push(r); }
          }
        }
        hoverClear = () => { for (const el of touched) delete el.dataset.hover; };
      });
      hit.addEventListener("pointerleave", clearWireHover);
      const field = wireFields(ref);
      const mode = (props) => onEdit({ kind:"cardinality", ...field, offset:ref.opSpan[0], ...props });
      let dragged = false;
      hit.addEventListener("dblclick", e => {
        if (!settings?.via) return;
        e.preventDefault(); e.stopPropagation();
        onEdit({ kind:"route", ...field, via:null });
      });
      hit.addEventListener("pointerdown", e => {
        if (e.button !== 0) return;
        e.stopPropagation();
        dragged = false;
        const startX = e.clientX, startY = e.clientY;
        gesture(e, ev => {
          if (!dragged && Math.hypot(ev.clientX-startX, ev.clientY-startY) < 4) return;
          dragged = true;
          updatePath(local(ev.clientX,ev.clientY));
        }, ev => {
          if (dragged) {
            const p = local(ev.clientX,ev.clientY);
            onEdit({ kind:"route", ...field, via:{ x:Math.round(p.x), y:Math.round(p.y) } });
          }
        }, () => updatePath(settings?.via));
      });
      const menu = e => {
        e.preventDefault(); e.stopPropagation();
        if (e.type === "click" && dragged) { dragged = false; return; }
        const autoReverse = inferredReverse(ref, uniqueKeys, compoundKeys);
        const choices = [
          ["Определять по ключам", () => mode({one:false,reverse:autoReverse}), null, ref.op !== "-" && !settings?.many],
          ["Задать один к одному (1:1)", () => mode({one:true,reverse:child === ref.to}), null, ref.op === "-"]
        ];
        const hasPK = end => {
          const key = primary.get(end.table), columns = endpointColumns(end);
          return key.length === columns.length && key.every(column => columns.includes(column));
        };
        const pkFrom = hasPK(ref.from), pkTo = hasPK(ref.to);
        const candidates = pkFrom !== pkTo ? [pkFrom ? ref.to : ref.from] : [ref.from,ref.to];
        for (const end of candidates) {
          let side = "";
          if (candidates.length > 1 && source.x !== target.x) {
            side = (end === ref.from) === (source.x < target.x) ? "слева, " : "справа, ";
          }
          choices.push(["Один ко многим (1:N) · многие " + side + label(end),
            () => mode({one:false,many:true,reverse:end === ref.to}), null, !!settings?.many && end === ref.from]);
        }
        if (settings?.via) choices.push(["Сбросить изгиб", () => onEdit({kind:"route", ...field, via:null})]);
        choices.push(["Удалить связь " + label(ref.from) + " → " + label(ref.to), () => onEdit({kind:"unlink", ...field, offset:ref.opSpan[0]})]);
        onMenu(e, choices);
      };
      hit.addEventListener("click", menu);
      hit.addEventListener("contextmenu", menu);
    }
    if (draft) wires.appendChild(draft);
  }
  function nextPosition() {
    const p = { x: (40 - camera.x) / camera.z, y: (40 - camera.y) / camera.z };
    while ([...pos.values()].some(other => Math.abs(other.x - p.x) < 24 && Math.abs(other.y - p.y) < 24)) {
      p.x += 32; p.y += 40;
    }
    return p;
  }
  function addSticky(p) {
    const id = fresh("note", doc.notes.map(note => note.id));
    onEdit({ kind:"addSticky", noteId:id, title:"", body:"" }, p, { noteId:id });
  }
  function addTable(p) {
    const name = fresh("table", doc.tables.map(t => t.name));
    onEdit({ kind: "addTable", name }, p, { table: name });
  }
  function editable(parent, cls, value, title, commit, auto, onTab) {
    if (preview) return element(parent, "span", cls, value);
    const label = button(parent, cls + " dbd-label", value, title, start);
    function start() {
      if (!label.isConnected || label.hidden) return;
      const field = cls === "dbd-col" || cls === "dbd-type";
      // Keep a grid item sized to the actual text while its input is active.
      if (field) label.classList.add("dbd-measuring");
      else label.hidden = true;
      const input = element(parent, "input", cls + " dbd-input");
      parent.insertBefore(input, label);
      input.value = value; input.setAttribute("aria-label", title);
      if (field) input.oninput = () => { label.textContent = input.value; };
      let done = false;
      function finish(save, tab) {
        if (done) return;
        done = true;
        const next = input.value.trim();
        input.remove();
        label.textContent = value;
        label.classList.remove("dbd-measuring");
        label.hidden = false;
        const changed = save && next && next !== value;
        if (changed) commit(next, tab);
        else if (tab && onTab) onTab();
      }
      input.onblur = () => finish(true, false);
      input.onkeydown = e => {
        if (e.key === "Tab" && !e.shiftKey && onTab) {
          e.preventDefault(); e.stopPropagation(); finish(true, true);
        } else if (e.key === "Enter" || e.key === "Escape") {
          e.preventDefault(); e.stopPropagation(); finish(e.key === "Enter", false);
        }
      };
      input.focus(); input.select();
    }
    if (auto) queueMicrotask(start);
    return label;
  }
  function snapCard(key, card, rx, ry, ev) {
    if (ev.altKey) return { x: rx, y: ry, gx: null, gy: null };
    if (ev.shiftKey) return { x: Math.round(rx / GRID) * GRID, y: Math.round(ry / GRID) * GRID, gx: null, gy: null };
    const w = card.offsetWidth, h = card.offsetHeight, tol = 6;
    let bestDx = tol + 1, bestDy = tol + 1, nx = rx, ny = ry, gx = null, gy = null;
    for (const [otherKey, otherCard] of cards) {
      if (otherKey === key) continue;
      const op = pos.get(otherKey), ow = otherCard.offsetWidth, oh = otherCard.offsetHeight;
      for (const tx of [op.x, op.x + ow / 2, op.x + ow]) {
        for (const sx of [rx, rx + w / 2, rx + w]) {
          const d = Math.abs(tx - sx);
          if (d < bestDx) { bestDx = d; nx = rx + (tx - sx); gx = tx; }
        }
      }
      for (const ty of [op.y, op.y + oh / 2, op.y + oh]) {
        for (const sy of [ry, ry + h / 2, ry + h]) {
          const d = Math.abs(ty - sy);
          if (d < bestDy) { bestDy = d; ny = ry + (ty - sy); gy = ty; }
        }
      }
    }
    return { x: nx, y: ny, gx, gy };
  }
  function enableDrag(handle, card, key, target) {
    handle.onpointerdown = e => {
      if (e.button !== 0 || e.target.closest("button,input,textarea")) return;
      e.stopPropagation();
      const p = pos.get(key);
      const x = e.clientX, y = e.clientY;
      let guideX, guideY;
      const clearGuides = () => { guideX?.remove(); guideY?.remove(); guideX = guideY = null; };
      const showGuides = (gx, gy) => {
        if (gx !== null) {
          guideX ??= element(world, "div", "dbd-guide dbd-guide-x");
          guideX.style.left = gx + "px";
        } else { guideX?.remove(); guideX = null; }
        if (gy !== null) {
          guideY ??= element(world, "div", "dbd-guide dbd-guide-y");
          guideY.style.top = gy + "px";
        } else { guideY?.remove(); guideY = null; }
      };
      const update = (nx, ny) => {
        pos.set(key, { ...p, x: nx, y: ny });
        card.style.left = nx + "px"; card.style.top = ny + "px";
        renderZones?.();
        drawMinimap?.();
        if (target.table !== undefined) drawWires();
      };
      gesture(e, ev => {
        const s = snapCard(key, card, p.x + (ev.clientX - x) / camera.z, p.y + (ev.clientY - y) / camera.z, ev);
        update(s.x, s.y);
        showGuides(s.gx, s.gy);
      }, () => {
        clearGuides();
        const next = pos.get(key);
        if (next.x !== p.x || next.y !== p.y) onEdit({kind:"layout", ...target}, next);
        else if (finishStickyText) host.focus({ preventScroll:true });
      }, () => { clearGuides(); update(p.x, p.y); });
    };
  }
  function layerActions(target) {
    return [
      ["На передний план", () => onEdit({ kind:"layout", ...target, layer:"front" })],
      ["На задний план", () => onEdit({ kind:"layout", ...target, layer:"back" })]
    ];
  }
  function bindCardMenu(card, parent, cls, title, getChoices) {
    const open = e => {
      e.preventDefault(); e.stopPropagation();
      const change = finishStickyText?.();
      if (change) onEdit(change);
      onMenu(e, getChoices());
    };
    card.oncontextmenu = e => { if (!e.target.closest("input,textarea")) open(e); };
    const control = button(parent, cls, "⋯", title, open);
    control.onpointerdown = e => {
      if (finishStickyText && e.button === 0) e.preventDefault();
    };
    return control;
  }
  function updateScrollFade(list) {
    list.dataset.scrollTop = list.scrollTop > 2 ? "1" : "0";
    list.dataset.scrollBottom = list.scrollTop + list.clientHeight < list.scrollHeight - 2 ? "1" : "0";
  }
  function scrollList(parent, cls, count, limit, table, label) {
    if (count <= limit) return parent;
    const list = element(parent, "div", cls + " dbd-scroll-list");
    list.tabIndex = 0;
    list.setAttribute("role", "region");
    list.setAttribute("aria-label", label + " · " + table);
    list.addEventListener("wheel", e => { if (!e.ctrlKey && !e.metaKey) e.stopPropagation(); });
    list.addEventListener("scroll", () => updateScrollFade(list));
    scrollLists.push({ list, limit, key:JSON.stringify([table, cls]) });
    return list;
  }
  function renderCard(t) {
    const name = t.name, p = pos.get(name);
    const card = element(world, "section", "dbd-card dbd-table");
    cards.set(name, card);
    rows.set(name, new Map());
    card.style.left = p.x + "px"; card.style.top = p.y + "px";
    const domainColor = domains.get(domainOf(name));
    setAccent(card, domainColor || p.color);
    card.dataset.table = name;
    markProblem(card,name);
    card.style.zIndex = layers.get("table:" + name);
    const head = element(card, "div", "dbd-head");
    if (domainColor) head.classList.add("dbd-domain-head");
    element(head, "span", "dbd-grip", "⠿");
    const heading = element(head, "div", "dbd-heading");
    editable(heading, "dbd-title", name, "Переименовать таблицу " + name,
      next => onEdit({ kind: "renameTable", table: name, name: next }), focus?.table === name && !focus.column);
    if (t.note?.text) element(heading, "div", "dbd-comment dbd-table-comment", t.note.text);
    if (!preview) {
      const choices = PALETTE.map((color,i) => [
        ["Индиго", "Зелёный", "Янтарный", "Сиреневый", "Розовый", "Синий"][i],
        () => onEdit({ kind: "layout", table: name }, { ...pos.get(name), color }), color]);
      choices.push(["Комментарий…", () => options.onComment({ table: name }, t.note?.text ?? "")]);
      choices.push(["Составная связь…", () => options.onComposite(name, onEdit)]);
      choices.push(["Первичный ключ…", () => options.onPrimary(name, onEdit)]);
      choices.push(["Назначить домен…", () => options.onDomain(name, next =>
        onEdit({ kind:"renameTable", table:name, name:next }))]);
      choices.push(["Показать связи таблицы", () => {
        if (filter.table === name) clearHighlight();
        else { filter.query = ""; search.value = ""; filter.domain = null; filter.table = name; refreshHighlight(); }
      }]);
      choices.push(...layerActions({ table:name }));
      choices.push(["Удалить таблицу", () => onEdit({ kind: "dropTable", table: name })]);
      bindCardMenu(card, head, "dbd-menu", "Действия с таблицей " + name, () => choices);
      enableDrag(head, card, name, { table: name });
    }
    const columns = scrollList(card, "dbd-column-list", t.columns.length, layout.limits.columns, name, "Колонки");
    if (columns !== card) {
      card.classList.add("dbd-scroll-columns");
      columns.addEventListener("scroll", drawWires);
    }
    for (const [colIdx, col] of t.columns.entries()) {
      const row = element(columns, "div", "dbd-row");
      rows.get(name).set(col.name, row);
      row.dataset.column = col.name;
      markProblem(row,name,col.name);
      const keys = col.attrs.map(a => a.key);
      const fk = keys.includes("fk") || foreign.has(problemKey(name,col.name));
      const pk = primary.get(name).includes(col.name);
      const hasKey = pk || fk || keys.includes("unique") || relColumns.has(problemKey(name, col.name));
      row.dataset.hasKey = hasKey ? "1" : "0";
      const field = { table: name, column: col.name };
      const badges = element(row, "div", "dbd-constraints");
      if (pk) element(badges, "span", "dbd-key dbd-key-pk", "PK").title = "Первичный ключ";
      if (fk) element(badges, "span", "dbd-key dbd-key-fk", "FK").title = "Внешний ключ";
      if (keys.includes("unique")) element(badges, "span", "dbd-key dbd-key-uq", "UQ").title = "UNIQUE — уникальное значение";
      if (keys.includes("increment")) element(badges, "span", "dbd-key dbd-key-ai", "AI").title = "Автоинкремент";
      let startTypeEdit;
      const columnLabel = editable(row, "dbd-col", col.name, "Имя колонки " + col.name,
        (next, tab) => onEdit({ kind: "renameColumn", ...field, name: next }, null, tab ? { table: name, column: next, field: "type" } : null),
        focus?.table === name && focus?.column === col.name && focus?.field !== "type", () => startTypeEdit?.());
      if (row.title) columnLabel.title = row.title;
      const typeLabel = editable(row, "dbd-type", col.type, "SQL-тип " + col.name,
        type => onEdit({ kind: "setType", ...field, type }),
        focus?.table === name && focus?.column === col.name && focus?.field === "type");
      const enumDef = enumMap.get(col.type.replace(/^"(.*)"$/, "$1"));
      if (enumDef) {
        typeLabel.classList.add("dbd-type-enum");
        typeLabel.title = "Enum " + enumDef.name + ": " + enumDef.values.map(v => v.name).join(", ");
      }
      startTypeEdit = () => typeLabel.click();
      const required = keys.includes("not null") || keys.includes("increment") || /^(small|big)?serial$/i.test(col.type) || (pk && !keys.includes("null"));
      const nullBadge = element(row, "span", required ? "dbd-required" : "dbd-nullable", required ? "NOT NULL" : "NULL");
      nullBadge.title = required ? "Обязательное поле" : "Допускается значение NULL";
      if (!preview) {
        const toggleKeys = t.indexes.some(index => index.primary) ? ["not null", "unique", "increment"] : ["pk", "not null", "unique", "increment"];
        const choices = toggleKeys.map(key => [
          key === "increment" ? "INCREMENT (AI)" : key.toUpperCase(),
          () => onEdit({ kind: "toggle", ...field, key }), null, keys.includes(key)]);
        choices.push(["Значение по умолчанию…", () => options.onDefault(field, col.default ?? "")]);
        choices.push(["Комментарий…", () => options.onComment(field, col.note?.text ?? "")]);
        if (colIdx > 0) choices.push(["Поднять выше", () => onEdit({ kind: "moveColumn", ...field, direction: -1 })]);
        if (colIdx < t.columns.length - 1) choices.push(["Опустить ниже", () => onEdit({ kind: "moveColumn", ...field, direction: 1 })]);
        const dependent = t.indexes.filter(index => index.columns.includes(col.name)).length;
        const dropLabel = dependent ? "Удалить колонку и связанные индексы (" + dependent + ")" : "Удалить колонку";
        choices.push([dropLabel, () => onEdit({ kind: "dropColumn", ...field })]);
        button(row, "dbd-menu", "⋯", "Свойства колонки " + col.name, e => onMenu(e, choices));
        for (const side of ["left", "right"]) {
          const dot = element(row, "span", "dbd-port dbd-" + side);
          dot.title = "Перетащите к целевой колонке";
          dot.onpointerdown = e => {
            if (e.button !== 0) return;
            e.stopPropagation(); host.classList.add("dbd-linking");
            const right = side === "right", a = locate(field, right);
            const path = setAccent(svg(wires, "path", { class:"dbd-wire dbd-draft" }),p.color);
            const cleanup = () => { path.remove(); host.classList.remove("dbd-linking"); };
            gesture(e, ev => path.setAttribute("d", wirePath(a, local(ev.clientX, ev.clientY), right, !right)),
              ev => {
                cleanup();
                const target = host.ownerDocument.elementFromPoint(ev.clientX,ev.clientY)?.closest(".dbd-row");
                if (!target || !host.contains(target) || target === row) return;
                onEdit({ kind: "link", ...field, targetTable: target.closest(".dbd-card").dataset.table,
                  targetColumn: target.dataset.column });
              }, cleanup);
          };
        }
      }
      if (col.default !== undefined || col.note?.text) {
        const meta = element(row, "div", "dbd-col-meta");
        if (col.default !== undefined) element(meta, "div", "dbd-default", "default: " + col.default);
        if (col.note?.text) element(meta, "div", "dbd-comment dbd-column-comment", col.note.text);
      }
    }
    const footer = element(card, "div", "dbd-foot");
    if (!preview) button(footer, "", "+ Колонка", "Добавить колонку в " + name, () => {
      const column = fresh("column", t.columns.map(c => c.name));
      onEdit({ kind: "addColumn", table: name, name: column }, null, { table: name, column });
    });
    else element(footer, "span", "", "Колонок: " + t.columns.length);
    if (!preview && t.columns.length) button(footer, "", "+ Индекс", "Добавить индекс в " + name, () => options.onIndex(t));
    if (t.indexes.length) {
      const section = element(card, "div", "dbd-indexes");
      element(section, "strong", "dbd-index-heading", "Индексы");
      const indexes = scrollList(section, "dbd-index-list", t.indexes.length, layout.limits.indexes, name, "Индексы");
      for (const index of t.indexes) {
        const row = element(indexes, "div", "dbd-index-row");
        if (index.primary) element(row, "span", "dbd-index-ux", "PK").title = "Первичный ключ";
        else if (index.unique) element(row, "span", "dbd-index-ux", "UX").title = "Уникальный индекс";
        const definition = element(row, "span", "dbd-index-definition");
        if (index.name) {
          element(definition, "span", "dbd-index-name", writeName(index.name));
          element(definition, "span", "dbd-index-equals", "=");
        }
        element(definition, "span", "dbd-index-columns", formatIndexColumns(index));
        if (!preview) button(row, "dbd-menu", "⋯", "Действия с индексом " + index.name, e => onMenu(e, [
          index.primary ? ["Изменить первичный ключ…", () => options.onPrimary(name,onEdit)] : ["Изменить индекс…", () => options.onIndex(t, index)],
          ["Удалить индекс", () => onEdit({ kind:"dropIndex", table:name, previous:index.name })]
        ]));
      }
    }
  }
  function renderSticky(entry) {
    const note = { ...entry };
    const p = pos.get(entry);
    const card = element(world, "section", "dbd-card dbd-sticky");
    cards.set(entry, card);
    card.dataset.note = note.id;
    card.style.zIndex = layers.get("note:" + note.id);
    card.style.left = p.x + "px"; card.style.top = p.y + "px";
    setAccent(card,p.color);
    const focusNote = !preview && focus?.noteId === note.id;
    const focusTitle = focusNote && focus.field === "title";
    let head, title;
    if (note.title || focusTitle) {
      head = element(card, "div", "dbd-head");
      title = element(head, "strong", "dbd-sticky-title", note.title);
    }
    const body = element(card, "div", "dbd-sticky-body", note.body);
    if (preview) return;

    function editField(field) {
      const isTitle = field === "title";
      const label = isTitle ? title : body;
      if (!label.isConnected) return;
      label.textContent = "";
      const input = element(label, isTitle ? "input" : "textarea", "dbd-sticky-input");
      input.value = note[field];
      input.placeholder = isTitle ? "Заголовок заметки" : "Текст заметки";
      input.setAttribute("aria-label", input.placeholder);
      if (!isTitle) {
        input.rows = 1;
        const resize = () => {
          input.style.height = "auto";
          input.style.height = input.scrollHeight + "px";
        };
        input.oninput = resize;
        resize();
      }
      function finish() {
        finishStickyText = null;
        input.onblur = null;
        const value = isTitle ? input.value.trim() : input.value;
        input.remove();
        label.textContent = value;
        if (isTitle && !value) {
          card.appendChild(menuButton);
          head.remove();
        }
        if (value === note[field]) return null;
        note[field] = value;
        return { kind:"editSticky", noteId:note.id, title:note.title, body:note.body };
      }
      function commit() {
        const change = finish();
        if (change) onEdit(change);
      }
      input.onblur = commit;
      input.onkeydown = e => {
        const accept = e.key === "Enter" && (isTitle || e.metaKey || e.ctrlKey);
        if (e.isComposing || (!accept && e.key !== "Escape")) return;
        e.preventDefault(); e.stopPropagation();
        if (!accept) input.value = note[field];
        commit();
        host.focus({ preventScroll:true });
      };
      input.focus({ preventScroll:true });
      if (isTitle) input.select();
      finishStickyText = finish;
    }
    if (focusNote) queueMicrotask(() => editField(focusTitle ? "title" : "body"));
    const menuButton = bindCardMenu(card, head || card, "dbd-menu dbd-sticky-menu", "Действия с заметкой", () => {
      const choices = [
        ["Изменить текст…", () => options.onFocusSticky(note.id)],
        [note.title ? "Изменить заголовок…" : "Добавить заголовок…", () => options.onFocusSticky(note.id, "title")]
      ];
      if (note.title) choices.push(["Убрать заголовок", () => onEdit({
        kind: "editSticky", noteId: note.id, title: "", body: note.body })]);
      const colors = [STICKY_COLOR, ...PALETTE];
      const names = ["Жёлтый", "Индиго", "Зелёный", "Янтарный", "Сиреневый", "Розовый", "Синий"];
      colors.forEach((color,i) => choices.push([names[i], () => onEdit({ kind: "layout", noteId: note.id },
        { ...pos.get(entry), color }), color]));
      choices.push(...layerActions({ noteId:note.id }));
      choices.push(["Удалить заметку", () => onEdit({ kind: "dropSticky", noteId: note.id })]);
      return choices;
    });
    card.ondblclick = e => {
      if (e.target.closest("button,input,textarea")) return;
      e.stopPropagation();
      const change = finishStickyText?.();
      if (change) onEdit(change);
      options.onFocusSticky(note.id, e.target.closest(".dbd-head") ? "title" : "body");
    };
    enableDrag(card, card, entry, {noteId:note.id});
  }
  function renderEnum(enumDef) {
    const p = pos.get(enumDef);
    const card = element(world, "section", "dbd-card dbd-enum");
    cards.set(enumDef, card);
    card.dataset.enum = enumDef.name;
    card.style.left = p.x + "px"; card.style.top = p.y + "px";
    card.style.zIndex = layers.get("enum:" + enumDef.name);
    setAccent(card, p.color);
    const head = element(card, "div", "dbd-head");
    element(head, "span", "dbd-grip", "⠿");
    const heading = element(head, "div", "dbd-heading");
    element(heading, "div", "dbd-title", enumDef.name);
    element(heading, "div", "dbd-enum-badge", "ENUM");
    for (const v of enumDef.values) {
      const row = element(card, "div", "dbd-enum-row");
      element(row, "span", "", v.name);
      if (v.note) element(row, "span", "dbd-comment", v.note.text);
    }
    if (!preview) {
      bindCardMenu(card, head, "dbd-menu", "Действия с Enum " + enumDef.name, () => [
        ...PALETTE.map((color, i) => [
          ["Индиго", "Зелёный", "Янтарный", "Сиреневый", "Розовый", "Синий"][i],
          () => onEdit({ kind: "layout", enumName: enumDef.name }, { ...pos.get(enumDef), color }), color
        ]),
        ...layerActions({ enumName: enumDef.name })
      ]);
      enableDrag(head, card, enumDef, { enumName: enumDef.name });
    }
  }
  for (const t of doc.tables) renderCard(t);
  for (const note of doc.notes) renderSticky(note);
  for (const enumDef of doc.enums ?? []) renderEnum(enumDef);
  if (!preview) showHighlight();
  if (!preview) {
    const sidebar = element(workspace, "aside", "dbd-problem-sidebar");
    sidebar.setAttribute("aria-label","Проблемы схемы");
    const toggle = button(sidebar, "dbd-problem-toggle", `Проблемы (${problems.length})`, "Показать или свернуть список проблем", () => {
      panel.hidden = !panel.hidden;
      toggle.setAttribute("aria-expanded",String(!panel.hidden));
      options.problemPanel.open = !panel.hidden;
    });
    const panel = element(sidebar, "div", "dbd-problem-list");
    panel.hidden = !options.problemPanel.open;
    toggle.setAttribute("aria-expanded",String(!panel.hidden));
    if (!problems.length) element(panel, "p", "", "Проблем нет.");
    else for (const issue of problems) {
      const box = element(panel, "div", "dbd-problem-row");
      box.dataset.problem = issue.level;
      const item = button(box, "dbd-problem-item", issue.message, issue.message, () => openProblem(issue));
      item.setAttribute("aria-label",(issue.level === "error" ? "Ошибка. " : "Предупреждение. ") + issue.message);
      if (issue.code === "unindexed-foreign-key" && issue.columns?.length) {
        const table = doc.tables.find(t => t.name === issue.table);
        if (table) button(box, "dbd-problem-fix", "Создать индекс", "Добавить покрывающий индекс", () => {
          const name = fresh("ix_" + issue.columns.join("_"), table.indexes.map(i => i.name));
          onEdit({ kind: "addIndex", table: issue.table, index: { name, columns: issue.columns, unique: false } });
        });
      } else if (issue.code === "missing-primary-key") {
        button(box, "dbd-problem-fix", "Задать PK", "Выбрать колонки первичного ключа", () => options.onPrimary(issue.table, onEdit));
      }
    }
  }
  const zoneEls = new Map();
  renderZones = () => {
    for (const el of zoneEls.values()) el.remove();
    zoneEls.clear();
    if (!layout.domainZones || !domains.size) return;
    const byDomain = new Map([...domains.keys()].map(d => [d, []]));
    for (const t of doc.tables) {
      const d = domainOf(t.name);
      if (byDomain.has(d)) byDomain.get(d).push([t.name, cards.get(t.name)]);
    }
    for (const [d, list] of byDomain) {
      if (!list.length) continue;
      const zx = Math.min(...list.map(([n]) => pos.get(n).x)) - 22;
      const zy = Math.min(...list.map(([n]) => pos.get(n).y)) - 34;
      const zr = Math.max(...list.map(([n, c]) => pos.get(n).x + c.offsetWidth)) + 22;
      const zb = Math.max(...list.map(([n, c]) => pos.get(n).y + c.offsetHeight)) + 22;
      const zone = element(world, "div", "dbd-domain-zone");
      world.insertBefore(zone, wires);
      zone.style.left = zx + "px"; zone.style.top = zy + "px";
      zone.style.width = (zr - zx) + "px"; zone.style.height = (zb - zy) + "px";
      setAccent(zone, domains.get(d));
      element(zone, "span", "dbd-domain-zone-label", d);
      zoneEls.set(d, zone);
    }
  };
  function applyLod(mode) {
    viewState.lod = mode;
    host.dataset.dbdLod = mode;
    for (const table of doc.tables) {
      const rowMap = rows.get(table.name);
      if (!rowMap) continue;
      for (const row of rowMap.values()) {
        row.hidden = mode === "keys" && row.dataset.hasKey !== "1";
      }
    }
  }
  applyLod(viewState.lod);
  function arrangeCards() {
    for (const { list, limit } of scrollLists) {
      const visible = [...list.children].filter(el => !el.hidden);
      const last = visible[Math.min(limit, visible.length) - 1];
      if (!last) { list.style.maxHeight = ""; continue; }
      const height = last.offsetTop + last.offsetHeight;
      if (list.style.maxHeight !== height + "px") list.style.maxHeight = height + "px";
      updateScrollFade(list);
    }
    const sizes = [...cards.values()].map(card => ({ width:card.offsetWidth, height:card.offsetHeight }));
    pos = positions(doc, layout, sizes);
    for (const [key, card] of cards) {
      const p = pos.get(key);
      card.style.left = p.x + "px"; card.style.top = p.y + "px";
    }
    renderZones();
    drawMinimap?.();
    drawWires();
    if (preview) fit();
  }
  arrangeCards(); transform();
  const ro = new ResizeObserver(arrangeCards);
  for (const card of cards.values()) ro.observe(card);
  for (const { list, key, limit } of scrollLists) {
    list.scrollTop = scroll?.get(key) ?? 0;
    updateScrollFade(list);
    for (let i = 0; i < limit; i++) ro.observe(list.children[i]);
  }
  if (focus?.column) {
    const row = rows.get(focus.table)?.get(focus.column);
    const list = row?.closest(".dbd-column-list");
    if (list && row.offsetTop + ROW > list.scrollTop + list.clientHeight) {
      list.scrollTop = row.offsetTop + ROW - list.clientHeight;
      updateScrollFade(list);
    }
  }
  if (scrollLists.length) drawWires();
  if (domains.size) {
    const legend = element(viewport, "aside", "dbd-domain-legend");
    legend.setAttribute("aria-label","Цвета доменов");
    for (const [name, color] of domains) {
      const item = preview ? element(legend, "div", "dbd-domain-item") : button(legend, "dbd-domain-item", "", "Выделить домен " + name, () => {
        if (filter.domain === name) clearHighlight();
        else { filter.query = ""; search.value = ""; filter.table = null; filter.domain = name; refreshHighlight(); }
      });
      setAccent(item, color);
      if (filter.domain === name) item.dataset.active = "1";
      setAccent(element(item, "span", "dbd-domain-swatch"), color);
      element(item, "span", "", name);
    }
    legend.addEventListener("wheel", e => e.stopPropagation());
  }
  function dispose() {
    ro.disconnect();
    for (const { list, key } of scrollLists) scroll?.set(key, list.scrollTop);
  }
  options.setSnapshotView?.(() => {
    const starts = new Map();
    for (const { list, limit, key } of scrollLists) {
      const [table, cls] = JSON.parse(key);
      const index = [...list.children].findIndex(row => row.offsetTop + row.offsetHeight > list.scrollTop);
      const start = Math.max(0,Math.min(index,list.children.length-limit));
      if (!starts.has(table)) starts.set(table, {});
      starts.get(table)[cls === "dbd-column-list" ? "columns" : "indexes"] = start;
    }
    return { doc, layout, host, starts, positions:pos };
  });
  if (!cards.size) element(viewport, "div", "dbd-empty", preview ? "Открыть пустую схему ↗" : "Дважды щёлкните по холсту, чтобы создать таблицу");
  viewport.oncontextmenu = e => {
    if (e.target.closest(".dbd-card,.dbd-hit,.dbd-domain-legend,.dbd-minimap")) return;
    e.preventDefault(); e.stopPropagation();
    const p = local(e.clientX, e.clientY);
    const choices = preview ? [] : [["Добавить таблицу", () => addTable(p)], ["Добавить заметку", () => addSticky(p)]];
    const flushSticky = () => {
      const change = finishStickyText?.();
      if (change) onEdit(change);
    };
    choices.push(...["png","svg"].map(format => [
      "Экспортировать " + format.toUpperCase(), () => { flushSticky(); options.onSnapshot(format); }
    ]));
    if (options.onCopySnapshot) {
      choices.push(...["png","svg"].map(format => [
        "Копировать " + format.toUpperCase(), () => { flushSticky(); options.onCopySnapshot(format); }
      ]));
    }
    onMenu(e, choices);
  };
  if (preview) {
    viewport.onclick = e => { if (!e.target.closest(".dbd-domain-legend")) onOpen(); };
    ro.observe(viewport);
    return dispose;
  }
  viewport.ondblclick = e => {
    if (!e.target.closest(".dbd-card,.dbd-hit,.dbd-domain-legend")) addTable(local(e.clientX,e.clientY));
  };
  let spacePan = false;
  viewport.addEventListener("pointerdown", e => {
    if (!spacePan && (![0,1].includes(e.button) || e.target.closest(".dbd-card,.dbd-hit,.dbd-domain-legend,.dbd-minimap"))) return;
    if (spacePan && e.button !== 0) return;
    e.stopPropagation();
    host.focus();
    const x = e.clientX, y = e.clientY, cx = camera.x, cy = camera.y;
    gesture(e, ev => { camera.x = cx + ev.clientX - x; camera.y = cy + ev.clientY - y; transform(); }, () => {});
  }, true);
  viewport.addEventListener("wheel", e => {
    e.preventDefault();
    if (e.shiftKey) { camera.x -= e.deltaY; transform(); }
    else zoom(camera.z * Math.exp(-e.deltaY * 0.002), e.clientX, e.clientY);
  }, { passive: false });
  const minimap = element(viewport, "div", "dbd-minimap");
  const miniSvg = svg(minimap, "svg", { class: "dbd-minimap-svg", viewBox: "0 0 152 100" });
  let miniBounds = { x: 0, y: 0, scale: 1 };
  let miniVpRect;
  updateMinimapVp = () => {
    if (!miniVpRect || !viewport.clientWidth || !viewport.clientHeight) return;
    const vx = -camera.x / camera.z, vy = -camera.y / camera.z;
    const vw = viewport.clientWidth / camera.z, vh = viewport.clientHeight / camera.z;
    miniVpRect.setAttribute("x", String((vx - miniBounds.x) * miniBounds.scale));
    miniVpRect.setAttribute("y", String((vy - miniBounds.y) * miniBounds.scale));
    miniVpRect.setAttribute("width", String(Math.max(4, vw * miniBounds.scale)));
    miniVpRect.setAttribute("height", String(Math.max(4, vh * miniBounds.scale)));
  };
  drawMinimap = () => {
    minimap.hidden = !cards.size;
    if (!cards.size) return;
    const boxes = [...cards].map(([key, card]) => {
      const p = pos.get(key);
      return { key, p, w: card.offsetWidth, h: card.offsetHeight };
    });
    const minX = Math.min(...boxes.map(b => b.p.x)) - 40;
    const minY = Math.min(...boxes.map(b => b.p.y)) - 40;
    const maxX = Math.max(...boxes.map(b => b.p.x + b.w)) + 40;
    const maxY = Math.max(...boxes.map(b => b.p.y + b.h)) + 40;
    const scale = Math.min(152 / Math.max(1, maxX - minX), 100 / Math.max(1, maxY - minY));
    miniBounds = { x: minX, y: minY, scale };
    miniSvg.replaceChildren();
    for (const { key, p, w, h } of boxes) {
      const domainColor = typeof key === "string" ? domains.get(domainOf(key)) : null;
      const fill = domainColor || p.color;
      svg(miniSvg, "rect", {
        x: (p.x - minX) * scale, y: (p.y - minY) * scale,
        width: Math.max(2, w * scale), height: Math.max(2, h * scale),
        rx: 1.5, fill, "fill-opacity": "0.65"
      });
    }
    miniVpRect = svg(miniSvg, "rect", { class: "dbd-minimap-vp", rx: 1.5 });
    updateMinimapVp();
  };
  const panFromMini = ev => {
    const r = miniSvg.getBoundingClientRect();
    const wx = miniBounds.x + (ev.clientX - r.left) / (r.width / 152) / miniBounds.scale;
    const wy = miniBounds.y + (ev.clientY - r.top) / (r.height / 100) / miniBounds.scale;
    camera.x = viewport.clientWidth / 2 - wx * camera.z;
    camera.y = viewport.clientHeight / 2 - wy * camera.z;
    transform();
  };
  minimap.addEventListener("pointerdown", e => {
    if (e.button !== 0) return;
    e.stopPropagation();
    panFromMini(e);
    gesture(e, panFromMini, () => {});
  });
  minimap.addEventListener("wheel", e => e.stopPropagation());
  ro.observe(viewport);
  drawMinimap();
  const tools = element(host, "div", "dbd-tools");
  const lodLabels = { full: "Все поля", keys: "Ключи", compact: "Шапки" };
  const lodOrder = ["full", "keys", "compact"];
  const lodBtn = button(tools, "", lodLabels[viewState.lod], "Уровень детализации таблиц", () => {
    const next = lodOrder[(lodOrder.indexOf(viewState.lod) + 1) % lodOrder.length];
    applyLod(next);
    lodBtn.textContent = lodLabels[next];
    arrangeCards();
  });
  function step(factor) {
    const r = viewport.getBoundingClientRect();
    zoom(camera.z * factor, r.left + r.width / 2, r.top + r.height / 2);
  }
  button(tools, "", "−", "Уменьшить", () => step(0.8));
  zoomReadout = element(tools, "span", "", "");
  button(tools, "", "+", "Увеличить", () => step(1.25));
  button(tools, "", "Вписать", "Вписать схему в окно", fit);
  const arrange = button(tools, "", "Упорядочить", "Упорядочить таблицы по связям", () => {
    const change = finishStickyText?.();
    if (change) onEdit(change);
    const sizes = new Map([...cards].map(([key,card]) => [key,{ width:card.offsetWidth, height:card.offsetHeight }]));
    const refs = relations.map(({ parent,child }) => ({ from:parent, to:child }));
    options.onArrange(planArrangement(doc,layout,pos,sizes,refs));
  });
  arrange.disabled = !doc.tables.length;
  arrange.onpointerdown = e => { if (finishStickyText && e.button === 0) e.preventDefault(); };
  button(tools, "dbd-dots-toggle", "Точки", "Показывать сетку и точки привязки", options.onToggleDots);
  transform();
  host.onkeydown = e => {
    if (e.target.closest("input,textarea")) return;
    if (e.code === "Space" && !e.repeat) {
      e.preventDefault(); spacePan = true; viewport.classList.add("dbd-panning");
      return;
    }
    const mod = e.ctrlKey || e.metaKey;
    if (!mod) return;
    if (e.code === "KeyZ") {
      e.preventDefault(); e.stopPropagation();
      if (e.shiftKey) onRedo?.();
      else onUndo();
    } else if (e.code === "KeyY") {
      e.preventDefault(); e.stopPropagation(); onRedo?.();
    } else if (e.code === "KeyF") {
      e.preventDefault(); e.stopPropagation();
      search?.focus(); search?.select();
    } else if (e.code === "Digit0") {
      e.preventDefault(); e.stopPropagation(); fit();
    } else if (e.code === "Equal" || e.code === "NumpadAdd") {
      e.preventDefault(); e.stopPropagation(); step(1.25);
    } else if (e.code === "Minus" || e.code === "NumpadSubtract") {
      e.preventDefault(); e.stopPropagation(); step(0.8);
    }
  };
  host.onkeyup = e => {
    if (e.code === "Space") { spacePan = false; viewport.classList.remove("dbd-panning"); }
  };
  host.onblur = () => { spacePan = false; viewport.classList.remove("dbd-panning"); };
  if (options.initial || focus?.fit) fit();
  if (focus?.fit || (!focus && (options.initial || !host.ownerDocument.activeElement || host.ownerDocument.activeElement === host.ownerDocument.body))) {
    host.focus({ preventScroll: true });
  }
  return dispose;
}

module.exports = { renderCanvas, element, button };

