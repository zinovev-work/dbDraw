"use strict";
const ident = '(?:"[^"\\r\\n]+"|[\\p{L}_][\\p{L}\\p{N}_$]*)';
const unquote = s => s.startsWith('"') ? s.slice(1, -1) : s;
function writeName(name, quoted = false) {
  if (!name.trim() || /["\r\n\x00-\x1f]/.test(name)) throw Error("Недопустимое имя.");
  return !quoted && new RegExp("^" + ident + "$", "u").test(name) ? name : '"' + name + '"';
}
module.exports = { ident, unquote, writeName };
