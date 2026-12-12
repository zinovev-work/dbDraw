"use strict";

const { Plugin, ItemView, Modal, Notice, Menu, MarkdownRenderChild, MarkdownView, TFile, TFolder, normalizePath, addIcon, removeIcon } = require("obsidian");
const { parseNote } = require("./schema");
const { decodeLayout, readLimits, domainsEnabled } = require("./layout");
const { renderCanvas, element, button } = require("./canvas");
const { moveLayout, layoutPath, readPair, derive, same, writePair } = require("./storage");
const { formatIndex, parseIndexInput, validateIndex, primaryColumns } = require("./indexes");
const { writeName, domainOf, assignDomain, parseColumns } = require("./names");
const { SqlDialog } = require("./sql-dialog");
const { snapshotData } = require("./snapshot-desktop");
const { saveFile } = require("./save-file");
const {ToolsDialog, report} = require("./tools-dialog");
const VIEW = "dbdraw-editor";
const DB_ICON = "dbdraw-monogram";
const DOTS_KEY = "dbdraw-show-dots";

class NameDialog extends Modal {
  constructor(plugin) { super(plugin.app); this.plugin = plugin; }
  onOpen() {
    this.setTitle("Создать схему БД");
    const form = element(this.contentEl, "form", "dbd-form");
    const label = element(form, "label", "", "Имя заметки");
    const input = element(label, "input", "");
    input.placeholder = "Заказы"; input.required = true; input.focus();
    const folder = element(element(form, "label", "", "Папка в хранилище"), "select");
    element(folder, "option", "", "/ (корень хранилища)").value = "";
    const paths = this.app.vault.getAllLoadedFiles().filter(f => f instanceof TFolder && !f.isRoot()).map(f => f.path);
    for (const path of paths.sort((a,b) => a.localeCompare(b))) element(folder, "option", "", path).value = path;
    const parent = this.app.fileManager.getNewFileParent(this.app.workspace.getActiveFile()?.path || "");
    folder.value = parent.isRoot() ? "" : parent.path;
    const message = element(form, "div", "dbd-message");
    message.setAttribute("role", "alert");
    const submit = element(form, "button", "mod-cta", "Создать"); submit.type = "submit";
    form.onsubmit = async event => {
      event.preventDefault();
      if (submit.disabled) return;
      const name = input.value.trim().replace(/\.md$/i, "");
      if (!name || /[\\/:*?"<>|\x00-\x1f]/.test(name) || /^\.+$/.test(name)) {
        message.textContent = "Введите имя файла без разделителей пути."; return;
      }
      submit.disabled = true;
      try {
        const path = normalizePath((folder.value ? folder.value + "/" : "") + name + ".md");
        if (this.app.vault.getAbstractFileByPath(path)) throw Error("Такой файл уже существует. Выберите другое имя.");
        const file = await this.app.vault.create(path, "\x60\x60\x60dbml\n\x60\x60\x60\n");
        this.close();
        try { await this.plugin.openDiagram(file); }
        catch (err) { new Notice("Заметка создана. Не удалось открыть редактор: " + err.message); }
      } catch (err) { message.textContent = err.message; submit.disabled = false; }
    };
  }
  onClose() { this.contentEl.replaceChildren(); }
}

class CommentDialog extends Modal {
  constructor(app, target, value, save) {
    super(app);
    this.target = target; this.value = value; this.save = save;
  }
  onOpen() {
    this.setTitle("Комментарий");
    const form = element(this.contentEl, "form", "dbd-form");
    const label = element(form, "label", "", this.target);
    const input = element(label, "input");
    input.value = this.value;
    const submit = element(form, "button", "mod-cta", "Сохранить");
    submit.type = "submit";
    form.onsubmit = e => {
      e.preventDefault();
      const text = input.value.trim();
      this.close();
      if (text !== this.value) this.save(text);
    };
    input.focus();
  }
}

class DefaultDialog extends Modal {
  constructor(app, target, value, save) {
    super(app);
    Object.assign(this, { target, value, save });
  }
  onOpen() {
    this.setTitle("Значение по умолчанию · " + this.target);
    const form = element(this.contentEl, "form", "dbd-form");
    const input = element(element(form, "label", "", "DEFAULT"), "input");
    input.value = this.value;
    input.placeholder = "'active', 0, true, current_timestamp";
    element(form, "small", "", "Допустимы: 'текст', число, true, false, null или current_timestamp. Оставьте пустым, чтобы убрать.");
    const message = element(form, "div", "dbd-message");
    message.setAttribute("role", "alert");
    element(form, "button", "mod-cta", "Сохранить").type = "submit";
    form.onsubmit = e => {
      e.preventDefault();
      const value = input.value.trim();
      if (value && !/^('(?:\\.|[^'\\])*'|-?\d+(?:\.\d+)?|true|false|null|current_timestamp)$/i.test(value)) {
        message.textContent = "Проверьте формат DEFAULT.";
        return;
      }
      this.close();
      if (value !== this.value) this.save(value);
    };
    input.focus();
    input.select();
  }
}

class IndexDialog extends Modal {
  constructor(app, table, index, save) {
    super(app);
    Object.assign(this, { table, index, save });
  }
  onOpen() {
    this.setTitle((this.index ? "Изменить индекс" : "Добавить индекс") + " · " + this.table.name);
    const form = element(this.contentEl, "form", "dbd-form");
    const input = element(element(form, "label", "", "Имя индекса и колонки по порядку"), "input");
    input.placeholder = "index_name=column1,column2";
    input.value = this.index ? formatIndex(this.index) : "";
    element(form, "small", "", "Колонки таблицы: " + this.table.columns.map(c => writeName(c.name)).join(", "));
    const label = element(form, "label", "dbd-checkbox");
    const unique = element(label, "input");
    unique.type = "checkbox"; unique.checked = !!this.index?.unique;
    element(label, "span", "", "Уникальный индекс (UX)");
    const message = element(form, "div", "dbd-message");
    message.setAttribute("role","alert");
    const submit = element(form, "button", "mod-cta", "Сохранить"); submit.type = "submit";
    form.onsubmit = e => {
      e.preventDefault();
      try {
        const index = parseIndexInput(input.value, unique.checked);
        validateIndex(this.table, index, this.index);
        this.save(index); this.close();
      } catch (err) { message.textContent = err.message; }
    };
    input.focus();
  }
}

class CanvasPropertiesDialog extends Modal {
  constructor(app, limits, domainColoring, domainZones, notation, save) {
    super(app);
    Object.assign(this, { limits, domainColoring, domainZones, notation, save });
  }
  onOpen() {
    this.setTitle("Свойства холста");
    const form = element(this.contentEl, "form", "dbd-form");
    const count = (label, value) => {
      const input = element(element(form, "label", "", label), "input");
      input.type = "number"; input.min = "1"; input.step = "1"; input.required = true;
      input.value = String(value);
      return input;
    };
    const columns = count("Максимум видимых колонок", this.limits.columns);
    const indexes = count("Максимум видимых индексов", this.limits.indexes);
    const notationSelect = element(element(form, "label", "", "Отображение связей"), "select");
    for (const [val, txt] of [["arrows", "Стрелки (1 → N)"], ["crowsfoot", "Воронья лапка (Crow's Foot)"]]) {
      element(notationSelect, "option", "", txt).value = val;
    }
    notationSelect.value = this.notation;
    const label = element(form, "label", "dbd-checkbox");
    const domain = element(label, "input");
    domain.type = "checkbox"; domain.checked = this.domainColoring;
    element(label, "span", "", "Раскрашивать по домену");
    const zoneLabel = element(form, "label", "dbd-checkbox");
    const zones = element(zoneLabel, "input");
    zones.type = "checkbox"; zones.checked = this.domainZones;
    element(zoneLabel, "span", "", "Показывать зоны доменов");
    const message = element(form, "div", "dbd-message");
    message.setAttribute("role", "alert");
    element(form, "button", "mod-cta", "Сохранить").type = "submit";
    form.onsubmit = e => {
      e.preventDefault();
      try {
        const limits = readLimits({ columns:Number(columns.value), indexes:Number(indexes.value) });
        const domainColoring = domain.checked === this.domainColoring ? undefined : domain.checked;
        const domainZones = zones.checked === this.domainZones ? undefined : zones.checked;
        const notation = notationSelect.value === this.notation ? undefined : notationSelect.value;
        this.save({ kind:"layout", limits, domainColoring, domainZones, notation });
        this.close();
      } catch (error) { message.textContent = error.message; }
    };
    columns.focus();
  }
}

class DomainDialog extends Modal {
  constructor(app, model, table, save) {
    super(app);
    Object.assign(this, { model, table, save });
  }
  onOpen() {
    this.setTitle("Назначить домен · " + this.table);
    const form = element(this.contentEl, "form", "dbd-form");
    const input = element(element(form, "label", "", "Имя домена"), "input");
    const domain = domainOf(this.table);
    input.value = domain ? writeName(domain) : "";
    element(form, "small", "", "Оставьте поле пустым, чтобы убрать текущий префикс.");
    const message = element(form, "div", "dbd-message");
    message.setAttribute("role","alert");
    element(form, "button", "mod-cta", "Сохранить").type = "submit";
    form.onsubmit = event => {
      event.preventDefault();
      try {
        const name = assignDomain(this.table,input.value);
        if (name !== this.table) {
          if (this.model.tables.some(table => table.name === name)) throw Error("Имя таблицы уже занято.");
          this.save(name);
        }
        this.close();
      } catch (error) { message.textContent = error.message; }
    };
    input.focus();
    input.select();
  }
}

class KeyDialog extends Modal {
  constructor(app, model, name, save, foreign) {
    super(app);
    Object.assign(this,{ model,name,save,foreign });
  }
  onOpen() {
    const table = this.model.tables.find(t => t.name === this.name);
    this.setTitle((this.foreign ? "Составная связь" : "Первичный ключ") + " · " + table.name);
    const form = element(this.contentEl,"form","dbd-form");
    const fields = (label,owner) => {
      const input = element(element(form,"label","",label),"input");
      input.placeholder = "column_1, column_2";
      const hint = element(form,"small","");
      const describe = table => { hint.textContent = table.columns.map(col => writeName(col.name)).join(", "); };
      describe(owner);
      return { input,describe };
    };
    const left = fields(this.foreign ? "Колонки внешнего ключа" : "Колонки первичного ключа по порядку",table);
    let target, right;
    if (this.foreign) {
      target = element(element(form,"label","","Родительская таблица"),"select");
      for (const table of this.model.tables) element(target,"option","",table.name).value = table.name;
      target.value = this.model.tables.find(t => t !== table)?.name ?? table.name;
      const owner = () => this.model.tables.find(t => t.name === target.value);
      right = fields("Колонки родительского ключа в соответствующем порядке",owner());
      target.onchange = () => right.describe(owner());
    } else {
      left.input.value = primaryColumns(table).map(column => writeName(column)).join(", ");
      element(form,"small","","Оставьте поле пустым, чтобы удалить первичный ключ.");
    }
    const message = element(form,"div","dbd-message");
    message.setAttribute("role","alert");
    element(form,"button","mod-cta","Сохранить").type = "submit";
    const checked = (owner,value) => {
      const list = parseColumns(value);
      if (new Set(list).size !== list.length) throw Error("Колонки ключа не должны повторяться.");
      for (const name of list) if (!owner.columns.some(col => col.name === name)) {
        throw Error("Нет колонки " + owner.name + "." + name + ".");
      }
      return list;
    };
    form.onsubmit = event => {
      event.preventDefault();
      try {
        const columns = left.input.value.trim() ? checked(table,left.input.value) : [];
        if (!this.foreign) this.save({ kind:"setPrimary", table:table.name, columns });
        else {
          const owner = this.model.tables.find(t => t.name === target.value);
          const targetColumns = checked(owner,right.input.value);
          if (columns.length < 2 || columns.length !== targetColumns.length) {
            throw Error("Выберите не менее двух колонок с каждой стороны. Их количество должно совпадать.");
          }
          this.save({ kind:"link", table:table.name, column:columns[0], columns, exactDirection:true,
            targetTable:owner.name, targetColumn:targetColumns[0], targetColumns });
        }
        this.close();
      } catch (error) { message.textContent = error.message; }
    };
    left.input.focus();
  }
}

class ArrangeDialog extends Modal {
  constructor(app, count, apply) {
    super(app);
    this.count = count;
    this.apply = apply;
  }
  onOpen() {
    this.setTitle("Упорядочить схему?");
    element(this.contentEl, "p", "", `Новые позиции получат карточки (${this.count}). Действие можно отменить.`);
    const actions = element(this.contentEl, "div", "modal-button-container");
    element(actions, "button", "mod-cta", "Упорядочить").onclick = () => { this.close(); this.apply(); };
    const cancel = element(actions, "button", "", "Отмена");
    cancel.onclick = () => this.close();
    cancel.focus();
  }
}

class Surface {
  constructor(plugin, el, preview) {
    this.plugin = plugin; this.el = el; this.preview = preview;
    this.history = []; this.redoHistory = []; this.revision = 0; this.camera = { x: 0, y: 0, z: 1 };
    this.scroll = new Map();
    this.problemPanel = { open:false };
    this.filter = {};
    this.viewState = { lod: "full" };
  }
  attach(path) {
    if (path !== this.path) {
      this.history = []; this.redoHistory = []; this.snapshot = null;
      this.snapshotView = null;
      this.camera = { x: 0, y: 0, z: 1 };
      this.scroll = new Map();
      this.problemPanel = { open:false };
      this.filter = {};
      this.viewState = { lod: "full" };
    }
    this.path = path;
    this.plugin.surfaces.add(this);
    return this.refresh();
  }
  detach() {
    this.revision++; this.plugin.surfaces.delete(this); this.dispose?.();
  }
  updateDots() {
    const show = this.plugin.showDots;
    this.el.dataset.dbdDots = show ? "on" : "off";
    this.el.querySelector(".dbd-dots-toggle")?.setAttribute("aria-pressed", String(show));
  }
  async refresh(focus, force = false) {
    const id = ++this.revision;
    const file = this.plugin.app.vault.getAbstractFileByPath(this.path);
    try {
      if (!(file instanceof TFile)) throw Error("Файл схемы не найден.");
      let snap = await readPair(this.plugin.app.vault, file);
      if (id !== this.revision) return;
      if (!force && !focus && this.snapshot && same(this.snapshot, snap)) return;
      if (this.history.length && !same(this.history.at(-1).after, snap)) {
        this.history = []; this.redoHistory = [];
      }
      const initial = !this.snapshot;
      this.snapshot = snap;
      const doc = this.doc?.text === snap.text ? this.doc : parseNote(snap.text);
      this.doc = doc;
      const layout = decodeLayout(snap.raw);
      this.dispose?.();
      // A blur and the following click can both belong to this render before the first write finishes.
      let editBase = snap;
      this.dispose = renderCanvas(this.el, { doc, layout, camera: this.camera, scroll: this.scroll, title: file.basename, initial, focus,
        problemPanel: this.problemPanel,
        filter: this.filter,
        viewState: this.viewState,
        setSnapshotView: read => { this.snapshotView = read; },
        onSnapshot: format => this.exportSnapshot(format),
        onCopySnapshot: format => this.copySnapshot(format),
        canUndo: !!this.history.length, onUndo: () => this.undo(),
        canRedo: !!this.redoHistory.length, onRedo: () => this.redo(),
        onToggleDots: () => this.plugin.toggleDots(),
        onOpen: () => this.plugin.openDiagram(file), onSource: () => this.plugin.source(file, doc.block.open.n),
        onEdit: this.preview ? null : (op, p, f, stickyText) => {
          editBase = this.edit(op, p, f, editBase, stickyText);
        },
        onArrange: plan => {
          const path = file.path, before = editBase;
          const apply = () => this.plugin.enqueue(async () => {
            if (this.path !== path || !this.plugin.surfaces.has(this)) throw Error("Откройте исходную схему.");
            const after = derive(before, { kind:"layout", arrangement:plan }, undefined, doc);
            await this.saveEdit(before,after,{ fit:true });
            if (plan.cut.length) {
              const edges = plan.cut.map(({ from,to }) => from + " → " + to).join(", ");
              new Notice("Для расчёта слоёв пропущены связи в циклах. " + edges);
            }
          },this);
          if (plan.confirm) new ArrangeDialog(this.plugin.app,plan.tables.length+plan.notes.length,apply).open();
          else apply();
        },
        onProperties: save => {
          const path = file.path;
          new CanvasPropertiesDialog(this.plugin.app, layout.limits, domainsEnabled(doc,layout), layout.domainZones, layout.notation, op => {
            if (this.path === path && this.plugin.surfaces.has(this)) save(op);
          }).open();
        },
        onDefault: (target, current) => {
          const label = target.table + "." + target.column;
          const before = editBase;
          new DefaultDialog(this.plugin.app, label, current, value => {
            if (this.path === file.path) this.edit({ kind: "setDefault", ...target, value }, null, null, before);
          }).open();
        },
        onDomain: (table, save) => {
          const path = file.path;
          new DomainDialog(this.plugin.app, doc, table, name => {
            if (this.path === path && this.plugin.surfaces.has(this)) save(name);
          }).open();
        },
        onComposite: (table,save) => this.keyDialog(file.path,doc,table,save,true),
        onPrimary: (table,save) => this.keyDialog(file.path,doc,table,save,false),
        onFocusSticky: (noteId, field) => {
          const path = file.path;
          this.plugin.enqueue(async () => {
            if (this.path === path && this.plugin.surfaces.has(this)) await this.refresh({noteId, field}, true);
          }, this);
        },
        redraw: () => this.refresh(null,true),
        notify: message => new Notice(message),
        ask: (title,fields,run) => new ToolsDialog(this.plugin.app,title,fields,run).open(),
        report: (kind,showDiff) => report(this.plugin.app,file,doc,kind,showDiff),
        onSQL: importing => {
          const path = file.path;
          new SqlDialog(this.plugin.app, doc, file, importing, text => {
            const action = this.plugin.queue.then(async () => {
              if (this.path !== path || !this.plugin.surfaces.has(this)) throw Error("Откройте исходную схему.");
              await this.saveEdit(snap, { text, raw:snap.raw });
            });
            this.plugin.queue = action.catch(() => {});
            return action;
          }).open();
        },
        onIndex: (table, previous) => {
          new IndexDialog(this.plugin.app, table, previous, index => {
            if (this.path === file.path) this.edit({ kind:previous ? "editIndex" : "addIndex", table:table.name,
              previous:previous?.name, index }, null, null, snap);
          }).open();
        },
        onComment: (target, current) => {
          const label = target.column === undefined ? target.table : target.table + "." + target.column;
          const before = editBase;
          new CommentDialog(this.plugin.app, label, current, text => {
            if (this.path === file.path) this.edit({ kind: "setNote", ...target, text }, null, null, before);
          }).open();
        },
        onMenu: (event, choices) => {
          const menu = new Menu();
          for (const [title, action, color, checked] of choices) menu.addItem(item => {
            item.setTitle(title).onClick(action);
            if (color) item.setIcon("palette");
            if (checked !== undefined) item.setChecked(checked);
          });
          menu.showAtMouseEvent(event);
        } });
      this.moved = (before,after)=>{
        if (!this.plugin.surfaces.has(this) || !same(before,snap) || !same(editBase,after) ||
            !this.dispose.move?.(decodeLayout(after.raw))) return false;
        snap=after;
        this.snapshot=after;
        return true;
      };
      this.updateDots();
    } catch (err) {
      if (id !== this.revision) return;
      this.snapshot = null;
      this.snapshotView = null;
      this.dispose?.(); this.el.replaceChildren();
      const box = element(this.el, "div", "dbd-error");
      element(box, "strong", "", "Не удалось открыть схему");
      element(box, "p", "", err.message);
      if (file) button(box, "", "Открыть исходный текст", "Открыть исходный текст",
        () => this.plugin.source(file, err.line || 1));
    }
  }
  keyDialog(path,doc,table,save,foreign) {
    new KeyDialog(this.plugin.app,doc,table,op => {
      if (this.path === path && this.plugin.surfaces.has(this)) save(op);
    },foreign).open();
  }
  async exportSnapshot(format) {
    const path = this.path;
    try {
      await this.plugin.queue;
      const file = this.plugin.app.vault.getAbstractFileByPath(path);
      if (!(file instanceof TFile) || this.path !== path || !this.plugin.surfaces.has(this)) return;
      await this.refresh();
      const view = this.snapshotView?.();
      if (!view || this.path !== path) return;
      const data = await snapshotData(view.doc,view.layout,view.host,view,format);
      const now = new Date();
      const date = [now.getFullYear(), now.getMonth()+1, now.getDate()].map(n => String(n).padStart(2,"0")).join("-");
      const suggested = path.replace(/\.md$/i,"") + "-" + date + "." + format;
      const saved = await saveFile(this.plugin.app,view.host.ownerDocument.defaultView,suggested,format,data);
      if (saved) new Notice(format.toUpperCase() + " сохранён: " + saved);
    } catch (error) { new Notice("Не удалось экспортировать схему. " + error.message); }
  }
  async copySnapshot(format) {
    const path = this.path;
    try {
      await this.plugin.queue;
      const file = this.plugin.app.vault.getAbstractFileByPath(path);
      if (!(file instanceof TFile) || this.path !== path || !this.plugin.surfaces.has(this)) return;
      await this.refresh();
      const view = this.snapshotView?.();
      if (!view || this.path !== path) return;
      const data = await snapshotData(view.doc, view.layout, view.host, view, format);
      const win = view.host.ownerDocument.defaultView;
      if (format === "svg") await win.navigator.clipboard.writeText(data);
      else await win.navigator.clipboard.write([new win.ClipboardItem({ "image/png": new win.Blob([data], { type: "image/png" }) })]);
      new Notice(format.toUpperCase() + " скопирован в буфер обмена");
    } catch (error) { new Notice("Не удалось скопировать схему. " + error.message); }
  }
  edit(op, position, focus, before = this.snapshot, stickyText) {
    const path = this.path;
    let after;
    try {
      const base = stickyText ? derive(before, stickyText, undefined, this.doc) : before;
      after = derive(base, op, position, this.doc);
    } catch (err) { new Notice(err.message); return before; }
    this.plugin.enqueue(async () => {
      if (this.path !== path) throw Error("Открыта другая схема.");
      const moved=op.kind==="layout" && !stickyText && !focus &&
        ((position && position.color===undefined && op.table) || op.arrangement);
      await this.saveEdit(before, after, focus, moved);
    }, this);
    return after;
  }
  async saveEdit(before, after, focus, moved=false) {
    if (same(before, after)) return;
    await this.commit(before, after);
    this.history.push({ before, after });
    if (this.history.length > 64) this.history.shift();
    this.redoHistory = [];
    if (moved && this.moved?.(before,after)) return;
    await this.refresh(focus, true);
  }
  undo() {
    const step = this.history.at(-1);
    if (!step) return;
    const path = this.path;
    this.plugin.enqueue(async () => {
      if (this.path !== path) throw Error("Открыта другая схема.");
      await this.commit(step.after, step.before);
      this.history.pop();
      this.redoHistory.push(step);
      await this.refresh(null, true);
    }, this);
  }
  redo() {
    const step = this.redoHistory.at(-1);
    if (!step) return;
    const path = this.path;
    this.plugin.enqueue(async () => {
      if (this.path !== path) throw Error("Открыта другая схема.");
      await this.commit(step.before, step.after);
      this.redoHistory.pop();
      this.history.push(step);
      await this.refresh(null, true);
    }, this);
  }
  async commit(before, after) {
    const { app } = this.plugin;
    const file = app.vault.getAbstractFileByPath(this.path);
    if (!(file instanceof TFile)) throw Error("Заметка была перемещена или удалена.");
    await writePair(app.vault, file, before, after, expected => {
      for (const leaf of app.workspace.getLeavesOfType("markdown")) {
        const v = leaf.view;
        if (v instanceof MarkdownView && v.file?.path === file.path && v.getMode() === "source" &&
            v.editor.getValue().replace(/\r\n/g,"\n") !== expected.replace(/\r\n/g,"\n")) {
          throw Error("В текстовом редакторе есть изменения. Подождите сохранения и повторите действие.");
        }
      }
    });
  }
}
class DiagramView extends ItemView {
  constructor(leaf, plugin) {
    super(leaf); this.plugin = plugin;
    this.surface = new Surface(plugin, this.contentEl, false);
  }
  getViewType() { return VIEW; }
  getDisplayText() { return this.surface?.path?.split("/").at(-1).replace(/\.md$/i, "") || "dbDraw"; }
  getIcon() { return DB_ICON; }
  getState() { return { file: this.surface.path }; }
  async setState(state, result) {
    await super.setState(state, result);
    if (state.file) await this.surface.attach(state.file);
  }
  async onOpen() { this.contentEl.classList.add("dbd-view"); }
  async onClose() { this.surface.detach(); }
}
class Preview extends MarkdownRenderChild {
  constructor(plugin, el, path) {
    super(el); this.path = path; this.surface = new Surface(plugin, el, true);
  }
  onload() { this.surface.attach(this.path); }
  onunload() { this.surface.detach(); }
}
module.exports = class DbDraw extends Plugin {
  onload() {
    this.surfaces = new Set(); this.queue = Promise.resolve();
    if (this.app.loadLocalStorage) this.showDots = this.app.loadLocalStorage(DOTS_KEY) !== false;
    else {
      this.dotsKey = DOTS_KEY + ":" + this.app.vault.adapter.getBasePath();
      this.showDots = window.localStorage.getItem(this.dotsKey) !== "false";
    }
    this.pending = new Set();
    addIcon(DB_ICON, '<g fill="none" stroke="currentColor" stroke-width="7" stroke-linejoin="round"><rect x="5" y="13" width="90" height="74" rx="13"/><path d="M20 32h7c19 0 19 36 0 36h-7z M57 32h10c15 0 15 17 0 17H57z M57 49h12c15 0 15 19 0 19H57z"/></g>');
    this.register(() => removeIcon(DB_ICON));
    this.registerView(VIEW, leaf => new DiagramView(leaf, this));
    const createDiagram = () => new NameDialog(this).open();
    this.addRibbonIcon(DB_ICON, "dbDraw: Создать схему БД", createDiagram);
    this.addCommand({ id: "create", name: "Создать схему БД", callback: createDiagram });
    for (const format of ["png","svg"]) this.addCommand({
      id:"export-" + format, name:"Экспортировать " + format.toUpperCase(),
      checkCallback: checking => {
        const view = this.app.workspace.getActiveViewOfType(DiagramView);
        const note = this.app.workspace.getActiveViewOfType(MarkdownView);
        const surface = view?.surface ?? [...this.surfaces].find(s =>
          s.preview && note?.file?.path === s.path && note.contentEl.contains(s.el));
        if (!surface?.snapshotView) return false;
        if (!checking) surface.exportSnapshot(format);
        return true;
      }
    });
    this.addCommand({ id: "open", name: "Открыть схему текущей заметки", checkCallback: checking => {
      const file = this.app.workspace.getActiveFile();
      if (file?.extension !== "md") return false;
      if (!checking) this.openDiagram(file);
      return true;
    } });
    this.registerMarkdownCodeBlockProcessor("dbml", (_source, el, ctx) => {
      ctx.addChild(new Preview(this, el, ctx.sourcePath));
    });
    for (const event of ["create", "modify", "delete"]) {
      this.registerEvent(this.app.vault.on(event, file => this.changed(file.path)));
    }
    this.registerEvent(this.app.vault.on("rename", (file, old) => {
      for (const s of this.surfaces) if (s.path === old) s.path = file.path;
      const path = file.path;
      if (file instanceof TFile && /\.md$/i.test(old)) {
        this.queue = this.queue.then(() => moveLayout(this.app.vault, old, path))
          .catch(err => { new Notice(err.message); });
      }
      this.changed(old); this.changed(path);
    }));
    this.register(() => clearTimeout(this.timer));
  }
  toggleDots() {
    this.showDots = !this.showDots;
    if (this.dotsKey) window.localStorage.setItem(this.dotsKey, String(this.showDots));
    else this.app.saveLocalStorage(DOTS_KEY, this.showDots);
    for (const surface of this.surfaces) surface.updateDots();
  }
  changed(path) {
    this.pending.add(path);
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      const paths = this.pending; this.pending = new Set();
      this.queue.then(() => {
        for (const s of this.surfaces) if (paths.has(s.path) || paths.has(layoutPath(s.path))) s.refresh();
      });
    }, 80);
  }
  enqueue(action, surface) {
    this.queue = this.queue.then(action).catch(async err => {
      new Notice(err.message);
      if (this.surfaces.has(surface)) await surface.refresh(null, true);
    });
    return this.queue;
  }
  async openDiagram(file) {
    const ws = this.app.workspace;
    const existing = ws.getLeavesOfType(VIEW).find(leaf => leaf.getViewState().state?.file === file.path);
    if (existing) { await ws.revealLeaf(existing); return; }
    const leaf = ws.getLeaf("tab");
    await leaf.setViewState({ type: VIEW, active: true, state: { file: file.path } });
    await ws.revealLeaf(leaf);
  }
  async source(file, line) {
    const leaf = this.app.workspace.getLeaf("tab");
    await leaf.setViewState({ type: "markdown", active: true, state: { file: file.path, mode: "source", source: true } });
    if (leaf.view instanceof MarkdownView) {
      leaf.view.editor.setCursor({ line: Math.max(0,line - 1), ch: 0 });
      leaf.view.editor.focus();
    }
  }
};

