import {Vector3 as V, Triangle, Ray} from 'three';

// XZ broad phase. Keep very large faces separately instead of filling the grid.
const cell = n => Math.floor(n/4);
export class World {
  grid = new Map();
  large = [];
  faces = [];
  constructor(layers) {
    for (const [layer,geo] of layers) {
      const vertex = i => new V().fromBufferAttribute(geo.attributes.position, geo.index.getX(i));
      for (let i=0; i<geo.index.count; i+=3) {
        const tri = new Triangle(vertex(i),vertex(i+1),vertex(i+2));
        const normal = tri.getNormal(new V());
        if (!normal.lengthSq()) continue;
        const {a,b,c} = tri;
        const face = {tri,normal,layer,id:i/3,
          minY:Math.min(a.y,b.y,c.y),maxY:Math.max(a.y,b.y,c.y)};
        this.faces.push(face);
        const x0=cell(Math.min(a.x,b.x,c.x)), x1=cell(Math.max(a.x,b.x,c.x));
        const z0=cell(Math.min(a.z,b.z,c.z)), z1=cell(Math.max(a.z,b.z,c.z));
        if ((x1-x0+1)*(z1-z0+1)>256) { this.large.push(face); continue; }
        for (let x=x0;x<=x1;x++) for (let z=z0;z<=z1;z++) {
          const key = x+','+z;
          if (!this.grid.has(key)) this.grid.set(key,[]);
          this.grid.get(key).push(face);
        }
      }
    }
  }
  nearby(a,b,visit) {
    visit(this.large);
    for (let x=cell(Math.min(a.x,b.x));x<=cell(Math.max(a.x,b.x));x++)
      for (let z=cell(Math.min(a.z,b.z));z<=cell(Math.max(a.z,b.z));z++){
        const faces=this.grid.get(x+','+z);
        if(faces) visit(faces);
      }
  }
  segment(a,b,filter=null) {
    const dir=b.clone().sub(a);
    const minY=Math.min(a.y,b.y)-1e-7, maxY=Math.max(a.y,b.y)+1e-7;
    let limit=dir.length()+1e-7, hit=null;
    const ray=new Ray(a,dir.normalize()), p=new V();
    function test(faces) {
      for (const face of faces) {
        if(face.maxY<minY || face.minY>maxY || (filter && !filter(face))) continue;
        const {a:v,b:w,c:u}=face.tri;
        if (!ray.intersectTriangle(v,w,u,false,p)) continue;
        const d=p.distanceTo(a);
        if (d<limit) { hit={face,point:p.clone()}; limit=d; }
      }
    }
    this.nearby(a,b,test);
    return hit;
  }
}

const wall=face=>face.layer==='c' || face.layer==='w';

// Follow the wall in the vertical slice through this jump, not the whole
// connected mesh: a taller section several metres sideways is irrelevant.
function clearsCrest(world,run,barrier,{height,range}) {
  const {start,direction}=run;
  const along=p=>(p.x-start.x)*direction.x+(p.z-start.z)*direction.z;
  const across=p=>(p.z-start.z)*direction.x-(p.x-start.x)*direction.z;
  const finish=along(run.points.at(-1));
  const base=along(barrier.point);
  if(finish<base+.25)return false;
  const faces=new Set(), sections=[];
  world.nearby(start,start.clone().addScaledVector(direction,range),group=>{
    for(const face of group)if(wall(face))faces.add(face);
  });
  for(const face of faces){
    const {a,b,c}=face.tri;
    const cuts=[];
    for(const [p,q] of [[a,b],[b,c],[c,a]]){
      const u=across(p),v=across(q);
      if(Math.abs(u)<1e-7)cuts.push(p);
      else if(Math.abs(v)>=1e-7 && u*v<0)cuts.push(p.clone().lerp(q,u/(u-v)));
    }
    if(cuts.length!==2)continue;
    const [p,q]=cuts;
    if(Math.max(p.y,q.y)<barrier.point.y-.02 || Math.max(along(p),along(q))<0)continue;
    sections.push({p,q});
  }
  // Walk uphill across triangle seams (including T-junctions), across a
  // flat cap, and stop at the first downhill side. Test both ends of each
  // straight section: a concave parabola stays above the chord between them.
  const queue=[barrier.point], visited=new Set();
  let climbed=false;
  for(const point of queue){
    for(const section of sections){
      if(visited.has(section))continue;
      const {p,q}=section;
      const edge=q.clone().sub(p);
      const t=Math.max(0,Math.min(1,point.clone().sub(p).dot(edge)/(edge.lengthSq()||1)));
      if(p.clone().addScaledVector(edge,t).distanceToSquared(point)>.02**2)continue;
      visited.add(section);
      for(const end of [p,q]){
        if(end.y<point.y-.001 || (end.y<=point.y+.001 && along(end)<=along(point)))continue;
        const x=along(end),fraction=x/range;
        if(x<0 || x>=finish-.01 || start.y+4*height*fraction*(1-fraction)<=end.y+.001)return false;
        if(end.y>barrier.point.y+.001)climbed=true;
        queue.push(end);
      }
    }
  }
  return climbed;
}

function footprint(direction,radius) {
  const offsets=[new V()];
  const count=Math.ceil(radius/.125);
  for(let i=1;i<=count;i++){
    const x=radius*i/count, y=radius-Math.sqrt(Math.max(0,radius*radius-x*x));
    for(const side of [-x,x])offsets.push(new V(-direction.z*side,y,direction.x*side));
  }
  return offsets;
}

// Follow a descending surface until the full footprint has cleared the wall.
// Probe vertically rather than relying on mesh indices: PHB layers can overlap
// and adjacent triangles need not share vertices.
function slideExit(world,contact,heading,radius) {
  const lanes=footprint(heading,radius);
  const stride=.125, bodyHeight=1.7, tolerance=.025;
  const clearance=Math.max(.5,2*radius);
  let previous=contact.center, lowest=previous.y, clearDistance=0;
  for(let distance=stride;distance<=12;distance+=stride){
    const next=previous.clone().addScaledVector(heading,stride);
    let support=-Infinity, onWall=false;
    for(const offset of lanes){
      const foot=next.clone().add(offset);
      // A vertical ray alone misses thin, upright partitions between samples.
      const from=previous.clone().add(offset);
      for(const lift of [.06,bodyHeight*.5,bodyHeight-offset.y]){
        const a=from.clone().setY(from.y+lift);
        if(world.segment(a,a.clone().addScaledVector(heading,stride)))return null;
      }
      // The first surface below head height is either an obstruction or
      // support. Use the highest lane so the body cannot sink into a ridge.
      const hit=world.segment(foot.clone().setY(previous.y+bodyHeight),
        foot.clone().setY(contact.center.y-12));
      if(!hit)continue;
      const y=hit.point.y-offset.y;
      const walkable=['f','i'].includes(hit.face.layer) && Math.abs(hit.face.normal.y)>=.65;
      // Once on walkable ground a gentle rise is ordinary terrain, not a lip.
      const limit=walkable && clearDistance>0 ? previous.y+stride : lowest+tolerance;
      if(y>limit)return null;
      support=Math.max(support,y);
      if(!walkable)onWall=true;
    }
    if(Number.isFinite(support)){
      next.y=support;
      lowest=Math.min(lowest,support);
    }
    clearDistance=onWall?0:clearDistance+stride;
    if(clearDistance>=clearance)return Number.isFinite(support)
      ? {kind:'Walkable floor',point:next} : {kind:'Open edge'};
    previous=next;
  }
  return null;
}

function validateSlide(world,contact,direction,radius) {
  const n=contact.face.normal;
  const downhill=new V(n.x,0,n.z).multiplyScalar(Math.sign(n.y)).normalize();
  // Test retained forward momentum, blended motion and gravity-driven descent.
  for(const heading of [direction,direction.clone().add(downhill).normalize(),downhill]){
    const exit=slideExit(world,contact,heading,radius);
    if(exit)return exit;
  }
  return null;
}

// Sample the bottom of a rounded body across its width. A radius of zero
// reproduces a centreline probe. All layers still obstruct the flight.
export function trace(world,start,direction,{height,range,radius=.25}) {
  const points=[start.clone()];
  const steps=Math.max(48,Math.ceil(range*6));
  const offsets=footprint(direction,radius);
  for (let i=1;i<=steps;i++) {
    const t=i/steps;
    const p=start.clone().addScaledVector(direction,range*t);
    p.y+=4*height*t*(1-t);
    // Ignore only the launch surface at the initial point.
    const from=i===1 ? start.clone().lerp(p,0.001) : points.at(-1);
    let contact=null, nearest=Infinity;
    for(const offset of offsets){
      const a=from.clone().add(offset);
      const hit=world.segment(a,p.clone().add(offset));
      if(!hit)continue;
      const distance=hit.point.distanceToSquared(a);
      if(distance<nearest){
        contact={...hit,center:hit.point.clone().sub(offset)};
        nearest=distance;
      }
    }
    if (contact) {
      points.push(contact.center);
      const n=contact.face.normal, up=Math.abs(n.y);
      // PHB winding varies. Orient the normal upwards before testing whether
      // this surface actually falls away along the direction of travel.
      const downhill=n.dot(direction)*Math.sign(n.y);
      const descending=contact.center.clone().sub(start).dot(direction)>range/2;
      const slope=up<.87 || (wall(contact.face) && up<.985);
      const blocked=!descending || up<.08 || (slope ? downhill<=.001 : wall(contact.face) && downhill<-.001);
      const exit=slope && !blocked ? validateSlide(world,contact,direction,radius) : undefined;
      const kind=blocked || exit===null?'Blocked':slope?'Slope contact':'Surface contact';
      return {start,direction,points,kind,contact,slide:exit?.kind,slideEnd:exit?.point};
    }
    points.push(p);
  }
  // The envelope returns to launch height at max range. Keep the same
  // parabola falling forward only when that descent actually reaches ground.
  const envelope=points.length;
  for(let i=1;points.at(-1).y>start.y-40 && i<=steps*4;i++){
    const t=1+i/steps;
    const p=start.clone().addScaledVector(direction,range*t);
    p.y+=4*height*t*(1-t);
    const from=points.at(-1);
    let contact=null, nearest=Infinity;
    for(const offset of offsets){
      const a=from.clone().add(offset);
      const hit=world.segment(a,p.clone().add(offset));
      if(!hit)continue;
      const distance=hit.point.distanceToSquared(a);
      if(distance<nearest){
        contact={...hit,center:hit.point.clone().sub(offset)};
        nearest=distance;
      }
    }
    if(contact){
      if(walkableFloor(contact.face)){
        points.push(contact.center);
        return {start,direction,points,kind:'Open at range',contact};
      }
      break;
    }
    points.push(p);
  }
  points.length=envelope;
  return {start,direction,points,kind:'Open at range',contact:null};
}

// All launch strategies must pass the same barrier, trajectory and crest tests.
function attempt(world,start,heading,settings) {
  const low=start.clone().setY(start.y+.55);
  const barrier=world.segment(low,low.clone().addScaledVector(heading,settings.range*.8),wall);
  if(!barrier || Math.abs(barrier.face.normal.y)>.75)return null;
  const run=trace(world,start,heading,settings);
  if(run.kind==='Blocked' || !clearsCrest(world,run,barrier,settings))return null;
  return run;
}

// Identify local highs relative to the adjacent walkable triangles. Group by
// position because the same vertex can have different indices at mesh seams.
function peaks(world,center) {
  const vertices=new Map();
  for(const {tri,layer,normal} of world.faces){
    if(!['f','i'].includes(layer) || Math.abs(normal.y)<.65)continue;
    const {a,b,c}=tri;
    const min=Math.min(a.y,b.y,c.y),max=Math.max(a.y,b.y,c.y);
    for(const p of [a,b,c]){
      if(center && p.distanceToSquared(center)>400)continue;
      const key=p.toArray().map(x=>Math.round(x*1000)).join();
      const v=vertices.get(key) || {p,min,max};
      v.min=Math.min(min,v.min);
      v.max=Math.max(max,v.max);
      vertices.set(key,v);
    }
  }
  return [...vertices.values()].filter(({p,min,max})=>max-p.y<.01 && p.y-min>.05);
}

const headingAt=degrees=>new V(Math.cos(degrees*Math.PI/180),0,Math.sin(degrees*Math.PI/180));

function searchPeak(world,peak,settings,found) {
  const launches=[];
  const step=Math.min(.5,settings.range/12);
  // Project the summit and a ring of nearby takeoffs back onto exposed terrain.
  for(let i=-1;i<8;i++){
    const top=peak.clone().addScaledVector(headingAt(i*45),i<0?0:step);
    top.y+=step+.05;
    const ground=world.segment(top,top.clone().setY(peak.y-step-.05));
    if(ground && ['f','i'].includes(ground.face.layer) && Math.abs(ground.face.normal.y)>=.65)
      launches.push(ground.point);
  }
  if(!launches.length)return;
  const probe=(start,degrees)=>{
    const run=attempt(world,start,headingAt(degrees),settings);
    if(!run)return false;
    // Keep distinct far-side contacts even when the takeoffs are close.
    const duplicate=found.some(r=>r.kind===run.kind && r.start.distanceToSquared(start)<1 &&
      r.direction.dot(run.direction)>.98 && r.contact?.face===run.contact?.face &&
      r.points.at(-1).distanceToSquared(run.points.at(-1))<1);
    if(!duplicate)found.push(run);
    return true;
  };
  for(let angle=0;angle<360;angle+=15){
    // A missed summit can still have a usable run-up just behind the peak.
    const behind=peak.clone().addScaledVector(headingAt(angle),-step);
    const fallback=launches.reduce((a,b)=>a.distanceToSquared(behind)<b.distanceToSquared(behind)?a:b);
    let seed=launches[0];
    if(!probe(seed,angle)){
      if(seed===fallback || !probe(fallback,angle))continue;
      seed=fallback;
    }
    for(const start of launches)if(start!==seed)probe(start,angle);
    for(const delta of [-5,5])probe(seed,angle+delta);
  }
}

// Test both sides of steep faces, including cases without a far-side floor.
export function scan(world,settings,center=null) {
  const found=[], seen=new Set();
  const {height,range}=settings;
  for (const face of world.faces) {
    const {tri,normal}=face;
    if (!wall(face) || Math.abs(normal.y)>.7) continue;
    const mid=tri.getMidpoint(new V());
    if (center && mid.distanceTo(center)>20) continue;
    const dir=new V(normal.x,0,normal.z).normalize();
    for (const sign of [-1,1]) {
      const heading=dir.clone().multiplyScalar(sign);
      const key=[Math.round(mid.x),Math.round(mid.y),Math.round(mid.z),
        Math.round(heading.x*2),Math.round(heading.z*2)].join();
      if (seen.has(key)) continue;
      seen.add(key);
      for (const factor of [.45,.3,.6]) {
        const top=mid.clone().addScaledVector(heading,-range*factor);
        top.y+=height;
        const ground=world.segment(top,top.clone().setY(mid.y-height));
        if (!ground || !['f','i'].includes(ground.face.layer) ||
            Math.abs(ground.face.normal.y)<.65) continue;
        const start=ground.point;
        const run=attempt(world,start,heading,settings);
        if(!run)continue;
        if (!found.some(r=>r.start.distanceToSquared(start)<1 && r.direction.dot(heading)>.85))
          found.push(run);
        break;
      }
    }
  }
  if(settings.advanced){
    for(const {p} of peaks(world,center))searchPeak(world,p,settings,found);
  }
  if(found.length)classifyWalks(world,found,settings.radius??.25);
  return found;
}

const walkableFloor=face=>['f','i'].includes(face.layer) && Math.abs(face.normal.y)>=.65;

// Open jumps continue past max range and finish on the first landing surface.
export function landing(world,run) {
  if(run.kind!=='Open at range')return null;
  if(run.contact && walkableFloor(run.contact.face))return run.contact.point;
  const tip=run.points.at(-1);
  return world.segment(tip.clone().setY(tip.y+.26),tip.clone().setY(tip.y-.26),walkableFloor)?.point ?? null;
}

// Build connected walking regions once per scan. Nodes sharing a floor
// triangle can walk a straight line on it unless collision cuts across it.
// Also project onto overlapping floors within one small step (e.g. a mound).
function classifyWalks(world,runs,radius) {
  const floors=world.faces.filter(f=>['f','i'].includes(f.layer) && Math.abs(f.normal.y)>=.65);
  const groups=new Map(floors.map(f=>[f,[]]));
  const nodes=new Map();
  const root=node=>{
    while(node.parent!==node){
      node.parent=node.parent.parent;
      node=node.parent;
    }
    return node;
  };
  const ray=new Ray(new V(),new V(0,-1,0)), hit=new V();
  function add(p){
    const key=p.toArray().map(v=>Math.round(v*1000)).join();
    if(nodes.has(key))return nodes.get(key);
    const node={p};
    node.parent=node;
    nodes.set(key,node);
    ray.origin.copy(p).y+=.26;
    world.nearby(p,p,faces=>{
      for(const face of faces){
        if(!groups.has(face) || face.minY>p.y+.26 || face.maxY<p.y-.26)continue;
        const {a,b,c}=face.tri;
        if(ray.intersectTriangle(a,b,c,false,hit) && hit.y>=p.y-.26)
          groups.get(face).push({node,point:hit.clone()});
      }
    });
    return node;
  }
  const endpoints=[];
  for(const run of runs){
    let end=run.slideEnd ?? (run.kind==='Surface contact' && groups.has(run.contact.face)
      ? run.contact.point : null);
    // Open jumps finish on the landing at the end of the continued arc.
    if(!end && run.kind==='Open at range')end=landing(world,run);
    if(end)endpoints.push({run,from:add(run.start),to:add(end)});
  }
  if(!endpoints.length)return;
  for(const {tri} of floors){
    const {a,b,c}=tri;
    add(tri.getMidpoint(new V()));
    for(const [p,q] of [[a,b],[b,c],[c,a]]){
      const count=Math.min(12,Math.ceil(p.distanceTo(q)/2));
      for(let i=0;i<count;i++)add(p.clone().lerp(q,(i+.5)/count));
    }
  }
  function hits(a,b,offset){
    const side=b.clone().sub(a).setY(0);
    if(side.lengthSq()<1e-10)return false;
    side.normalize();
    for(const height of [.27,.9,1.65]){
      const shift=new V(-side.z*offset,height,side.x*offset);
      if(world.segment(a.clone().add(shift),b.clone().add(shift),wall))return true;
    }
    return false;
  }
  function clear(a,b){
    if(hits(a,b,0))return false;
    if(!radius)return true;
    // A wall beside the path can clip one side probe without closing the walk.
    return !(hits(a,b,radius) && hits(a,b,-radius));
  }
  for(const group of groups.values()){
    for(let i=1;i<group.length;i++){
      const a=group[i];
      for(let j=0;j<i;j++){
        const b=group[j],u=root(a.node),v=root(b.node);
        if(u!==v && clear(a.point,b.point))u.parent=v;
      }
    }
  }
  for(const {run,from,to} of endpoints)run.walkable=root(from)===root(to);
}
