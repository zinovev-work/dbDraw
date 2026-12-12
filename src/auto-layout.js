"use strict";

const { WIDTH, HEAD, ROW, FOOT } = require("./layout");
const { tableGraph, cyclicComponents } = require("./wires");

function tableLayers(tables, refs) {
  const { outgoing, incoming } = tableGraph(tables,refs);
  const weights = new Map(tables.map(table => [table.name,new Map()]));
  for (const { from, to } of refs) {
    const edges = weights.get(from.table);
    edges.set(to.table,(edges.get(to.table) ?? 0) + 1);
  }
  const cut = [];
  let cycles = cyclicComponents({ outgoing, incoming });
  while (cycles.length) {
    for (const component of cycles) {
      const members = new Set(component);
      let cheapest;
      for (const from of component) for (const to of outgoing.get(from)) {
        if (!members.has(to)) continue;
        // Preserve the strongest table connection. Break ties by preferring forward alphabetical edges.
        const cost = weights.get(from).get(to), backward = from > to;
        const key = JSON.stringify([from,to]);
        if (!cheapest || cost < cheapest.cost || (cost === cheapest.cost &&
            (backward === cheapest.backward ? key < cheapest.key : backward))) {
          cheapest = { from, to, cost, backward, key };
        }
      }
      const { from, to, cost } = cheapest;
      outgoing.get(from).delete(to);
      incoming.get(to).delete(from);
      cut.push({ from,to,cost });
    }
    cycles = cyclicComponents({ outgoing, incoming });
  }
  const prevMap = new Map(tables.map(t => [t.name, new Set()]));
  for (const [from, targets] of outgoing) for (const to of targets) prevMap.get(to).add(from);
  const ready = [...incoming.keys()].filter(name => !incoming.get(name).size);
  const depth = new Map(tables.map(t => [t.name,0]));
  const layers = [];
  for (let i = 0; i < ready.length; i++) {
    const from = ready[i], level = depth.get(from);
    (layers[level] ??= []).push(from);
    for (const to of outgoing.get(from)) {
      depth.set(to,Math.max(depth.get(to),level + 1));
      incoming.get(to).delete(from);
      if (!incoming.get(to).size) ready.push(to);
    }
  }
  const ordered = layers.map(layer => layer.sort());
  const sortBy = (layerIdx, adj, refIdx) => {
    const pos = new Map(ordered[refIdx].map((name, i) => [name, i]));
    const score = name => {
      const linked = [...adj.get(name)].filter(n => pos.has(n));
      return linked.length ? linked.reduce((s, n) => s + pos.get(n), 0) / linked.length : Infinity;
    };
    const rank = new Map(ordered[layerIdx].map(name => [name, score(name)]));
    ordered[layerIdx].sort((a, b) => rank.get(a) - rank.get(b) || (a < b ? -1 : a > b ? 1 : 0));
  };
  for (let pass = 0; pass < 3 && ordered.length > 1; pass++) {
    for (let i = 1; i < ordered.length; i++) sortBy(i, prevMap, i - 1);
    for (let i = ordered.length - 2; i >= 0; i--) sortBy(i, outgoing, i + 1);
  }
  return { layers: ordered, cut };
}

function intersects(a,b) {
  return a.x < b.x+b.width && b.x < a.x+a.width && a.y < b.y+b.height && b.y < a.y+a.height;
}

function closest(note, cards, position) {
  const distance = card => {
    const box = card[position];
    return Math.hypot(note.x + note.width/2 - box.x - box.width/2,
      note.y + note.height/2 - box.y - box.height/2);
  };
  return cards.reduce((best,card) => !best || distance(card) < distance(best) ? card : best,null);
}

function planArrangement(doc, layout, current, sizes, refs) {
  const { layers, cut } = tableLayers(doc.tables,refs);
  const tables = [], notes = [];
  const source = new Map(doc.tables.map(table => [table.name,table]));
  const placements = [];
  const fixed = new Map((layout.locked ?? []).filter(n=>current.has(n)).map(n=>
    [n,{...current.get(n),...sizes.get(n)}]));
  const padding = 48;
  let x = padding;
  for (const layer of layers) {
    let y = padding, width = WIDTH;
    for (const name of layer) {
      const before = current.get(name), size = sizes.get(name);
      const height = size?.height || HEAD + FOOT + Math.min(source.get(name).columns.length,layout.limits.columns)*ROW;
      const after = { x, y, width:size?.width || WIDTH, height };
      if (fixed.has(name)) {
        const box=fixed.get(name);
        placements.push({before:box,after:box});
        continue;
      }
      for (;;) {
        const hit=[...fixed.values()].filter(box=>intersects(after,box));
        if (!hit.length) break;
        after.y=y=Math.max(...hit.map(box=>box.y+box.height))+ROW;
      }
      placements.push({ before:{ ...before, width:after.width, height }, after });
      if (before.x !== x || before.y !== y) {
        tables.push({ name, x, y, color:before.color, dx:x-before.x, dy:y-before.y });
      }
      y += height + ROW;
      width = Math.max(width,after.width);
    }
    x += width + ROW*3;
  }

  const obstacles = placements.map(card => card.after);
  const attached = [];
  for (const note of doc.notes) {
    const before = { ...current.get(note), width:WIDTH, height:100, ...sizes.get(note) };
    const previous = placements.filter(card => intersects(before,card.before));
    const next = placements.filter(card => intersects(before,card.after));
    const anchor = closest(before,previous,"before") ?? closest(before,next,"after");
    if (anchor) attached.push({ note,before,anchor });
    else obstacles.push(before);
  }
  for (const { note,before,anchor } of attached) {
    const after = { ...before, x:Math.round(before.x + anchor.after.x - anchor.before.x),
      y:Math.round(before.y + anchor.after.y - anchor.before.y) };
    // Keep the offset from the table when it lands in free space.
    for (;;) {
      const blocking = obstacles.filter(box => intersects(after,box));
      if (!blocking.length) break;
      after.y = Math.ceil(Math.max(...blocking.map(box => box.y+box.height))) + ROW;
    }
    obstacles.push(after);
    if (before.x !== after.x || before.y !== after.y) {
      notes.push({ name:note.id, x:after.x, y:after.y, color:before.color });
    }
  }
  const hasSavedPositions = doc.tables.some(t => Object.hasOwn(layout.tables,t.name)) ||
    doc.notes.some(n => Object.hasOwn(layout.notes,n.id));
  return { tables, notes, cut, confirm:hasSavedPositions && tables.length + notes.length > 3 };
}

module.exports = { tableLayers, planArrangement };
