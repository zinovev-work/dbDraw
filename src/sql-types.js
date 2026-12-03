"use strict";

// Only a type declaration can pass through to generated SQL.
const pattern = /^([a-z][a-z0-9]*(?: [a-z]+)*)(?:\((max|\d+(?:,\d+)?)\))?( with(?:out)? time zone)?((?:\[\])*)$/i;
const common = new Set("smallint int integer bigint real float decimal numeric date time char varchar character".split(" "));
const mssql = new Set("bit tinyint money smallmoney float nchar nvarchar binary varbinary uniqueidentifier datetime datetime2 smalldatetime datetimeoffset rowversion".split(" "));
const pg = new Set(("int2 int4 int8 bool boolean text uuid bytea json jsonb xml serial bigserial smallserial timestamptz timestamp inet cidr interval").split(" ").concat(["character varying","double precision"]));
const aliases = {
  postgres: {uniqueidentifier:"uuid", datetime2:"timestamp", datetimeoffset:"timestamptz", bit:"boolean", nvarchar:"varchar", nchar:"char"},
  mssql: {int2:"smallint", int4:"int", int8:"bigint", uuid:"uniqueidentifier", bool:"bit", boolean:"bit", text:"nvarchar(max)",
    timestamp:"datetime2", timestamptz:"datetimeoffset", "timestamp without time zone":"datetime2", "timestamp with time zone":"datetimeoffset",
    "time without time zone":"time", bytea:"varbinary(max)", "character varying":"varchar", "double precision":"float(53)",
    serial:"int", bigserial:"bigint", smallserial:"smallint"}
};
function typeSQL(source, dialect) {
  const value = source.replace(/^"(.*)"$/, "$1").trim().toLowerCase().replace(/\s*,\s*/g,",");
  const m = pattern.exec(value);
  if (!m) throw Error("Неподдерживаемый тип: " + source);
  let [,base,args,zone,array] = m;
  if (!zone && /^(time|timestamp) with(out)? time zone$/.test(base)) {
    const space = base.indexOf(" ");
    zone = base.slice(space); base = base.slice(0,space);
  }
  const key = base + (zone || "");
  if (zone && !["time","timestamp"].includes(base)) throw Error("Неверный тип: " + source);
  const native = dialect === "postgres" ? pg : mssql;
  let target = Object.hasOwn(aliases[dialect],key) ? aliases[dialect][key] : key;
  if (dialect === "postgres" && args === "max" && ["varchar","nvarchar","varbinary"].includes(base)) {
    target = base === "varbinary" ? "bytea" : "text"; args = null;
  } else if (!(common.has(base) || native.has(base) || Object.hasOwn(aliases[dialect],key) || base === "xml"))
    throw Error("Для выбранной СУБД укажите эквивалент типа " + source + ".");
  if (dialect === "mssql" && (array || (zone && target === key))) throw Error("Для SQL Server укажите эквивалент типа " + source + ".");
  if (args === "max" && (dialect !== "mssql" || !["varchar","nvarchar","varbinary"].includes(target))) throw Error("Проверьте длину типа " + source + ".");
  if (base === "bit" && args && dialect === "postgres") target = "bit";
  if (zone && dialect === "postgres") target = base;
  if (args && args !== "max") {
    const [n,scale] = args.split(",").map(Number);
    let valid = false;
    if (["numeric","decimal"].includes(target)) {
      valid = n >= 1 && n <= (dialect === "mssql" ? 38 : 1000) && (scale === undefined || scale <= (dialect === "mssql" ? n : 1000));
    } else if (scale === undefined) {
      if (["time","timestamp","datetime2","datetimeoffset","timestamptz"].includes(target)) valid = n <= (dialect === "mssql" ? 7 : 6);
      else if (target === "float") valid = n >= 1 && n <= 53;
      else if (target === "bit" && dialect === "postgres") valid = n >= 1;
      else if (["char","character","varchar","character varying","binary","varbinary","nchar","nvarchar"].includes(target))
        valid = n >= 1 && (dialect !== "mssql" || n <= (["nchar","nvarchar"].includes(target) ? 4000 : 8000));
    }
    if (!valid) throw Error("Параметры типа " + source + " не поддерживаются в выбранной СУБД.");
  }
  return target + (args ? "(" + args + ")" : "") + (zone && dialect === "postgres" ? zone : "") + array;
}
module.exports = { typeSQL };
