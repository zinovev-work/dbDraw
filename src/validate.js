"use strict";

const { inspectReferences, tableGraph, cyclicComponents, endpointColumns, endpointLabel, endpointText, keyGroups } = require("./wires");
const { indexPrefixes, primaryColumns } = require("./indexes");

function validate(doc, references = inspectReferences(doc)) {
  const issues = [];
  const foreign = new Map(doc.tables.map(t => [t.name, new Map()]));
  for (const { from } of doc.refs) foreign.get(from.table)?.set(JSON.stringify(endpointColumns(from)),endpointColumns(from));

  for (const { ref, missing } of references.broken) {
    const { columns } = references;
    const endpoints = [ref.from,ref.to].flatMap(end => endpointColumns(end).map(column => ({ table:end.table,column })));
    const present = endpoints.find(end => columns.get(end.table)?.has(end.column));
    const table = present?.table ?? endpoints.find(end => columns.has(end.table))?.table;
    const details = missing.map(end => columns.has(end.table)
      ? "колонка «" + end.table + "." + end.column + "»"
      : "таблица «" + end.table + "» (колонка «" + end.column + "»)").join(", ");
    issues.push({ level:"error", code:"broken-reference",
      ...(table !== undefined ? { table } : {}), ...(present ? { column:present.column } : {}),
      message:`Строка ${ref.line.n}. Битая ссылка Ref ${endpointLabel(ref.from)} → ${endpointLabel(ref.to)}. Не найден объект: ${details}.` });
  }
  const keys = keyGroups(doc);
  const signature = end => JSON.stringify([...endpointColumns(end)].sort());
  for (const {from,op} of references.valid) {
    if (op === "-") keys.get(from.table).add(signature(from));
  }
  for (const {to,line} of references.valid) {
    if (!keys.get(to.table).has(signature(to))) issues.push({
      level:"error", code:"missing-reference-key", table:to.table, column:to.column, columns:endpointColumns(to),
      message:"Строка " + line.n + ". Для внешнего ключа нужен PK или UNIQUE у " + endpointText(to) + "."
    });
  }
  for (const group of cyclicComponents(tableGraph(doc.tables,references.valid))) {
    for (const table of group) issues.push({ level:"error", code:"cyclic-reference", table,
      message:`Таблица «${table}» входит в цикл зависимостей Ref из ${group.length} таблиц.` });
  }
  for (const table of doc.tables) {
    const hasPK = table.primary || primaryColumns(table).length > 0;
    if (!hasPK) issues.push({ level:"warn", code:"missing-primary-key", table:table.name,
      message:`У таблицы «${table.name}» нет первичного ключа.` });
    const keys = foreign.get(table.name);
    const referenced = new Set([...keys.values()].flat());
    for (const col of table.columns) {
      if (col.attrs.some(a => a.key === "fk") && !referenced.has(col.name)) {
        keys.set(JSON.stringify([col.name]),[col.name]);
      }
    }
    if (!keys.size) continue;
    const indexed = indexPrefixes(table);
    const known = references.columns.get(table.name);
    for (const columns of keys.values()) {
      if (indexed.has(JSON.stringify(columns))) continue;
      const present = columns.filter(column => known.has(column));
      const message = columns.length === 1
        ? `Внешний ключ «${table.name}.${columns[0]}» не является первой колонкой ни одного индекса.`
        : `Для внешнего ключа «${table.name}.(${columns.join(", ")})» нужен индекс с этими первыми колонками в том же порядке.`;
      if (present.length === columns.length) issues.push({ level:"warn", code:"unindexed-foreign-key", table:table.name, column:present[0], columns, message });
    }
  }
  return issues;
}

module.exports = { validate };
