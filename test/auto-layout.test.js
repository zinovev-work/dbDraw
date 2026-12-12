"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { parseNote } = require("../src/schema");
const { decodeLayout, positions, WIDTH, ROW } = require("../src/layout");
const { tableLayers, planArrangement } = require("../src/auto-layout");
const { derive, writePair } = require("../src/storage");

const names = (...names) => names.map(name => ({ name }));
const edge = (from,to) => ({ from:{table:from}, to:{table:to} });
const parse = dbml => parseNote("~~~dbml\n" + dbml + "\n~~~");

test("chain layers run left to right and a shortcut does not lower depth", () => {
  const plan = tableLayers(names("C","B","A"),[edge("A","B"),edge("B","C"),edge("A","C")]);
  assert.deepEqual(plan,{ layers:[["A"],["B"],["C"]],cut:[] });
});

test("isolated tables share the first layer and are sorted by name", () => {
  assert.deepEqual(tableLayers(names("Z","B","A"),[]).layers,[["A","B","Z"]]);
});

test("cycles cut the cheapest table edge and leave links outside the cycle alone", () => {
  const plan = tableLayers(names("B","C","A","D"),[
    edge("A","B"), edge("A","B"), edge("B","C"), edge("B","C"), edge("C","A"), edge("A","D")
  ]);
  assert.deepEqual(plan.cut,[{from:"C",to:"A",cost:1}]);
  assert.deepEqual(plan.layers,[["A"],["B","D"],["C"]]);
  const tie = tableLayers(names("B","A"),[edge("A","B"),edge("B","A"),edge("A","A")]);
  assert.deepEqual(tie.cut,[{from:"B",to:"A",cost:1}]);
  assert.deepEqual(tie.layers,[["A"],["B"]]);
});

test("measured widths and heights inform spacing and only overlapping notes move", () => {
  const doc = parse("Table B {\n id int\n}\nTable A {\n id int\n}\nTable C {\n id int\n}\n" +
    "Note linked {\n  'follow table'\n}\nNote free {\n  'stay where it is'\n}");
  const raw = JSON.stringify({ version:1, tables:{
    A:{x:900,y:90,color:"#123456"}, B:{x:120,y:900,color:"#345678"}, C:{x:0,y:0,color:"#345678"}
  }, notes:{ linked:{x:910,y:100,color:"#cfaa32"}, free:{x:3000,y:30,color:"#cfaa32"} } });
  const layout = decodeLayout(raw), [linked] = doc.notes;
  const measured = new Map([["A",{width:410,height:224}], [linked,{width:WIDTH,height:150}]]);
  const plan = planArrangement(doc,layout,positions(doc,layout),measured,[edge("A","B")]);
  assert.equal(plan.tables.find(t => t.name === "B").x,48 + 410 + ROW*3);
  assert.equal(plan.tables.find(t => t.name === "C").y,48 + 224 + ROW);
  assert.equal(plan.notes.length,1);
  assert.equal(plan.notes[0].name,"linked");
  assert.ok(plan.notes[0].y >= 48 + 224);
  assert.equal(plan.confirm,true);
  const next = derive({text:doc.text,raw},{kind:"layout",arrangement:plan});
  assert.equal(next.text,doc.text);
  assert.deepEqual(decodeLayout(next.raw).notes.free,layout.notes.free);
  assert.equal(decodeLayout(next.raw).tables.A.color,"#123456");
  const sorted = decodeLayout(next.raw);
  const repeated = planArrangement(doc,sorted,positions(doc,sorted),measured,[edge("A","B")]);
  assert.deepEqual([repeated.tables,repeated.notes],[[],[]]);
});

test("a group of three moves never needs confirmation, and a route follows the endpoint movement", () => {
  const doc = parse("Table A {\n id int\n}\nTable B {\n id int\n}\nTable C {\n id int\n}\nRef: A.id < B.id");
  const raw = JSON.stringify({ version:1, tables:{ A:{x:100,y:100,color:"#123456"}, C:{x:125,y:100,color:"#123456"} },
    wires:[{from:{table:"B",column:"id"},to:{table:"A",column:"id"},via:{x:35,y:65}}] });
  const layout = decodeLayout(raw), current = positions(doc,layout);
  const plan = planArrangement(doc,layout,current,new Map(),[edge("A","B")]);
  assert.equal(plan.tables.length,3);
  assert.equal(plan.confirm,false);
  const next = derive({ text:doc.text, raw },{ kind:"layout", arrangement:plan });
  const [a,b] = ["A","B"].map(name => plan.tables.find(move => move.name === name));
  assert.deepEqual(decodeLayout(next.raw).wires[0].via,{ x:35+(a.dx+b.dx)/2,y:65+(a.dy+b.dy)/2 });
});

test("a concurrent edit of DBML during a layout write rolls back the arrangement", async () => {
  const file = { path:"test.md" }, layoutFile = { path:"test.layout.json" };
  const text = "~~~dbml\nTable A {\n id int\n}\n~~~";
  const edits = new Map([[file,text],[layoutFile,'{"version":1,"tables":{}}']]);
  const vault = {
    getAbstractFileByPath: path => path === layoutFile.path ? layoutFile : file,
    read: async target => edits.get(target),
    async process(target, update) {
      edits.set(target,update(edits.get(target)));
      edits.set(file,text + "\nВнешняя правка");
    }
  };
  const before = { text, raw:edits.get(layoutFile) };
  const after = derive(before,{kind:"layout",arrangement:{
    tables:[{name:"A",x:48,y:48,color:"#123456",dx:0,dy:0}], notes:[]
  }});
  await assert.rejects(writePair(vault,file,before,after),/Файл изменился/);
  assert.equal(edits.get(layoutFile),before.raw);
  assert.equal(edits.get(file),text + "\nВнешняя правка");
});

test("barycenter pass reorders layers to avoid edge crossings", () => {
  const plan = tableLayers(
    names("A", "B", "X", "Y"),
    [edge("A", "Y"), edge("B", "X")]
  );
  assert.deepEqual(plan.layers, [["A", "B"], ["Y", "X"]]);
});
