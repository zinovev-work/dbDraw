"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { parseNote, uniqueColumns } = require("../src/schema");
const { primaryColumns, keyColumns } = require("../src/indexes");
const { decodeLayout } = require("../src/layout");
const { derive } = require("../src/storage");
const { relationViews, wireFields } = require("../src/wires");
const { sqlExport } = require("../src/sql-export");
const { importSQL, previewImport } = require("../src/sql-import");
const { buildSnapshot } = require("../src/snapshot");

const markdown = value => "~~~dbml\n" + value + "\n~~~";
const empty = parseNote(markdown(""));
const notes = markdown(`
Table operations {
  id int
  tenant_id int
  indexes {
    (tenant_id, id) [pk]
  }
}
Table attachments {
  id int [pk]
  "operation id" int
  tenant_id int
  indexes {
    (tenant_id, "operation id", id) [name: 'ix_operation']
  }
}
Ref: attachments.(tenant_id, "operation id") > operations.(tenant_id, id)
`);

test("one composite reference keeps the pairs in order and results in one canvas relation", () => {
  const doc = parseNote(notes);
  assert.equal(doc.refs.length,1);
  const ref = doc.validRefs[0];
  assert.deepEqual(ref.from.columns,["tenant_id","operation id"]);
  assert.deepEqual(ref.to.columns,["tenant_id","id"]);
  assert.deepEqual(primaryColumns(doc.tables[0]),["tenant_id","id"]);
  assert.deepEqual(doc.diagnostics,[]);
  const layout = decodeLayout(null);
  assert.equal(relationViews(doc,layout,uniqueColumns(doc)).length,1);
  const { svg } = buildSnapshot(doc,layout,{ background:"#fff",card:"#eee",border:"#ccc",text:"#222",muted:"#555" });
  assert.equal((svg.match(/<path /g) ?? []).length,2);
});

test("composite route and all Ref endpoints follow column renames, conversion and removal", () => {
  const doc = parseNote(notes);
  const routed = derive({text:notes,raw:null},{kind:"route",...wireFields(doc.refs[0]),via:{x:3,y:4}});
  const renamed = derive(routed,{kind:"renameColumn",table:"attachments",column:"operation id",name:"operation_id"});
  assert.deepEqual(parseNote(renamed.text).refs[0].from.columns,["tenant_id","operation_id"]);
  assert.deepEqual(decodeLayout(renamed.raw).wires[0].from.columns,["tenant_id","operation_id"]);
  const one = derive(renamed,{kind:"cardinality",...wireFields(parseNote(renamed.text).refs[0]),one:true});
  assert.match(one.text,/Ref: operations\.\(tenant_id, id\) - attachments\.\(tenant_id, "operation_id"\)/);
  assert.match(sqlExport(parseNote(one.text),"postgres"),/UNIQUE \(tenant_id, operation_id\)/);
  const dropped = derive(one,{kind:"dropColumn",table:"attachments",column:"operation_id"});
  assert.equal(parseNote(dropped.text).refs.length,0);
  assert.deepEqual(decodeLayout(dropped.raw).wires,[]);
});

test("DBML and both DDL dialects retain compound PK, UNIQUE, FK and identifier pairs", () => {
  for (const dialect of ["postgres","mssql"]) {
    const text = sqlExport(parseNote(notes),dialect);
    const foreign = dialect === "mssql"
      ? "FOREIGN KEY (tenant_id, [operation id]) REFERENCES dbo.operations (tenant_id, id)"
      : 'FOREIGN KEY (tenant_id, "operation id") REFERENCES operations (tenant_id, id)';
    assert.ok(text.includes(foreign));
    assert.match(text,/PRIMARY KEY \(tenant_id, id\)/);
    const restored = parseNote(importSQL(empty,text,dialect));
    assert.deepEqual(primaryColumns(restored.tables[0]),["tenant_id","id"]);
    assert.deepEqual(restored.validRefs[0].from.columns,["tenant_id","operation id"]);
    const unique = importSQL(empty,"CREATE TABLE sample (a int, b int, UNIQUE (b,a));",dialect);
    assert.ok(keyColumns(parseNote(unique).tables[0]).some(columns => columns.join(",") === "b,a"));
  }
});

test("import previews additions to existing tables without mutating the diagram", () => {
  const parent = parseNote(markdown("Table parent {\n a int [pk]\n b int [pk]\n}"));
  const ddl = "CREATE TABLE child (a int, b int, FOREIGN KEY (a,b) REFERENCES parent(a,b)); " +
    "CREATE INDEX ix_child ON child(a,b);";
  const plan = previewImport(parent,ddl,"postgres");
  assert.deepEqual(parent.tables.map(t => t.name),["parent"]);
  assert.deepEqual(plan.tables,[{name:"child",columns:["a","b"]}]);
  assert.deepEqual(plan.indexes,[{table:"child",name:"ix_child",columns:["a","b"]}]);
  assert.deepEqual(plan.references,["child.(a, b) → parent.(a, b)"]);
  assert.throws(() => previewImport(parent,"CREATE TABLE parent (other int);","postgres"), /уже есть/);
});

test("setting an ordered primary key replaces column flags, and an index must cover the FK prefix", () => {
  const doc = parseNote(markdown("Table t {\n a int [pk]\n b int\n}"));
  const next = derive({text:doc.text,raw:null},{kind:"setPrimary",table:"t",columns:["b","a"]});
  assert.match(next.text,/\(b, a\) \[pk\]/);
  assert.deepEqual(primaryColumns(parseNote(next.text).tables[0]),["b","a"]);
  const uncovered = parseNote(notes.replace('(tenant_id, "operation id", id)', '(tenant_id, id, "operation id")'));
  assert.deepEqual(uncovered.diagnostics.filter(i => i.code === "unindexed-foreign-key").map(i => i.columns),[["tenant_id","operation id"]]);
  const broken = parseNote(notes.replace("operations.(tenant_id, id)", "operations.(tenant_id, missing)"));
  assert.equal(broken.validRefs.length,0);
  assert.match(broken.diagnostics.find(i => i.code === "broken-reference").message,/missing/);
  assert.throws(() => parseNote(notes.replace("operations.(tenant_id, id)", "operations.(id, id)")), /неповторяющихся/);
});
