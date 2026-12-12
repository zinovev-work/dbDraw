"use strict";

const { parseNote, writeName, validType, uniqueColumns } = require("./schema");
const { endpointColumns, endpointText, operationEnds, keyGroups, inferredReverse, sameWire } = require("./wires");
const { writeTableName } = require("./names");
const { editSticky } = require("./stickies");

const { indexDBML, indexInsertion, validateIndex, primaryColumns } = require("./indexes");

function applyEdit(doc, op) {
  if (op.noteId !== undefined) {
    const next = editSticky(doc, op);
    parseNote(next);
    return next;
  }
  const { text, tables, refs, eol } = doc;
  const edits = [];
  const put = (range, value) => edits.push({ range, value });
  const insert = (at, value) => put([at, at], value);
  const table = tables.find(t => t.name === op.table);
  const col = table?.columns.find(c => c.name === op.column);
  if (op.kind !== "addTable" && !table) throw Error("Таблица была изменена.");
  if ((op.column !== undefined || ["renameColumn", "setType", "toggle", "setDefault", "moveColumn", "dropColumn", "link"].includes(op.kind)) && !col) {
    throw Error("Колонка была изменена.");
  }
  const encode = (name, range) => writeName(name, text[range[0]] === '"');
  function rename(range) {
    if (!range) return;
    const original = text.slice(...range);
    const value = op.kind === "renameTable" ? writeTableName(op.name,/^"[^"]+"$/.test(original)) : encode(op.name,range);
    put(range,value);
  }
  function addAttr(column, value) {
    if (column.settings) insert(column.attrs.at(-1).range[1], ", " + value);
    else insert(column.typeSpan[1], " [" + value + "]");
  }
  const removals = new Map();
  function removeAttr(column, attr) {
    if (!removals.has(column)) removals.set(column, new Set());
    removals.get(column).add(attr);
  }
  function removeRef(ref) {
    if (!ref.attr) return put([ref.line.start, ref.line.end], "");
    const owner = tables.flatMap(t => t.columns).find(c => c.line === ref.line);
    removeAttr(owner, ref.attr);
  }
  function matches(p) {
    return p.table === op.table && (op.kind !== "dropColumn" || endpointColumns(p).includes(op.column));
  }
  function removeIndexes(removed) {
    if (!removed.length) return;
    const { open, close } = table.indexBlock;
    const block = text.slice(open.start, close.end);
    if (removed.length === table.indexes.length && !block.includes("//")) put([open.start, close.end], "");
    else for (const item of removed) put([item.line.start, item.line.end], "");
  }
  switch (op.kind) {
    case "setPrimary": {
      const columns = op.columns;
      const previous = table.indexes.find(index => index.primary);
      const current = primaryColumns(table);
      if (columns.length === current.length && columns.every((column,i) => column === current[i])) break;
      const key = { name:previous?.name ?? "", columns, primary:true };
      if (columns.length) {
        validateIndex(table,key,previous);
        if (previous) put(previous.range,indexDBML(key));
        else {
          const change = indexInsertion(table,[key],eol);
          insert(change.at,change.text);
        }
      } else if (previous) removeIndexes([previous]);
      for (const column of table.columns) for (const attr of column.attrs) {
        if (attr.key === "pk") removeAttr(column,attr);
      }
      break;
    }
    case "addIndex":
    case "editIndex":
    case "dropIndex": {
      const index = table.indexes.find(idx => idx.name === op.previous);
      if (op.kind !== "addIndex" && !index) throw Error("Индекс был изменён.");
      if (op.kind === "dropIndex") { removeIndexes([index]); break; }
      validateIndex(table, op.index, index);
      if (index) put(index.range, indexDBML(op.index));
      else {
        const change = indexInsertion(table, [op.index], eol);
        insert(change.at, change.text);
      }
      break;
    }
    case "setNote": {
      const note = (col ?? table).note;
      if (/[\r\n]/.test(op.text)) throw Error("Введите комментарий одной строкой.");
      const literal = "'" + op.text.replace(/['\\]/g, "\\$&") + "'";
      if (op.text) {
        if (note) put(note.range, literal);
        else if (col) addAttr(col, "note: " + literal);
        else insert(table.close.start, (table.columns[0]?.indent ?? "  ") + "Note: " + literal + eol);
      } else if (note) {
        if (col) removeAttr(col, note.attr);
        else {
          const { line } = note;
          const suffix = text.slice(note.range[1], line.end).trimStart();
          if (suffix.startsWith("//")) {
            const indent = line.raw.match(/^\s*/)[0];
            put([line.start, line.end], indent + suffix);
          } else put([line.start, line.end], "");
        }
      }
      break;
    }
    case "addTable": {
      if (tables.some(t => t.name === op.name)) throw Error("Имя таблицы уже занято.");
      const at = doc.block.close.start;
      const blank = tables.length && !text.slice(0, at).endsWith(eol + eol) ? eol : "";
      insert(at, blank + "Table " + writeTableName(op.name) + " {" + eol + "}" + eol);
      break;
    }
    case "addColumn": {
      const indent = table.columns[0]?.indent ?? "  ";
      insert(table.close.start, indent + writeName(op.name) + " " + validType(op.type || "text") + eol);
      break;
    }
    case "renameTable":
      rename(table.nameSpan);
      for (const ref of refs) for (const p of [ref.from, ref.to]) if (p.table === table.name) rename(p.tableSpan);
      break;
    case "renameColumn":
      rename(col.nameSpan);
      for (const index of table.indexes) index.columns.forEach((name,i) => {
        if (name === col.name) rename(index.spans[i]);
      });
      for (const ref of refs) for (const p of [ref.from, ref.to]) {
        if (p.table !== table.name) continue;
        endpointColumns(p).forEach((column,i) => {
          if (column === col.name) rename(p.colSpans?.[i] ?? p.colSpan);
        });
      }
      break;
    case "setType":
      put(col.typeSpan, validType(op.type));
      break;
    case "moveColumn": {
      const idx = table.columns.indexOf(col);
      const nextIdx = idx + (op.direction > 0 ? 1 : -1);
      if (nextIdx < 0 || nextIdx >= table.columns.length) break;
      const other = table.columns[nextIdx];
      put([col.line.start, col.line.end], text.slice(other.line.start, other.line.end));
      put([other.line.start, other.line.end], text.slice(col.line.start, col.line.end));
      break;
    }
    case "toggle": {
      if (!["pk", "not null", "unique", "increment"].includes(op.key)) throw Error("Неизвестное ограничение.");
      const existing = col.attrs.find(a => a.key === op.key);
      const nullable = col.attrs.find(a => a.key === "null");
      if (existing) removeAttr(col, existing);
      else if (nullable && op.key === "not null") put(nullable.range, "not null");
      else addAttr(col, op.key);
      break;
    }
    case "setDefault": {
      const value = op.value.trim();
      if (!value) {
        if (col.defaultAttr) removeAttr(col, col.defaultAttr);
        break;
      }
      if (!/^('(?:\\.|[^'\\])*'|-?\d+(?:\.\d+)?|true|false|null|current_timestamp)$/i.test(value)) {
        throw Error("Проверьте DEFAULT. Допустимы: 'текст', число, true, false, null или current_timestamp.");
      }
      const next = "default: " + value;
      if (col.defaultAttr) put(col.defaultAttr.range, next);
      else addAttr(col, next);
      break;
    }
    case "link": {
      let { from,to } = operationEnds(op);
      const valid = (end, owner) => owner && endpointColumns(end).every(column => owner.columns.some(c => c.name === column));
      const left = endpointColumns(from), right = endpointColumns(to);
      if (!left.length || left.length !== right.length || new Set(left).size !== left.length || new Set(right).size !== right.length) {
        throw Error("Укажите одинаковое число неповторяющихся колонок.");
      }
      if (!valid(from,table) || !valid(to,tables.find(t => t.name === to.table))) throw Error("Нет колонки связи.");
      if (!op.exactDirection && inferredReverse({from,to}, uniqueColumns(doc),keyGroups(doc))) [from,to] = [to,from];
      if (refs.some(r => sameWire(r,{from,to}) || sameWire(r,{from:to,to:from}))) throw Error("Такая связь уже есть.");
      insert(doc.block.close.start, "Ref: " + endpointText(from) + " > " + endpointText(to) + eol);
      break;
    }
    case "cardinality":
    case "unlink": {
      const ref = refs.find(r => (op.offset === undefined || r.opSpan[0] === op.offset) && sameWire(r,operationEnds(op)));
      if (!ref) throw Error("Связь была изменена.");
      if (op.kind === "unlink") { removeRef(ref); break; }
      const leftWasFK = ref.op === ">" || (ref.op === "-" && !!ref.attr);
      const leftIsFK = leftWasFK !== !!op.reverse;
      const sign = op.one ? "-" : (leftIsFK ? ">" : "<");
      const child = op.reverse ? ref.to : ref.from, parent = op.reverse ? ref.from : ref.to;
      if (op.one && ref.attr && !leftIsFK) {
        removeRef(ref);
        insert(doc.block.close.start, "Ref: " + endpointText(parent) + " - " + endpointText(child) + eol);
      } else {
        if (op.one && !ref.attr && leftIsFK) {
          const from = [ref.from.tableSpan[0], ref.from.colSpan[1]];
          const to = [ref.to.tableSpan[0], ref.to.colSpan[1]];
          put(from, text.slice(...to)); put(to, text.slice(...from));
        }
        if (ref.op !== sign) put(ref.opSpan, sign);
      }
      break;
    }
    case "dropTable":
    case "dropColumn": {
      const range = op.kind === "dropTable" ? [table.line.start, table.close.end] : [col.line.start, col.line.end];
      put(range, "");
      if (op.kind === "dropColumn") removeIndexes(table.indexes.filter(idx => idx.columns.includes(col.name)));
      for (const ref of refs) {
        if (ref.line.start >= range[0] && ref.line.start < range[1]) continue;
        if (matches(ref.from) || matches(ref.to)) removeRef(ref);
      }
      break;
    }
    default: throw Error("Неизвестная операция.");
  }
  for (const [column, removed] of removals) {
    const keep = column.attrs.filter(a => !removed.has(a));
    if (!keep.length) {
      put([column.typeSpan[1], column.settings[1] + 1], "");
      continue;
    }
    // Remove each consecutive run together, including exactly one separator.
    const attrs = column.attrs;
    for (let i = 0; i < attrs.length; i++) {
      if (!removed.has(attrs[i])) continue;
      const first = i;
      while (removed.has(attrs[i + 1])) i++;
      if (i + 1 < attrs.length) put([attrs[first].range[0], attrs[i + 1].range[0]], "");
      else put([attrs[first - 1].range[1], attrs[i].range[1]], "");
    }
  }
  let next = text;
  for (const { range: [a,b], value } of edits.sort((a,b) => b.range[0] - a.range[0])) {
    next = next.slice(0, a) + value + next.slice(b);
  }
  parseNote(next);
  return next;
}

module.exports = { applyEdit };

