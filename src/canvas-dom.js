"use strict";
const {accentColor}=require("./layout");
function element(parent, tag, cls, text) {
  const el = parent.ownerDocument.createElement(tag);
  if (cls) el.className = cls;
  if (text !== undefined) el.textContent = text;
  parent.appendChild(el);
  return el;
}
function button(parent, cls, text, title, action) {
  const el = element(parent, "button", cls, text);
  el.type = "button"; el.title = title; el.setAttribute("aria-label", title);
  el.addEventListener("click", e => { e.stopPropagation(); action(e); });
  return el;
}
function svg(parent, tag, attrs = {}) {
  const el = parent.ownerDocument.createElementNS("http://www.w3.org/2000/svg", tag);
  for (const [k,v] of Object.entries(attrs)) el.setAttribute(k, v);
  parent.appendChild(el);
  return el;
}
function setAccent(el, color) {
  el.style.setProperty("--dbd-accent-light",color);
  el.style.setProperty("--dbd-accent-dark",accentColor(color,true));
  return el;
}
function fresh(base, names) {
  if (!names.includes(base)) return base;
  let n = 2;
  while (names.includes(base + "_" + n)) n++;
  return base + "_" + n;
}
function gesture(e, move, end, cancel = () => {}) {
  const target = e.currentTarget;
  const id = e.pointerId;
  e.preventDefault();
  target.setPointerCapture(id);
  const onMove = ev => { if (ev.pointerId === id) move(ev); };
  const stop = ev => {
    if (ev.pointerId !== id) return;
    target.removeEventListener("pointermove", onMove);
    target.removeEventListener("pointerup", stop);
    target.removeEventListener("lostpointercapture", stop);
    if (ev.type === "pointerup") end(ev);
    else cancel();
  };
  target.addEventListener("pointermove", onMove);
  target.addEventListener("pointerup", stop);
  target.addEventListener("lostpointercapture", stop);
}
module.exports={element,button,svg,setAccent,fresh,gesture};
