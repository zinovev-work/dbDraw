"use strict";

const { endpointColumns, endpointText } = require("./wires");
const { writeName, writeTableName, assignDomain } = require("./names");
const { indexDBML } = require("./indexes");
const { sqlIdentifier } = require("./sql-identifiers");

function shortestPath(doc, start, end) {
  const graph = new Map(doc.tables.map(t => [t.name,[]]));
  for (const ref of doc.validRefs) {
    graph.get(ref.from.table).push({ref,next:ref.to.table});
    graph.get(ref.to.table).push({ref,next:ref.from.table});
  }
  const seen = new Map([[start,null]]);
  for (const name of seen.keys()) {
    if (name === end) break;
    for (const {ref,next} of graph.get(name) ?? []) {
      if (!seen.has(next)) seen.set(next,{name,ref});
    }
  }
  if (!seen.has(end)) return null;
  const tables=[end], refs=[];
  while (end !== start) {
    const {name,ref}=seen.get(end);
    refs.unshift(ref);
    tables.unshift(name);
    end=name;
  }
  return {tables,refs};
}
function joinSQL({tables,refs},dialect="postgres") {
  const id = n => sqlIdentifier(n,dialect);
  const table = n => n.split(".").map(id).join(".");
  const lines=["SELECT * FROM "+table(tables[0])];
  for (const [i,{from,to}] of refs.entries()) {
    const col = (end,j) => table(end.table)+"."+id(endpointColumns(end)[j]);
    const on = endpointColumns(from).map((_,j)=>col(from,j)+" = "+col(to,j));
    lines.push("JOIN "+table(tables[i+1])+" ON "+on.join(" AND "));
  }
  return lines.join("\n")+";";
}

function alignment(boxes, mode) {
  const horizontal = ["left","right","spaceX"].includes(mode);
  const axis=horizontal?"x":"y", size=horizontal?"width":"height";
  const sorted=[...boxes].sort((a,b)=>a[axis]-b[axis]);
  const start=sorted[0][axis], end=Math.max(...sorted.map(b=>b[axis]+b[size]));
  const gap=(end-start-sorted.reduce((sum,b)=>sum+b[size],0))/Math.max(1,boxes.length-1);
  let cursor=start;
  return sorted.map(b=>{
    const value=mode.startsWith("space")?cursor:["right","bottom"].includes(mode)?end-b[size]:start;
    cursor+=b[size]+Math.max(0,gap);
    const next={...b,[axis]:Math.round(value)};
    return {...next,dx:next.x-b.x,dy:next.y-b.y};
  });
}
function free(base,taken) {
  let n=base, i=2;
  while (taken.has(n)) n=base+"_"+i++;
  taken.add(n);
  return n;
}
function duplicate(source, names, target) {
  const used=new Set(target.tables.map(t=>t.name));
  const indexes=new Set(target.tables.flatMap(t=>t.indexes.map(i=>i.name)));
  const mapping=new Map(names.map(n=>[n,free(n+"_copy",used)]));
  const lines=[];
  for (const t of source.tables.filter(t=>mapping.has(t.name))) {
    lines.push("Table "+writeTableName(mapping.get(t.name))+(t.primary?" [pk]":"")+" {");
    if (t.note) lines.push("  Note: '"+t.note.text.replace(/['\\]/g,"\\$&").replace(/\n/g,"\\n")+"'");
    for (const col of t.columns) {
      const attrs=col.attrs.filter(a=>!source.refs.some(ref=>ref.attr===a)).map(a=>a.value);
      lines.push("  "+writeName(col.name)+" "+col.type+(attrs.length?" ["+attrs.join(", ")+"]":""));
    }
    if (t.indexes.length) {
      lines.push("  indexes {");
      for (const idx of t.indexes) lines.push("    "+indexDBML({...idx,name:idx.name && free(idx.name+"_copy",indexes)}));
      lines.push("  }");
    }
    lines.push("}");
  }
  const point = e=>endpointText({...e,table:mapping.get(e.table)});
  for (const {from,to,op} of source.validRefs) {
    if (!mapping.has(from.table) || !mapping.has(to.table)) continue;
    lines.push("Ref: "+(op==="-"?point(to)+" - "+point(from):point(from)+" > "+point(to)));
  }
  return {lines,mapping};
}
function domainChanges(doc,names,input) {
  const changes=names.map(table=>({kind:"renameTable",table,name:assignDomain(table,input)}))
    .filter(op=>op.table!==op.name);
  const used=new Set(doc.tables.map(t=>t.name));
  for (const op of changes) {
    if (used.has(op.name)) throw Error("Имя уже занято: "+op.name);
    used.add(op.name);
  }
  return changes;
}

module.exports={shortestPath,joinSQL,alignment,duplicate,domainChanges};
