"use strict";
const { writeTableName } = require("./names");
const { endpointText, endpointLabel, endpointColumns } = require("./wires");
const { writeName, validType, parseNote } = require("./schema");
const refKey = ({ from,to }) => JSON.stringify([from.table,endpointColumns(from),to.table,endpointColumns(to)]);
const { indexInsertion, validateIndex } = require("./indexes");
const { typeSQL } = require("./sql-types");

// A cursor over tokens keeps separators inside quoted names, strings and comments literal.
function tokenize(sql, ms) {
  const token = /\s+|--[^\r\n]*|\/\*|(?:N)?'(?:''|[^'])*'|"(?:""|[^"])*"|\[(?:\]\]|[^\]])*\]|@[a-z]\w*|[\p{L}_][\p{L}\p{N}_$]*|\d+|[(),.;=]|./giuy;
  const result = [];
  let line = 1, m;
  while ((m = token.exec(sql))) {
    const start = line;
    let raw = m[0];
    if (raw === "/*") {
      let depth = 1;
      const delimiters = /\/\*|\*\//g;
      delimiters.lastIndex = token.lastIndex;
      while (depth) {
        const d = delimiters.exec(sql);
        if (!d) throw Error("SQL, строка " + start + ". Закройте комментарий.");
        depth += d[0] === "/*" ? 1 : -1;
      }
      raw = sql.slice(m.index, delimiters.lastIndex);
      token.lastIndex = delimiters.lastIndex;
    }
    line += (raw.match(/\n/g) || []).length;
    if (/^(?:\s|--|\/\*)/.test(raw)) continue;
    let kind = "symbol", value = raw;
    if (/^N?'/i.test(raw) && raw.length > 1 && raw.endsWith("'")) {
      kind = "string"; value = raw.slice(raw.indexOf("'")+1,-1).replace(/''/g,"'");
    } else if ((raw.startsWith('"') && raw.endsWith('"') && raw.length > 1) ||
               (ms && raw.startsWith("[") && raw.endsWith("]") && raw !== "[]")) {
      kind = "name"; value = raw.slice(1,-1).replace(raw[0] === "[" ? /\]\]/g : /""/g,raw.at(-1));
    } else if (/^[\p{L}_]/u.test(raw)) kind = "word";
    result.push({ raw, kind, value, line:start });
  }
  result.push({raw:"",kind:"end",line});
  return result;
}
function importSQL(doc, sql, dialect) {
  const ms = dialect === "mssql", tokens = tokenize(sql,ms);
  let i = 0;
  const tables = new Map(), constraints = [], comments = [], indexes = [];
  const at = () => tokens[i];
  function fail(msg, line = at().line) { throw Error("SQL, строка " + line + ". " + msg); }
  function eat(word) {
    if (at().raw.toUpperCase() !== word) return false;
    i++; return true;
  }
  function need(word) { if (!eat(word)) fail("Ожидалось " + word + ", получено «" + at().raw + "»."); }
  function name() {
    const t = at();
    if (!["word","name"].includes(t.kind)) fail("Ожидалось имя, получено «" + t.raw + "».");
    i++;
    const value = !ms && t.kind === "word" ? t.value.toLowerCase() : t.value;
    if (!value || /["\x00-\x1f]/.test(value)) fail("Это имя нельзя представить в DBML.",t.line);
    return value;
  }
  function path() {
    const parts = [name()];
    while (eat(".")) parts.push(name());
    return parts;
  }
  function tableName(parts = path()) {
    if (!parts.length || parts.length > 3 || parts.some(p => !p || p.includes("."))) fail("Укажите таблицу как имя, схема.имя или база.схема.имя.");
    return parts.join(".");
  }
  function literal() {
    if (at().kind !== "string") fail("Ожидалась SQL-строка в одинарных кавычках.");
    const t = tokens[i++];
    if (/[\r\n\x00]/.test(t.value)) fail("Для комментария таблицы или колонки нужна одна строка.",t.line);
    return t.value;
  }
  function type() {
    const first = name().toLowerCase();
    let value = first;
    if (first === "double") { need("PRECISION"); value += " precision"; }
    if (first === "character" && eat("VARYING")) value += " varying";
    if (eat("(")) {
      function size() {
        if (!/^(?:\d+|max)$/i.test(at().raw)) fail("Ожидалась длина или точность типа.");
        return tokens[i++].raw.toLowerCase();
      }
      value += "(" + size();
      if (eat(",")) value += "," + size();
      need(")"); value += ")";
    }
    if (["time","timestamp"].includes(first) && /^(with|without)$/i.test(at().raw)) {
      value += " " + tokens[i++].raw.toLowerCase(); need("TIME"); need("ZONE"); value += " time zone";
    }
    while (!ms && eat("[]")) value += "[]";
    if (ms && first === "timestamp") value = "rowversion";
    if (!ms && value === "bit") value = "bit(1)";
    try { typeSQL(value,dialect); } catch (error) { fail(error.message,tokens[i-1].line); }
    try { return validType(value); } catch { return validType('"' + value + '"'); }
  }
  function columnList(ordered = false) {
    need("(");
    const list = [];
    do {
      list.push(name());
      if (ordered) eat("ASC");
    } while (eat(","));
    need(")");
    return list;
  }
  function foreign(table, columns, line) {
    need("REFERENCES");
    const target = tableName(), fields = columnList();
    if (columns.length !== fields.length || new Set(columns).size !== columns.length || new Set(fields).size !== fields.length) {
      fail("У внешнего ключа должно быть одинаковое число неповторяющихся колонок по обеим сторонам.",line);
    }
    constraints.push({kind:"ref",table,columns,target,fields,line});
  }
  function constraint(table) {
    const line = at().line;
    if (eat("CONSTRAINT")) name();
    if (eat("PRIMARY") || eat("UNIQUE")) {
      const primary = tokens[i-1].raw.toUpperCase() === "PRIMARY";
      if (primary) need("KEY");
      if (ms && !eat("NONCLUSTERED")) eat("CLUSTERED");
      constraints.push({kind:primary ? "pk" : "unique",table,columns:columnList(true),line});
      if (ms) storageOptions();
    } else if (ms && eat("DEFAULT")) {
      const value = defaultValue(); need("FOR");
      constraints.push({kind:"default",table,columns:[name()],value,line});
    }
    else if (eat("FOREIGN")) { need("KEY"); foreign(table,columnList(),line); }
    else fail("Неподдерживаемое ограничение «" + at().raw + "».",line);
  }
  function storageOptions() {
    if (eat("WITH")) {
      need("(");
      do {
        if (!/^(pad_index|statistics_norecompute|ignore_dup_key|allow_row_locks|allow_page_locks|optimize_for_sequential_key|fillfactor)$/i.test(at().raw))
          fail("Неизвестный параметр индекса «" + at().raw + "».");
        const option = tokens[i++].raw.toUpperCase(); need("=");
        if (option === "FILLFACTOR") {
          if (!/^\d+$/.test(at().raw)) fail("Проверьте FILLFACTOR.");
          i++;
        } else if (option === "IGNORE_DUP_KEY") need("OFF");
        else if (!eat("ON")) need("OFF");
      } while (eat(","));
      need(")");
    }
    if (eat("ON")) name();
  }
  function defaultValue() {
    let depth = 0;
    while (eat("(")) depth++;
    let value;
    if (at().kind === "string") value = "'" + literal().replace(/['\\]/g,"\\$&") + "'";
    else if (eat("CURRENT_TIMESTAMP")) value = "CURRENT_TIMESTAMP";
    else if ((!ms && eat("NOW")) || (ms && eat("GETDATE"))) { need("("); need(")"); value = "CURRENT_TIMESTAMP"; }
    else if (/^(true|false|null)$/i.test(at().raw)) value = tokens[i++].raw.toLowerCase();
    else {
      const sign = eat("-") ? "-" : "";
      if (!/^\d+$/.test(at().raw)) fail("Поддерживаются константы DEFAULT и CURRENT_TIMESTAMP.");
      value = sign + tokens[i++].raw;
      if (eat(".")) {
        if (!/^\d+$/.test(at().raw)) fail("Проверьте число в DEFAULT.");
        value += "." + tokens[i++].raw;
      }
    }
    while (depth-- > 0) need(")");
    return value;
  }
  function column(table) {
    const line = at().line, id = name(), dataType = type();
    if (table.columns.has(id)) fail("Повторное имя колонки " + id + ".",line);
    const attrs = new Set();
    table.columns.set(id,{name:id,type:dataType,attrs});
    while (at().raw !== "," && at().raw !== ")") {
      if (eat("CONSTRAINT")) { name(); continue; }
      if (eat("PRIMARY")) { need("KEY"); constraints.push({kind:"pk",table:table.name,columns:[id],line}); }
      else if (eat("UNIQUE")) attrs.add("unique");
      else if (eat("NOT")) { need("NULL"); attrs.add("not null"); }
      else if (eat("NULL")) attrs.add("null");
      else if (eat("DEFAULT")) constraints.push({kind:"default",table:table.name,columns:[id],value:defaultValue(),line});
      else if (at().raw.toUpperCase() === "REFERENCES") foreign(table.name,[id],line);
      else if (ms && eat("IDENTITY")) {
        if (eat("(")) { need("1"); need(","); need("1"); need(")"); }
        attrs.add("increment");
      } else if (!ms && eat("GENERATED")) {
        need("BY"); need("DEFAULT"); need("AS"); need("IDENTITY"); attrs.add("increment");
      } else fail("Неподдерживаемое свойство колонки " + id + ": «" + at().raw + "».");
    }
  }
  function create() {
    if (!eat("TABLE")) {
      const line = at().line, unique = eat("UNIQUE");
      if (ms) eat("NONCLUSTERED");
      need("INDEX");
      const indexName = name(); need("ON");
      if (!ms) eat("ONLY");
      const table = tableName();
      if (!ms && eat("USING")) need("BTREE");
      const columns = columnList(true);
      if (ms) storageOptions();
      indexes.push({table, index:{name:indexName, unique, columns}, line});
      return;
    }
    const line = at().line, id = tableName();
    if (tables.has(id) || doc.tables.some(t => t.name === id)) fail("Таблица " + id + " уже есть в схеме.",line);
    const table = {name:id,columns:new Map()};
    tables.set(id,table);
    need("(");
    if (!eat(")")) {
      do {
        if (/^(CONSTRAINT|FOREIGN|PRIMARY|UNIQUE|CHECK)$/i.test(at().raw)) constraint(id);
        else column(table);
      } while (eat(","));
      need(")");
    }
    if (ms) storageOptions();
  }
  function commentPG(line) {
    need("ON");
    const col = eat("COLUMN");
    if (!col) need("TABLE");
    const p = path(), field = col ? p.pop() : null, table = tableName(p);
    need("IS");
    comments.push({table,field,value:eat("NULL") ? "" : literal(),line});
  }
  function descriptionMS(line) {
    const parts = path();
    const database = parts.length === 3 ? parts.shift() : undefined;
    const proc = parts.join(".").toLowerCase();
    if (!["sp_addextendedproperty","sys.sp_addextendedproperty"].includes(proc)) fail("Поддерживается только sp_addextendedproperty.",line);
    const keys = ["name","value","level0type","level0name","level1type","level1name","level2type","level2name"];
    const args = new Map();
    let index = 0;
    do {
      let key = keys[index++];
      if (at().raw.startsWith("@")) { key = tokens[i++].raw.slice(1).toLowerCase(); need("="); }
      if (!keys.includes(key) || args.has(key)) fail("Проверьте параметры MS_Description.",line);
      args.set(key,literal());
    } while (eat(","));
    if (args.get("name")?.toLowerCase() !== "ms_description" || !args.has("value") ||
        args.get("level0type")?.toUpperCase() !== "SCHEMA" || args.get("level1type")?.toUpperCase() !== "TABLE" ||
        !args.has("level0name") || !args.has("level1name") || args.has("level2type") !== args.has("level2name") ||
        (args.has("level2type") && args.get("level2type").toUpperCase() !== "COLUMN")) fail("Ожидалось MS_Description таблицы или колонки.",line);
    const table = tableName([...(database ? [database] : []),args.get("level0name"),args.get("level1name")]);
    comments.push({table,field:args.get("level2name"),value:args.get("value"),line});
  }
  while (at().kind !== "end") {
    const line = at().line;
    if (eat(";") || (ms && eat("GO"))) continue;
    if (eat("CREATE")) create();
    else if (eat("ALTER")) {
      need("TABLE"); if (!ms) eat("ONLY");
      const table = tableName();
      if (ms && eat("WITH")) need("CHECK");
      if (ms && eat("CHECK")) { need("CONSTRAINT"); name(); }
      else { need("ADD"); constraint(table); }
    } else if (!ms && eat("COMMENT")) commentPG(line);
    else if (ms && (eat("EXEC") || eat("EXECUTE"))) descriptionMS(line);
    else if (ms && eat("SET")) {
      if (!(eat("ANSI_NULLS") || eat("QUOTED_IDENTIFIER"))) fail("Неподдерживаемая команда SET.",line);
      need("ON");
    } else fail("Неподдерживаемая команда или параметр «" + at().raw + "».");
  }
  if (!tables.size && !indexes.length && !constraints.some(c => c.kind === "ref")) fail("Добавьте CREATE TABLE, CREATE INDEX или внешний ключ для импорта.");
  const refs = [];
  const referenceKeys = new Set(doc.refs.map(refKey));
  const addedKeys = [];
  const reservedNames = new Set([...doc.tables.flatMap(t => [t.name.split(".").at(-1), ...t.indexes.map(index => index.name)]),
    ...tables.keys()].map(name => name.split(".").at(-1)).concat(indexes.map(item => item.index.name)));
  let nextUnique = 1;
  function uniqueName() {
    let name;
    do { name = "dbdraw_unique_" + nextUnique++; } while (reservedNames.has(name));
    reservedNames.add(name);
    return name;
  }
  const existingTables = new Map(doc.tables.map(table => [table.name, new Set(table.columns.map(col => col.name))]));
  for (const c of constraints) {
    const t = tables.get(c.table);
    const source = t?.columns ?? existingTables.get(c.table);
    if (!source || (!t && c.kind !== "ref")) fail("Нет импортируемой таблицы " + c.table + ".",c.line);
    for (const id of c.columns) if (!source.has(id)) fail("Нет колонки " + c.table + "." + id,c.line);
    if (c.kind === "default") {
      const col = t.columns.get(c.columns[0]);
      if (col.default !== undefined) fail("Повторный DEFAULT.",c.line);
      col.default = c.value;
      continue;
    }
    if (c.kind === "ref") {
      const target = tables.get(c.target)?.columns ?? existingTables.get(c.target);
      for (const field of c.fields) if (!target?.has(field)) fail("Нет колонки " + c.target + "." + field + ".",c.line);
      const from = { table:c.table, columns:c.columns }, to = { table:c.target, columns:c.fields };
      const key = refKey({from,to});
      if (referenceKeys.has(key)) fail("Такая ссылка уже есть. " + endpointLabel(from) + " → " + endpointLabel(to),c.line);
      referenceKeys.add(key);
      refs.push("Ref: " + endpointText(from) + " > " + endpointText(to));
      continue;
    }
    if (c.kind === "unique" && c.columns.length > 1) {
      addedKeys.push({table:c.table,index:{name:uniqueName(),columns:c.columns,unique:true},line:c.line});
      continue;
    }
    if (c.kind === "pk") {
      if (t.primary) fail("У таблицы уже есть первичный ключ.",c.line);
      const ordered = [...t.columns.keys()].filter(n => c.columns.includes(n));
      t.primary = true;
      if (JSON.stringify(ordered) !== JSON.stringify(c.columns)) {
        addedKeys.push({table:c.table,index:{name:"",columns:c.columns,primary:true},line:c.line});
        continue;
      }
    }
    for (const id of c.columns) t.columns.get(id).attrs.add(c.kind);
  }
  for (const c of comments) {
    let t = tables.get(c.table);
    if (!t && ms && c.table.toLowerCase().startsWith("dbo.")) t = tables.get(c.table.slice(4));
    const target = c.field == null ? t : t?.columns.get(c.field);
    if (!target) fail("Не найдена таблица или колонка для комментария: " + c.table + (c.field ? "." + c.field : ""), c.line);
    target.note = c.value;
  }
  const note = text => "note: '" + text.replace(/['\\]/g,"\\$&") + "'";
  const blocks = [...tables.values()].map(t => {
    const lines = ["Table " + writeTableName(t.name) + " {"];
    for (const col of t.columns.values()) {
      const attrs = [...col.attrs];
      if (col.default !== undefined) attrs.push("default: " + col.default);
      if (col.note) attrs.push(note(col.note));
      lines.push("  " + writeName(col.name) + " " + col.type + (attrs.length ? " [" + attrs.join(", ") + "]" : ""));
    }
    if (t.note) lines.push("  " + note(t.note));
    return lines.concat("}").join(doc.eol);
  });
  if (refs.length) blocks.push(refs.join(doc.eol));
  const atEnd = doc.block.close.start;
  const added = blocks.join(doc.eol + doc.eol) + doc.eol;
  let result = blocks.length ? doc.text.slice(0,atEnd) + (atEnd > doc.block.open.end ? doc.eol : "") + added + doc.text.slice(atEnd) : doc.text;
  const parsed = parseNote(result);
  const byName = new Map(parsed.tables.map(t => [t.name,t]));
  const additions = new Map();
  for (const item of [...indexes,...addedKeys]) {
    let table = byName.get(item.table);
    if (!table && ms && item.table.startsWith("dbo.")) table = byName.get(item.table.slice(4));
    if (!table) fail("Нет таблицы " + item.table + ".",item.line);
    try { validateIndex(table,item.index); } catch (err) { fail(err.message,item.line); }
    let group = additions.get(table);
    if (!group) { group = new Map(); additions.set(table,group); }
    if (group.has(item.index.name)) fail("Повторное имя индекса " + item.index.name + ".",item.line);
    group.set(item.index.name,item.index);
  }
  const changes = [...additions].map(([table, group]) => indexInsertion(table,[...group.values()],doc.eol));
  for (const {at,text} of changes.sort((a,b) => b.at - a.at)) result = result.slice(0,at) + text + result.slice(at);
  if (changes.length) parseNote(result);
  return result;
}
function previewImport(doc, sql, dialect) {
  const text = importSQL(doc,sql,dialect);
  const next = parseNote(text);
  const existing = new Map(doc.tables.map(table => [table.name,table]));
  const tables = [], indexes = [];
  for (const table of next.tables) {
    if (!existing.has(table.name)) tables.push({ name:table.name, columns:table.columns.map(col => col.name) });
    const old = new Set(existing.get(table.name)?.indexes.map(index => index.name));
    for (const index of table.indexes) if (!old.has(index.name) && !index.primary) {
      indexes.push({ table:table.name, name:index.name, columns:index.columns });
    }
  }
  const oldRefs = new Map();
  for (const ref of doc.validRefs) {
    const key = refKey(ref);
    oldRefs.set(key,(oldRefs.get(key) ?? 0)+1);
  }
  const references = [];
  for (const ref of next.validRefs) {
    const key = refKey(ref), count = oldRefs.get(key) ?? 0;
    if (count) oldRefs.set(key,count-1);
    else references.push(endpointLabel(ref.from) + " → " + endpointLabel(ref.to));
  }
  return { text,tables,indexes,references };
}

module.exports = { importSQL, previewImport };
