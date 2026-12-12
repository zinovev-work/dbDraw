"use strict";
const {domainOf}=require("./names");
const {svg,element,button}=require("./canvas-dom");

function domainOverview(viewport,doc,domains,open) {
  const groups=new Map();
  for (const t of doc.tables) {
    const domain=domainOf(t.name);
    if (!groups.has(domain)) groups.set(domain,[]);
    groups.get(domain).push(t.name);
  }
  if (!groups.size || (groups.size===1 && groups.has(""))) return;
  const overlay=element(viewport,"div","dbd-overview-map");
  const graph=svg(overlay,"svg",{viewBox:"0 0 100 100",preserveAspectRatio:"none","aria-hidden":"true"});
  const points=new Map();
  for (const [domain,names] of groups) {
    const angle=2*Math.PI*points.size/groups.size;
    const radius=groups.size===1?0:34;
    const x=50+radius*Math.cos(angle), y=50+radius*Math.sin(angle);
    points.set(domain,{x,y});
    const node=button(overlay,"",(domain||"Без домена")+" · "+names.length,"Открыть таблицы домена",()=>open(names));
    node.style.left=x+"%";node.style.top=y+"%";
    node.style.borderColor=domains.get(domain)??"var(--interactive-accent)";
  }
  const edges=new Map();
  for (const {from,to} of doc.validRefs) {
    const a=domainOf(from.table),b=domainOf(to.table);
    if (a===b) continue;
    const key=JSON.stringify([a,b].sort());
    edges.set(key,(edges.get(key)??0)+1);
  }
  for (const [key,count] of edges) {
    const [a,b]=JSON.parse(key).map(n=>points.get(n));
    const line=svg(graph,"line",{x1:a.x,y1:a.y,x2:b.x,y2:b.y,stroke:"currentColor","vector-effect":"non-scaling-stroke","stroke-width":Math.min(6,1+Math.log2(count))});
    svg(line,"title").textContent="Связей: "+count;
  }
}
module.exports={domainOverview};
