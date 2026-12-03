"use strict";
const { readSticky } = require("./stickies");

// Spans use offsets in the complete Markdown note, including its original EOLs.
const { ident, unquote, writeName } = require("./names");
const { readIndex, validateIndex } = require("./indexes");
const sqlType = '(?:"[^"\\r\\n]+"|[\\p{L}_][\\p{L}\\p{N}_.$]*(?:\\([\\d\\s,]+\\))?(?:\\[\\])*)';
const rx = (source, flags = "") => new RegExp(source, "dui" + flags);
const tableLine = rx("^\\s*Table\\s+(" + ident + ")\\s*\\{\\s*$");
const colLine = rx("^(\\s*)(" + ident + ")\\s+(" + sqlType + ")(?:\\s*\\[(.*)\\])?\\s*$");
const noteSetting = /^\s*note\s*:\s*('(?:\\.|[^'\\])*')\s*$/di;
const endpoint = "(" + ident + ")\\s*\\.\\s*(" + ident + ")";
const refLine = rx("^\\s*Ref\\s*:\\s*" + endpoint + "\\s*([><-])\\s*" + endpoint + "\\s*$");
const inlineRef = rx("^ref\\s*:\\s*([><-])\\s*" + endpoint + "$");

class DiagramError extends Error {
  constructor(line, message) {
    super("Строка " + line + ". " + message);
    this.line = line;
  }
}

function validType(type) {
  if (!rx("^" + sqlType + "$").test(type)) throw Error("Проверьте SQL-тип. Тип с пробелами заключите в двойные кавычки.");
  return type;
}
function linesOf(text) {
  let pos = 0;
  return text.split(/\r\n|\n/).map((raw, i) => {
    const start = pos;
    pos += raw.length;
    if (text[pos] === "\r") pos++;
    if (text[pos] === "\n") pos++;
    return { raw, start, end: pos, n: i + 1 };
  });
}
function blockOf(lines) {
  let fence, block, yaml = lines[0]?.raw === "---";
  for (const line of lines) {
    if (yaml) {
      if (line.n > 1 && /^(---|\.\.\.)\s*$/.test(line.raw)) yaml = false;
      continue;
    }
    if (fence) {
      const close = /^ {0,3}([\x60]+|~+)[ \t]*$/.exec(line.raw);
      if (close && close[1][0] === fence.token[0] && close[1].length >= fence.token.length) {
        if (fence.dbml) block = { open: fence.line, close: line };
        fence = null;
      }
      continue;
    }
    const m = /^ {0,3}(\x60{3,}|~{3,})(.*)$/.exec(line.raw);
    if (!m) continue;
    const dbml = m[2].trim().toLowerCase() === "dbml";
    if (dbml && block) throw new DiagramError(line.n, "В первой версии поддерживается одна схема на заметку.");
    fence = { dbml, token: m[1], line };
  }
  if (fence?.dbml) throw new DiagramError(fence.line.n, "Закройте блок DBML.");
  if (!block) throw new DiagramError(1, "Добавьте в заметку блок кода dbml.");
  return block;
}
function stripComment(raw) {
  let quote = "";
  for (let i = 0; i < raw.length; i++) {
    if (quote) {
      if (quote === "'" && raw[i] === "\\") i++;
      else if (raw[i] === quote) quote = "";
    } else if (raw[i] === '"' || raw[i] === "'") quote = raw[i];
    else if (raw.startsWith("//", i)) return raw.slice(0, i);
  }
  return raw;
}
function span(match, group, base) {
  const [a, b] = match.indices[group];
  return [base + a, base + b];
}
function readNote(match, base) {
  return { text: match[1].slice(1, -1).replace(/\\(['\\])/g, "$1"), range: span(match, 1, base) };
}
function point(m, group, base) {
  return {
    table: unquote(m[group]), column: unquote(m[group + 1]),
    tableSpan: span(m, group, base), colSpan: span(m, group + 1, base)
  };
}
function relation(left, op, right, line, opSpan, attr) {
  const reverse = op === "<" || (op === "-" && !attr);
  return { from: reverse ? right : left, to: reverse ? left : right, op, opSpan, line, attr };
}
function parseNote(text) {
  const lines = linesOf(text);
  const block = blockOf(lines);
  const tables = [], refs = [], notes = [];
  let table;
  for (let i = block.open.n; i < block.close.n - 1; i++) {
    const line = lines[i];
    const code = stripComment(line.raw);
    if (!code.trim()) continue;
    const fail = msg => { throw new DiagramError(line.n, msg); };
    if (!table) {
      if (/^\s*Note\b/i.test(code)) {
        const sticky = readSticky(lines, i, block.close.n - 1, code, fail);
        if (!sticky) fail("Проверьте объявление заметки Note.");
        if (notes.some(n => n.id === sticky.note.id)) fail("Повторный идентификатор заметки.");
        notes.push(sticky.note);
        i = sticky.index;
        continue;
      }
      const m = tableLine.exec(code);
      if (m) {
        const name = unquote(m[1]);
        if (tables.some(t => t.name === name)) fail("Повторное имя таблицы " + name);
        table = { name, nameSpan: span(m, 1, line.start), line, columns: [], indexes: [] };
        tables.push(table);
        continue;
      }
      const r = refLine.exec(code);
      if (r) {
        refs.push(relation(point(r, 1, line.start), r[3], point(r, 4, line.start), line, span(r, 3, line.start)));
        continue;
      }
      if (/^\s*ref\b/i.test(code) && /\.\s*\(/.test(code)) fail("Составной внешний ключ пока доступен только в тексте.");
      fail("Ожидалось Table имя { или Ref: таблица.поле > таблица.поле. Другие конструкции откройте в тексте.");
    }
    if (table.indexBlock && !table.indexBlock.close) {
      if (code.trim() === "}") table.indexBlock.close = line;
      else table.indexes.push(readIndex(code, line, fail));
      continue;
    }
    if (/^\s*indexes\s*\{\s*$/i.test(code)) {
      if (table.indexBlock) fail("У таблицы уже есть блок indexes.");
      table.indexBlock = { open:line };
      continue;
    }
    if (code.trim() === "}") {
      for (const index of table.indexes) {
        try { validateIndex(table, index, index); }
        catch (err) { throw new DiagramError(index.line.n, err.message); }
      }
      table.close = line;
      table = null;
      continue;
    }
    const tableNote = noteSetting.exec(code);
    if (tableNote) {
      if (table.note) fail("У таблицы уже есть комментарий.");
      table.note = { ...readNote(tableNote, line.start), line };
      continue;
    }
    const c = colLine.exec(code);
    if (!c) fail("Проверьте описание колонки. Визуальный редактор поддерживает одну колонку на строку.");
    const name = unquote(c[2]);
    if (table.columns.some(col => col.name === name)) fail("Повторное имя колонки " + name);
    const col = { name, type: c[3], nameSpan: span(c, 2, line.start),
      typeSpan: span(c, 3, line.start), line, indent: c[1], attrs: [] };
    table.columns.push(col);
    if (c[4] === undefined) continue;
    col.settings = span(c, 4, line.start);
    // Sticky matching ensures malformed quotes cannot be skipped between tokens.
    const tokens = /((?:"[^"]*"|'(?:\\.|[^'\\])*'|[^,'"[\]])+)(,|$)/gy;
    let pos = 0;
    while (pos < c[4].length) {
      const match = tokens.exec(c[4]);
      if (!match || !match[1].trim() || (match[2] && tokens.lastIndex === c[4].length)) {
        fail("Проверьте список параметров колонки.");
      }
      const token = match[1], offset = col.settings[0] + pos;
      pos = tokens.lastIndex;
      const value = token.trim();
      const start = offset + token.indexOf(value);
      const attr = { value, range: [start, start + value.length] };
      const r = inlineRef.exec(value);
      const colNote = noteSetting.exec(value);
      if (colNote) {
        if (col.note) fail("У колонки уже есть комментарий.");
        col.note = { ...readNote(colNote, start), attr };
      } else if (/^default\s*:/i.test(value)) {
        const match = /^default\s*:\s*('(?:\\.|[^'\\])*'|-?\d+(?:\.\d+)?|true|false|null|current_timestamp)$/i.exec(value);
        if (!match || col.default !== undefined) fail("Проверьте DEFAULT колонки.");
        col.default = match[1];
      } else if (r) {
        refs.push(relation({ table: table.name, column: name }, r[1], point(r, 2, start), line, span(r, 1, start), attr));
      } else {
        const key = value.toLowerCase().replace(/\s+/g, " ").replace(/^primary key$/, "pk");
        if (!["pk", "unique", "not null", "null", "increment"].includes(key)) fail("Параметр «" + value + "» пока доступен только в тексте.");
        attr.key = key;
      }
      col.attrs.push(attr);
    }
    if (!col.attrs.length) fail("Проверьте список параметров колонки.");
  }
  if (table) throw new DiagramError(table.line.n, "Закройте таблицу " + table.name + " символом }.");
  for (const ref of refs) {
    for (const p of [ref.from, ref.to]) {
      if (!tables.find(t => t.name === p.table)?.columns.some(c => c.name === p.column)) {
        throw new DiagramError(ref.line.n, "Нет колонки " + p.table + "." + p.column);
      }
    }
  }
  return { text, block, tables, refs, notes, eol: text.slice(block.open.start, block.open.end).endsWith("\r\n") ? "\r\n" : "\n" };
}

// Single-column candidate keys bound the number of referencing rows per parent.
function uniqueColumns(doc) {
  const result = new Map();
  for (const table of doc.tables) {
    const columns = new Set(table.columns.filter(c => c.attrs.some(a => a.key === "unique")).map(c => c.name));
    const pk = table.columns.filter(c => c.attrs.some(a => a.key === "pk"));
    if (pk.length === 1) columns.add(pk[0].name);
    for (const index of table.indexes) if (index.unique && index.columns.length === 1) columns.add(index.columns[0]);
    result.set(table.name, columns);
  }
  return result;
}
module.exports = { uniqueColumns, parseNote, writeName, validType, DiagramError };

