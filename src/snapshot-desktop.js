"use strict";

const { buildSnapshot } = require("./snapshot");

function readTheme(host, document) {
  const style = document.defaultView.getComputedStyle(host);
  const color = (name, fallback) => style.getPropertyValue(name).trim() || fallback;
  const dark = style.colorScheme === "dark";
  const font = [color("--font-interface",""), "system-ui", "sans-serif"].filter(Boolean).join(", ");
  const mono = [color("--font-monospace",""), "ui-monospace", "monospace"].filter(Boolean).join(", ");
  const context = document.createElement("canvas").getContext("2d");
  return {
    dark, font, mono,
    background: color("--dbd-paper", dark ? "#202020" : "#fff"),
    card: color("--dbd-card", dark ? "#262626" : "#f6f6f6"),
    border: color("--dbd-border", dark ? "#444" : "#ccc"),
    text: color("--dbd-text", dark ? "#eee" : "#222"),
    muted: color("--dbd-sub", dark ? "#bbb" : "#555"),
    measure(value,size,bold,monospace) {
      context.font = `${bold ? "600" : "400"} ${size}px ${monospace ? mono : font}`;
      return context.measureText(value).width;
    }
  };
}

async function pngBytes(document, { svg, width, height }) {
  // Chromium has a finite 2D canvas size and allocation can otherwise exhaust memory.
  if (width > 16384 || height > 16384 || width * height > 64_000_000) {
    throw Error("Схема слишком велика для PNG. Сохраните её в SVG.");
  }
  const win = document.defaultView;
  const url = win.URL.createObjectURL(new win.Blob([svg], { type:"image/svg+xml;charset=utf-8" }));
  try {
    const image = new win.Image();
    image.src = url;
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = width; canvas.height = height;
    const context = canvas.getContext("2d");
    if (!context) throw Error("Не удалось создать изображение.");
    context.drawImage(image,0,0);
    const blob = await new Promise(resolve => canvas.toBlob(resolve,"image/png"));
    if (!blob) throw Error("Не удалось сохранить PNG.");
    return new Uint8Array(await blob.arrayBuffer());
  } finally { win.URL.revokeObjectURL(url); }
}

async function snapshotData(doc, layout, host, view, format) {
  const document = host.ownerDocument;
  const snapshot = buildSnapshot(doc,layout,readTheme(host,document),view);
  return format === "png" ? pngBytes(document,snapshot) : snapshot.svg;
}

module.exports = { snapshotData };
