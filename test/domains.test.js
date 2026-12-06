"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { assignDomain, domainOf } = require("../src/names");
const { parseNote } = require("../src/schema");
const { PALETTE, decodeLayout, domainsEnabled, domainPalette } = require("../src/layout");
const { derive } = require("../src/storage");
const { sqlExport } = require("../src/sql-export");
const { importSQL } = require("../src/sql-import");

const parse = body => parseNote("~~~dbml\n" + body + "\n~~~");
const empty = parse("");

test("dotted and quoted table names resolve to the same names in Ref, including an inline Ref", () => {
  const doc = parse(`
Table sales.orders {
  id int [pk]
  customer_id int [ref: > "crm-east"."Customers".id]
}
Table "crm-east"."Customers" {
  id int [pk]
}
Table plain {
  id int [pk]
}
Ref: plain.id > "sales.orders".id
`);
  assert.deepEqual(doc.tables.map(t => t.name),["sales.orders","crm-east.Customers","plain"]);
  assert.deepEqual(doc.tables.map(t => domainOf(t.name)),["sales","crm-east",""]);
  assert.deepEqual(doc.validRefs.map(r => [r.from.table,r.to.table]),[
    ["sales.orders","crm-east.Customers"],["plain","sales.orders"]
  ]);
});

test("palette is sorted, wraps, and only an explicitly chosen mode is saved", () => {
  const raw = JSON.stringify({version:1,tables:{ "sales.a":{x:3,y:4,color:"#445566"} }});
  const names = ["sales.a","crm.b","crm.c","bare","zeta.d","ops.e","billing.f","eu.g","hr.h","a.i"];
  const doc = parse(names.map(name => "Table " + name + " {\n  id int [pk]\n}").join("\n"));
  const layout = decodeLayout(raw);
  const palette = domainPalette(doc,layout);
  assert.deepEqual([...palette.keys()],["a","billing","crm","eu","hr","ops","sales","zeta"]);
  assert.deepEqual([...palette.values()],PALETTE.concat(PALETTE.slice(0,2)));
  assert.deepEqual(domainPalette({...doc,tables:[...doc.tables].reverse()},layout),palette);
  assert.equal(domainsEnabled(empty,layout),false);
  assert.equal(domainsEnabled(doc,layout),true);
  const disabled = derive({text:doc.text,raw},{kind:"layout",domainColoring:false});
  const persisted = JSON.parse(disabled.raw);
  assert.equal(disabled.text,doc.text);
  assert.deepEqual(persisted.domainColoring,{enabled:false,mode:"domain"});
  assert.deepEqual(persisted.tables,JSON.parse(raw).tables);
  assert.equal(domainPalette(doc,decodeLayout(disabled.raw)).size,0);
});

test("domain assignment validates the identifier and renames references and saved coordinates", () => {
  const doc = parse("Table orders {\n id int [pk]\n}\nTable users {\n id int [pk]\n}\nRef: users.id > orders.id");
  const raw = '{"version":1,"tables":{"orders":{"x":14,"y":20,"color":"#445566"}}}';
  const name = assignDomain("orders","sales");
  assert.equal(name,"sales.orders");
  assert.equal(assignDomain(name,'"team-data"'),"team-data.orders");
  assert.equal(assignDomain(name,""),"orders");
  assert.throws(() => assignDomain(name,"crm.sales"), /идентификатор/);
  const renamed = derive({text:doc.text,raw},{kind:"renameTable",table:"orders",name});
  const next = parseNote(renamed.text);
  assert.equal(next.validRefs[0].to.table,"sales.orders");
  assert.equal(decodeLayout(renamed.raw).tables[name].x,14);
});

test("qualified names survive DDL round trips with dialect-specific quoting", () => {
  const doc = parse(`
Table sales.orders {
  id int [pk]
  user_id int
}
Table "crm-data"."Users" {
  id int [pk]
}
Table warehouse.reporting.events {
  id int [pk]
  Note: 'Events'
}
Ref: sales.orders.user_id > "crm-data"."Users".id
`);
  for (const dialect of ["mssql","postgres"]) {
    const sql = sqlExport(doc,dialect), pg = dialect === "postgres";
    assert.ok(sql.includes(pg ? "CREATE TABLE sales.orders" : "CREATE TABLE [sales].[orders]"));
    assert.ok(sql.includes(pg ? 'REFERENCES "crm-data"."Users"' : "REFERENCES [crm-data].[Users]"));
    assert.ok(sql.includes(pg ? "CREATE TABLE warehouse.reporting.events" : "CREATE TABLE [warehouse].[reporting].[events]"));
    const restored = parseNote(importSQL(empty,sql,dialect));
    assert.deepEqual(restored.tables.map(t => t.name),doc.tables.map(t => t.name));
    assert.equal(restored.tables[2].note.text,"Events");
    assert.equal(restored.validRefs[0].from.table,"sales.orders");
    assert.equal(restored.validRefs[0].to.table,"crm-data.Users");
  }
});
