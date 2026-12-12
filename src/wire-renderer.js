"use strict";
const {svg,setAccent,gesture}=require("./canvas-dom");
const {endpointColumns,endpointLabel,wireFields,inferredReverse,wireGeometry}=require("./wires");
const {domainOf}=require("./names");
function wireRenderer({viewState,layout,cards,rows,dimensions,wires,relations,domains,preview,locate,onEdit,onMenu,local,uniqueKeys,compoundKeys,primary,positions,highlight}) {
  let hoverClear;
  function clearWireHover() {
    hoverClear?.();
    hoverClear = null;
  }
  const paths=new Map();
  let boxes;
  function drawWires(changed) {
    if (viewState.hideWires) return;
    clearWireHover();
    const partial=changed instanceof Set;
    if (layout.style==="rounded" || layout.style==="orthogonal")
      boxes=[...cards.keys()].map(key=>({...positions().get(key),...dimensions.get(key)}));
    if (paths.size) {
      for (const [ref,update] of paths) {
        if (!partial || changed.has(ref.from.table) || changed.has(ref.to.table)) update();
      }
      return;
    }
    const draft = wires.querySelector(".dbd-draft");
    wires.replaceChildren();
    const wireEls = [];
    for (const {ref, settings, child, parent, one, lane} of relations) {
      const source = positions().get(ref.from.table);


      const wireColor = domains.get(domainOf(ref.from.table)) || source.color;
      const line = setAccent(svg(wires, "path", { class:"dbd-wire" }), wireColor);
      const arrow = one && layout.notation !== "crowsfoot" ? null : setAccent(svg(wires, "path", { class:"dbd-wire dbd-arrow" }), wireColor);
      const hit = preview ? null : svg(wires, "path", { class:"dbd-hit" });
      for (const path of [line,arrow]) if (path) {
        path.dataset.emphasis = highlight().active ? (highlight().wires.has(ref) ? "strong" : "dim") : "";
        wireEls.push(path);
      }
      const caption=viewState.labels?svg(wires,"text",{class:"dbd-caption"}):null;
      if (caption) caption.textContent=endpointLabel(ref.from);
      function updatePath(via) {
        const from={...positions().get(ref.from.table),...dimensions.get(ref.from.table)};
        const to={...positions().get(ref.to.table),...dimensions.get(ref.to.table)};
        const { path, tip } = wireGeometry(from, to, locate(ref.from, false).y, locate(ref.to, false).y,
          via, one ? null : child === ref.from, layout.notation,layout.style,boxes,lane);
        line.setAttribute("d", path);
        hit?.setAttribute("d", path);
        if (arrow) arrow.setAttribute("d", tip);
        if (caption && line.getTotalLength()) {
          const mid=line.getPointAtLength(line.getTotalLength()/2);
          caption.setAttribute("x",mid.x); caption.setAttribute("y",mid.y-5);
        }
      }
      paths.set(ref,()=>{
        updatePath(settings?.via);
        for (const el of [line,arrow,caption]) if (el)
          el.dataset.emphasis=highlight().active?(highlight().wires.has(ref)?"strong":"dim"):"";
      });
      updatePath(settings?.via);
      if (preview) continue;
      const label = endpointLabel;
      svg(hit,"title").textContent = (one ? "Один к одному" : "Один ко многим") + " · " + label(parent) + " → " +
        label(child) + "\nПотяните линию, чтобы изменить изгиб" + (settings?.via ? "\nДвойной щелчок сбрасывает изгиб" : "");
      hit.addEventListener("pointerenter", () => {
        if (highlight().active) return;
        clearWireHover();
        const touched = [];
        for (const el of wireEls) {
          el.dataset.hover = el === line || el === arrow ? "strong" : "dim";
          touched.push(el);
        }
        for (const end of [ref.from, ref.to]) {
          const card = cards.get(end.table);
          if (card) { card.dataset.hover = "strong"; touched.push(card); }
          for (const col of endpointColumns(end)) {
            const r = rows.get(end.table)?.get(col);
            if (r) { r.dataset.hover = "strong"; touched.push(r); }
          }
        }
        hoverClear = () => { for (const el of touched) delete el.dataset.hover; };
      });
      hit.addEventListener("pointerleave", clearWireHover);
      const field = wireFields(ref);
      const mode = (props) => onEdit({ kind:"cardinality", ...field, offset:ref.opSpan[0], ...props });
      let dragged = false;
      hit.addEventListener("dblclick", e => {
        if (!settings?.via) return;
        e.preventDefault(); e.stopPropagation();
        onEdit({ kind:"route", ...field, via:null });
      });
      hit.addEventListener("pointerdown", e => {
        if (e.button !== 0) return;
        e.stopPropagation();
        dragged = false;
        const startX = e.clientX, startY = e.clientY;
        gesture(e, ev => {
          if (!dragged && Math.hypot(ev.clientX-startX, ev.clientY-startY) < 4) return;
          dragged = true;
          updatePath(local(ev.clientX,ev.clientY));
        }, ev => {
          if (dragged) {
            const p = local(ev.clientX,ev.clientY);
            onEdit({ kind:"route", ...field, via:{ x:Math.round(p.x), y:Math.round(p.y) } });
          }
        }, () => updatePath(settings?.via));
      });
      const menu = e => {
        e.preventDefault(); e.stopPropagation();
        if (e.type === "click" && dragged) { dragged = false; return; }
        const autoReverse = inferredReverse(ref, uniqueKeys, compoundKeys);
        const choices = [
          ["Определять по ключам", () => mode({one:false,reverse:autoReverse}), null, ref.op !== "-" && !settings?.many],
          ["Задать один к одному (1:1)", () => mode({one:true,reverse:child === ref.to}), null, ref.op === "-"]
        ];
        const hasPK = end => {
          const key = primary.get(end.table), columns = endpointColumns(end);
          return key.length === columns.length && key.every(column => columns.includes(column));
        };
        const pkFrom = hasPK(ref.from), pkTo = hasPK(ref.to);
        const source=positions().get(ref.from.table),target=positions().get(ref.to.table);
        const candidates = pkFrom !== pkTo ? [pkFrom ? ref.to : ref.from] : [ref.from,ref.to];
        for (const end of candidates) {
          let side = "";
          if (candidates.length > 1 && source.x !== target.x) {
            side = (end === ref.from) === (source.x < target.x) ? "слева, " : "справа, ";
          }
          choices.push(["Один ко многим (1:N) · многие " + side + label(end),
            () => mode({one:false,many:true,reverse:end === ref.to}), null, !!settings?.many && end === ref.from]);
        }
        if (settings?.via) choices.push(["Сбросить изгиб", () => onEdit({kind:"route", ...field, via:null})]);
        choices.push(["Удалить связь " + label(ref.from) + " → " + label(ref.to), () => onEdit({kind:"unlink", ...field, offset:ref.opSpan[0]})]);
        onMenu(e, choices);
      };
      hit.addEventListener("click", menu);
      hit.addEventListener("contextmenu", menu);
    }
    if (draft) wires.appendChild(draft);
  }
  return drawWires;
}
module.exports={wireRenderer};
