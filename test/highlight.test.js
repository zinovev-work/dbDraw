"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { parseNote, uniqueColumns } = require("../src/schema");
const { decodeLayout } = require("../src/layout");
const { relationViews } = require("../src/wires");
const { highlight } = require("../src/highlight");
const doc = parseNote(`~~~dbml
Table sales.orders {
  id int [pk]
  customer_id int
}
Table crm.customers {
  id int [pk]
  group_id int
}
Table groups {
  id int [pk]
}
Ref: sales.orders.customer_id > crm.customers.id
Ref: crm.customers.group_id > groups.id
~~~`);
const relations = relationViews(doc,decodeLayout(null),uniqueColumns(doc));

test("search highlights matching table names and columns and reports qualified matches", () => {
  const match = highlight(doc,relations,{query:"SALES.ORDERS.CUSTOMER"});
  assert.deepEqual([...match.cards],["sales.orders"]);
  assert.deepEqual([...match.rows.get("sales.orders")],["customer_id"]);
  assert.deepEqual(match.matches,[{table:"sales.orders",column:"customer_id"}]);
  assert.deepEqual([...match.wires],[doc.refs[0]]);
  assert.equal(highlight(doc,relations,{query:"CRM"}).full.has("crm.customers"),true);
  assert.equal(highlight(doc,relations,{query:" "}).active,false);
});

test("table highlights incoming and outgoing connections only one hop away", () => {
  const middle = highlight(doc,relations,{table:"crm.customers"});
  assert.deepEqual([...middle.cards].sort(),["crm.customers","groups","sales.orders"]);
  assert.equal(middle.wires.size,2);
  const end = highlight(doc,relations,{table:"sales.orders"});
  assert.equal(end.cards.has("groups"),false);
  assert.equal(end.wires.size,1);
  assert.ok(end.rows.get("crm.customers").has("id"));
});

test("domain filter highlights all tables in the domain and their connected wires", () => {
  const dom = highlight(doc, relations, { domain: "sales" });
  assert.equal(dom.active, true);
  assert.deepEqual([...dom.cards], ["sales.orders"]);
  assert.equal(dom.wires.size, 1);
  assert.equal(dom.wires.has(doc.refs[0]), true);
});
