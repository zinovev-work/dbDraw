"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { parseNote } = require("../src/schema");
const { parseIndexInput, formatIndex } = require("../src/indexes");
const { derive } = require("../src/storage");
const { sqlExport } = require("../src/sql-export");
const { importSQL } = require("../src/sql-import");
const base = { text:"# Проект\r\n~~~dbml\r\nTable roles {\r\n  user_id int\r\n  \"role,id\" int\r\n}\r\n~~~\r\nОписание", raw:null };
const empty = parseNote("~~~dbml\n~~~\n");
const index = parseIndexInput('ux_roles="role,id",user_id',true);
const edit = (doc, op) => derive(doc, {table:"roles", ...op});

test("index CRUD preserves column order, alters only the index entry and follows column renames", () => {
  const created = edit(base,{kind:"addIndex",index});
  assert.equal(created.raw,null);
  assert.ok(!/(?<!\r)\n/.test(created.text));
  assert.ok(created.text.includes('("role,id", user_id) [name: \'ux_roles\', unique]'));
  const original = {...created, text:created.text.replace("unique]","unique]  // оставить")};
  const renamed = edit(original,{kind:"renameColumn",column:"role,id",name:"role id"});
  assert.equal(renamed.text,original.text.replaceAll('"role,id"','"role id"'));
  assert.equal(formatIndex(parseNote(renamed.text).tables[0].indexes[0]),'ux_roles="role id",user_id');
  const changed = edit(renamed,{kind:"editIndex",previous:"ux_roles", index:parseIndexInput('ix=user_id,"role id"',false)});
  assert.ok(changed.text.includes('(user_id, "role id") [name: \'ix\']  // оставить'));
  const dropped = edit(created,{kind:"dropIndex",previous:"ux_roles"});
  assert.deepEqual(dropped,base);
  const another = edit(created,{kind:"addIndex",index:parseIndexInput("ix_user=user_id",false)});
  const removed = edit(another,{kind:"dropColumn",column:"role,id"});
  assert.deepEqual(parseNote(removed.text).tables[0].indexes.map(formatIndex),["ix_user=user_id"]);
});
test("empty, duplicated or unknown index columns, duplicate names and invalid settings are rejected", () => {
  const saved = edit(base,{kind:"addIndex",index});
  assert.throws(()=>edit(saved,{kind:"addIndex",index}),/занято/);
  for (const input of ["a=", "a=x,", "=a", "a=x,,y"]) assert.throws(()=>parseIndexInput(input,false));
  for (const input of ["ix=user_id,user_id","ix=missing"]) assert.throws(()=>edit(base,{kind:"addIndex", index:parseIndexInput(input,false)}));
  assert.throws(()=>parseNote(saved.text.replace(", unique]",", something]")),/параметры/);
});
for (const dialect of ["postgres","mssql"]) {
  test(dialect + " imports and exports plain and unique indexes before FKs, imports standalone indexes", () => {
    const idx = dialect === "mssql" ? "[UX R]" : '"UX R"';
    const ddl = "CREATE TABLE team.roles (id int, r int); CREATE TABLE members (role int REFERENCES team.roles(id));" +
      "CREATE UNIQUE INDEX " + idx + " ON team.roles " + (dialect === "postgres" ? "USING btree " : "") + "(id ASC);" +
      "CREATE INDEX ix_roles ON team.roles (r, id);";
    const doc = parseNote(importSQL(empty,ddl,dialect));
    const out = sqlExport(doc,dialect);
    assert.ok(out.indexOf("CREATE UNIQUE INDEX") < out.indexOf("ALTER TABLE"));
    assert.ok(out.includes("CREATE UNIQUE INDEX " + idx + " ON "));
    const roundTrip = parseNote(importSQL(empty,out,dialect));
    for (const model of [doc,roundTrip]) {
      const indexes = model.tables[0].indexes;
      assert.deepEqual(indexes.map(formatIndex),['"UX R"=id',"ix_roles=r,id"]);
      assert.deepEqual(indexes.map(x=>x.unique),[true,false]);
    }
    const original = parseNote(base.text);
    const extra = "CREATE UNIQUE INDEX ux_user ON roles (user_id);";
    const appended = parseNote(importSQL(original,extra,dialect));
    assert.equal(appended.tables[0].indexes[0].unique,true);
    assert.throws(()=>importSQL(appended,extra,dialect),/занято/);
    for (const suffix of ["(user_id DESC)", "(user_id) WHERE user_id > 0", "(user_id) INCLUDE (user_id)"]) {
      assert.throws(()=>importSQL(original,"CREATE INDEX ix ON roles " + suffix,dialect));
    }
    assert.throws(()=>importSQL(original,extra+" CREATE INDEX ix ON roles (missing)",dialect),/missing/);
  });
}
test("PostgreSQL detects conflicting relation names while SQL Server scopes index names to tables", () => {
  const src = "CREATE TABLE a (id int); CREATE TABLE b (id int); CREATE INDEX ix ON a(id); CREATE INDEX ix ON b(id);";
  const doc = parseNote(importSQL(empty,src,"mssql"));
  assert.throws(()=>sqlExport(doc,"postgres"),/занято/);
  assert.match(sqlExport(doc,"mssql"),/INDEX ix ON dbo\.b/);
});

test("the single-column candidate keys distinguish standalone PK, UQ and UX from composite keys", () => {
  const { uniqueColumns } = require("../src/schema");
  const ddl = "CREATE TABLE t(a int, b int, c int UNIQUE, d int, e int, PRIMARY KEY (a,b)); " +
    "CREATE UNIQUE INDEX ux ON t(d); CREATE UNIQUE INDEX ux_pair ON t(b,e); CREATE INDEX ix ON t(e); " +
    "CREATE TABLE parent(id bigint PRIMARY KEY)";
  const doc = parseNote(importSQL(empty,ddl,"postgres"));
  const keys = uniqueColumns(doc);
  assert.deepEqual([...keys.get("t")].sort(),["c","d"]);
  assert.deepEqual([...keys.get("parent")],["id"]);
});
test("changing either inline or standalone relation preserves the FK direction and constrains its SQL column", () => {
  for (const variant of ["inline forward","inline reverse","standalone forward","standalone reverse"]) {
    const child = variant === "inline forward" ? " [ref: > parent.id]" : "";
    const parent = variant === "inline reverse" ? ", ref: < child.p" : "";
    const ref = variant.startsWith("standalone") ? (variant.endsWith("forward") ? "Ref: child.p > parent.id" : "Ref: parent.id < child.p") + " // note\n" : "";
    const text = "~~~dbml\nTable parent {\n  id int [pk" + parent + "]\n}\nTable child {\n  p int" + child + "\n}\n" + ref + "~~~\n";
    const op = {kind:"cardinality",table:"child",column:"p",targetTable:"parent",targetColumn:"id"};
    const explicit = derive({text,raw:null},{...op,one:true});
    const auto = derive(explicit,{...op,one:false});
    for (const [snap,one] of [[explicit,true],[auto,false]]) {
      const doc = parseNote(snap.text);
      assert.equal(doc.refs.length,1);
      const r = doc.refs[0];
      assert.deepEqual([r.from.table,r.from.column,r.to.table,r.to.column],["child","p","parent","id"]);
      assert.equal(r.op === "-",one);
      assert.equal(sqlExport(doc,"postgres").includes('  p int UNIQUE'),one);
      if (ref) assert.ok(snap.text.includes("// note"));
    }
  }
});
