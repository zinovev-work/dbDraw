"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const { execFileSync } = require("node:child_process");
const { derive, readPair, writePair } = require("../src/storage");
const { parseNote } = require("../src/schema");

function fileVault(root) {
  const known = new Map();
  return {
    getAbstractFileByPath: p => known.get(p),
    async create(p, text) {
      await fs.writeFile(path.join(root,p),text,{flag:"wx"});
      const f = {path:p}; known.set(p,f); return f;
    },
    read: f => fs.readFile(path.join(root,f.path),"utf8"),
    async process(f, op) { await fs.writeFile(path.join(root,f.path),op(await this.read(f))); },
    async delete(f) { await fs.unlink(path.join(root,f.path)); known.delete(f.path); }
  };
}
test("create shop, edit, undo deletion, detect source conflicts, clone both files", async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(),"dbdraw-git-"));
  t.after(() => fs.rm(dir,{recursive:true,force:true}));
  const vault = fileVault(dir);
  const file = await vault.create("shop.md","# Заказы\n\n~~~dbml\n~~~\n\nОписание\n");
  let s = await readPair(vault,file);
  const run = async (op,position) => {
    const next = derive(s,op,position);
    await writePair(vault,file,s,next); s = next;
  };
  const names = ["users","orders","order_items","products"];
  for (const [i,name] of names.entries()) {
    await run({kind:"addTable",name},{x:i*330,y:i*44});
    await run({kind:"addColumn",table:name,name:"id",type:"bigint"});
    await run({kind:"toggle",table:name,column:"id",key:"pk"});
  }
  for (const [table,column,targetTable] of [["orders","user_id","users"],["order_items","order_id","orders"],["order_items","product_id","products"]]) {
    await run({kind:"addColumn",table,name:column,type:"bigint"});
    await run({kind:"link",table,column,targetTable,targetColumn:"id"});
  }
  const git = (...args) => execFileSync("git",["-C",dir,...args],{encoding:"utf8"});
  git("init","-q"); git("add","shop.md","shop.layout.json");
  const commit = msg => git("-c","user.name=dbDraw","-c","user.email=dbdraw@localhost","-c","commit.gpgsign=false","commit","-qm",msg);
  commit("schema");
  await run({kind:"addColumn",table:"orders",name:"status",type:"text"});
  assert.equal(git("diff","--numstat").trim(),"1\t0\tshop.md");
  git("add","shop.md"); commit("status");
  await run({kind:"layout",table:"users"},{x:77,y:122,color:"#398999"});
  assert.equal(git("diff","--name-only").trim(),"shop.layout.json");
  const before = s;
  await run({kind:"dropTable",table:"order_items"});
  assert.equal(parseNote(s.text).refs.length,1);
  await writePair(vault,file,s,before); s=before;
  assert.deepEqual(await readPair(vault,file),before);
  const fresh = s.text.replace("status text","status varchar(24) // manually edited");
  await vault.process(file,()=>fresh);
  await assert.rejects(writePair(vault,file,s,derive(s,{kind:"dropTable",table:"users"})),/изменился/);
  s=await readPair(vault,file);
  await run({kind:"renameColumn",table:"products",column:"id",name:"product_id"});
  assert.ok(s.text.includes("status varchar(24) // manually edited"));
  git("add","shop.md","shop.layout.json"); commit("updated");
  git("clone","-q",dir,path.join(dir,"copy"));
  for (const [name, value] of [["shop.md",s.text],["shop.layout.json",s.raw]]) {
    assert.equal(await fs.readFile(path.join(dir,"copy",name),"utf8"),value);
  }
});
test("note write failure rolls back layout and preserves the source", async t => {
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),"dbdraw-rollback-"));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const v=fileVault(dir), f=await v.create("shop.md","~~~dbml\n~~~\n");
  const before=await readPair(v,f), after=derive(before,{kind:"addTable",name:"x"},{x:0,y:5});
  v.process=async()=>{throw Error("write failed");};
  await assert.rejects(writePair(v,f,before,after),/write failed/);
  assert.deepEqual(await readPair(v,f),before);
});


test("canvas limits default for older layouts and survive other layout edits", () => {
  const { decodeLayout } = require("../src/layout");
  const text = "~~~dbml\nTable users {\n  id bigint [pk]\n}\n~~~\n";
  const initial = { text, raw:null };
  assert.deepEqual(decodeLayout(initial.raw).limits, { columns:10, indexes:5 });
  const edit = limits => ({ kind:"layout", limits });
  const limits = { columns:12, indexes:3 };
  const custom = derive(initial, edit(limits));
  assert.equal(custom.text, text);
  const moved = derive(custom, { kind:"layout", table:"users" }, { x:48, y:48 });
  assert.deepEqual(decodeLayout(moved.raw).limits, limits);
  assert.deepEqual(derive(moved, edit(limits)), moved);
  const reset = derive(moved, edit({ columns:10, indexes:5 }));
  assert.equal(Object.hasOwn(JSON.parse(reset.raw), "limits"), false);
  assert.throws(() => derive(initial, edit({ columns:0, indexes:2 })), /больше нуля/);
});
