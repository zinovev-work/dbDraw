"use strict";

const { primaryColumns } = require("./indexes");
const { endpointColumns, endpointLabel } = require("./wires");
const { sqlIdentifier } = require("./sql-identifiers");
const { sqlExport } = require("./sql-export");
const { typeSQL } = require("./sql-types");

function dictionary(doc) {
  const md = value => (value ?? "").replace(/\|/g,"\\|").replace(/\r?\n/g,"<br>");
  const lines=["# Словарь данных",""];
  for (const t of doc.tables) {
    lines.push("## "+t.name,"",t.note?.text ?? "","| Колонка | Тип | Ограничения | DEFAULT | Описание |","|---|---|---|---|---|");
    const pk=primaryColumns(t);
    for (const col of t.columns) {
      const tags=col.attrs.map(a=>a.key).filter(k=>k && k!=="pk" && k!=="fk");
      if (pk.includes(col.name)) tags.unshift("PK");
      if (doc.validRefs.some(r=>r.from.table===t.name && endpointColumns(r.from).includes(col.name))) tags.push("FK");
      lines.push("| "+[col.name,col.type,tags.join(", "),col.default,col.note?.text].map(md).join(" | ")+" |");
    }
    lines.push("");
    for (const idx of t.indexes) lines.push("- "+(idx.primary?"PK":idx.name)+(idx.unique?" UNIQUE":"")+" ("+idx.columns.join(", ")+")");
    for (const {from,to} of doc.validRefs) if (from.table===t.name)
      lines.push("- "+endpointLabel(from)+" → [[#"+to.table+"|"+endpointLabel(to)+"]]");
    lines.push("");
  }
  return lines.join("\n");
}
function goModels(doc,{driver="sql",json=true,pointers=true,uuid=false,decimal=false}={}) {
  const imports=new Set(), used=new Set(), lines=[];
  function name(raw,taken) {
    let base=(raw.match(/[\p{L}\p{Nd}]+/gu)??[]).map(s=>/^(id|url|uuid|api|sql|http|json)$/i.test(s)?
      s.toUpperCase():s.charAt(0).toUpperCase()+s.slice(1)).join("");
    if (!/^\p{Lu}/u.test(base)) base="X"+base;
    let result=base,i=2;
    while (taken.has(result)) result=base+i++;
    taken.add(result);
    return result;
  }
  const enums=new Map();
  for (const e of doc.enums) {
    const type=name(e.name,used);
    enums.set(e.name,type);
    lines.push("type "+type+" string","","const (");
    for (const v of e.values) lines.push("\t"+name(type+"_"+v.name,used)+" "+type+" = "+JSON.stringify(v.name));
    lines.push(")","");
  }
  function typeOf(raw) {
    const t=raw.replace(/^"(.*)"$/,"$1");
    if (enums.has(t)) return enums.get(t);
    if (t.endsWith("[]")) return "[]"+typeOf(t.slice(0,-2));
    const base=t.toLowerCase().split(/[ (]/)[0];
    if (["timestamp","datetime","datetime2","date","timestamptz","datetimeoffset"].includes(base)) { imports.add("time"); return "time.Time"; }
    if (uuid && ["uuid","uniqueidentifier"].includes(base)) { imports.add("github.com/google/uuid"); return "uuid.UUID"; }
    if (decimal && ["numeric","decimal","money"].includes(base)) { imports.add("github.com/shopspring/decimal"); return "decimal.Decimal"; }
    const types={int:"int32",integer:"int32",int4:"int32",serial:"int32",smallint:"int16",int2:"int16",smallserial:"int16",
      int8:"int64",bigint:"int64",bigserial:"int64",tinyint:"uint8",float:"float64",double:"float64",real:"float32",
      bool:"bool",boolean:"bool",bit:"bool",bytea:"[]byte",varbinary:"[]byte",json:"[]byte",jsonb:"[]byte"};
    return Object.hasOwn(types,base)?types[base]:"string";
  }
  for (const t of doc.tables) {
    const model=name(t.name,used), fields=new Set(), pk=primaryColumns(t);
    lines.push("type "+model+" struct {");
    for (const col of t.columns) {
      const key=pk.includes(col.name), nullable=!key && !col.attrs.some(a=>["not null","increment"].includes(a.key)) && !/^(big|small)?serial$/i.test(col.type);
      let type=typeOf(col.type);
      if (nullable && pointers) type="*"+type;
      else if (nullable && driver==="sql") { imports.add("database/sql"); type="sql.Null["+type+"]"; }
      const tags=[driver==="gorm"?"gorm:"+JSON.stringify("column:"+col.name+(key?";primaryKey":"")):"db:"+JSON.stringify(col.name)];
      if (json) tags.push("json:"+JSON.stringify(col.name));
      lines.push("\t"+name(col.name,fields)+" "+type+" `"+tags.join(" ").replace(/`/g,"\\x60")+"`");
    }
    lines.push("}","");
    if (driver==="gorm") lines.push("func ("+model+") TableName() string { return "+JSON.stringify(t.name)+" }","");
  }
  const header=["package models",""];
  if (imports.size) header.push("import (",...[...imports].sort().map(i=>"\t"+JSON.stringify(i)),")","");
  return header.concat(lines).join("\n");
}

function migration(before,after,dialect="postgres",allowDrop=false,renames=[]) {
  const id=n=>sqlIdentifier(n,dialect);
  const table=n=>(dialect==="mssql"&&!n.includes(".")?"dbo.":"")+n.split(".").map(id).join(".");
  const changes=[], statements=[], manual=[], colors=new Map();
  if (!Array.isArray(renames)) throw Error("Ожидается массив переименований.");
  for (const entry of renames) {
    if (dialect!=="postgres") throw Error("Явное переименование поддерживается для PostgreSQL.");
    if (!Array.isArray(entry) || ![2,3].includes(entry.length) || !entry.every(s=>typeof s==="string" && s.trim()))
      throw Error("Укажите пару имён таблиц или таблицу и пару имён колонок.");
    const [t,from,to]=entry;
    const target=after.tables.find(x=>x.name===(to?t:from));
    if (!target || (to && !target.columns.some(c=>c.name===to))) throw Error("Новый объект не найден.");
    if (!to && t.split(".").slice(0,-1).join(".")!==from.split(".").slice(0,-1).join(".")) throw Error("Перенос между схемами требует отдельной миграции.");
    const op=to?{kind:"renameColumn",table:t,column:from,name:to}:{kind:"renameTable",table:t,name:from};
    before=require("./schema").parseNote(require("./edits").applyEdit(before,op));
    changes.push("~ "+entry.join(" → "));
    colors.set(target.name,"changed");
    statements.push("ALTER TABLE "+table(t)+" RENAME "+(to?"COLUMN "+id(from)+" TO "+id(to):"TO "+id(from.split(".").at(-1)))+";");
  }
  function collect(doc) {
    const map=new Map();
    sqlExport(doc,dialect,(kind,key,sql)=>map.set(JSON.stringify([kind,...key]),{kind,key,sql}));
    return map;
  }
  const old=collect(before), next=collect(after);
  const added=new Set(after.tables.filter(t=>!before.tables.some(o=>o.name===t.name)).map(t=>t.name));
  const dropped=new Set(before.tables.filter(t=>!after.tables.some(o=>o.name===t.name)).map(t=>t.name));
  const mark=(sign,kind,key)=>{
    changes.push(sign+" "+kind+" "+key.join("."));
    if (kind!=="enum") colors.set(key[0],added.has(key[0])?"added":dropped.has(key[0])?"removed":"changed");
  };
  for (const [k,{kind,key}] of old) {
    if (next.has(k) || (dropped.has(key[0]) && kind!=="table" && kind!=="ref")) continue;
    mark("-",kind,key);
    if (allowDrop && kind==="table") statements.push("DROP TABLE "+table(key[0])+";");
    else if (allowDrop && kind==="column") statements.push("ALTER TABLE "+table(key[0])+" DROP COLUMN "+id(key[1])+";");
    else if (allowDrop && kind==="index") statements.push("DROP INDEX "+(dialect==="mssql"?id(key[1])+" ON "+table(key[0]):table(key[0]).split(".").slice(0,-1).concat(id(key[1])).join("."))+";");
    else manual.push("Удаление "+kind+" "+key.join("."));
  }
  for (const [k,{kind,key,sql}] of next) {
    const [t,c]=key, prev=old.get(k);
    if (prev?.sql===sql || (kind==="column" && added.has(t))) continue;
    if (kind==="table" && prev) {
      const pk=doc=>primaryColumns(doc.tables.find(x=>x.name===t));
      if (JSON.stringify(pk(before))!==JSON.stringify(pk(after)) || prev.sql.match(/^  UNIQUE .*$/gm)?.join()!==sql.match(/^  UNIQUE .*$/gm)?.join()) {
        mark("~","keys",key); manual.push("Изменение ключей "+t);
      }
      continue;
    }
    mark(prev?"~":"+",kind,key);
    if (!prev) statements.push(kind==="column"?"ALTER TABLE "+table(t)+" ADD "+sql+";":sql);
    else if (kind==="column" && dialect==="postgres") {
      const get=doc=>doc.tables.find(x=>x.name===t).columns.find(x=>x.name===c);
      const from=get(before),to=get(after);
      if (from.type!==to.type && !/serial/i.test(from.type+to.type) &&
          ![from,to].some(x=>x.attrs.some(a=>a.key==="increment")) &&
          ![...after.enums,...before.enums].some(e=>[from.type,to.type].includes(e.name)) &&
          prev.sql.replace(id(c)+" "+typeSQL(from.type,dialect),"")===sql.replace(id(c)+" "+typeSQL(to.type,dialect),""))
        statements.push("ALTER TABLE "+table(t)+" ALTER COLUMN "+id(c)+" TYPE "+typeSQL(to.type,dialect)+";");
      else manual.push(prev.sql+" → "+sql);
    } else manual.push("Изменение "+kind+" "+key.join("."));
  }
  const notes=manual.map(line=>"-- Вручную: "+line.replace(/[\r\n]/g," "));
  return {changes,colors,manual,sql:[...notes,...statements].join("\n")};
}
module.exports={dictionary,goModels,migration};
