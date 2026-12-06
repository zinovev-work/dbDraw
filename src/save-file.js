"use strict";

async function saveFile(app, window, suggested, extension, data) {
  const type = extension.toUpperCase();
  const remote = window.electron.remote;
  const choice = await remote.dialog.showSaveDialog(remote.getCurrentWindow(), {
    title:`Сохранить ${type} как`,
    defaultPath:app.vault.adapter.getFullPath(suggested),
    filters:[{name:type,extensions:[extension]}],
    properties:["createDirectory","showOverwriteConfirmation"]
  });
  if (choice.canceled || !choice.filePath) return null;
  await require("node:fs/promises").writeFile(choice.filePath,data);
  return choice.filePath;
}

module.exports = { saveFile };
