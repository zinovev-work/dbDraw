"use strict";
const ident = '(?:"[^"\\r\\n]+"|[\\p{L}_][\\p{L}\\p{N}_$]*)';
const unquote = s => s.startsWith('"') ? s.slice(1, -1) : s;
function writeName(name, quoted = false) {
  if (!name.trim() || /["\r\n\x00-\x1f]/.test(name)) throw Error("Недопустимое имя.");
  return !quoted && new RegExp("^" + ident + "$", "u").test(name) ? name : '"' + name + '"';
}
const columnList = ident + "(?:\\s*,\\s*" + ident + ")*";
function parseColumns(value) {
  if (!new RegExp("^\\s*" + columnList + "\\s*$","u").test(value)) throw Error("Введите имена колонок через запятую.");
  return [...value.matchAll(new RegExp(ident,"gu"))].map(match => unquote(match[0]));
}

const tableIdent = ident + "(?:\\s*\\.\\s*" + ident + ")*";
const domainOf = name => name.includes(".") ? name.slice(0,name.indexOf(".")) : "";

function readTableName(value) {
  return [...value.matchAll(new RegExp(ident,"gu"))].map(match => unquote(match[0])).join(".");
}

function writeTableName(name, quoted = false) {
  const parts = name.split(".");
  if (parts.some(part => !part.trim())) throw Error("Проверьте имя таблицы и домена.");
  return quoted ? writeName(name,true) : parts.map(part => writeName(part)).join(".");
}

function assignDomain(name, input) {
  const raw = input.trim();
  const domain = unquote(raw);
  if (raw && (!new RegExp("^" + ident + "$","u").test(raw) || domain.includes(".") || !domain.trim() ||
      /[\x00-\x1f]/.test(domain))) {
    throw Error("Введите один идентификатор домена. Имя с пробелом или дефисом заключите в двойные кавычки.");
  }
  const rest = name.slice(name.indexOf(".") + 1);
  return domain ? domain + "." + rest : rest;
}

module.exports = { ident, unquote, writeName, tableIdent, readTableName, writeTableName, domainOf, assignDomain, columnList, parseColumns };
