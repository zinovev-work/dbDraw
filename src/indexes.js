"use strict";
const { ident, unquote, writeName } = require("./names");

const list = ident + "(?:\\s*,\\s*" + ident + ")*";
const input = new RegExp("^\\s*(" + ident + ")\\s*=\\s*(" + list + ")\\s*$", "u");
const entry = new RegExp("^\\s*(?:\\(\\s*(" + list + ")\\s*\\)|(" + ident + "))\\s*\\[([^\\r\\n]*)\\]\\s*$", "du");
const setting = /\s*(?:name\s*:\s*('(?:\\.|[^'\\])*')|(unique))\s*(,|$)/iy;
function fields(value) {
  return [...value.matchAll(new RegExp(ident,"gu"))];
}
function parseIndexInput(value, unique) {
  const m = input.exec(value);
  if (!m) throw Error("Введите имя и колонки в формате index_name=column1,column2.");
  return { name:unquote(m[1]), columns:fields(m[2]).map(v => unquote(v[0])), unique };
}
function formatIndexColumns(index) {
  return index.columns.map(n => writeName(n)).join(",");
}
function formatIndex(index) {
  return writeName(index.name) + "=" + formatIndexColumns(index);
}
function indexDBML(index) {
  const cols = index.columns.map(n => writeName(n));
  const name = "'" + index.name.replace(/['\\]/g,"\\$&") + "'";
  return (cols.length === 1 ? cols[0] : "(" + cols.join(", ") + ")") +
    " [name: " + name + (index.unique ? ", unique" : "") + "]";
}
function indexInsertion(table, indexes, eol) {
  const indent = table.columns[0]?.indent ?? "  ";
  if (table.indexBlock) {
    const { close } = table.indexBlock;
    const entryIndent = table.indexes[0]?.line.raw.match(/^\s*/)[0] ?? (close.raw.match(/^\s*/)[0] + "  ");
    return { at:close.start, text:indexes.map(idx => entryIndent + indexDBML(idx) + eol).join("") };
  }
  const lines = [indent + "indexes {", ...indexes.map(idx => indent + "  " + indexDBML(idx)), indent + "}"];
  return { at:table.close.start, text:lines.join(eol) + eol };
}
function readIndex(code, line, fail) {
  const m = entry.exec(code);
  if (!m) fail("Ожидался именованный индекс, например (a, b) [name: 'idx_ab'].");
  const group = m[1] === undefined ? 2 : 1;
  const offset = line.start + m.indices[group][0];
  const ids = fields(m[group]);
  let name, unique = false;
  setting.lastIndex = 0;
  while (setting.lastIndex < m[3].length) {
    const s = setting.exec(m[3]);
    if (!s || (s[3] && setting.lastIndex === m[3].length)) fail("Проверьте параметры индекса name и unique.");
    if (s[1]) {
      if (name !== undefined) fail("Повторное имя индекса.");
      name = s[1].slice(1,-1).replace(/\\(['\\])/g,"$1");
    } else {
      if (unique) fail("Повторный параметр unique.");
      unique = true;
    }
  }
  if (!name) fail("Задайте имя индекса в параметре name.");
  return { name, unique, columns:ids.map(v => unquote(v[0])), line,
    range:[line.start + code.search(/\S/), line.start + code.trimEnd().length],
    spans:ids.map(v => [offset + v.index, offset + v.index + v[0].length]) };
}
function validateIndex(table, index, previous) {
  writeName(index.name);
  if (table.indexes.some(other => other !== previous && other.name === index.name)) throw Error("Имя индекса уже занято: " + index.name);
  if (!index.columns.length) throw Error("Выберите хотя бы одну колонку.");
  for (const name of index.columns) {
    if (!table.columns.some(col => col.name === name)) throw Error("Нет колонки " + table.name + "." + name);
  }
  if (new Set(index.columns).size !== index.columns.length) throw Error("Колонка повторяется в индексе " + index.name + ".");
}
module.exports = { parseIndexInput, formatIndex, formatIndexColumns, indexDBML, indexInsertion, readIndex, validateIndex };
