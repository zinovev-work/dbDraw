"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { parseNote } = require("../src/schema");
const { decodeLayout, PALETTE, accentColor } = require("../src/layout");
const { buildSnapshot } = require("../src/snapshot");

const doc = parseNote(`~~~dbml
Table customers {
  id bigint [pk]
}
Table orders {
  id bigint [pk]
  customer_id bigint [not null]
  indexes {
    customer_id [name: 'ix_customer']
  }
}
Ref: orders.customer_id > customers.id
Note hint [title: 'Клиенты & заказы'] {
  'Строка <svg onload="x">'
}
~~~
`);
const geometry = {
  version: 1,
  tables: {
    customers: { x:-100, y:70, color:PALETTE[0] },
    orders: { x:330, y:10, color:PALETTE[1] }
  },
  notes: { hint:{ x:390, y:230, color:"#cfaa32" } },
  stack: ["table:customers","note:hint","table:orders"],
  wires: [{
    from:{table:"orders",column:"customer_id"}, to:{table:"customers",column:"id"},
    via:{x:220,y:-140}
  }]
};
const style = { background:"#202020", card:"#282828", border:"#444", text:"#eee", muted:"#bbb" };
const decode = value => decodeLayout(JSON.stringify(value));

test("snapshot emits table and note rectangles at saved positions and reuses the wire bend", () => {
  const { svg, width, height } = buildSnapshot(doc,decode(geometry),style);
  assert.equal((svg.match(/data-kind="table"/g) ?? []).length,2);
  assert.equal((svg.match(/data-kind="note"/g) ?? []).length,1);
  assert.equal((svg.match(/<path /g) ?? []).length,2);
  assert.equal((svg.match(/rx="9" stroke="#444"/g) ?? []).length,3);
  assert.match(svg,/data-kind="table" transform="translate\(-100 70\)"/);
  assert.match(svg,/data-kind="table" transform="translate\(330 10\)"/);
  assert.match(svg,/data-kind="note" transform="translate\(390 230\)"/);
  assert.match(svg,/220 -140 C/);
  assert.match(svg,new RegExp(`viewBox="-140 -180 ${width} ${height}"`));
  assert.match(svg,/fill="#202020"/);
  assert.match(svg,/Клиенты &amp; заказы/);
  assert.match(svg,/&lt;svg onload=&quot;x&quot;&gt;/);
  assert.match(svg,/ix_customer=customer_id/);
  assert.ok(svg.indexOf('data-kind="note"') < svg.indexOf('translate(330 10)'));
});

test("snapshot uses dark variants, visible rows and explicit one-to-one geometry", () => {
  const one = parseNote(doc.text.replace("orders.customer_id > customers.id","customers.id - orders.customer_id"));
  const layout = decode({ ...geometry, limits:{ columns:1, indexes:5 } });
  const view = { starts:new Map([["orders",{columns:1}]]) };
  const { svg } = buildSnapshot(one,layout,{...style,dark:true,font:'"My Font", system-ui'},view);
  assert.equal((svg.match(/<path /g) ?? []).length,1);
  assert.match(svg,/font-family="&quot;My Font&quot;, system-ui"/);
  const darkAccent = accentColor(PALETTE[1],true);
  assert.notEqual(darkAccent,PALETTE[1]);
  assert.ok(svg.includes(`stroke="${darkAccent}"`));
  assert.match(svg,/Колонки 2–2 из 2/);
});

test("snapshot bounds always include the canvas origin and 40px padding", () => {
  const empty = buildSnapshot(parseNote("~~~dbml\n~~~"),decodeLayout(null),style);
  assert.equal(empty.width,80);
  assert.equal(empty.height,80);
  assert.match(empty.svg,/viewBox="-40 -40 80 80"/);
  assert.doesNotMatch(empty.svg,/data-kind=/);
});

test("snapshot renders defaults, domain zones, enums, legend and crowsfoot notation", () => {
  const rich = parseNote(`~~~dbml
Table sales.orders {
  id bigint [pk, increment]
  status order_status [default: 'pending']
}
Table crm.users {
  id bigint [pk]
}
Ref: sales.orders.id > crm.users.id
Enum order_status {
  pending
  paid
}
~~~`);
  const richLayout = decode({
    version: 1,
    tables: { "sales.orders": { x: 40, y: 40, color: PALETTE[0] }, "crm.users": { x: 420, y: 40, color: PALETTE[1] } },
    enums: { order_status: { x: 40, y: 280, color: PALETTE[2] } },
    notation: "crowsfoot",
    domainZones: true
  });
  const { svg } = buildSnapshot(rich, richLayout, style);
  assert.match(svg, /data-kind="enum"/);
  assert.match(svg, /default: &apos;pending&apos;/);
  assert.match(svg, />AI</);
  assert.match(svg, /stroke-dasharray="6 4"/);
  assert.match(svg, />crm</);
  assert.match(svg, />sales</);
});
