"use strict";

const { endpointColumns } = require("./wires");
const { domainOf } = require("./names");

function highlight(doc, relations, { query = "", table, domain } = {}) {
  const search = query.trim().toLowerCase();
  const cards = new Set(), full = new Set(), rows = new Map(), wires = new Set(), matches = [];
  const mark = (name,column) => {
    cards.add(name);
    if (!rows.has(name)) rows.set(name,new Set());
    rows.get(name).add(column);
  };
  if (search) {
    for (const table of doc.tables) {
      const name = table.name.toLowerCase();
      if (name.includes(search)) {
        cards.add(table.name); full.add(table.name);
        matches.push({table:table.name});
      }
      for (const col of table.columns) {
        const column = col.name.toLowerCase();
        if (column.includes(search) || `${name}.${column}`.includes(search) && !full.has(table.name)) {
          mark(table.name,col.name);
          matches.push({table:table.name,column:col.name});
        }
      }
    }
    for (const { ref } of relations) {
      for (const end of [ref.from,ref.to]) {
        if (full.has(end.table) || endpointColumns(end).some(column => rows.get(end.table)?.has(column))) {
          wires.add(ref);
          break;
        }
      }
    }
  } else if (table) {
    cards.add(table);
    for (const { ref } of relations) {
      if (ref.from.table !== table && ref.to.table !== table) continue;
      wires.add(ref);
      for (const end of [ref.from,ref.to]) for (const column of endpointColumns(end)) mark(end.table,column);
    }
  } else if (domain) {
    for (const t of doc.tables) {
      if (domainOf(t.name) === domain) {
        cards.add(t.name); full.add(t.name);
      }
    }
    for (const { ref } of relations) {
      if (full.has(ref.from.table) || full.has(ref.to.table)) wires.add(ref);
    }
  }
  return { active:Boolean(search || table || domain), cards, full, rows, wires, matches };
}

module.exports = { highlight };
