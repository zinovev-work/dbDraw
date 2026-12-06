"use strict";

const { readWires, editWires } = require("./wires");

const PALETTE = ["#576dd1", "#318775", "#a46935", "#9665ad", "#b25766", "#4683af"];
const STICKY_COLOR = "#cfaa32";
const DARK_PALETTE = ["#8a99ce", "#679d90", "#bf9677", "#ae90bf", "#c38b98", "#81a4c3"];
const darkAccents = new Map(PALETTE.map((color, i) => [color, DARK_PALETTE[i]]));
darkAccents.set(STICKY_COLOR, "#b6a260");
const accentColor = (color, dark) => dark ? darkAccents.get(color.toLowerCase()) ?? color : color;
const WIDTH = 272, HEAD = 46, ROW = 32, FOOT = 33;
const DEFAULT_LIMITS = { columns: 10, indexes: 5 };
function readLimits(value = {}) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw Error("Неверные свойства холста.");
  const limits = { columns: value.columns ?? DEFAULT_LIMITS.columns, indexes: value.indexes ?? DEFAULT_LIMITS.indexes };
  if (!Object.values(limits).every(n => Number.isSafeInteger(n) && n > 0)) {
    throw Error("Укажите целое число больше нуля для каждого лимита.");
  }
  return limits;
}
function readPositions(group) {
  if (!group || typeof group !== "object" || Array.isArray(group)) throw Error("Неверный формат координат.");
  const result = Object.create(null);
  for (const [name, item] of Object.entries(group)) {
    if (!Number.isFinite(item?.x) || !Number.isFinite(item?.y) || !/^#[0-9a-f]{6}$/i.test(item.color)) {
      throw Error("Неверная раскладка таблицы " + name);
    }
    result[name] = { x: item.x, y: item.y, color: item.color };
  }
  return result;
}
function decodeLayout(raw) {
  const data = raw == null ? { version: 1, tables: {} } : JSON.parse(raw);
  if (data?.version !== 1) throw Error("Неизвестный формат файла раскладки.");
  const stack = data.stack ?? [];
  if (!Array.isArray(stack) || !stack.every(key => typeof key === "string")) throw Error("Неверный порядок карточек.");
  return { tables: readPositions(data.tables), notes: readPositions(data.notes ?? {}), stack,
    wires:readWires(data.wires), limits:readLimits(data.limits) };
}
// Back to front. Objects added in the Markdown source appear above the saved cards.
function cardOrder(doc, stack) {
  const remaining = new Set([...doc.tables.map(t => "table:" + t.name), ...doc.notes.map(n => "note:" + n.id)]);
  return [...stack.filter(key => remaining.delete(key)), ...remaining];
}
function positions(doc, manual, sizes) {
  const map = new Map();
  let x = 48, y = 48, maxHeight = 0;
  for (const [i, item] of [...doc.tables, ...doc.notes].entries()) {
    const sticky = item.id !== undefined;
    const key = sticky ? item : item.name;
    if (i && i % 3 === 0) { x = 48; y += maxHeight + 70; maxHeight = 0; }
    const height = sizes?.[i]?.height ?? (sticky ? 100 : HEAD + FOOT + item.columns.length * ROW);
    maxHeight = Math.max(maxHeight, height);
    const saved = sticky ? manual.notes[item.id] : manual.tables[item.name];
    map.set(key, saved || { x, y, color: sticky ? STICKY_COLOR : PALETTE[i % PALETTE.length] });
    x += (sizes?.[i]?.width || WIDTH) + 105;
  }
  return map;
}
function layoutChange(raw, doc, op, position) {
  const groups = decodeLayout(raw), sticky = op.noteId !== undefined;
  const layout = sticky ? groups.notes : groups.tables;
  const name = op.noteId ?? (op.kind === "addTable" ? op.name : op.table);
  const key = (sticky ? "note:" : "table:") + name;
  const wires = editWires(groups.wires, op);
  const wiresChanged = wires !== groups.wires;
  if (op.kind === "layout" && op.limits) {
    const limits = readLimits(op.limits);
    if (limits.columns === groups.limits.columns && limits.indexes === groups.limits.indexes) return raw;
    groups.limits = limits;
  } else if (op.kind === "layout" && op.layer) {
    const order = cardOrder(doc, groups.stack);
    const i = order.indexOf(key);
    const front = op.layer === "front";
    if (i < 0 || i === (front ? order.length - 1 : 0)) return raw;
    order.splice(i, 1);
    if (front) order.push(key);
    else order.unshift(key);
    groups.stack = order;
  } else if (op.kind === "renameTable" && op.name !== op.table) {
    const old = layout[op.table];
    if (!old && !groups.stack.includes(key) && !wiresChanged) return raw;
    if (old) { delete layout[op.table]; layout[op.name] = old; }
    if (groups.stack.length) groups.stack = cardOrder(doc, groups.stack).map(k => k === key ? "table:" + op.name : k);
  } else if (op.kind === "dropTable" || op.kind === "dropSticky") {
    if (!Object.hasOwn(layout, name) && !groups.stack.includes(key) && !wiresChanged) return raw;
    delete layout[name];
    groups.stack = groups.stack.filter(k => k !== key);
  } else {
    const addToStack = groups.stack.length && (op.kind === "addTable" || op.kind === "addSticky");
    if (!position && !addToStack && !wiresChanged) return raw;
    if (addToStack) groups.stack = [...cardOrder(doc, groups.stack), key];
    if (position) {
      const item = sticky ? doc.notes.find(n => n.id === name) : name;
      const base = positions(doc, groups).get(item) || { color: sticky ? STICKY_COLOR : PALETTE[doc.tables.length % PALETTE.length] };
      layout[name] = { x: Math.round(position.x ?? base.x), y: Math.round(position.y ?? base.y),
        color: position.color ?? base.color };
    }
  }
  const data = { version: 1, tables: groups.tables };
  if (Object.keys(groups.notes).length) data.notes = groups.notes;
  if (groups.stack.length) data.stack = groups.stack;
  if (wires.length) data.wires = wires;
  if (groups.limits.columns !== DEFAULT_LIMITS.columns || groups.limits.indexes !== DEFAULT_LIMITS.indexes) data.limits = groups.limits;
  return JSON.stringify(data, null, 2) + "\n";
}
module.exports = { WIDTH, HEAD, ROW, FOOT, PALETTE, STICKY_COLOR, accentColor, readLimits, decodeLayout, cardOrder, positions, layoutChange };

