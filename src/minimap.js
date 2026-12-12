"use strict";
const {element,svg,gesture}=require("./canvas-dom");
const {domainOf}=require("./names");
function minimapView({viewport,camera,cards,domains,transform,positions,dimensions}) {
  const minimap = element(viewport, "div", "dbd-minimap");
  const miniSvg = svg(minimap, "svg", { class: "dbd-minimap-svg", viewBox: "0 0 152 100" });
  let miniBounds = { x: 0, y: 0, scale: 1 };
  let miniVpRect;
  const updateMinimapVp = () => {
    if (!miniVpRect || !viewport.clientWidth || !viewport.clientHeight) return;
    const vx = -camera.x / camera.z, vy = -camera.y / camera.z;
    const vw = viewport.clientWidth / camera.z, vh = viewport.clientHeight / camera.z;
    miniVpRect.setAttribute("x", String((vx - miniBounds.x) * miniBounds.scale));
    miniVpRect.setAttribute("y", String((vy - miniBounds.y) * miniBounds.scale));
    miniVpRect.setAttribute("width", String(Math.max(4, vw * miniBounds.scale)));
    miniVpRect.setAttribute("height", String(Math.max(4, vh * miniBounds.scale)));
  };
  const drawMinimap = () => {
    minimap.hidden = !cards.size;
    if (!cards.size) return;
    const boxes = [...cards].map(([key, card]) => {
      const p = positions().get(key);
      return { key, p, w: dimensions.get(key).width, h: dimensions.get(key).height };
    });
    const minX = Math.min(...boxes.map(b => b.p.x)) - 40;
    const minY = Math.min(...boxes.map(b => b.p.y)) - 40;
    const maxX = Math.max(...boxes.map(b => b.p.x + b.w)) + 40;
    const maxY = Math.max(...boxes.map(b => b.p.y + b.h)) + 40;
    const scale = Math.min(152 / Math.max(1, maxX - minX), 100 / Math.max(1, maxY - minY));
    miniBounds = { x: minX, y: minY, scale };
    miniSvg.replaceChildren();
    for (const { key, p, w, h } of boxes) {
      const domainColor = typeof key === "string" ? domains.get(domainOf(key)) : null;
      const fill = domainColor || p.color;
      svg(miniSvg, "rect", {
        x: (p.x - minX) * scale, y: (p.y - minY) * scale,
        width: Math.max(2, w * scale), height: Math.max(2, h * scale),
        rx: 1.5, fill, "fill-opacity": "0.65"
      });
    }
    miniVpRect = svg(miniSvg, "rect", { class: "dbd-minimap-vp", rx: 1.5 });
    updateMinimapVp();
  };
  const panFromMini = ev => {
    const r = miniSvg.getBoundingClientRect();
    const wx = miniBounds.x + (ev.clientX - r.left) / (r.width / 152) / miniBounds.scale;
    const wy = miniBounds.y + (ev.clientY - r.top) / (r.height / 100) / miniBounds.scale;
    camera.x = viewport.clientWidth / 2 - wx * camera.z;
    camera.y = viewport.clientHeight / 2 - wy * camera.z;
    transform();
  };
  minimap.addEventListener("pointerdown", e => {
    if (e.button !== 0) return;
    e.stopPropagation();
    panFromMini(e);
    gesture(e, panFromMini, () => {});
  });
  minimap.addEventListener("wheel", e => e.stopPropagation());
  return {updateMinimapVp,drawMinimap};
}
module.exports={minimapView};
