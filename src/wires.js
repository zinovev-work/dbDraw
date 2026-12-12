"use strict";

const { writeTableName, writeName } = require("./names");
const { keyColumns } = require("./indexes");

const endpointColumns = end => end.columns ?? [end.column];
const sameColumns = (a,b) => a.length === b.length && a.every((column,i) => column === b[i]);
const sameEnd = (a,b) => a.table === b.table && sameColumns(endpointColumns(a),endpointColumns(b));
const plainEnd = ({ table, column, columns }) => ({ table, column, ...(columns ? { columns } : {}) });
const sameWire = (a,b) => sameEnd(a.from,b.from) && sameEnd(a.to,b.to);
const validEnd = p => typeof p?.table === "string" && typeof p.column === "string" &&
  (p.columns === undefined || (Array.isArray(p.columns) && p.columns.length > 1 &&
    p.columns[0] === p.column && new Set(p.columns).size === p.columns.length && p.columns.every(c => typeof c === "string")));
function operationEnds(op) {
  return { from:plainEnd(op), to:plainEnd({ table:op.targetTable, column:op.targetColumn, columns:op.targetColumns }) };
}
function wireFields({ from, to }) {
  return { ...plainEnd(from), targetTable:to.table, targetColumn:to.column,
    ...(to.columns ? { targetColumns:to.columns } : {}) };
}
function endpointText(end) {
  const names = endpointColumns(end).map(column => writeName(column));
  return writeTableName(end.table) + "." + (names.length === 1 ? names[0] : "(" + names.join(", ") + ")");
}
function endpointLabel(end) {
  const columns = endpointColumns(end);
  return end.table + "." + (columns.length === 1 ? columns[0] : "(" + columns.join(", ") + ")");
}
function keyGroups(doc) {
  return new Map(doc.tables.map(t => [t.name,new Set(keyColumns(t).map(tupleKey))]));
}
const tupleKey = columns => JSON.stringify([...columns].sort());
const groupKey = end => tupleKey(endpointColumns(end));
const validPoint = p => Number.isFinite(p?.x) && Number.isFinite(p.y);

function readWires(value = []) {
  if (!Array.isArray(value) || !value.every(w => validEnd(w?.from) && validEnd(w.to) &&
      (w.via === undefined || validPoint(w.via)) && (w.many === undefined || typeof w.many === "boolean"))) {
    throw Error("Неверные настройки линий в файле раскладки.");
  }
  return value;
}

// References are keyed by DBML endpoints, independently of text offsets and canvas positions.
function editWires(wires, op) {
  if (op.kind === "renameTable" || op.kind === "renameColumn" || op.kind === "dropTable" || op.kind === "dropColumn") {
    const matches = p => p.table === op.table && (op.column === undefined || endpointColumns(p).includes(op.column));
    if (!wires.some(w => matches(w.from) || matches(w.to))) return wires;
    if (op.kind.startsWith("drop")) return wires.filter(w => !matches(w.from) && !matches(w.to));
    const rename = p => {
      if (!matches(p)) return p;
      if (op.column === undefined) return { ...p, table:op.name };
      const columns = endpointColumns(p).map(column => column === op.column ? op.name : column);
      return { ...p, column:columns[0], ...(p.columns ? { columns } : {}) };
    };
    return wires.map(w => ({ ...w, from:rename(w.from), to:rename(w.to) }));
  }
  if (!["route","cardinality","unlink"].includes(op.kind)) return wires;
  const ends = operationEnds(op);
  const i = wires.findIndex(w => sameWire(w, ends));
  const next = { ...ends, ...wires[i] };
  if (op.kind === "route") {
    if (op.via) next.via = op.via;
    else delete next.via;
  } else if (op.kind === "cardinality") {
    if (op.many) next.many = true;
    else delete next.many;
    if (op.reverse) [next.from,next.to] = [next.to,next.from];
  }
  if (op.kind === "unlink" || (!next.via && !next.many)) {
    return i < 0 ? wires : wires.filter((_, n) => n !== i);
  }
  if (i < 0) return [...wires, next];
  return wires.map((w,n) => n === i ? next : w);
}

function isUnique(end, unique, groups) {
  return endpointColumns(end).length === 1
    ? unique.get(end.table)?.has(end.column) : groups?.get(end.table)?.has(groupKey(end));
}
function inferredReverse(ref, unique, groups) {
  return isUnique(ref.from,unique,groups) && !isUnique(ref.to,unique,groups);
}

function wirePath(a, b, ar, br, via) {
  const distance = (p,q) => Math.max(42, Math.min(160, Math.abs(q.x - p.x) * 0.45));
  const point = (p, dx = 0) => (p.x + dx) + " " + p.y;
  const segment = (p, q, start, end) => " C " + point(p,start) + ", " + point(q,end) + ", " + point(q);
  const startSign = ar ? 1 : -1, endSign = br ? 1 : -1;
  const start = "M " + point(a);
  if (!via) {
    const d = distance(a,b);
    return start + segment(a,b,startSign*d,endSign*d);
  }
  const first = distance(a,via), last = distance(via,b);
  const tangent = (b.x >= a.x ? 1 : -1) * Math.min(first,last);
  return start + segment(a,via,startSign*first,-tangent) + segment(via,b,tangent,endSign*last);
}

function inspectReferences(doc) {
  const columns = new Map(doc.tables.map(table => [table.name, new Set(table.columns.map(col => col.name))]));
  const valid = [], broken = [];
  const exists = end => columns.get(end.table)?.has(end.column);
  for (const ref of doc.refs) {
    const missing = [ref.from, ref.to].flatMap(end => endpointColumns(end).map(column => ({ table:end.table,column }))).filter(end => !exists(end));
    if (missing.length) broken.push({ ref, missing });
    else valid.push(ref);
  }
  return { columns, valid, broken };
}

function tableGraph(tables, refs) {
  const outgoing = new Map(tables.map(t => [t.name, new Set()]));
  const incoming = new Map(tables.map(t => [t.name, new Set()]));
  for (const { from, to } of refs) {
    if (from.table === to.table) continue;
    outgoing.get(from.table).add(to.table);
    incoming.get(to.table).add(from.table);
  }
  return { outgoing, incoming };
}

// Walk both directions in linear time and keep deep schemas off the JS call stack.
function cyclicComponents({ outgoing, incoming }) {
  const visited = new Set(), order = [];
  for (const table of outgoing.keys()) {
    if (visited.has(table)) continue;
    visited.add(table);
    const stack = [[table, outgoing.get(table).values()]];
    while (stack.length) {
      const [current, neighbors] = stack.at(-1);
      const next = neighbors.next();
      if (next.done) {
        order.push(current);
        stack.pop();
      } else if (!visited.has(next.value)) {
        visited.add(next.value);
        stack.push([next.value, outgoing.get(next.value).values()]);
      }
    }
  }
  const components = [];
  visited.clear();
  for (const table of order.reverse()) {
    if (visited.has(table)) continue;
    const group = [], stack = [table];
    visited.add(table);
    while (stack.length) {
      const current = stack.pop();
      group.push(current);
      for (const next of incoming.get(current)) {
        if (visited.has(next)) continue;
        visited.add(next);
        stack.push(next);
      }
    }
    if (group.length > 1) components.push(group);
  }
  return components;
}

function relationViews(doc, layout, unique, groups = keyGroups(doc)) {
  const explicitUnique = new Set(doc.validRefs.filter(ref => ref.op === "-").map(ref => JSON.stringify([ref.from.table, groupKey(ref.from)])));
  const lanes = new Map();
  return doc.validRefs.map(ref => {
    const settings = layout.wires.find(w => sameWire(w,ref));
    const reverse = ref.op !== "-" && !settings?.many && inferredReverse(ref,unique,groups);
    const child = reverse ? ref.to : ref.from, parent = reverse ? ref.from : ref.to;
    const childUnique = isUnique(child,unique,groups) || explicitUnique.has(JSON.stringify([child.table, groupKey(child)]));
    const one = ref.op === "-" || (!settings?.many && childUnique);
    const pair = JSON.stringify([ref.from.table,ref.to.table].sort());
    const lane = lanes.get(pair) ?? 0;
    lanes.set(pair,lane+1);
    return { ref, settings, child, parent, one, lane };
  });
}

function wireGeometry(from, to, fromY, toY, via, arrowAtStart, notation = "arrows", style = "curve", boxes, lane) {
  const stacked = from.x + from.width + 20 > to.x && to.x + to.width + 20 > from.x;
  const autoRight = stacked || from.x <= to.x;
  const side = (card, fallback) => {
    if (!via || (via.x >= card.x && via.x <= card.x + card.width)) return fallback;
    return via.x > card.x;
  };
  const right = side(from, autoRight), destRight = side(to, stacked || !autoRight);
  const a = { x:from.x + (right ? from.width : 0), y:fromY };
  const b = { x:to.x + (destRight ? to.width : 0), y:toY };
  const path = via || style === "curve" ? wirePath(a,b,right,destRight,via)
    : require("./routing").route(a,b,right,destRight,style,boxes,lane);
  if (notation === "crowsfoot") {
    const oneBar = (pt, outRight) => {
      const x = pt.x + (outRight ? 7 : -7);
      return `M ${x} ${pt.y - 5} L ${x} ${pt.y + 5}`;
    };
    const manyFoot = (pt, outRight) => {
      const stem = pt.x + (outRight ? 10 : -10);
      return `M ${stem} ${pt.y} L ${pt.x} ${pt.y - 5} M ${stem} ${pt.y} L ${pt.x} ${pt.y + 5} M ${stem} ${pt.y - 4} L ${stem} ${pt.y + 4}`;
    };
    if (arrowAtStart === null) return { path, tip: oneBar(a, right) + " " + oneBar(b, destRight) };
    const manyEnd = arrowAtStart ? [a, right] : [b, destRight];
    const oneEnd = arrowAtStart ? [b, destRight] : [a, right];
    return { path, tip: manyFoot(...manyEnd) + " " + oneBar(...oneEnd) };
  }
  if (arrowAtStart === null) return { path };
  const tip = arrowAtStart ? a : b;
  const tailX = tip.x + ((arrowAtStart ? right : destRight) ? 8 : -8);
  return { path, tip:`M ${tailX} ${tip.y - 4} L ${tip.x} ${tip.y} L ${tailX} ${tip.y + 4}` };
}

module.exports = { endpointColumns, endpointText, endpointLabel, wireFields, operationEnds, keyGroups, readWires, editWires, sameWire, inferredReverse, inspectReferences, tableGraph, cyclicComponents, relationViews, wirePath, wireGeometry };
