"use strict";

const { WIDTH, HEAD, ROW, accentColor, cardOrder, positions, domainPalette } = require("./layout");
const { domainOf } = require("./names");
const { uniqueColumns } = require("./schema");
const { formatIndex, primaryColumns } = require("./indexes");
const { endpointColumns, relationViews, wireGeometry } = require("./wires");

const PADDING = 40;
const FALLBACK_FONT = "system-ui, sans-serif";
const FALLBACK_MONO = "ui-monospace, monospace";
const escapeXML = value => String(value).replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]/g, "\ufffd")
  .replace(/[&<>"']/g, char => ({ "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&apos;" })[char]);
function rect(x,y,width,height,fill,extra = "") {
  return `<rect x="${x}" y="${y}" width="${width}" height="${height}" fill="${escapeXML(fill)}"${extra}/>`;
}
function wrap(value, width, measure) {
  const lines = [];
  for (const paragraph of value.split("\n")) {
    let line = "";
    for (const word of paragraph.match(/\S+|\s+/gu) ?? []) {
      if (line && measure(line + word, 13) > width) {
        lines.push(line.trimEnd()); line = "";
        if (!word.trim()) continue;
      }
      for (const char of word) {
        if (line && measure(line + char, 13) > width) { lines.push(line); line = ""; }
        line += char;
      }
    }
    lines.push(line);
  }
  return lines;
}

function buildSnapshot(doc, layout, style, view = {}) {
  const {
    background, card, border, text, muted, dark, font = FALLBACK_FONT, mono = FALLBACK_MONO,
    measure = (value, size) => [...value].length * size * 0.7
  } = style;
  const relations = relationViews(doc, layout, uniqueColumns(doc));
  const domains = domainPalette(doc,layout);
  const foreign = new Set(relations.flatMap(({ child }) => endpointColumns(child).map(column => JSON.stringify([child.table,column]))));
  const label = (value,x,y,size,extra = "") =>
    `<text x="${x}" y="${y}" font-size="${size}"${extra}>${escapeXML(value)}</text>`;
  const subdued = ` fill="${escapeXML(muted)}"`;
  const code = subdued + ` font-family="${escapeXML(mono)}"`;
  const bold = ' font-weight="600"';
  const cards = new Map();
  const sizes = [];
  for (const table of doc.tables) {
    const starts = view.starts?.get(table.name);
    const firstColumn = starts?.columns ?? 0;
    const firstIndex = starts?.indexes ?? 0;
    const columns = table.columns.slice(firstColumn, firstColumn + layout.limits.columns);
    const indexes = table.indexes.slice(firstIndex, firstIndex + layout.limits.indexes);
    const hiddenColumns = table.columns.length > columns.length;
    const hiddenIndexes = table.indexes.length > indexes.length;
    const pk = primaryColumns(table);
    const fields = columns.map(col => {
      const keys = new Set(col.attrs.map(a => a.key));
      const flags = [pk.includes(col.name) && "PK", (keys.has("fk") || foreign.has(JSON.stringify([table.name,col.name]))) && "FK",
        keys.has("unique") && "UQ"].filter(Boolean).join(" ");
      const required = keys.has("not null") || keys.has("increment") || /^(small|big)?serial$/i.test(col.type) ||
        (pk.includes(col.name) && !keys.has("null"));
      return { col, flags, required };
    });
    let nameWidth = 80, typeWidth = 60;
    let width = Math.max(WIDTH, 24 + measure(table.name,14,true));
    if (table.note) width = Math.max(width, 24 + measure(table.note.text,11));
    for (const { col, flags } of fields) {
      nameWidth = Math.max(nameWidth, measure(col.name,13) + (flags ? measure(flags,10,true) + 10 : 0));
      typeWidth = Math.max(typeWidth, measure(col.type,11,false,true));
      if (col.note) width = Math.max(width, 24 + measure(col.note.text,10));
    }
    const indexLabels = indexes.map(i => (i.primary ? "PK  " : i.unique ? "UX  " : "") + formatIndex(i));
    for (const value of indexLabels) width = Math.max(width, 24 + measure(value,11,false,true));
    width = Math.ceil(Math.max(width, nameWidth + typeWidth + 112));
    const header = HEAD + (table.note ? 10 : 0);
    let y = header;
    const rowY = new Map();
    const body = [label(table.name,12,25,14,bold)];
    if (table.note) body.push(label(table.note.text,12,42,11,subdued));
    for (const { col, flags, required } of fields) {
      rowY.set(col.name, y + ROW / 2);
      body.push(rect(0,y,width,1,border));
      if (flags) body.push(label(flags,12,y+20,10,bold));
      body.push(label(col.name,12 + (flags ? measure(flags,10,true)+10 : 0),y+20,13));
      body.push(label(col.type,26+nameWidth,y+20,11,code));
      body.push(label(required ? "NOT NULL" : "NULL",38+nameWidth+typeWidth,y+20,10,code));
      if (col.note) body.push(label(col.note.text,12,y+36,10,subdued));
      y += ROW + (col.note ? 16 : 0);
    }
    const columnsBottom = y;
    if (hiddenColumns) {
      body.push(label(`Колонки ${firstColumn+1}–${firstColumn+columns.length} из ${table.columns.length}`,12,y+16,10,subdued));
      y += 24;
    }
    if (indexes.length) {
      body.push(rect(0,y,width,1,border), label("Индексы",12,y+17,11,bold));
      y += 23;
      for (const value of indexLabels) {
        body.push(label(value,12,y+15,11,code)); y += 22;
      }
      if (hiddenIndexes) {
        body.push(label(`Индексы ${firstIndex+1}–${firstIndex+indexes.length} из ${table.indexes.length}`,12,y+14,10,subdued));
        y += 19;
      }
    }
    const height = y + 8;
    cards.set("table:" + table.name, { key:table.name, width, height, header, body,
      endpoint: column => rowY.get(column) ?? (table.columns.findIndex(c => c.name === column) < firstColumn ? header : columnsBottom) });
    sizes.push({ width, height });
  }
  for (const note of doc.notes) {
    const width = WIDTH;
    const header = note.title ? HEAD : 0;
    let y = header;
    const body = [];
    if (note.title) {
      const title = wrap(note.title,width-24,value => measure(value,14,true));
      title.forEach((value,i) => body.push(label(value,12,23+i*17,14,bold)));
      y += (title.length-1)*17;
    }
    const noteHeader = y;
    y += 12;
    for (const value of wrap(note.body,width-24,measure)) {
      body.push(label(value,12,y+13,13,' xml:space="preserve"')); y += 19;
    }
    const height = Math.max(55,y+8);
    cards.set("note:" + note.id, { key:note, width, height, header:noteHeader, body, sticky:true });
    sizes.push({ width, height });
  }
  const placement = positions(doc, layout, sizes);
  let left = 0, top = 0, right = 0, bottom = 0;
  const include = (x,y) => {
    left = Math.min(left,x); top = Math.min(top,y);
    right = Math.max(right,x); bottom = Math.max(bottom,y);
  };
  for (const item of cards.values()) {
    Object.assign(item, view.positions?.get(item.key) ?? placement.get(item.key));
    item.color = accentColor(item.color,dark);
    include(item.x,item.y); include(item.x+item.width,item.y+item.height);
  }
  const paths = [];
  for (const { ref, child, one, settings } of relations) {
    const from = cards.get("table:" + ref.from.table), to = cards.get("table:" + ref.to.table);
    const anchor = (card,end) => {
      const columns = endpointColumns(end);
      return card.y + columns.reduce((sum,column) => sum+card.endpoint(column),0)/columns.length;
    };
    const { path, tip } = wireGeometry(from,to,anchor(from,ref.from),anchor(to,ref.to),
      settings?.via,one ? null : child === ref.from);
    for (const d of tip ? [path,tip] : [path]) {
      // A Bézier segment lies within the bounds of its control points.
      const coordinates = d.match(/-?\d+(?:\.\d+)?(?:e[+-]?\d+)?/gi).map(Number);
      for (let i = 0; i < coordinates.length; i += 2) include(coordinates[i],coordinates[i+1]);
      paths.push(`<path d="${d}" stroke="${escapeXML(from.color)}"/>`);
    }
  }
  const x = Math.floor(left)-PADDING, y = Math.floor(top)-PADDING;
  const width = Math.ceil(right)+PADDING-x, height = Math.ceil(bottom)+PADDING-y;
  const objects = cardOrder(doc,layout.stack).map(id => {
    const item = cards.get(id);
    const { width:w, height:h, color } = item;
    const domainColor = !item.sticky && domains.get(domainOf(item.key));
    const headerColor = domainColor ? accentColor(domainColor,dark) : color;
    return [
      `<g data-kind="${item.sticky ? "note" : "table"}" transform="translate(${item.x} ${item.y})">`,
      rect(0,0,w,h,card,` rx="9" stroke="${escapeXML(border)}"`),
      item.sticky ? rect(0,0,w,h,color,' rx="9" fill-opacity=".16"') : "",
      item.header ? rect(0,0,w,item.header,headerColor,' rx="9" fill-opacity=".18"') : "",
      item.header ? rect(5,0,w-10,3,headerColor,' rx="1.5"') : "",
      ...item.body, "</g>"
    ].join("\n");
  });
  const svg = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="${x} ${y} ${width} ${height}" font-family="${escapeXML(font)}" fill="${escapeXML(text)}">`,
    rect(x,y,width,height,background),
    '<g fill="none" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">',
    ...paths, "</g>", ...objects, "</svg>"
  ].join("\n");
  return { svg, width, height };
}

module.exports = { buildSnapshot };
