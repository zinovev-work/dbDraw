"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { derive } = require("../src/storage");
const { parseNote } = require("../src/schema");
const { cardOrder, positions, decodeLayout, STICKY_COLOR } = require("../src/layout");

const text = "# Shop\r\n~~~dbml\r\nTable note {\r\n  id int\r\n}\r\n~~~\r\nОписание";
const body = ["Как считать заказы?", "", "  // O'Brien \\", "~~~", "'''", "}"].join("\n");
const create = { kind: "addSticky", noteId: "note", title: "", body };
const origin = { text, raw: null };
const position = { x: -35, y: 70 };

test("multiline standalone notes preserve Markdown, source indentation and identity after retitling", () => {
  const s = derive(origin, create, position);
  const doc = parseNote(s.text);
  assert.equal(doc.notes[0].body, body);
  assert.equal(doc.notes[0].title, "");
  assert.equal(doc.tables[0].name, "note");
  assert.ok(s.text.endsWith("~~~\r\nОписание"));
  assert.ok(!/(?<!\r)\n/.test(s.text));
  const title = "Заказы O'Brien // вчера";
  const titled = derive(s, { ...create, kind:"editSticky", title });
  assert.equal(parseNote(titled.text).notes[0].title, title);
  assert.equal(titled.raw, s.raw);
  assert.equal(derive(titled, { ...create, kind:"editSticky" }).text, s.text);
  assert.equal(derive(titled, { kind:"dropSticky", noteId:"note" }).text.trimEnd().endsWith("~~~\r\nОписание"),true);
});

test("sticky layout is independent from identically named tables and supports layouts from older versions", () => {
  const table = derive(origin, {kind:"layout", table:"note"}, {x:5,y:6,color:"#439061"});
  const s = derive(table,create,position);
  const doc = parseNote(s.text);
  let layout = decodeLayout(s.raw);
  assert.deepEqual(layout.tables.note, decodeLayout(table.raw).tables.note);
  assert.deepEqual(layout.notes.note, { ...position, color:STICKY_COLOR });
  assert.equal(positions(doc,layout).get(doc.notes[0]).x,-35);
  const moved = derive(s,{kind:"layout",noteId:"note"},{x:140,y:-20,color:"#334455"});
  assert.equal(moved.text,s.text);
  const edited = derive(moved,{...create,kind:"editSticky",body:"new",title:"Работа"});
  assert.equal(edited.raw,moved.raw);
  const removed = derive(edited,{kind:"dropSticky",noteId:"note"});
  assert.equal(removed.raw,table.raw);
  assert.equal(parseNote(removed.text).notes.length,0);
  assert.equal(parseNote(removed.text).tables.length,1);
});

test("edit a hand-written note without altering surrounding comments", () => {
  const source = "~~~dbml\nNote todo { // header\n // source\n 'начало' // body\n}\n~~~";
  const next = derive({ text:source,raw:null },{kind:"editSticky",noteId:"todo",body,title:""});
  assert.equal(parseNote(next.text).notes[0].body,body);
  assert.ok(next.text.includes("// header\n // source"));
  assert.ok(next.text.includes("// body"));
});

test("tables and notes share a persistent stacking order independent of coordinates and DBML", () => {
  const order = s => cardOrder(parseNote(s.text), decodeLayout(s.raw).stack);
  const initial = derive(derive(origin, {kind:"addTable", name:"orders"}), create, position);
  assert.deepEqual(order(initial), ["table:note", "table:orders", "note:note"]);
  const back = {kind:"layout", noteId:"note", layer:"back"};
  const behind = derive(initial, back);
  assert.deepEqual(order(behind), ["note:note", "table:note", "table:orders"]);
  assert.equal(behind.text, initial.text);
  assert.deepEqual(decodeLayout(behind.raw).notes, decodeLayout(initial.raw).notes);
  assert.deepEqual(derive(behind, back), behind);
  const front = derive(behind, {kind:"layout", table:"note", layer:"front"});
  assert.deepEqual(order(front), ["note:note", "table:orders", "table:note"]);
  const renamed = derive(front, {kind:"renameTable", table:"note", name:"renamed"});
  const moved = derive(renamed, {kind:"layout", noteId:"note"}, {x:100, y:55});
  assert.deepEqual(order(moved), ["note:note", "table:orders", "table:renamed"]);
  const removed = derive(moved, {kind:"dropTable", table:"orders"});
  assert.deepEqual(decodeLayout(removed.raw).stack, ["note:note", "table:renamed"]);
  const added = derive(removed, {kind:"addTable", name:"orders"});
  assert.deepEqual(order(added), ["note:note", "table:renamed", "table:orders"]);
  assert.deepEqual(order(derive(added, {kind:"dropSticky", noteId:"note"})), ["table:renamed", "table:orders"]);
});
