"use strict";

// PostgreSQL Appendix C (reserved for table/column names).
// https://www.postgresql.org/docs/current/sql-keywords-appendix.html
const postgres = new Set(`all analyse analyze and any array as asc asymmetric authorization binary both case cast check
collate collation column concurrently constraint create cross current_catalog current_date
current_role current_schema current_time current_timestamp current_user default deferrable desc
distinct do else end except false fetch for foreign freeze from full grant group having ilike
in initially inner intersect into is isnull join lateral leading left like limit localtime
localtimestamp natural not notnull null offset on only or order outer overlaps placing primary
references returning right select session_user similar some symmetric system_user table
tablesample then to trailing true union unique user using variadic verbose when where window
with`.split(/\s+/));

// SQL Server reserved Transact-SQL keywords.
// https://learn.microsoft.com/sql/t-sql/language-elements/reserved-keywords-transact-sql
const mssql = new Set(`add all alter and any as asc authorization backup begin between break browse bulk by cascade
case check checkpoint close clustered coalesce collate column commit compute constraint
contains containstable continue convert create cross current current_date current_time
current_timestamp current_user cursor database dbcc deallocate declare default delete deny desc
disk distinct distributed double drop dump else end errlvl escape except exec execute exists
exit external fetch file fillfactor for foreign freetext freetexttable from full function goto
grant group having holdlock identity identitycol identity_insert if in index inner insert
intersect into is join key kill left like lineno load merge national nocheck nonclustered not
null nullif of off offsets on open opendatasource openquery openrowset openxml option or order
outer over percent pivot plan precision primary print proc procedure public raiserror read
readtext reconfigure references replication restore restrict return revert revoke right
rollback rowcount rowguidcol rule save schema securityaudit select semantickeyphrasetable
semanticsimilaritydetailstable semanticsimilaritytable session_user set setuser shutdown some
statistics system_user table tablesample textsize then to top tran transaction trigger truncate
try_convert tsequal union unique unpivot update updatetext use user values varying view waitfor
when where while with within writetext`.split(/\s+/));

const quoteMssqlIdentifier = name => "[" + name.replace(/]/g, "]]") + "]";

function sqlIdentifier(name, dialect) {
  const lower = name.toLowerCase();
  const simple = /^[\p{L}_][\p{L}\p{Nd}_]*$/u.test(name);
  if (dialect === "mssql") return simple && !mssql.has(lower) ? name : quoteMssqlIdentifier(name);
  return simple && name === lower && !postgres.has(lower) ? name : '"' + name.replace(/"/g, '""') + '"';
}
module.exports = { sqlIdentifier, quoteMssqlIdentifier };
