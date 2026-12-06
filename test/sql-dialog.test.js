"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const Module = require("node:module");
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const { parseNote } = require("../src/schema");

class Element {
  constructor(tagName, ownerDocument) {
    this.tagName = tagName;
    this.ownerDocument = ownerDocument;
    this.children = [];
  }
  appendChild(child) { this.children.push(child); }
  replaceChildren() { this.children = []; }
  setAttribute(name, value) { this[name] = value; }
  find(tag) {
    if (this.tagName === tag) return this;
    for (const child of this.children) {
      const match = child.find(tag);
      if (match) return match;
    }
  }
}

test("SQL forms open with Obsidian's read-only Modal.doc and submit the diagram in both dialects", async t => {
  const document = { createElement:tag => new Element(tag, document) };
  class Modal {
    constructor(app) { this.app = app; this.contentEl = document.createElement("div"); }
    get doc() { return document; }
    setTitle(title) { this.title = title; }
    close() { this.closed = true; }
  }
  const requireModule = Module.prototype.require;
  const hook = t.mock.method(Module.prototype, "require", function(id) {
    return id === "obsidian" ? { Modal, Notice:class {} } : requireModule.call(this,id);
  });
  const { SqlDialog } = require("../src/sql-dialog");
  hook.mock.restore();

  const file = { path:"schemas/shop.md" };
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "dbdraw-save-"));
  t.after(() => fs.rm(directory,{recursive:true,force:true}));
  const vaultRoot = path.join(directory, "vault");
  const app = { vault:{adapter:{getFullPath:p => path.join(vaultRoot,p)}} };
  let choice, requested;
  const window = {};
  document.defaultView = { electron:{remote:{
    getCurrentWindow:() => window,
    dialog:{showSaveDialog:async (parent, options) => {
      assert.equal(parent,window);
      requested = options;
      return choice;
    }}
  }} };
  const empty = parseNote("~~~dbml\n~~~\n");
  const submit = dialog => dialog.contentEl.find("form").onsubmit({ preventDefault() {} });
  for (const dialect of ["postgres", "mssql"]) {
    let imported;
    const importer = new SqlDialog(app,empty,file,true,text => { imported = text; });
    importer.onOpen();
    assert.equal(importer.doc,document);
    importer.contentEl.find("select").value = dialect;
    importer.contentEl.find("textarea").value = "CREATE TABLE orders (id int PRIMARY KEY);";
    await submit(importer);
    assert.equal(imported,undefined);
    assert.equal(importer.contentEl.find("button").textContent,"Применить импорт");
    importer.contentEl.find("textarea").value = "CREATE TABLE orders (id int PRIMARY KEY, total int);";
    await submit(importer);
    assert.equal(imported,undefined);
    await submit(importer);
    assert.match(imported,/total int/);
    assert.equal(importer.closed,true);

    const exporter = new SqlDialog(app,parseNote(imported),file,false);
    exporter.onOpen();
    assert.equal(exporter.doc,document);
    const select = exporter.contentEl.find("select");
    select.value = dialect; select.onchange();
    choice = {canceled:true};
    await submit(exporter);
    assert.equal(exporter.closed,undefined);
    assert.equal(exporter.contentEl.find("button").disabled,false);
    assert.equal(requested.defaultPath,path.join(vaultRoot,"schemas","shop." + dialect + ".sql"));
    const destination = path.join(directory, "Мой экспорт " + dialect + ".sql");
    choice = {canceled:false,filePath:destination};
    await submit(exporter);
    assert.equal(exporter.closed,true);
    const saved = await fs.readFile(destination,"utf8");
    assert.match(saved,dialect === "postgres" ? /CREATE TABLE orders/ : /CREATE TABLE dbo\.orders/);
  }
});
