"use strict";
const { validate } = require("./validate");
const { inspectReferences } = require("./wires");
const { readSticky } = require("./stickies");

// Spans use offsets in the complete Markdown note, including its original EOLs.
const { ident, unquote, writeName, tableIdent, readTableName, columnList } = require("./names");
const { readIndex, validateIndex, keyColumns } = require("./indexes");
const sqlType = '(?:"[^"\\r\\n]+"|[\\p{L}_][\\p{L}\\p{N}_.$]*(?:\\([\\d\\s,]+\\))?(?:\\[\\])*)';
const rx = (source, flags = "") => new RegExp(source, "dui" + flags);
const tableLine = rx("^\\s*Table\\s+(" + tableIdent + ")(?:\\s*\\[\\s*(pk)\\s*\\])?\\s*\\{\\s*$");
const enumLine = rx("^\\s*Enum\\s+(" + tableIdent + ")\\s*\\{\\s*$");
const enumValueLine = rx("^\\s*(" + ident + ")(?:\\s*\\[(.*)\\])?\\s*$");
const colLine = rx("^(\\s*)(" + ident + ")\\s+(" + sqlType + ")(?:\\s*\\[(.*)\\])?\\s*$");
const noteSetting = /^\s*note\s*:\s*('(?:\\.|[^'\\])*')\s*$/di;
const endpoint = "(" + tableIdent + ")\\s*\\.\\s*(" + "(?:" + ident + "|\\(\\s*" + columnList + "\\s*\\)))";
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
  const table = readTableName(m[group]);
  const columnSpan = span(m,group+1,base);
  const value = m[group+1];
  if (value[0] !== "(") return { table, column:unquote(value), tableSpan:span(m,group,base), colSpan:columnSpan };
  const fields = [...value.matchAll(new RegExp(ident,"gu"))];
  const columns = fields.map(field => unquote(field[0]));
  const colSpans = fields.map(field => [columnSpan[0]+field.index,columnSpan[0]+field.index+field[0].length]);
  return { table, column:columns[0], ...(columns.length > 1 ? { columns } : {}),
    tableSpan:span(m,group,base), colSpan:columnSpan, colSpans };
}
function relation(left, op, right, line, opSpan, attr) {
  const a = left.columns ?? [left.column], b = right.columns ?? [right.column];
  if (a.length !== b.length || new Set(a).size !== a.length || new Set(b).size !== b.length) {
    throw new DiagramError(line.n, "Укажите одинаковое число неповторяющихся колонок с обеих сторон Ref.");
  }
  const reverse = op === "<" || (op === "-" && !attr);
  return { from: reverse ? right : left, to: reverse ? left : right, op, opSpan, line, attr };
}
function parseNote(text) {
  const lines = linesOf(text);
  const block = blockOf(lines);
  const tables = [], refs = [], notes = [], enums = [];
  let table, currentEnum;
  for (let i = block.open.n; i < block.close.n - 1; i++) {
    const line = lines[i];
    const code = stripComment(line.raw);
    if (!code.trim()) continue;
    const fail = msg => { throw new DiagramError(line.n, msg); };
    if (currentEnum) {
      if (code.trim() === "}") {
        if (!currentEnum.values.length) fail("Добавьте хотя бы одно значение в Enum " + currentEnum.name + ".");
        currentEnum.close = line;
        currentEnum = null;
        continue;
      }
      const ev = enumValueLine.exec(code);
      if (!ev) fail("Ожидалось значение перечисления Enum.");
      const valName = unquote(ev[1]);
      if (currentEnum.values.some(v => v.name === valName)) fail("Повторное значение в Enum: " + valName);
      let note;
      if (ev[2] !== undefined) {
        const mNote = noteSetting.exec(ev[2]);
        if (!mNote) fail("В Enum поддерживается только параметр note.");
        note = readNote(mNote, line.start + ev.indices[2][0]);
      }
      currentEnum.values.push({ name: valName, note, line });
      continue;
    }
    if (!table) {
      if (/^\s*Note\b/i.test(code)) {
        const sticky = readSticky(lines, i, block.close.n - 1, code, fail);
        if (!sticky) fail("Проверьте объявление заметки Note.");
        if (notes.some(n => n.id === sticky.note.id)) fail("Повторный идентификатор заметки.");
        notes.push(sticky.note);
        i = sticky.index;
        continue;
      }
      const em = enumLine.exec(code);
      if (em) {
        const name = readTableName(em[1]);
        if (enums.some(e => e.name === name)) fail("Повторное имя Enum " + name);
        currentEnum = { name, line, values: [] };
        enums.push(currentEnum);
        continue;
      }
      const m = tableLine.exec(code);
      if (m) {
        const name = readTableName(m[1]);
        if (tables.some(t => t.name === name)) fail("Повторное имя таблицы " + name);
        table = { name, primary:!!m[2], nameSpan: span(m, 1, line.start), line, columns: [], indexes: [] };
        tables.push(table);
        continue;
      }
      const r = refLine.exec(code);
      if (r) {
        refs.push(relation(point(r, 1, line.start), r[3], point(r, 4, line.start), line, span(r, 3, line.start)));
        continue;
      }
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
      const primaryIndexes = table.indexes.filter(index => index.primary);
      if (primaryIndexes.length > 1 || (primaryIndexes.length && table.columns.some(c => c.attrs.some(a => a.key === "pk")))) {
        fail("У таблицы может быть только один первичный ключ.");
      }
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
        col.defaultAttr = attr;
      } else if (r) {
        refs.push(relation({ table: table.name, column: name }, r[1], point(r, 2, start), line, span(r, 1, start), attr));
      } else {
        const key = value.toLowerCase().replace(/\s+/g, " ").replace(/^primary key$/, "pk");
        if (!["pk", "unique", "not null", "null", "increment", "fk"].includes(key)) fail("Параметр «" + value + "» пока доступен только в тексте.");
        attr.key = key;
      }
      col.attrs.push(attr);
    }
    if (!col.attrs.length) fail("Проверьте список параметров колонки.");
  }
  if (currentEnum) throw new DiagramError(currentEnum.line.n, "Закройте Enum " + currentEnum.name + " символом }.");
  if (table) throw new DiagramError(table.line.n, "Закройте таблицу " + table.name + " символом }.");
  const doc = { text, block, tables, refs, notes, enums, eol: text.slice(block.open.start, block.open.end).endsWith("\r\n") ? "\r\n" : "\n" };
  const references = inspectReferences(doc);
  doc.validRefs = references.valid;
  doc.diagnostics = validate(doc,references);
  return doc;
}

// Single-column candidate keys bound the number of referencing rows per parent.
function uniqueColumns(doc) {
  return new Map(doc.tables.map(table => [table.name,
    new Set(keyColumns(table).filter(columns => columns.length === 1).map(columns => columns[0]))]));
}
module.exports = { uniqueColumns, parseNote, writeName, validType, DiagramError };

