"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { parseNote, uniqueColumns } = require("../src/schema");
const { decodeLayout } = require("../src/layout");
const { derive } = require("../src/storage");
const { inferredReverse, wirePath, wireGeometry } = require("../src/wires");

const source = `~~~dbml
Table operations {
  operation_id bigint [pk]
}
Table operation_files {
  operation_id bigint [pk]
  file_id bigint [pk]
}
~~~
`;
const child = { table:"operation_files", column:"operation_id", targetTable:"operations", targetColumn:"operation_id" };
const parent = { table:child.targetTable, column:child.targetColumn, targetTable:child.table, targetColumn:child.column };
const via = { x:210, y:-100 };

test("a single PK is the one side when linking either way to part of a composite PK", () => {
  for (const ends of [parent, child]) {
    const created = derive({text:source, raw:null}, {kind:"link", ...ends});
    const {from,to} = parseNote(created.text).refs[0];
    assert.equal(from.table, child.table);
    assert.equal(to.table, parent.table);
  }
  const legacy = source.replace("~~~\n", "Ref: operations.operation_id > operation_files.operation_id\n~~~\n");
  const doc = parseNote(legacy);
  assert.equal(inferredReverse(doc.refs[0], uniqueColumns(doc)), true);
  assert.throws(() => derive({text:legacy,raw:null}, {kind:"link", ...child}), /уже есть/);
});

test("moving the many side, renaming, and removing a relationship preserve the matching saved bend", () => {
  const text = source.replace("~~~\n", "Ref: operations.operation_id > operation_files.operation_id\n~~~\n");
  const bent = derive({text, raw:null}, {kind:"route", ...parent, via});
  assert.equal(bent.text, text);
  const forced = derive(bent, {kind:"cardinality", ...parent, many:true, reverse:true});
  const [ref] = parseNote(forced.text).refs;
  assert.equal(ref.from.table, child.table);
  assert.equal(ref.to.table, parent.table);
  const [wire] = decodeLayout(forced.raw).wires;
  assert.deepEqual(wire, {
    from:{table:child.table,column:child.column},
    to:{table:parent.table,column:parent.column}, via, many:true
  });
  const renamed = derive(forced, {kind:"renameColumn", table:child.table, column:child.column, name:"parent_id"});
  const ends = {...child,column:"parent_id"};
  const auto = derive(renamed, {kind:"cardinality", ...ends});
  const [saved] = decodeLayout(auto.raw).wires;
  assert.equal(saved.from.column, "parent_id");
  assert.deepEqual(saved.via, via);
  assert.equal(saved.many, undefined);
  assert.deepEqual(decodeLayout(derive(auto, {kind:"route", ...ends}).raw).wires, []);
  assert.deepEqual(decodeLayout(derive(forced, {kind:"unlink", ...child}).raw).wires, []);
  assert.ok(wirePath({x:10,y:40}, {x:350,y:40}, true, false, via).includes(", 210 -100 C "));
});

test("crowsfoot notation renders one-to-one bars and one-to-many prongs", () => {
  const from = { x: 0, width: 200 }, to = { x: 350, width: 200 };
  const oneToOne = wireGeometry(from, to, 40, 80, null, null, "crowsfoot");
  assert.match(oneToOne.tip, /^M 207 35 L 207 45 M 343 75 L 343 85$/);
  const oneToMany = wireGeometry(from, to, 40, 80, null, true, "crowsfoot");
  assert.match(oneToMany.tip, /M 210 40 L 200 35.*M 343 75 L 343 85/);
});
