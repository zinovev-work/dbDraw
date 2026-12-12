"use strict";
const { Modal, Notice } = require("obsidian");
const { element } = require("./canvas");
const { previewImport } = require("./sql-import");
const { saveFile } = require("./save-file");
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
    const preview = importing ? element(form, "div", "dbd-import-preview") : null;
    const actions = element(form, "div", "modal-button-container");
    const submit = element(actions, "button", "mod-cta", importing ? "Предпросмотр импорта" : "Сохранить SQL как…");
    submit.type = "submit";
    let copy;
    if (!importing) {
      copy = element(actions, "button", "", "Копировать SQL");
      copy.type = "button";
      copy.onclick = async () => {
        if (!input.value) return;
        await this.contentEl.ownerDocument.defaultView.navigator.clipboard.writeText(input.value);
        new Notice("SQL скопирован в буфер обмена");
      };
    }
    let pending;
    let fileRead = 0;
    function clearPreview() {
      pending = null;
      preview.replaceChildren();
      preview.hidden = true;
      submit.textContent = "Предпросмотр импорта";
      message.textContent = "";
    }
    function showPreview(data) {
      const columns = data.tables.reduce((sum,table) => sum+table.columns.length,0);
      element(preview,"strong","",`Таблиц: ${data.tables.length} · Колонок: ${columns} · Индексов: ${data.indexes.length} · Связей: ${data.references.length}`);
      const list = element(preview,"ul","");
      for (const {name,columns} of data.tables) element(list,"li","",name + " (" + columns.join(", ") + ")");
      for (const {table,name,columns} of data.indexes) element(list,"li","",table + " — " + name + " (" + columns.join(", ") + ")");
      for (const ref of data.references) element(list,"li","",ref);
      preview.hidden = false;
      submit.textContent = "Применить импорт";
    }
    if (importing) {
      clearPreview();
      input.oninput = () => { fileRead++; clearPreview(); };
      dialect.onchange = clearPreview;
      const file = element(element(form, "label", "", "Открыть SQL-файл"), "input");
      file.type = "file"; file.accept = ".sql,text/plain";
      file.onchange = async () => {
        const chosen = file.files[0];
        if (!chosen) return;
        const request = ++fileRead;
        clearPreview();
        try {
          const bytes = new Uint8Array(await chosen.arrayBuffer());
          if (request !== fileRead) return;
          const encoding = bytes[0] === 255 && bytes[1] === 254 ? "utf-16le" : bytes[0] === 254 && bytes[1] === 255 ? "utf-16be" : "utf-8";
          input.value = new TextDecoder(encoding,{fatal:true}).decode(bytes);
          clearPreview();
        } catch {
          if (request === fileRead) message.textContent = "Сохраните файл как UTF-8 или UTF-16 с меткой BOM.";
        }
      };
    } else {
      dialect.onchange = () => {
        try {
          input.value = sqlExport(this.diagram,dialect.value);
          message.textContent = ""; submit.disabled = false;
          if (copy) copy.disabled = false;
        } catch (error) {
          input.value = ""; message.textContent = error.message; submit.disabled = true;
          if (copy) copy.disabled = true;
        }
      };
      dialect.onchange();
    }
    form.onsubmit = async event => {
      event.preventDefault();
      if (submit.disabled) return;
      submit.disabled = true;
      try {
        if (importing) {
          if (pending?.sql !== input.value || pending?.dialect !== dialect.value) {
            clearPreview();
            const data = previewImport(this.diagram,input.value,dialect.value);
            pending = { sql:input.value,dialect:dialect.value,text:data.text };
            showPreview(data);
            submit.disabled = false;
            return;
          }
          await this.apply(pending.text);
        } else {
          const suggested = this.file.path.replace(/\.md$/i,"") + "." + dialect.value + ".sql";
          const path = await saveFile(this.app,this.contentEl.ownerDocument.defaultView,suggested,"sql",input.value);
          if (!path) { submit.disabled = false; return; }
          new Notice("SQL сохранён: " + path);
        }
        this.close();
      } catch (err) { message.textContent = err.message; submit.disabled = false; }
    };
  }
}
module.exports = { SqlDialog };
