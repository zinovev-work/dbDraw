"use strict";

const quoted = "'(?:\\\\.|[^'\\\\\\r\\n])*'";
const header = new RegExp("^\\s*Note\\s+([\\p{L}_][\\p{L}\\p{N}_]*)(\\s*\\[\\s*title\\s*:\\s*(" + quoted + ")\\s*\\])?\\s*\\{\\s*$", "diu");
const bodyLine = new RegExp("^\\s*(" + quoted + ")\\s*(?://.*)?$", "d");
const decode = s => s.replace(/\\(['\\])/g, "$1");
const escape = s => s.replace(/['\\]/g, "\\$&");
const quote = s => "'" + escape(s) + "'";
function bodyLiteral(body, indent, eol) {
  if (!body.includes("\n")) return quote(body);
  return ["'''", ...body.split("\n").map(escape), "'''"].join(eol + indent);
}

function readSticky(lines, index, limit, code, fail) {
  const h = header.exec(code);
  if (!h) return null;
  const open = lines[index];
  const note = { id: h[1], title: h[3] ? decode(h[3].slice(1, -1)) : "", start: open.start };
  const [a,b] = h.indices[2] || [h.indices[1][1], h.indices[1][1]];
  note.titleRange = [open.start + a, open.start + b];
  // Blank lines and DBML source comments outside the literal stay untouched on edits.
  const skip = () => {
    while (index < limit && /^\s*(?:\/\/.*)?$/.test(lines[index].raw)) index++;
  };
  index++; skip();
  const first = lines[index];
  if (index >= limit) fail("У заметки отсутствует текст.");
  const single = bodyLine.exec(first.raw);
  if (single) {
    note.body = decode(single[1].slice(1,-1));
    note.bodyRange = single.indices[1].map(n => first.start + n);
  } else {
    if (first.raw.trim() !== "'''") fail("Ожидался текст заметки в кавычках.");
    const indent = first.raw.indexOf("'''");
    const parts = [];
    for (index++; index < limit && !/^\s*'''[ \t]*(?:\/\/.*)?$/.test(lines[index].raw); index++) {
      const raw = lines[index].raw;
      parts.push(decode(raw.slice(Math.min(indent, raw.match(/^\s*/)[0].length))));
    }
    if (index >= limit) fail("Закройте многострочный текст заметки.");
    note.body = parts.join("\n");
    note.bodyRange = [first.start + indent, lines[index].start + lines[index].raw.indexOf("'''") + 3];
  }
  index++; skip();
  if (index >= limit || !/^\s*}\s*(?:\/\/.*)?$/.test(lines[index].raw)) fail("Закройте заметку символом }.");
  note.end = lines[index].end;
  return { note, index };
}

function editSticky(doc, op) {
  const { text, eol } = doc;
  const note = doc.notes.find(n => n.id === op.noteId);
  if (op.kind === "dropSticky") {
    if (!note) throw Error("Заметка была изменена.");
    return text.slice(0,note.start) + text.slice(note.end);
  }
  const title = op.title.trim(), body = op.body.replace(/\r\n?/g, "\n");
  if (/[\r\n]/.test(title)) throw Error("Введите заголовок одной строкой.");
  const titleAttr = title ? " [title: " + quote(title) + "]" : "";
  if (op.kind === "addSticky") {
    if (note || !/^[a-zA-Z_]\w*$/.test(op.noteId)) throw Error("Недопустимый идентификатор заметки.");
    const at = doc.block.close.start;
    const blank = at > doc.block.open.end && !text.slice(0, at).endsWith(eol + eol) ? eol : "";
    const block = "Note " + op.noteId + titleAttr + " {" + eol + "    " + bodyLiteral(body, "    ", eol) + eol + "}" + eol;
    return text.slice(0,at) + blank + block + text.slice(at);
  }
  if (!note || op.kind !== "editSticky") throw Error("Заметка была изменена.");
  let next = text;
  if (body !== note.body) {
    const [start,end] = note.bodyRange;
    const indent = text.slice(text.lastIndexOf("\n", start - 1) + 1, start);
    // Four spaces keep Markdown fences in the user's text inside the DBML block.
    const extra = body.includes("\n") ? " ".repeat(Math.max(0, 4 - indent.length)) : "";
    const value = extra + bodyLiteral(body, indent + extra, eol);
    next = next.slice(0,start) + value + next.slice(end);
  }
  if (title !== note.title) {
    const [start,end] = note.titleRange;
    next = next.slice(0,start) + titleAttr + next.slice(end);
  }
  return next;
}

module.exports = { readSticky, editSticky };
