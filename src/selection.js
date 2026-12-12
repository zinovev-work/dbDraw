"use strict";
const {alignment,duplicate,domainChanges,shortestPath,joinSQL}=require("./workspace");

function selectionTools({doc,layout,viewState,options,host,world,cards,positions,local,gesture,element,onEdit,showPath}) {
  const selected=viewState.selected ??= new Set();
  const locked=new Set(layout.locked);
  const names=()=>[...selected].filter(n=>cards.has(n) && !cards.get(n).hidden);
  const movable=()=>names().filter(n=>!locked.has(n));
  function paint() {
    for (const [name,card] of cards) if (typeof name==="string") {
      card.classList.toggle("dbd-selected",selected.has(name));
      card.classList.toggle("dbd-locked",locked.has(name));
    }
  }
  function clear() { selected.clear(); paint(); }
  function pick(name,e) {
    if (e.shiftKey) {
      e.preventDefault(); e.stopPropagation();
      if (selected.has(name)) selected.delete(name); else selected.add(name);
      paint(); host.focus({preventScroll:true});
    }
  }
  function marquee(e) {
    const a=local(e.clientX,e.clientY), prior=new Set(selected);
    const box=element(world,"div","dbd-marquee");
    gesture(e,ev=>{
      const b=local(ev.clientX,ev.clientY);
      const x=Math.min(a.x,b.x), y=Math.min(a.y,b.y), w=Math.abs(a.x-b.x), h=Math.abs(a.y-b.y);
      Object.assign(box.style,{left:x+"px",top:y+"px",width:w+"px",height:h+"px"});
      for (const [n,c] of cards) {
        if (typeof n!=="string" || c.hidden) continue;
        const p=positions().get(n);
        if (prior.has(n) || (p.x<x+w && p.y<y+h && p.x+c.offsetWidth>x && p.y+c.offsetHeight>y)) selected.add(n);
        else selected.delete(n);
      }
      paint();
    },()=>box.remove(),()=>{box.remove(); selected.clear(); for (const n of prior) selected.add(n); paint();});
  }
  function move(tables) {
    if (tables.length) onEdit({kind:"layout",arrangement:{tables,notes:[]}});
  }
  function align(mode) {
    const boxes=movable().map(name=>({name,...positions().get(name),width:cards.get(name).offsetWidth,height:cards.get(name).offsetHeight}));
    if (boxes.length>1) move(alignment(boxes,mode));
  }
  function copy() {
    const list=names();
    if (!list.length) return;
    viewState.clip={doc,names:list,points:new Map(positions()),offset:0};
    options.notify("Скопировано таблиц: "+list.length);
  }
  function paste() {
    const clip=viewState.clip;
    if (!clip) return;
    const {lines,mapping}=duplicate(clip.doc,clip.names,doc);
    clip.offset+=48;
    const tables=[...mapping].map(([old,name])=>{
      const p=clip.points.get(old);
      return {...p,name,x:p.x+clip.offset,y:p.y+clip.offset,dx:0,dy:0};
    });
    selected.clear();
    for (const t of tables) selected.add(t.name);
    onEdit({kind:"batch",steps:[{kind:"append",lines},{kind:"layout",arrangement:{tables,notes:[]}}]});
  }
  function path(start) {
    const others=doc.tables.map(t=>t.name).filter(n=>n!==start);
    if (!others.length) return options.notify("Нужна вторая таблица.");
    others.sort((a,b)=>Number(selected.has(b))-Number(selected.has(a)));
    options.ask("Путь от "+start,[["end","До таблицы",others],["dialect","SQL",[["postgres","PostgreSQL"],["mssql","MS SQL Server"]]]],({end,dialect})=>{
      const result=shortestPath(doc,start,end);
      if (!result) throw Error("Путь не найден.");
      showPath(result);
      options.report({sql:joinSQL(result,dialect)});
    });
  }
  function choices(name) {
    const list=name && !selected.has(name)?[name]:names();
    const actions=[];
    if (name) actions.push(["Найти путь…",()=>path(name)]);
    if (list.length) {
      const unlock=list.every(n=>locked.has(n));
      actions.push([unlock?"Открепить таблицы":"Закрепить таблицы",()=>{
        for (const n of list) if (unlock) locked.delete(n); else locked.add(n);
        const steps=[{kind:"layout",preferences:{locked:[...locked]}}];
        if (!unlock) steps.push({kind:"layout",arrangement:{tables:list.map(name=>({name,...positions().get(name)})),notes:[]}});
        onEdit({kind:"batch",steps});
      }]);
      actions.push(["Копировать таблицы · "+list.length,()=>{clear(); for (const n of list) selected.add(n); paint(); copy();}]);
      if (list.length>1) {
        actions.push(["Выровнять группу…",()=>options.ask("Расположение таблиц",[["mode","Действие",[
          ["left","По левому краю"],["right","По правому краю"],["top","По верхнему краю"],["bottom","По нижнему краю"],
          ["spaceX","Равные интервалы по горизонтали"],["spaceY","Равные интервалы по вертикали"]]]],({mode})=>align(mode))]);
        actions.push(["Домен группы…",()=>options.ask("Назначить домен",[["input","Домен (пусто для снятия)",""]],({input})=>
          onEdit({kind:"batch",steps:domainChanges(doc,list,input)}))]);
      }
    }
    if (viewState.clip) actions.push(["Вставить таблицы",paste]);
    return actions;
  }
  return {selected,locked,movable,names,move,marquee,paint,clear,pick,choices,copy,paste};
}
module.exports={selectionTools};
