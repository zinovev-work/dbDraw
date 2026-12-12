"use strict";

// Try short elbows first, then detours along the margins of intervening cards.
function route(a,b,right,destRight,style,boxes=[],lane=0) {
  const point = p => p.x+" "+p.y;
  const step = 18 + lane*8;
  const start = {x:a.x+(right?step:-step),y:a.y};
  const end = {x:b.x+(destRight?step:-step),y:b.y};
  const path = [a,start];
  if (style !== "straight") {
    const middle = right === destRight ? (right?Math.max:Math.min)(start.x,end.x)
      : (start.x+end.x)/2 + lane*8;
    const elbow = x => [start,{x,y:a.y},{x,y:b.y},end];
    const detour = y => [start,{x:start.x,y},{x:end.x,y},end];
    const obstacles = boxes.filter(r => r.x+r.width+8 >= Math.min(start.x,end.x) &&
      r.x-8 <= Math.max(start.x,end.x));
    function blocked(points) {
      return obstacles.some(r => points.slice(1).some((p,i) =>
        Math.min(p.x,points[i].x)<r.x+r.width+6 && Math.max(p.x,points[i].x)>r.x-6 &&
        Math.min(p.y,points[i].y)<r.y+r.height+6 && Math.max(p.y,points[i].y)>r.y-6));
    }
    let points = elbow(middle);
    if (blocked(points) || (lane && a.y === b.y)) {
      const ys = new Set([a.y-step,a.y+step,b.y-step,b.y+step]);
      for (const r of obstacles) { ys.add(r.y-step); ys.add(r.y+r.height+step); }
      const cost = y => Math.abs(y-a.y)+Math.abs(y-b.y);
      points = [...ys].sort((x,y)=>cost(x)-cost(y)).map(detour).find(p=>!blocked(p)) ?? points;
    }
    path.push(...points.slice(1,-1));
  }
  path.push(end,b);
  const clean = path.filter((p,i) => !i || p.x!==path[i-1].x || p.y!==path[i-1].y);
  let d = "M "+point(a);
  for (let i=1;i<clean.length;i++) {
    const p=clean[i], prev=clean[i-1], next=clean[i+1];
    if (style !== "rounded" || !next) { d+=" L "+point(p); continue; }
    const near = q => {
      const t=Math.min(.5,8/Math.hypot(q.x-p.x,q.y-p.y));
      return point({x:p.x+(q.x-p.x)*t,y:p.y+(q.y-p.y)*t});
    };
    d+=" L "+near(prev)+" Q "+point(p)+" "+near(next);
  }
  return d;
}
module.exports={route};
