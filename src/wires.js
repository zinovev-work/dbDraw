"use strict";

const sameEnd = (a,b) => a.table === b.table && a.column === b.column;
const plainEnd = p => ({ table:p.table, column:p.column });
const sameWire = (a,b) => sameEnd(a.from,b.from) && sameEnd(a.to,b.to);
const validEnd = p => typeof p?.table === "string" && typeof p.column === "string";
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
    const matches = p => p.table === op.table && (op.column === undefined || p.column === op.column);
    if (!wires.some(w => matches(w.from) || matches(w.to))) return wires;
    if (op.kind.startsWith("drop")) return wires.filter(w => !matches(w.from) && !matches(w.to));
    const rename = p => matches(p) ? { ...p, [op.column === undefined ? "table" : "column"]:op.name } : p;
    return wires.map(w => ({ ...w, from:rename(w.from), to:rename(w.to) }));
  }
  if (!["route","cardinality","unlink"].includes(op.kind)) return wires;
  const ends = { from:plainEnd(op), to:{ table:op.targetTable, column:op.targetColumn } };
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

function inferredReverse(ref, unique) {
  return unique.get(ref.from.table).has(ref.from.column) && !unique.get(ref.to.table).has(ref.to.column);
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

module.exports = { readWires, editWires, sameWire, inferredReverse, wirePath };
