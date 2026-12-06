"use strict";

const { decodeLayout, layoutChange } = require("./layout");
const { parseNote } = require("./schema");
const { applyEdit } = require("./edits");

function layoutPath(path) { return path.replace(/\.md$/i, "") + ".layout.json"; }
const conflict = () => Error("Файл изменился. Проверьте обновлённую схему и повторите действие.");
async function readPair(vault, file) {
  const side = vault.getAbstractFileByPath(layoutPath(file.path));
  const [text, raw] = await Promise.all([vault.read(file), side ? vault.read(side) : null]);
  return { text, raw };
}
function derive(before, op, position, cached) {
  const doc = cached?.text === before.text ? cached : parseNote(before.text);
  const raw = layoutChange(before.raw, doc, op, position);
  const text = (op.kind === "layout" || op.kind === "route") ? before.text : applyEdit(doc, op);
  return { text, raw };
}
function same(a,b) { return a.text === b.text && a.raw === b.raw; }

async function swap(vault, file, expected, next) {
  await vault.process(file, current => {
    if (current !== expected) throw conflict();
    return next;
  });
}
async function writeLayout(vault, path, expected, next) {
  const file = vault.getAbstractFileByPath(path);
  if (!file) {
    if (expected !== null) throw conflict();
    if (next !== null) await vault.create(path, next);
  } else if (next === null) {
    if (await vault.read(file) !== expected) throw conflict();
    await vault.delete(file);
  } else await swap(vault, file, expected, next);
}
async function writePair(vault, file, before, after, ensureEditorClean = () => {}) {
  if (!same(await readPair(vault, file), before)) throw conflict();
  ensureEditorClean(before.text);
  if (after.raw !== null) decodeLayout(after.raw);
  const side = layoutPath(file.path);
  const changedLayout = before.raw !== after.raw;
  if (changedLayout) await writeLayout(vault, side, before.raw, after.raw);
  try {
    if (before.text !== after.text) {
      ensureEditorClean(before.text);
      await swap(vault, file, before.text, after.text);
    } else if (changedLayout) {
      if (await vault.read(file) !== before.text) throw conflict();
      ensureEditorClean(before.text);
    }
  } catch (error) {
    if (changedLayout) await writeLayout(vault, side, after.raw, before.raw);
    throw error;
  }
}
module.exports = { layoutPath, readPair, derive, same, writePair };

