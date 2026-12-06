"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { parseNote } = require("../src/schema");
const { validate } = require("../src/validate");
const { sqlExport } = require("../src/sql-export");
const { applyEdit } = require("../src/edits");
const { buildSnapshot } = require("../src/snapshot");
const { decodeLayout } = require("../src/layout");

const parse = body => parseNote("~~~dbml\n" + body + "\n~~~");
const byCode = (doc, code) => doc.diagnostics.filter(issue => issue.code === code);

test("a Ref cycle reports every member and leaves an incoming table out", () => {
  const doc = parse(`
Table A {
  id int [pk]
}
Table B {
  id int [pk, ref: > A.id]
}
Table C {
  id int [pk]
}
Ref: B.id < A.id
Ref: C.id > B.id
`);
  assert.deepEqual(validate(doc),doc.diagnostics);
  const cycles = byCode(doc,"cyclic-reference");
  assert.deepEqual(cycles.map(i => i.table).sort(),["A","B"]);
  assert.ok(cycles.every(i => i.level === "error"));
  assert.throws(() => sqlExport(doc,"postgres"), /Экспорт SQL заблокирован/);
});

test("only a leading index column covers an FK, including implicit PK and UNIQUE indexes", () => {
  const doc = parse(`
Table accounts {
  id int [pk]
}
Table orders {
  id int [pk]
  account_id int
  owner_id int [fk]
  covered_id int [fk]
  unique_fk int [unique, fk]
  indexes {
    (id, account_id) [name: 'ix_id_account']
    (covered_id, owner_id) [name: 'ix_covered_owner']
  }
}
Ref: orders.account_id > accounts.id
`);
  const issues = byCode(doc,"unindexed-foreign-key");
  assert.deepEqual(issues.map(i => i.column),["account_id","owner_id"]);
  assert.ok(issues.every(i => i.level === "warn" && i.table === "orders"));
  assert.match(sqlExport(doc,"postgres"), /FOREIGN KEY \(account_id\) REFERENCES accounts/);
});

test("a missing primary key warns, while column and table PK markers satisfy the check", () => {
  const doc = parse(`
Table no_key {
  id int
}
Table marked [pk] {
  id int
}
Table composite {
  a int [pk]
  b int [pk]
}
`);
  assert.deepEqual(byCode(doc,"missing-primary-key").map(i => [i.level,i.table]),[["warn","no_key"]]);
  assert.match(sqlExport(doc,"postgres"), /CREATE TABLE no_key/);
});

test("broken endpoints stay diagnosable without blocking parsing, drawing or repair", () => {
  const doc = parse(`
Table accounts {
  id int [pk]
}
Table orders {
  id int [pk]
  account_id int [ref: > accounts.deleted]
}
Ref: orders.id > never_created.id
Ref: missing.x > nonexistent.y
`);
  assert.equal(doc.tables.length,2);
  assert.equal(doc.refs.length,3);
  assert.equal(doc.validRefs.length,0);
  const issues = byCode(doc,"broken-reference");
  assert.deepEqual(issues.map(i => [i.level,i.table,i.column]),[
    ["error","orders","account_id"], ["error","orders","id"], ["error",undefined,undefined]
  ]);
  assert.match(issues[0].message,/Строка \d+.*accounts\.deleted/);
  assert.match(issues[1].message,/таблица «never_created»/);
  assert.match(issues[2].message,/missing.*nonexistent/);
  assert.throws(() => sqlExport(doc,"mssql"), /Битая ссылка Ref/);
  const { svg } = buildSnapshot(doc,decodeLayout(null),{ background:"#fff",card:"#eee",border:"#ccc",text:"#222",muted:"#555" });
  assert.equal((svg.match(/data-kind="table"/g) ?? []).length,2);
  assert.doesNotMatch(svg,/<path /);
  const repaired = parseNote(applyEdit(doc,{ kind:"unlink", table:"orders",column:"account_id",targetTable:"accounts",targetColumn:"deleted" }));
  assert.equal(byCode(repaired,"broken-reference").length,2);
});

test("a self-reference is valid and does not form a cycle between tables", () => {
  const doc = parse("Table employees {\n  id int [pk]\n  manager int [ref: > employees.id]\n}");
  assert.equal(byCode(doc,"cyclic-reference").length,0);
  assert.match(sqlExport(doc,"postgres"), /REFERENCES employees/);
});
