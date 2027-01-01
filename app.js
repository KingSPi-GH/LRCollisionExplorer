import * as T from 'three';
import {OrbitControls} from './OrbitControls.js';
import {decode} from './phb.js';
import {World,trace,scan,landing} from './physics.js';

const $=id=>document.getElementById(id);
const V=T.Vector3, fmt=p=>p.toArray().map(x=>x.toFixed(3)).join('  ');
const mapLabel=map=>map.reference?`${map.name} · ${map.reference}`:map.name;
const colors={f:0x46b663,c:0xffdf3e,w:0xff534d,i:0x428aff,d:0x6666cc,e:0x00ffff,L:0xff00ff};
const names={f:'Floor',c:'Wall',w:'Wall',i:'Stairs'};
const scene=new T.Scene(), camera=new T.PerspectiveCamera(52,1,.025,12000);
const renderer=new T.WebGLRenderer({antialias:true});
renderer.setPixelRatio(Math.min(devicePixelRatio,2));
renderer.setClearColor(0x273443);
const canvas=renderer.domElement;
$('view').append(canvas);
const controls=new OrbitControls(camera,canvas);
controls.zoomToCursor=true;
// OrbitControls scales each wheel step by the remaining orbit distance.
// Keep moving along the cursor ray when the pivot gets close instead of
// converging on it. Keep native OrbitControls for dragging and touch.
canvas.addEventListener('wheel',event=>{
  if(!controls.enabled || !controls.enableZoom || !event.deltaY)return;
  event.preventDefault();
  event.stopImmediatePropagation();
  const rect=canvas.getBoundingClientRect();
  const units=event.deltaMode===1?32:event.deltaMode===2?rect.height:1;
  const ticks=T.MathUtils.clamp(event.deltaY*units/100,-4,4);
  const distance=controls.getDistance();
  const step=Math.max(distance,2.5)*Math.expm1(ticks*.12);
  const direction=new V(2*(event.clientX-rect.left)/rect.width-1,
    1-2*(event.clientY-rect.top)/rect.height,.5).unproject(camera).sub(camera.position).normalize();
  const forward=camera.getWorldDirection(new V());
  camera.position.addScaledVector(direction,-step);
  controls.target.copy(camera.position).addScaledVector(forward,Math.max(.25,distance+step));
  controls.update();
},{capture:true,passive:false});
const light=new T.DirectionalLight(0xffffff,2.2);
light.position.set(-4,9,3);
const meshes=new T.Group(), arcs=new T.Group(), overlay=new T.Group();
arcs.renderOrder=1;
overlay.renderOrder=2;
scene.add(meshes,arcs,overlay,light,new T.HemisphereLight(0xffffff,0x9cacc7,1.55));
function render(){renderer.render(scene,camera)}
controls.addEventListener('change',render);
new ResizeObserver(()=>{
  const {clientWidth:w,clientHeight:h}=$('view');
  renderer.setSize(w,h,false);
  camera.aspect=w/h;
  camera.updateProjectionMatrix();
  render();
}).observe($('view'));

let maps=[],current,world,results=[],mode='',launch,aim,job=0;
let selected=null, batchResults=false;
let allResults=[], scanSummary='';
let searchHits=[], searchIndex=0;
let jumpHits=[], jumpIndex=0;
const settings=()=>({
  height:+$('height').value,range:+$('range').value,radius:$('radius').valueAsNumber,
  advanced:$('advanced').checked
});
function valid(){
  const {height,range,radius}=settings();
  return height>=.1 && height<=50 && range>=.1 && range<=80 && radius>=0 && radius<=2;
}
function dispose(group){
  for(const obj of group.children){obj.geometry.dispose();obj.material.dispose()}
  group.clear();
}
function focus(p,offset){
  controls.target.copy(p);
  camera.position.copy(p).add(offset);
  controls.update();
  render();
}
function focusBehind(run){
  const start=run.start, end=run.land??run.points.at(-1);
  const dir=run.direction.clone().setY(0);
  if(dir.lengthSq()<1e-8)dir.set(0,0,1);
  else dir.normalize();
  const span=Math.max(start.distanceTo(end),settings().range,4);
  const target=start.clone().lerp(end,.55);
  const cam=start.clone().addScaledVector(dir,-Math.max(5,span*.7)).add(new V(0,Math.max(1.8,span*.25),0));
  focus(target,cam.sub(target));
}
function fit(){
  const box=(meshes.children.find(m=>m.name==='f')||meshes.children[0]).geometry.boundingBox;
  const s=box.getBoundingSphere(new T.Sphere());
  focus(s.center,new V(0,1,.44).normalize().multiplyScalar(s.radius*2.5/Math.min(1,camera.aspect)));
}
async function get(url){
  const response=await fetch(url);
  if(!response.ok) throw Error(`${url}: ${response.status}`);
  return response;
}
async function load(map){
  const layers=await Promise.all(map.files.map(async f=>[f.layer,decode(await (await get(f.url)).arrayBuffer())]));
  return {layers,world:new World(layers)};
}
function reset(){
  dispose(overlay);
  selected=null;
  if(arcs.children.length)arcs.children[0].material.color.setHex(0x25edff);
  $('results').querySelector('[aria-pressed=true]')?.setAttribute('aria-pressed','false');
  launch=aim=null;
  mode='';
  $('pick').textContent='Pick launch → aim';
  $('report').textContent='Choose two surfaces to measure and test a heading.';
  render();
}
function cancel(){
  job++;
  $('batch').textContent='Scan all maps';
}
function clearResults(){
  cancel();
  batchResults=false;
  allResults=[];
  scanSummary='';
  results=[];
  drawResults();
  selected=null;
  $('results').replaceChildren();
  $('export').disabled=true;
  $('status').textContent='Searches from floor and stair layers.';
}
async function show(index,keep=false){
  if(!keep) clearResults();
  const token=++job;
  $('hud').textContent='Loading…';
  const data=await load(maps[index]);
  if(token!==job) return false;
  current=index;
  $('maps').value=index;
  world=data.world;
  reset();
  dispose(meshes);
  $('layers').replaceChildren();
  let count=0;
  for(const [key,geo] of data.layers){
    const material=new T.MeshStandardMaterial({color:colors[key],flatShading:true,side:T.DoubleSide,wireframe:$('wire').checked});
    const mesh=new T.Mesh(geo,material);
    mesh.name=key;
    meshes.add(mesh);
    count+=geo.index.count/3;
    const label=document.createElement('label'), check=document.createElement('input');
    check.type='checkbox';check.checked=true;
    check.style.accentColor='#'+material.color.getHexString();
    check.onchange=()=>{mesh.visible=check.checked;render()};
    label.append(check,` ${names[key]||key} · ${key}`);
    label.title=`${geo.index.count/3} triangles`;
    $('layers').append(label);
  }
  $('stats').textContent=`${mapLabel(maps[index])}  /  ${count.toLocaleString()} triangles`;
  $('hud').textContent='Hover a surface for native XYZ';
  drawResults();
  fit();
  return true;
}
function dot(point,color){
  const marker=new T.Mesh(new T.SphereGeometry(.105,16,12),new T.MeshBasicMaterial({color,depthTest:false}));
  marker.position.copy(point);
  marker.renderOrder=2;
  overlay.add(marker);
}
function plot(){
  if(!launch || !aim || !world) return;
  dispose(overlay);
  const direction=aim.clone().sub(launch).setY(0);
  const distance=direction.length();
  if(!valid() || distance<.001){
    $('report').textContent='Use distinct XZ points and valid jump settings.';
    render();return;
  }
  const run=trace(world,launch,direction.normalize(),settings());
  const land=landing(world,run);
  const end=land??run.points.at(-1);
  run.land=land;
  const color=run.kind==='Blocked'?0xff4030:0x5937ff;
  const path=new T.CatmullRomCurve3(run.points);
  const line=new T.Mesh(new T.TubeGeometry(path,80,.033,6),new T.MeshBasicMaterial({color,depthTest:false}));
  line.renderOrder=1;
  overlay.add(line);
  if(selected){
    const highlight=new T.Line(new T.BufferGeometry().setFromPoints(run.points),
      new T.LineBasicMaterial({color,depthTest:false}));
    overlay.add(highlight);
    const pin=new T.Points(new T.BufferGeometry().setFromPoints([launch]),
      new T.PointsMaterial({color:0xffffff,size:6,sizeAttenuation:false,depthTest:false}));
    pin.renderOrder=3;
    overlay.add(pin);
  }
  dot(launch,0xffffff);dot(aim,0xff78eb);dot(end,color);
  const slope=run.contact ? Math.acos(Math.min(1,Math.abs(run.contact.face.normal.y)))*180/Math.PI : null;
  $('report').textContent=`${selected?`Jump #${selected.number} · `:''}${run.kind}${run.contact?` · ${run.contact.face.layer} #${run.contact.face.id} · ${slope.toFixed(1)}°`:''}
Launch  ${fmt(launch)}
Aim     ${fmt(aim)}
XZ ${distance.toFixed(2)}  ΔY ${(aim.y-launch.y).toFixed(2)}
End     ${fmt(end)}
${run.slide===null?'No clear slide exit.':run.slide?`Slide exit: ${run.slide}`:'Aim sets heading only.'}${selected?.run.walkable?'\nWalking route found.':''}`;
  render();
}
const ray=new T.Raycaster();
function hit(e){
  const rect=canvas.getBoundingClientRect();
  ray.setFromCamera(new T.Vector2(2*(e.clientX-rect.left)/rect.width-1,1-2*(e.clientY-rect.top)/rect.height),camera);
  return ray.intersectObjects(meshes.children.filter(m=>m.visible),false)[0];
}
canvas.onpointermove=e=>{
  if(e.buttons)return;
  const h=hit(e);
  $('hud').textContent=h?`${h.object.name} #${h.faceIndex}  /  ${fmt(h.point)}`:'Hover a surface for native XYZ';
};
let down;
canvas.addEventListener('pointerdown',e=>down=[e.clientX,e.clientY]);
canvas.onclick=e=>{
  if(!down || Math.hypot(e.clientX-down[0],e.clientY-down[1])>4)return;
  if(!mode){
    const result=pickArc(e);
    if(result)selectResult(result,false);
    return;
  }
  const h=hit(e);
  if(!h)return;
  if(mode==='launch'){
    launch=h.point;
    dot(launch,0xffffff);render();
    mode='aim';$('pick').textContent='Click aim point';
    $('report').textContent=`Launch ${fmt(launch)}`;
  }else{
    aim=h.point;mode='';$('pick').textContent='Pick launch → aim';plot();
  }
};
canvas.ondblclick=e=>{
  const h=hit(e);
  if(h && !mode) focus(h.point,camera.position.clone().sub(h.point).multiplyScalar(.45));
};
$('wire').onchange=()=>{for(const mesh of meshes.children)mesh.material.wireframe=$('wire').checked;render()};
$('pick').onclick=()=>{reset();mode='launch';$('pick').textContent='Click launch point'};
$('clear').onclick=reset;
$('fit').onclick=fit;
for(const id of ['height','range','radius']) $(id).oninput=()=>{clearResults();plot()};
$('advanced').onchange=()=>{clearResults();reset()};

// One draw call for every candidate on this map, independent of list pagination.
function drawResults(){
  dispose(arcs);
  const local=results.filter(r=>r.index===current);
  $('arcHint').hidden=!local.length || !arcs.visible;
  $('arcHint').textContent=`${local.length} jumps on this map · Click an arc to inspect it.`;
  if(local.length){
    const count=local.reduce((sum,r)=>sum+r.path.length/3-1,0);
    const positions=new Float32Array(count*6);
    let offset=0;
    for(const {path} of local){
      for(let i=3;i<path.length;i+=3){
        positions.set(path.subarray(i-3,i+3),offset);
        offset+=6;
      }
    }
    const geometry=new T.BufferGeometry();
    geometry.setAttribute('position',new T.BufferAttribute(positions,3));
    arcs.add(new T.LineSegments(geometry,new T.LineBasicMaterial({
      color:0x25edff,depthTest:false,depthWrite:false
    })));
  }
  render();
}
$('arcs').onchange=()=>{
  arcs.visible=$('arcs').checked;
  $('arcHint').hidden=!arcs.visible || !arcs.children.length;
  render();
};

// Compare in screen pixels so distant arcs are as easy to pick as nearby ones.
function pickArc(event){
  if(!arcs.visible || !arcs.children.length)return null;
  const rect=canvas.getBoundingClientRect();
  const x=event.clientX-rect.left,y=event.clientY-rect.top;
  const p=new V(), matrix=new T.Matrix4().multiplyMatrices(camera.projectionMatrix,camera.matrixWorldInverse);
  let best=null, distance=7*7, depth=Infinity;
  for(const result of results){
    if(result.index!==current)continue;
    const {path}=result;
    let ax,ay,az;
    for(let i=0;i<path.length;i+=3){
      p.fromArray(path,i).applyMatrix4(matrix);
      const bx=(p.x+1)*rect.width/2,by=(1-p.y)*rect.height/2;
      if(Math.abs(az)<=1 && Math.abs(p.z)<=1){
        const dx=bx-ax,dy=by-ay;
        const t=T.MathUtils.clamp(((x-ax)*dx+(y-ay)*dy)/(dx*dx+dy*dy||1),0,1);
        const d=(ax+t*dx-x)**2+(ay+t*dy-y)**2;
        const z=az+t*(p.z-az);
        if(d<distance || (d===distance && z<depth)){
          best=result;distance=d;depth=z;
        }
      }
      ax=bx;ay=by;az=p.z;
    }
  }
  return best;
}
async function selectResult(result,zoom,behind=false){
  const {index,run,number}=result;
  if(index!==current && !await show(index,true))return;
  reset();
  selected=result;
  arcs.children[0]?.material.color.setHex(0x3895ae);
  $(`jump-${number}`)?.setAttribute('aria-pressed','true');
  launch=run.start;
  aim=launch.clone().addScaledVector(run.direction,settings().range);
  if(zoom){
    if(behind)focusBehind(run);
    else focus(launch.clone().lerp(run.land??run.points.at(-1),.5),new V(-run.direction.z,.65,run.direction.x).multiplyScalar(settings().range));
  }
  plot();
}

function displayResults(){
  results=$('hideWalkable').checked?allResults.filter(r=>!r.run.walkable):allResults;
  if(selected && !results.includes(selected))reset();
  const hidden=allResults.length-results.length;
  $('status').textContent=`${results.length} unverified candidates · ${scanSummary}${hidden?` · ${hidden} walkable hidden`:''}`;
  drawResults();
  $('results').replaceChildren();
  $('export').disabled=!results.length;
  let cursor=0;
  function more(){
    for(const result of results.slice(cursor,cursor+50)){
      const {index,run,number}=result;
      const btn=document.createElement('button');
      btn.id=`jump-${number}`;
      btn.setAttribute('aria-pressed',String(selected===result));
      btn.textContent=`#${number} · ${mapLabel(maps[index])} / ${run.kind}${run.walkable?' · Walkable':''} · ${fmt(run.start)}`;
      btn.onclick=()=>selectResult(result,true).catch(error);
      $('results').append(btn);
    }
    cursor+=50;
    if(cursor<results.length){
      const btn=document.createElement('button');
      btn.textContent='More candidates…';btn.onclick=()=>{btn.remove();more()};
      $('results').append(btn);
    }
  }
  more();
}
$('hideWalkable').onchange=()=>{if(scanSummary)displayResults()};
async function search(scope){
  if(!world || !valid())return $('status').textContent='Check height, range and radius.';
  reset();
  clearResults();
  batchResults=scope==='batch';
  const token=job, params=settings(), center=controls.target.clone();
  const indices=scope==='batch'?maps.map((_,i)=>i):[current];
  if(scope==='batch') $('batch').textContent='Stop scan';
  let failed=0;
  for(const [i,index] of indices.entries()){
    $('status').textContent=`Scanning ${i+1}/${indices.length} · ${allResults.length} candidates`;
    await new Promise(resolve=>setTimeout(resolve,10));
    if(token!==job)return;
    try{
      const data=index===current?{world}:await load(maps[index]);
      if(token!==job)return;
      const runs=scan(data.world,params,scope==='near'?center:null);
      for(const run of runs){
        const land=landing(data.world,run);
        const tip=land??run.points.at(-1);
        const path=new Float32Array(run.points.length*3);
        run.points.forEach((p,i)=>p.toArray(path,i*3));
        run.land=land;
        run.points=[tip];
        allResults.push({index,run,path,number:allResults.length+1});
      }
    }catch(error){failed++;console.warn(maps[index],error)}
  }
  if(token!==job)return;
  $('batch').textContent='Scan all maps';
  scanSummary=`${failed} maps failed`;
  displayResults();
}
for(const id of ['near','scan','batch']) $(id).onclick=()=>{
  if(id==='batch' && $('batch').textContent==='Stop scan'){
    cancel();scanSummary='Stopped';displayResults();
  }else search(id);
};
$('export').onclick=()=>{
  const rows=['map,status,height,range,radius,startX,startY,startZ,endX,endY,endZ,layer,triangle,slideExit,walkingRouteFound'];
  for(const {index,run} of results)rows.push([maps[index].name,run.kind,settings().height,settings().range,settings().radius,
    ...run.start.toArray(),...(run.land??run.points.at(-1)).toArray(),run.contact?.face.layer,run.contact?.face.id,run.slide,!!run.walkable].join(','));
  const a=document.createElement('a');
  a.href=URL.createObjectURL(new Blob([rows.join('\r\n')],{type:'text/csv'}));
  a.download='lr-candidates.csv';a.click();setTimeout(()=>URL.revokeObjectURL(a.href),1000);
};
function error(e){$('hud').textContent=e.message}
function mapText(map){
  return [map.name,map.folder,map.reference].filter(Boolean).join(' ').toLowerCase();
}
function searchOpen(){return !$('search').hidden}
function closeSearch(){
  $('search').hidden=true;
  $('mapQuery').value='';
  $('mapHits').replaceChildren();
  searchHits=[];searchIndex=0;
  $('mapQuery').blur();
}
function renderSearch(){
  const query=$('mapQuery').value.trim().toLowerCase().split(/\s+/).filter(Boolean);
  searchHits=maps.map((map,index)=>({map,index})).filter(({map})=>{
    const text=mapText(map);
    return query.every(token=>text.includes(token));
  });
  if(!searchHits.length)searchIndex=0;
  else if(searchIndex>=searchHits.length)searchIndex=searchHits.length-1;
  const hits=$('mapHits');
  hits.replaceChildren();
  if(!searchHits.length){
    const empty=document.createElement('small');
    empty.textContent='No matching maps';
    hits.append(empty);
    $('mapQuery').removeAttribute('aria-activedescendant');
    return;
  }
  searchHits.forEach(({map,index},i)=>{
    const button=document.createElement('button');
    button.type='button';
    button.id=`mapHit-${i}`;
    button.setAttribute('role','option');
    button.setAttribute('aria-selected',i===searchIndex);
    button.textContent=mapLabel(map);
    button.title=map.folder;
    button.onclick=()=>chooseSearch(i);
    hits.append(button);
  });
  const active=$(`mapHit-${searchIndex}`);
  $('mapQuery').setAttribute('aria-activedescendant',active.id);
  active.scrollIntoView({block:'nearest'});
}
function moveSearch(step){
  if(!searchHits.length)return;
  searchIndex=(searchIndex+step+searchHits.length)%searchHits.length;
  renderSearch();
}
function openSearch(){
  $('search').hidden=false;
  $('mapQuery').value='';
  const currentHit=maps.findIndex((_,index)=>index===current);
  searchIndex=Math.max(0,currentHit);
  renderSearch();
  $('mapQuery').focus();
}
async function chooseSearch(index=searchIndex){
  const hit=searchHits[index];
  if(!hit)return;
  closeSearch();
  canvas.focus();
  if(hit.index!==current)await show(hit.index,batchResults && !!scanSummary);
}
function typingTarget(target){
  const tag=target.tagName;
  return tag==='INPUT' || tag==='TEXTAREA' || tag==='SELECT';
}
function jumpSearchOpen(){return !$('jumpSearch').hidden}
function closeJumpSearch(){
  $('jumpSearch').hidden=true;
  $('jumpQuery').value='';
  $('jumpHits').replaceChildren();
  jumpHits=[];jumpIndex=0;
  $('jumpQuery').blur();
}
function renderJumpSearch(){
  const query=$('jumpQuery').value.trim().replace(/^#/,'');
  jumpHits=allResults.filter(result=>!query || String(result.number).startsWith(query));
  jumpHits.sort((a,b)=>{
    const ae=String(a.number)===query, be=String(b.number)===query;
    if(query && ae!==be)return ae?-1:1;
    return a.number-b.number;
  });
  if(!jumpHits.length)jumpIndex=0;
  else if(jumpIndex>=jumpHits.length)jumpIndex=jumpHits.length-1;
  const hits=$('jumpHits');
  hits.replaceChildren();
  if(!allResults.length){
    const empty=document.createElement('small');
    empty.textContent='No jumps found. Run a jump search first.';
    hits.append(empty);
    $('jumpQuery').removeAttribute('aria-activedescendant');
    return;
  }
  if(!jumpHits.length){
    const empty=document.createElement('small');
    empty.textContent='No matching jumps';
    hits.append(empty);
    $('jumpQuery').removeAttribute('aria-activedescendant');
    return;
  }
  jumpHits.forEach((result,i)=>{
    const {index,run,number}=result;
    const button=document.createElement('button');
    button.type='button';
    button.id=`jumpHit-${i}`;
    button.setAttribute('role','option');
    button.setAttribute('aria-selected',i===jumpIndex);
    button.textContent=`#${number} · ${mapLabel(maps[index])} / ${run.kind}${run.walkable?' · Walkable':''}`;
    button.onclick=()=>chooseJumpSearch(i);
    hits.append(button);
  });
  const active=$(`jumpHit-${jumpIndex}`);
  $('jumpQuery').setAttribute('aria-activedescendant',active.id);
  active.scrollIntoView({block:'nearest'});
}
function moveJumpSearch(step){
  if(!jumpHits.length)return;
  jumpIndex=(jumpIndex+step+jumpHits.length)%jumpHits.length;
  renderJumpSearch();
}
function openJumpSearch(){
  $('jumpSearch').hidden=false;
  $('jumpQuery').value='';
  jumpIndex=Math.max(0,allResults.findIndex(result=>result===selected));
  renderJumpSearch();
  $('jumpQuery').focus();
}
async function chooseJumpSearch(index=jumpIndex){
  const result=jumpHits[index];
  if(!result)return;
  closeJumpSearch();
  canvas.focus();
  if($('hideWalkable').checked && result.run.walkable){
    $('hideWalkable').checked=false;
    displayResults();
  }
  await selectResult(result,true,true);
}
try{
  maps=await (await get('/maps')).json();
  if(!maps.length)throw Error('No PHB groups found. Start with a map directory.');
  maps.forEach((map,i)=>{
    const option=new Option(mapLabel(map),i);option.title=map.folder;$('maps').add(option);
  });
  $('maps').onchange=()=>show(+$('maps').value,batchResults && !!scanSummary).catch(error);
  canvas.tabIndex=0;
  $('mapQuery').oninput=()=>{searchIndex=0;renderSearch()};
  $('search').onclick=event=>{if(event.target===$('search'))closeSearch()};
  $('mapQuery').onkeydown=event=>{
    if(event.key==='ArrowDown'){event.preventDefault();moveSearch(1)}
    else if(event.key==='ArrowUp'){event.preventDefault();moveSearch(-1)}
    else if(event.key==='Enter'){event.preventDefault();chooseSearch().catch(error)}
    else if(event.key==='Escape'){event.preventDefault();closeSearch()}
  };
  $('jumpQuery').oninput=()=>{jumpIndex=0;renderJumpSearch()};
  $('jumpSearch').onclick=event=>{if(event.target===$('jumpSearch'))closeJumpSearch()};
  $('jumpQuery').onkeydown=event=>{
    if(event.key==='ArrowDown'){event.preventDefault();moveJumpSearch(1)}
    else if(event.key==='ArrowUp'){event.preventDefault();moveJumpSearch(-1)}
    else if(event.key==='Enter'){event.preventDefault();chooseJumpSearch().catch(error)}
    else if(event.key==='Escape'){event.preventDefault();closeJumpSearch()}
  };
  document.addEventListener('keydown',event=>{
    if(searchOpen() || jumpSearchOpen()){
      if(event.key==='Escape'){
        event.preventDefault();
        if(searchOpen())closeSearch();
        else closeJumpSearch();
      }
      return;
    }
    if(event.altKey || event.ctrlKey || event.metaKey)return;
    if(event.key==='f' || event.key==='F'){
      if(typingTarget(event.target))return;
      event.preventDefault();
      openSearch();
      return;
    }
    if(event.key==='j' || event.key==='J'){
      if(typingTarget(event.target))return;
      event.preventDefault();
      openJumpSearch();
      return;
    }
    if(event.key==='c' || event.key==='C'){
      if(typingTarget(event.target))return;
      event.preventDefault();
      reset();
      return;
    }
    if(event.key!=='PageUp' && event.key!=='PageDown')return;
    if(typingTarget(event.target))return;
    const next=current+(event.key==='PageDown'?1:-1);
    if(next<0 || next>=maps.length)return;
    event.preventDefault();
    show(next,batchResults && !!scanSummary).catch(error);
  });
  const shrine=maps.findIndex(m=>m.name==='b_loc100 · P307');
  if(shrine>=0 && await show(shrine)){
    focus(new V(22,12,-499.93),new V(-19,7,6));
  }else if(shrine<0)await show(0);
}catch(e){error(e)}
