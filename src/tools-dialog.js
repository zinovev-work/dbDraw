"use strict";
const { Modal, Notice } = require("obsidian");
const { element, button } = require("./canvas");
const { dictionary, goModels, migration } = require("./reports");
const { parseNote } = require("./schema");
const { saveFile } = require("./save-file");

class ToolsDialog extends Modal {
  constructor(app,title,fields,run,submit="Применить") {
    super(app);
    Object.assign(this,{title,fields,run,submit});
  }
  onOpen() {
    this.setTitle(this.title);
    const form=element(this.contentEl,"form","dbd-form");
    const controls={};
    for (const [key,label,value] of this.fields) {
      const parent=element(form,"label",typeof value==="boolean"?"dbd-checkbox":"",label);
      const select=Array.isArray(value);
      const input=element(parent,select?"select":"input");
      if (select) for (const option of value) {
        const [id,text]=Array.isArray(option)?option:[option,option];
        element(input,"option","",text).value=id;
      }
      else if (typeof value==="boolean") { input.type="checkbox"; input.checked=value; }
      else input.value=value;
      controls[key]=input;
    }
    const message=element(form,"div","dbd-message");
    const submit=element(form,"button","mod-cta",this.submit);
    submit.type="submit";
    form.onsubmit=async e=>{
      e.preventDefault();
      if (submit.disabled) return;
      submit.disabled=true;
      try {
        const values=Object.fromEntries(Object.entries(controls).map(([k,v])=>[k,v.type==="checkbox"?v.checked:v.value.trim()]));
        await this.run(values);
        this.close();
      } catch(err) { message.textContent=err.message; submit.disabled=false; }
    };
  }
}

class OutputDialog extends Modal {
  constructor(app,file,title,text,ext,summary="") {
    super(app);
    Object.assign(this,{file,title,text,ext,summary});
  }
  onOpen() {
    this.setTitle(this.title);
    const form=element(this.contentEl,"div","dbd-form");
    if (this.summary) element(form,"pre","dbd-summary",this.summary);
    const input=element(form,"textarea");
    input.rows=14; input.value=this.text; input.readOnly=true;
    const actions=element(form,"div","modal-button-container");
    const win=input.ownerDocument.defaultView;
    button(actions,"","Копировать","Копировать результат",async ()=>{
      try { await win.navigator.clipboard.writeText(input.value); new Notice("Скопировано"); }
      catch(err) { new Notice(err.message); }
    });
    button(actions,"mod-cta","Сохранить как…","Сохранить результат",async ()=>{
      try {
        const path=this.file.path.replace(/\.md$/i,".dbdraw."+this.ext);
        if (await saveFile(this.app,win,path,this.ext,input.value)) this.close();
      } catch(err) { new Notice(err.message); }
    });
  }
}
function report(app,file,doc,kind,showDiff) {
  const output=(...args)=>new OutputDialog(app,file,...args).open();
  if (kind==="md") return output("Словарь данных",dictionary(doc),"md");
  if (kind==="go") return new ToolsDialog(app,"Модели Go",[
    ["driver","Доступ к данным",[["sql","database/sql"],["pgx","pgx"],["gorm","GORM"]]],
    ["json","JSON-теги",true],["pointers","Указатели для NULL",true],
    ["uuid","github.com/google/uuid",false],["decimal","github.com/shopspring/decimal",false]
  ],opts=>output("Модели Go",goModels(doc,opts),"go"),"Сгенерировать").open();
  if (kind.sql) return output("Путь по связям",kind.sql,"sql");
  const paths=app.vault.getMarkdownFiles().map(f=>f.path).filter(p=>p!==file.path).sort();
  if (!paths.length) return new Notice("Для сравнения нужна вторая заметка с DBML.");
  new ToolsDialog(app,"Сравнить с предыдущей схемой",[
    ["path","Предыдущая версия",paths],["dialect","СУБД",[["postgres","PostgreSQL"],["mssql","MS SQL Server"]]],
    ["rename","Подтверждённые переименования PostgreSQL, например [[\"old\",\"new\"],[\"new\",\"a\",\"b\"]]","[]"],
    ["allowDrop","Включить DROP в черновик. Переименования могут выглядеть как удаление и добавление.",false]
  ],async ({path,dialect,allowDrop,rename})=>{
    const before=parseNote(await app.vault.read(app.vault.getAbstractFileByPath(path)));
    const diff=migration(before,doc,dialect,allowDrop,JSON.parse(rename||"[]"));
    showDiff(diff.colors,before);
    output("Черновик миграции · проверьте перед запуском",diff.sql,"sql",
      diff.changes.join("\n") || "Изменений в структуре SQL нет.");
  },"Сравнить").open();
}
module.exports={ToolsDialog,report};
