"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {parseNote}=require("../src/schema");
const {sqlExport}=require("../src/sql-export");
const {migration,goModels,dictionary}=require("../src/reports");
const {duplicate,alignment,domainChanges,shortestPath,joinSQL}=require("../src/workspace");
const {derive,moveLayout}=require("../src/storage");
const {decodeLayout}=require("../src/layout");
const {wireGeometry}=require("../src/wires");
const {planArrangement}=require("../src/auto-layout");
const parse=body=>parseNote("Title\n~~~dbml\n"+body+"\n~~~\nFooter");
const base=`Table accounts {
  id bigint [pk]
  code varchar(30)
}
Table orders {
  id bigint [pk]
  account_id bigint [not null, ref: > accounts.id]
  indexes {
    account_id [name: 'ix_orders']
  }
}`;
const doc=parse(base);
test("target key diagnostics agree with SQL export",()=>{
  const broken=parse(base.replace("accounts.id","accounts.code"));
  assert.equal(broken.diagnostics[0].code,"missing-reference-key");
  assert.throws(()=>sqlExport(broken,"postgres"),/PK или UNIQUE/);
  assert.deepEqual(doc.diagnostics,[]);
});
test("copies preserve internal references once and disambiguate indexes",()=>{
  const {lines}=duplicate(doc,["accounts","orders"],doc);
  const result=derive({text:doc.text,raw:null},{kind:"append",lines});
  const copy=parseNote(result.text);
  assert.equal(copy.validRefs.length,2);
  assert.equal(copy.validRefs[1].to.table,"accounts_copy");
  assert.match(sqlExport(copy,"postgres"),/ix_orders_copy/);
  assert.ok(result.text.endsWith("Footer"));
  assert.equal(parse(duplicate(doc,["orders"],doc).lines.join("\n")).refs.length,0);
});
test("group domain, lock and saved view follow renames and deletion",()=>{
  const p={x:0,y:8,color:"#111111"};
  const v={name:"v",lod:"full",camera:{x:1,y:2,z:1},tables:{orders:p}};
  const start={text:doc.text,raw:JSON.stringify({version:1,tables:{orders:p},views:[v],locked:["orders"],style:"rounded"})};
  const result=derive(start,{kind:"batch",steps:domainChanges(doc,["accounts","orders"],"shop")});
  const layout=decodeLayout(result.raw);
  assert.deepEqual(layout.locked,["shop.orders"]);
  assert.deepEqual(layout.views[0].tables["shop.orders"],p);
  assert.equal(parseNote(result.text).validRefs[0].from.table,"shop.orders");
  const end=decodeLayout(derive(result,{kind:"dropTable",table:"shop.orders"}).raw);
  assert.equal(end.style,"rounded");
  assert.deepEqual(end.locked,[]);
  assert.deepEqual(Object.keys(end.views[0].tables),[]);
});
test("arrangement avoids pinned cards",()=>{
  const layout=decodeLayout(null);
  layout.locked=["accounts"];
  const pos=new Map(doc.tables.map(t=>[t.name,{x:48,y:48,color:"#111111"}]));
  const sizes=new Map(doc.tables.map(t=>[t.name,{width:280,height:120}]));
  const result=planArrangement(doc,layout,pos,sizes,[]);
  assert.equal(result.tables.length,1);
  assert.ok(result.tables[0].y>=168);
});
test("equal spacing accounts for different widths",()=>{
  const boxes=[0,22,80].map((x,i)=>({x,y:0,width:i===1?20:10}));
  assert.equal(alignment(boxes,"spaceX")[1].x,35);
});
test("shortest joins work backwards, on composite keys, and with disconnected tables",()=>{
  const d=parse(base+`
Table lines {
  id bigint [pk]
  order_id bigint
}
Table other {
  id bigint [pk]
}
Ref: lines.order_id > orders.id`);
  assert.equal(shortestPath(d,"other","lines"),null);
  const path=shortestPath(d,"accounts","lines");
  assert.deepEqual(path.tables,["accounts","orders","lines"]);
  assert.match(joinSQL(path),/JOIN orders ON orders.account_id = accounts.id/);
  const pair=parse(`Table a {
 x int [pk]
 y int [pk]
}
Table b {
 z int
 t int
}
Ref: b.(z,t) > a.(x,y)`);
  assert.match(joinSQL(shortestPath(pair,"b","a")),/b.z = a.x AND b.t = a.y/);
});
test("routing avoids a card on a horizontal path and manual bends take precedence",()=>{
  const shape=(mode,via)=>wireGeometry({x:0,width:100},{x:400,width:100},50,50,via,true,"arrows",mode,[{x:200,y:0,width:100,height:100}]);
  assert.match(shape("orthogonal").path,/ -18| 118/);
  assert.match(shape("rounded").path,/ Q /);
  assert.doesNotMatch(shape("straight").path,/ Q | C /);
  assert.equal(shape("rounded",{x:180,y:90}).path,shape("curve",{x:180,y:90}).path);
});
test("migration uses confirmed renames, protects drops and adds indexes",()=>{
  const next=parse(base.replace("code varchar(30)","title varchar(50)").replace("ix_orders","ix_new"));
  const diff=migration(doc,next,"postgres",false,[["accounts","code","title"]]);
  assert.match(diff.sql,/RENAME COLUMN code TO title/);
  assert.match(diff.sql,/ALTER COLUMN title TYPE varchar\(50\)/);
  assert.match(diff.sql,/CREATE INDEX ix_new/);
  assert.doesNotMatch(diff.sql,/DROP/);
  assert.match(migration(doc,next,"postgres",true).sql,/DROP COLUMN code/);
  assert.match(migration(doc,next,"mssql").sql,/ALTER TABLE dbo.accounts ADD title/);
  assert.deepEqual(migration(doc,doc).changes,[]);
});
test("reports include nullable fields, enum, tags and wiki links",()=>{
  const d=parse("Enum state {\n paid\n done\n}\n"+base.replace("  code","  status state\n  code"));
  assert.match(dictionary(d),/\[\[#accounts\|accounts.id\]\]/);
  assert.match(goModels(d),/Status \*State/);
  assert.match(goModels(d,{driver:"gorm"}),/gorm:"column:id;primaryKey"/);
  assert.match(goModels(d,{pointers:false}),/sql.Null\[string\]/);
});
test("layout move rejects collisions and ignores unrelated files",async()=>{
  const src={path:"a.layout.json",extension:"json"};
  const files={"a.layout.json":src,"b.layout.json":{}, "b.md":{}};
  let result;
  const vault={getAbstractFileByPath:p=>files[p],read:async f=>f===src?'{"version":1,"tables":{}}':doc.text,
    rename:async (_,p)=>{result=p;}};
  await assert.rejects(moveLayout(vault,"a.md","b.md"),/уже существует/);
  delete files["b.layout.json"];
  await moveLayout(vault,"a.md","b.md");
  assert.equal(result,"b.layout.json");
  await moveLayout(vault,"a.layout.json","c.layout.json");
  assert.equal(result,"b.layout.json");
});
