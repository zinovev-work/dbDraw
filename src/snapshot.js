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
  const relations = view.hideWires ? [] : relationViews(doc, layout, uniqueColumns(doc));
  const domains = domainPalette(doc,layout);
  const foreign = new Set(relations.flatMap(({ child }) => endpointColumns(child).map(column => JSON.stringify([child.table,column]))));
  const label = (value,x,y,size,extra = "") =>
    `<text x="${x}" y="${y}" font-size="${size}"${extra}>${escapeXML(value)}</text>`;
  const subdued = ` fill="${escapeXML(muted)}"`;
  const code = subdued + ` font-family="${escapeXML(mono)}"`;
  const bold = ' font-weight="600"';
  const cards = new Map();
  const sizes = [];
  const pill = (px, py, pw, labelText, fill, extraRect = "", extraText = "") => [
    rect(px, py, pw, 15, fill, ` rx="3"${extraRect}`),
    label(labelText, px + 4, py + 11, 9, ` font-family="${escapeXML(mono)}" font-weight="600"${extraText}`)
  ].join("\n");
  for (const table of doc.tables) {
    const starts = view.starts?.get(table.name);
    const firstColumn = starts?.columns ?? 0;
    const firstIndex = starts?.indexes ?? 0;
    const columns = table.columns.slice(firstColumn, firstColumn + layout.limits.columns);
    const indexes = table.indexes.slice(firstIndex, firstIndex + layout.limits.indexes);
    const hiddenColumns = table.columns.length > columns.length;
    const hiddenIndexes = table.indexes.length > indexes.length;
    const pk = primaryColumns(table);
    const domainColor = domains.get(domainOf(table.name));
    const tableAccent = accentColor(domainColor || (layout.tables[table.name]?.color ?? "#576dd1"), dark);
    const fields = columns.map(col => {
      const keys = new Set(col.attrs.map(a => a.key));
      const flagList = [
        pk.includes(col.name) && { text: "PK", color: "#d97706", opacity: ".22" },
        (keys.has("fk") || foreign.has(JSON.stringify([table.name,col.name]))) && { text: "FK", color: tableAccent, opacity: ".2" },
        keys.has("unique") && { text: "UQ", color: "#2f9e44", opacity: ".2" },
        keys.has("increment") && { text: "AI", color: muted, opacity: ".16" }
      ].filter(Boolean).map(f => ({ ...f, pw: Math.ceil(measure(f.text, 9, true, true) + 8) }));
      const flagsWidth = flagList.reduce((sum, f) => sum + f.pw + 2, 0);
      const required = keys.has("not null") || keys.has("increment") || /^(small|big)?serial$/i.test(col.type) ||
        (pk.includes(col.name) && !keys.has("null"));
      return { col, flagList, flagsWidth, required };
    });
    let nameWidth = 80, typeWidth = 60;
    let width = Math.max(WIDTH, 24 + measure(table.name,14,true));
    if (table.note) width = Math.max(width, 24 + measure(table.note.text,11));
    for (const { col, flagList, flagsWidth } of fields) {
      nameWidth = Math.max(nameWidth, measure(col.name,13) + (flagList.length ? flagsWidth + 4 : 0));
      typeWidth = Math.max(typeWidth, measure(col.type,11,false,true));
      if (col.default !== undefined) width = Math.max(width, 24 + measure("default: " + col.default,10,false,true));
      if (col.note) width = Math.max(width, 24 + measure(col.note.text,10));
    }
    const indexEntries = indexes.map(i => ({
      badge: i.primary ? "PK" : i.unique ? "UX" : "",
      text: formatIndex(i)
    }));
    for (const entry of indexEntries) {
      width = Math.max(width, 40 + (entry.badge ? 24 : 0) + measure(entry.text,11,false,true));
    }
    width = Math.ceil(Math.max(width, nameWidth + typeWidth + 116));
    const header = HEAD + (table.note ? 10 : 0);
    let y = header;
    const rowY = new Map();
    const body = [label(table.name,12,25,14,bold)];
    if (table.note) body.push(label(table.note.text,12,42,11,subdued));
    for (const { col, flagList, flagsWidth, required } of fields) {
      rowY.set(col.name, y + ROW / 2);
      body.push(rect(0,y,width,1,border));
      let fx = 10;
      for (const f of flagList) {
        body.push(pill(fx, y + 8, f.pw, f.text, f.color, ` fill-opacity="${f.opacity}"`));
        fx += f.pw + 2;
      }
      body.push(label(col.name, 10 + (flagList.length ? flagsWidth + 4 : 0), y + 20, 13));
      body.push(label(col.type, 24 + nameWidth, y + 20, 11, code));
      const nullText = required ? "NOT NULL" : "NULL";
      const nullW = Math.ceil(measure(nullText, 9, true, true) + 8);
      const nullX = 36 + nameWidth + typeWidth;
      body.push(required
        ? pill(nullX, y + 8, nullW, nullText, tableAccent, ' fill-opacity=".18"')
        : pill(nullX, y + 8, nullW, nullText, "none", ` stroke="${escapeXML(border)}"`, subdued));
      let extraY = 0;
      if (col.default !== undefined) {
        body.push(label("default: " + col.default, 12, y + 35, 10, code));
        extraY += 15;
      }
      if (col.note) {
        body.push(label(col.note.text, 12, y + 35 + extraY, 10, subdued));
        extraY += 16;
      }
      y += ROW + extraY;
    }
    const columnsBottom = y;
    if (hiddenColumns) {
      body.push(label(`Колонки ${firstColumn+1}–${firstColumn+columns.length} из ${table.columns.length}`,12,y+16,10,subdued));
      y += 24;
    }
    if (indexEntries.length) {
      const boxTop = y + 4;
      const boxHeight = 24 + indexEntries.length * 24 + (hiddenIndexes ? 18 : 0) + 6;
      body.push(rect(8, boxTop, width - 16, boxHeight, muted, ' rx="6" fill-opacity=".1"'));
      body.push(label("Индексы", 16, boxTop + 17, 11, bold + subdued));
      y = boxTop + 23;
      for (const entry of indexEntries) {
        body.push(rect(14, y, width - 28, 21, card, ' rx="4"'));
        let tx = 20;
        if (entry.badge) {
          const bw = Math.ceil(measure(entry.badge, 9, true, true) + 8);
          body.push(pill(tx, y + 3, bw, entry.badge, tableAccent, ' fill-opacity=".2"'));
          tx += bw + 5;
        }
        body.push(label(entry.text, tx, y + 14, 11, code));
        y += 24;
      }
      if (hiddenIndexes) {
        body.push(label(`Индексы ${firstIndex+1}–${firstIndex+indexes.length} из ${table.indexes.length}`, 16, y + 13, 10, subdued));
        y += 18;
      }
      y += 6;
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
  for (const enumDef of doc.enums ?? []) {
    let width = Math.max(200, 24 + measure("ENUM " + enumDef.name, 14, true));
    for (const v of enumDef.values) {
      const line = v.name + (v.note ? " — " + v.note.text : "");
      width = Math.max(width, 24 + measure(line, 12, false, true));
    }
    width = Math.ceil(width);
    const header = HEAD;
    let y = header;
    const body = [label(enumDef.name, 12, 23, 14, bold), label("ENUM", 12, 37, 9, subdued)];
    for (const v of enumDef.values) {
      body.push(rect(0, y, width, 1, border));
      body.push(label(v.name, 12, y + 17, 12, code));
      if (v.note) body.push(label(v.note.text, 20 + measure(v.name, 12, false, true), y + 17, 10, subdued));
      y += 24;
    }
    const height = y + 6;
    cards.set("enum:" + enumDef.name, { key: enumDef, enumName: enumDef.name, width, height, header, body });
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
  const obstacles = [...cards.values()];
  for (const { ref, child, one, settings, lane } of relations) {
    const from = cards.get("table:" + ref.from.table), to = cards.get("table:" + ref.to.table);
    const anchor = (card,end) => {
      const columns = endpointColumns(end);
      return card.y + columns.reduce((sum,column) => sum+card.endpoint(column),0)/columns.length;
    };
    const { path, tip } = wireGeometry(from,to,anchor(from,ref.from),anchor(to,ref.to),
      settings?.via,one ? null : child === ref.from, layout.notation, layout.style, obstacles, lane);
    const domainColor = domains.get(domainOf(ref.from.table));
    const wireColor = domainColor ? accentColor(domainColor, dark) : from.color;
    for (const d of tip ? [path,tip] : [path]) {
      // A Bézier segment lies within the bounds of its control points.
      const coordinates = d.match(/-?\d+(?:\.\d+)?(?:e[+-]?\d+)?/gi).map(Number);
      for (let i = 0; i < coordinates.length; i += 2) include(coordinates[i],coordinates[i+1]);
      paths.push(`<path d="${d}" stroke="${escapeXML(wireColor)}"/>`);
    }
  }
  const zones = [];
  if (layout.domainZones && domains.size) {
    const byDomain = new Map([...domains.keys()].map(d => [d, []]));
    for (const table of doc.tables) {
      const d = domainOf(table.name);
      if (byDomain.has(d)) byDomain.get(d).push(cards.get("table:" + table.name));
    }
    for (const [d, list] of byDomain) {
      if (!list.length) continue;
      const zx = Math.min(...list.map(c => c.x)) - 22;
      const zy = Math.min(...list.map(c => c.y)) - 34;
      const zr = Math.max(...list.map(c => c.x + c.width)) + 22;
      const zb = Math.max(...list.map(c => c.y + c.height)) + 22;
      const zw = zr - zx, zh = zb - zy;
      include(zx, zy); include(zr, zb);
      const zc = accentColor(domains.get(d), dark);
      zones.push(
        rect(zx, zy, zw, zh, zc, ` rx="14" fill-opacity=".07" stroke="${escapeXML(zc)}" stroke-opacity=".35" stroke-dasharray="6 4"`),
        label(d, zx + 14, zy + 20, 12, ` fill="${escapeXML(zc)}" font-weight="600"`)
      );
    }
  }
  const x = Math.floor(left)-PADDING, y = Math.floor(top)-PADDING;
  const width = Math.ceil(right)+PADDING-x, height = Math.ceil(bottom)+PADDING-y;
  const objects = cardOrder(doc,layout.stack).map(id => {
    const item = cards.get(id);
    const { width:w, height:h, color } = item;
    const domainColor = !item.sticky && !item.enumName && domains.get(domainOf(item.key));
    const headerColor = domainColor ? accentColor(domainColor,dark) : color;
    const kind = item.sticky ? "note" : item.enumName ? "enum" : "table";
    return [
      `<g data-kind="${kind}" transform="translate(${item.x} ${item.y})">`,
      rect(0,0,w,h,card,` rx="9" stroke="${escapeXML(border)}"`),
      item.sticky ? rect(0,0,w,h,color,' rx="9" fill-opacity=".16"') : "",
      item.header ? rect(0,0,w,item.header,headerColor,' rx="9" fill-opacity=".18"') : "",
      item.header ? rect(5,0,w-10,3,headerColor,' rx="1.5"') : "",
      ...item.body, "</g>"
    ].join("\n");
  });
  const legend = [];
  if (domains.size) {
    const lw = Math.ceil(Math.max(...[...domains.keys()].map(n => measure(n, 11))) + 34);
    const lh = domains.size * 20 + 10;
    const lx = x + width - lw - 12, ly = y + 12;
    legend.push(`<g transform="translate(${lx} ${ly})">`, rect(0, 0, lw, lh, card, ` rx="6" stroke="${escapeXML(border)}"`));
    [...domains.entries()].forEach(([name, c], i) => {
      const dy = 7 + i * 20;
      legend.push(rect(8, dy + 3, 9, 9, accentColor(c, dark), ' rx="3"'));
      legend.push(label(name, 23, dy + 11, 11));
    });
    legend.push("</g>");
  }
  const svg = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="${x} ${y} ${width} ${height}" font-family="${escapeXML(font)}" fill="${escapeXML(text)}">`,
    rect(x,y,width,height,background),
    ...zones,
    '<g fill="none" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">',
    ...paths, "</g>", ...objects, ...legend, "</svg>"
  ].join("\n");
  return { svg, width, height };
}

module.exports = { buildSnapshot };
