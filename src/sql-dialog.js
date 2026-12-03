"use strict";
const { Modal, Notice } = require("obsidian");
const { element } = require("./canvas");
const { importSQL } = require("./sql-import");
const { sqlExport } = require("./sql-export");

class SqlDialog extends Modal {
  constructor(app, diagram, file, importing, apply) {
    super(app);
    Object.assign(this, { diagram, file, importing, apply });
  }
  onOpen() {
    const importing = this.importing;
    this.setTitle(importing ? "Импорт SQL" : "Экспорт SQL");
    const form = element(this.contentEl, "form", "dbd-form");
    const dialect = element(element(form, "label", "", "СУБД"), "select");
    for (const [value,label] of [["postgres","PostgreSQL"],["mssql","MS SQL Server"]]) element(dialect,"option","",label).value = value;
    dialect.value = "postgres";
    if (importing) element(form, "div", "", "Вставьте DDL или выберите файл. Таблицы и индексы добавятся к открытой схеме.");
    const input = element(element(form, "label", "", importing ? "SQL для импорта" : "Скрипт создания схемы"), "textarea", "");
    input.rows = 12; input.spellcheck = false; input.readOnly = !importing;
    const message = element(form, "div", "dbd-message");
    message.setAttribute("role","alert");
    const submit = element(form, "button", "mod-cta", importing ? "Импортировать" : "Сохранить SQL как…");
    submit.type = "submit";
    if (importing) {
      const file = element(element(form, "label", "", "Открыть SQL-файл"), "input");
      file.type = "file"; file.accept = ".sql,text/plain";
      file.onchange = async () => {
        const chosen = file.files[0];
        if (!chosen) return;
        try {
          const bytes = new Uint8Array(await chosen.arrayBuffer());
          const encoding = bytes[0] === 255 && bytes[1] === 254 ? "utf-16le" : bytes[0] === 254 && bytes[1] === 255 ? "utf-16be" : "utf-8";
          input.value = new TextDecoder(encoding,{fatal:true}).decode(bytes);
          message.textContent = "";
        } catch { message.textContent = "Сохраните файл как UTF-8 или UTF-16 с меткой BOM."; }
      };
    } else {
      dialect.onchange = () => {
        try {
          input.value = sqlExport(this.diagram,dialect.value);
          message.textContent = ""; submit.disabled = false;
        } catch (error) {
          input.value = ""; message.textContent = error.message; submit.disabled = true;
        }
      };
      dialect.onchange();
    }
    form.onsubmit = async event => {
      event.preventDefault();
      if (submit.disabled) return;
      submit.disabled = true;
      try {
        if (importing) await this.apply(importSQL(this.diagram,input.value,dialect.value));
        else {
          const suggested = this.file.path.replace(/\.md$/i,"") + "." + dialect.value + ".sql";
          const remote = this.contentEl.ownerDocument.defaultView.electron.remote;
          const choice = await remote.dialog.showSaveDialog(remote.getCurrentWindow(), {
            title:"Сохранить SQL как", defaultPath:this.app.vault.adapter.getFullPath(suggested),
            filters:[{name:"SQL",extensions:["sql"]}], properties:["createDirectory","showOverwriteConfirmation"]
          });
          if (choice.canceled || !choice.filePath) { submit.disabled = false; return; }
          await require("node:fs/promises").writeFile(choice.filePath, input.value, "utf8");
          new Notice("SQL сохранён: " + choice.filePath);
        }
        this.close();
      } catch (err) { message.textContent = err.message; submit.disabled = false; }
    };
  }
}
module.exports = { SqlDialog };
