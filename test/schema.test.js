"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { parseNote } = require("../src/schema");
const { applyEdit } = require("../src/edits");
const { derive } = require("../src/storage");
const { decodeLayout, positions } = require("../src/layout");
const wrap = body => "# Заказы\n\nДо схемы.\n\n~~~dbml\n" + body + "~~~\n\nПосле схемы.\n";
const sample = wrap([
  "// author comment", "Table users {", "  id bigint [pk]", "}",
  "Table orders {", "  id bigint [pk]", "  user_id bigint [not null, ref: > users.id]  // сохранить", "}",
  "Table products {", "  id bigint [pk]", "}", "Table order_items {",
  "  order_id bigint", "  product_id bigint [unique]", "}", "",
  "Ref: orders.id < order_items.order_id", "Ref: order_items.product_id > products.id", ""
].join("\n"));
const edit = (text, op) => applyEdit(parseNote(text), op);

test("table and column notes round-trip without disturbing DBML, Markdown or CRLF", () => {
  const original = sample.replaceAll("\n", "\r\n");
  const table = { kind: "setNote", table: "orders" };
  const column = { ...table, column: "user_id" };
  const description = "Клиент O'Brien: https://example.test/a,b] и C:\\data";
  const literal = "'Клиент O\\'Brien: https://example.test/a,b] и C:\\\\data'";
  const withTable = edit(original, { ...table, text: description });
  assert.equal(withTable, original.replace("// сохранить\r\n}", "// сохранить\r\n  Note: " + literal + "\r\n}"));
  const both = edit(withTable, { ...column, text: description });
  assert.equal(both, withTable.replace("ref: > users.id]", "ref: > users.id, note: " + literal + "]"));
  const orders = parseNote(both).tables.find(t => t.name === "orders");
  assert.equal(orders.note.text, description);
  assert.equal(orders.columns[1].note.text, description);
  const renamed = edit(both, {kind:"renameTable",table:"users",name:"buyers"});
  assert.ok(renamed.includes("ref: > buyers.id, note: " + literal));
  const removed = edit(both, { ...column, text: "" });
  assert.equal(removed, withTable);
  assert.equal(edit(removed, { ...table, text: "" }), original);
});
test("editing hand-written notes preserves nearby tokens and standalone explanations", () => {
  const text = wrap("Table t {\n  x int [NOTE : 'a,b', unique] // column\n  nOtE : 'a'   // reasoning\n}\n");
  const table = { kind:"setNote",table:"t" }, col = { ...table,column:"x" };
  assert.equal(edit(text,{ ...col,text:"новый" }),text.replace("'a,b'","'новый'"));
  assert.equal(edit(text,{ ...table,text:"b" }),text.replace("'a'","'b'"));
  assert.equal(edit(text,{ ...col,text:"" }),text.replace("NOTE : 'a,b', ",""));
  assert.equal(edit(text,{ ...table,text:"" }),text.replace("nOtE : 'a'   ",""));
  const plain = wrap("Table t {\n  x int // column\n}\n");
  assert.equal(edit(edit(plain,{...col,text:"пример"}),{...col,text:""}),plain);
  for (const malformed of ["  x int [note: 'open]", " Note: 'one'\n Note: 'two'", " x int [note: 'a', note: 'b']"]) {
    assert.throws(() => parseNote(wrap("Table t {\n" + malformed + "\n}\n")), /Строка/);
  }
});

test("read shop and preserve original spans in CRLF notes", () => {
  const crlf = sample.replaceAll("\n", "\r\n");
  const doc = parseNote(crlf);
  assert.equal(doc.tables.length, 4); assert.equal(doc.refs.length, 3);
  assert.equal(doc.refs[1].from.table, "order_items");
  assert.equal(edit(crlf, { kind: "addColumn", table:"orders", name:"status", type:"text" }),
    crlf.replace("  // сохранить\r\n}", "  // сохранить\r\n  status text\r\n}"));
});
test("Markdown fences inside examples and front matter are ignored", () => {
  const example = "---\nx: 3\n---\n~~~~markdown\n~~~dbml\nnot real\n~~~\n~~~~\n";
  assert.equal(parseNote(example + sample).tables.length, 4);
  assert.throws(() => parseNote(sample + wrap("")), /одна схема/);
  assert.throws(() => parseNote("~~~dbml\n"), /Закройте блок/);
});
test("rename quoted table and column exactly at their declarations and reference endpoints", () => {
  const source = wrap('Table "Old name" {\n  "field 1" numeric(12, 2) [primary key]\n}\nTable orders {\n  user_id int [ref: > "Old name"."field 1"] // Old name.field 1\n}\n');
  const text = edit(source, { kind:"renameTable", table:"Old name", name:"Users"});
  assert.equal(text, source.replaceAll('"Old name"', '"Users"'));
  assert.equal(edit(text, {kind:"renameColumn",table:"Users",column:"field 1",name:"id"}), text.replaceAll('"field 1"', '"id"'));
});
test("delete and unlink preserve neighbouring settings, comments and other relations", () => {
  const result = edit(sample, {kind:"dropTable",table:"users"});
  assert.match(result, /user_id bigint \[not null\]  \/\/ сохранить/);
  assert.equal(parseNote(result).refs.length, 2);
  assert.equal(parseNote(edit(sample,{kind:"dropColumn",table:"orders",column:"id"})).refs.length,2);
  assert.equal(edit(sample, {kind:"unlink",table:"orders",column:"user_id",targetTable:"users",targetColumn:"id"}),
    sample.replace(", ref: > users.id",""));
  const more = wrap("Table a {\n  id int\n  x int [ref: > a.id, unique, ref: > a.id]\n}\n");
  assert.match(edit(more,{kind:"dropColumn",table:"a",column:"id"}), /x int \[unique\]/);
});
test("guard unsupported statements and duplicate names", () => {
  for (const invalid of ["Table a {\n", "Ref: a.(a,b) > b.a\n", "Enum color {\n}\n",
    "Table a {\n a int\n a bool\n}\n", "Table a {\n a int [unknown]\n}\n"]) {
    assert.throws(() => parseNote(wrap(invalid)), e => Number.isInteger(e.line));
  }
  assert.throws(() => edit(sample,{kind:"renameTable",table:"orders",name:"users"}));
  assert.throws(() => edit(sample,{kind:"setType",table:"orders",column:"id",type:"text\nmalformed"}));
});
test("constraints and ordinary edits retain original SQL types and comments", () => {
  const input = wrap("Table t {\n    value varchar(24)  [null, unique] // note\n}\n");
  const op = {kind:"toggle",table:"t",column:"value",key:"not null"};
  const changed = edit(input,op);
  assert.equal(changed,input.replace("[null,","[not null,"));
  assert.equal(edit(changed,op),input.replace("[null, unique]","[unique]"));
  assert.equal(edit(input,{kind:"setType",table:"t",column:"value",type:"numeric(8, 2)"}),input.replace("varchar(24)","numeric(8, 2)"));
});
test("layout works with arbitrary table names and keeps stable data after rename", () => {
  let s = { text: wrap(""), raw:null };
  s = derive(s,{kind:"addTable",name:"__proto__"},{x:-180,y:310});
  assert.equal(decodeLayout(s.raw).tables.__proto__.x,-180);
  const moved = derive(s,{kind:"layout",table:"__proto__"},{color:"#123456"});
  assert.equal(moved.text,s.text);
  s = derive(moved,{kind:"renameTable",table:"__proto__",name:"a b"});
  assert.deepEqual(decodeLayout(s.raw).tables["a b"],{x:-180,y:310,color:"#123456"});
  assert.equal(positions(parseNote(s.text),decodeLayout(s.raw)).get("a b").x,-180);
  assert.throws(() => decodeLayout('{"version":1,"tables":{"a":{}}}'));
});

test("invalid setting separators and unbalanced quotes leave the document read-only", () => {
  for (const attrs of ['"pk', 'pk,', ',pk', 'pk,,unique']) {
    assert.throws(() => parseNote(wrap("Table t {\n  id int [" + attrs + "]\n}\n")), /Строка/);
  }
  const text = wrap('Table "t,,1" {\n id int\n}\nTable b {\n x int [ref: > "t,,1".id, unique]\n}\n');
  assert.equal(parseNote(text).refs[0].to.table, "t,,1");
});

test("the installation example contains four positioned tables and three real references", () => {
  const fs = require("node:fs");
  const base = require("node:path").join(__dirname, "fixtures", "Магазин");
  const doc = parseNote(fs.readFileSync(base + ".md", "utf8"));
  const layout = decodeLayout(fs.readFileSync(base + ".layout.json", "utf8"));
  assert.deepEqual(doc.tables.map(t => t.name), Object.keys(layout.tables));
  assert.equal(doc.refs.length, 3);
});


test("automatic layout spaces cards by their measured widths and starts the next row at the margin", () => {
  const doc = parseNote(sample);
  const manual = decodeLayout(null);
  const sizes = [{width:620,height:110}, {width:415,height:160}, {width:272,height:96}, {width:530,height:90}];
  const layout = positions(doc,manual,sizes);
  assert.equal(layout.get("orders").x, 48 + 620 + 105);
  assert.equal(layout.get("products").x, layout.get("orders").x + 415 + 105);
  assert.equal(layout.get("order_items").x,48);
  assert.equal(layout.get("order_items").y,48 + 160 + 70);
  manual.tables.orders = {x:-320,y:-45,color:"#335577"};
  assert.deepEqual(positions(doc,manual,sizes).get("orders"),manual.tables.orders);
});

test("increment, default editing, column reordering, Enum parsing and new layout options work", () => {
  let text = wrap("Table t {\n  id int [pk]\n  status text // keep\n}\nEnum sales.order_status {\n  pending [note: 'new']\n  paid\n}\n");
  const doc = parseNote(text);
  assert.equal(doc.enums.length, 1);
  assert.equal(doc.enums[0].name, "sales.order_status");
  assert.deepEqual(doc.enums[0].values.map(v => v.name), ["pending", "paid"]);
  text = edit(text, { kind: "toggle", table: "t", column: "id", key: "increment" });
  assert.match(text, /id int \[pk, increment\]/);
  text = edit(text, { kind: "setDefault", table: "t", column: "status", value: "'pending'" });
  assert.match(text, /status text \[default: 'pending'\] \/\/ keep/);
  text = edit(text, { kind: "setDefault", table: "t", column: "status", value: "" });
  assert.match(text, /status text \/\/ keep/);
  assert.throws(() => edit(text, { kind: "setDefault", table: "t", column: "status", value: "bad()" }), /DEFAULT/);
  text = edit(text, { kind: "moveColumn", table: "t", column: "status", direction: -1 });
  assert.deepEqual(parseNote(text).tables[0].columns.map(c => c.name), ["status", "id"]);

  const state = derive({ text, raw: null }, { kind: "layout", notation: "crowsfoot", domainZones: true });
  const layout = decodeLayout(state.raw);
  assert.equal(layout.notation, "crowsfoot");
  assert.equal(layout.domainZones, true);
  const movedEnum = derive(state, { kind: "layout", enumName: "sales.order_status" }, { x: 120, y: 240, color: "#576dd1" });
  assert.deepEqual(decodeLayout(movedEnum.raw).enums["sales.order_status"], { x: 120, y: 240, color: "#576dd1" });
});
