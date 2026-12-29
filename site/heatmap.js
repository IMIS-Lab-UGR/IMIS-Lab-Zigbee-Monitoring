"use strict";
/* Mapa de color de la capa seleccionada, en planta y en volumen.
   Interpola entre sensores ponderando por la inversa del cuadrado de la
   distancia recorrida por el aire: rodea paredes y pasa por las puertas.
   Es una estimación visual, no una simulación térmica. Se carga tras app.js. */
const heatPower=2,heatSlices=28;
// Rampas secuenciales, de claro a oscuro.
const heatRamps={
 temperature:["#ffeda0","#fed976","#feb24c","#fd8d3c","#fc4e2a","#e31a1c","#b10026"],
 humidity:["#deebf7","#c6dbef","#9ecae1","#6baed6","#4292c6","#2171b5","#084594"],
 other:["#efedf5","#dadaeb","#bcbddc","#9e9ac8","#807dba","#6a51a3","#4a1486"]
};
function heatColor(ramp,t){
 const x=Math.min(1,Math.max(0,t))*(ramp.length-1),i=Math.min(ramp.length-2,Math.floor(x)),f=x-i;
 const rgb=h=>[1,3,5].map(k=>parseInt(h.slice(k,k+2),16)),a=rgb(ramp[i]),b=rgb(ramp[i+1]);
 return a.map((v,k)=>Math.round(v+(b[k]-v)*f));
}
class HeatGrid{
 constructor(g){Object.assign(this,g);this.free=Uint8Array.from(g.rows.join(""),Number);this.cache=new Map();}
 index(x,z){const i=Math.floor((x-this.x0)/this.cell),j=Math.floor((z-this.z0)/this.cell);return i<0||j<0||i>=this.nx||j>=this.nz?-1:j*this.nx+i;}
 // Celda de aire más próxima, por si el sensor está sobre una pared.
 nearest(p){
  const k=this.index(p.x,p.z);if(k>=0&&this.free[k])return k;
  let best=-1,score=Infinity;
  for(let c=0;c<this.free.length;c++)if(this.free[c]){
   const d=(this.x0+(c%this.nx+.5)*this.cell-p.x)**2+(this.z0+(Math.floor(c/this.nx)+.5)*this.cell-p.z)**2;
   if(d<score){score=d;best=c;}
  }
  return best;
 }
 // Distancia por el aire desde un punto a todas las celdas (Dijkstra, 8 vecinas).
 distances(p){
  const key=p.x+","+p.z;if(this.cache.has(key))return this.cache.get(key);
  const {nx,nz,free}=this,dist=new Float64Array(nx*nz).fill(Infinity),heap=[],start=this.nearest(p);
  const push=(d,c)=>{let i=heap.length;heap.push([d,c]);while(i){const q=(i-1)>>1;if(heap[q][0]<=d)break;heap[i]=heap[q];i=q;}heap[i]=[d,c];};
  const pop=()=>{const top=heap[0],last=heap.pop(),n=heap.length;if(n){let i=0;for(;;){let k=2*i+1;if(k>=n)break;if(k+1<n&&heap[k+1][0]<heap[k][0])k++;if(heap[k][0]>=last[0])break;heap[i]=heap[k];i=k;}heap[i]=last;}return top;};
  dist[start]=0;push(0,start);
  while(heap.length){
   const [d,c]=pop();if(d>dist[c])continue;
   const i=c%nx,j=(c-i)/nx;
   for(let v=-1;v<=1;v++)for(let u=-1;u<=1;u++){
    const a=i+u,b=j+v;if(!u&&!v||a<0||b<0||a>=nx||b>=nz)continue;
    const n=b*nx+a;if(!free[n]||u&&v&&(!free[j*nx+a]||!free[b*nx+i]))continue; // Sin cruzar esquinas.
    const e=d+this.cell*(u&&v?Math.SQRT2:1);if(e<dist[n]-1e-6){dist[n]=e;push(e,n);}
   }
  }
  this.cache.set(key,dist);return dist;
 }
 // samples: [{x,z,value}]. Devuelve NaN fuera del aire o sin camino hasta un sensor.
 field(samples){
  const out=new Float32Array(this.free.length).fill(NaN),maps=samples.map(s=>this.distances(s));
  for(let c=0;c<out.length;c++){
   if(!this.free[c])continue;
   let sum=0,total=0;
   maps.forEach((m,k)=>{if(m[c]<Infinity){const w=1/Math.max(m[c],this.cell/2)**heatPower;sum+=w*samples[k].value;total+=w;}});
   if(total)out[c]=sum/total;
  }
  return out;
 }
}
const heatSteps=[1,2,2.5,5,10];
// Intervalos entre isolíneas que dejan entre 2 y 20 bandas.
function contourSteps(lo,hi){
 const span=hi-lo,out=[];if(!(span>0))return out;
 for(let x=Math.floor(Math.log10(span))-2;x<=Math.log10(span);x++)for(const k of heatSteps.slice(0,4)){const v=Number((k*10**x).toPrecision(6));if(span/v>=2&&span/v<=20)out.push(v);}
 return out;
}
// Niveles en múltiplos de 1, 2, 2,5 o 5 × 10ⁿ: el intervalo que más se acerque a siete bandas.
function contourLevels(lo,hi,fixedStep,target=7){
 if(!(hi>lo))return {step:0,levels:[]};
 const raw=(hi-lo)/target,base=10**Math.floor(Math.log10(raw)),gap=v=>Math.abs((hi-lo)/v-target),step=fixedStep||heatSteps.map(k=>k*base).reduce((a,b)=>gap(b)<gap(a)?b:a),levels=[];
 for(let k=Math.floor(lo/step)+1;k*step<hi-step*1e-6;k++)levels.push(Number((k*step).toPrecision(12)));
 return {step,levels};
}
// Isolíneas de un nivel (marching squares) como polilíneas [[x,z],…] en metros.
function contourLines(grid,field,level){
 const {nx,nz,cell,x0,z0}=grid,segments=[],points=new Map(),links=new Map();
 // El campo se prolonga una celda para que las líneas lleguen hasta la pared.
 field.wide??=(()=>{
  const w=Float32Array.from(field);
  for(let j=0;j<nz;j++)for(let i=0;i<nx;i++){
   const c=j*nx+i;if(Number.isFinite(field[c]))continue;
   let sum=0,n=0;for(let b=Math.max(0,j-1);b<=Math.min(nz-1,j+1);b++)for(let a=Math.max(0,i-1);a<=Math.min(nx-1,i+1);a++){const v=field[b*nx+a];if(Number.isFinite(v)){sum+=v;n++;}}
   if(n)w[c]=sum/n;
  }
  return w;
 })();
 const w=field.wide;
 // Cada punto está en una arista entre dos celdas; su clave la comparten los cuadros vecinos.
 const cross=(a,b)=>{
  const key=Math.min(a,b)*2+(Math.abs(a-b)===1?0:1);
  if(!points.has(key)){const f=(level-w[a])/(w[b]-w[a]),ia=a%nx,ib=b%nx,ja=(a-ia)/nx,jb=(b-ib)/nx;points.set(key,[x0+(ia+f*(ib-ia)+.5)*cell,z0+(ja+f*(jb-ja)+.5)*cell]);}
  return key;
 };
 for(let j=0;j<nz-1;j++)for(let i=0;i<nx-1;i++){
  const q=[j*nx+i,j*nx+i+1,(j+1)*nx+i+1,(j+1)*nx+i];
  if(q.some(c=>!Number.isFinite(w[c]))||!q.some(c=>Number.isFinite(field[c])))continue;
  const up=q.map(c=>w[c]>=level),keys=[];
  for(let k=0;k<4;k++)if(up[k]!==up[(k+1)%4])keys.push(cross(q[k],q[(k+1)%4]));
  if(keys.length===2)segments.push(keys);
  else if(keys.length===4){
   // Punto de silla: decide la media de las cuatro esquinas.
   const joined=(q.reduce((a,c)=>a+w[c],0)/4>=level)===up[0];
   segments.push(...(joined?[[keys[0],keys[1]],[keys[2],keys[3]]]:[[keys[3],keys[0]],[keys[1],keys[2]]]));
  }
 }
 segments.forEach((g,n)=>g.forEach(k=>{if(!links.has(k))links.set(k,[]);links.get(k).push(n);}));
 const used=new Uint8Array(segments.length),lines=[];
 const walk=(from,n)=>{const path=[from];while(n!==undefined){used[n]=1;from=segments[n][0]===from?segments[n][1]:segments[n][0];path.push(from);n=links.get(from).find(m=>!used[m]);}return path.map(k=>points.get(k));};
 for(const [k,l] of links)if(l.length===1&&!used[l[0]])lines.push(walk(k,l[0])); // Abiertas: de pared a pared.
 segments.forEach((g,n)=>{if(!used[n])lines.push(walk(g[0],n));});               // Cerradas.
 return lines;
}
const heatMap={onchange:null};
if(typeof document!=="undefined"){
 let grid=null,gridLoad=null,on=true,field=null,range=null,heatUnit="",heatSerial=0,pointed=null;
 // Reproducción: tl es el periodo cargado; frame, el intervalo mostrado (null = última instantánea).
 let tl=null,frame=null,playing=false,clock=0,position=0,loadSerial=0;
 const toggle=el("label","check"),box=el("input");box.type="checkbox";box.checked=true;box.disabled=true;toggle.append(box," Colores");
 const style=el("select");style.setAttribute("aria-label","Estilo del mapa");
 for(const [v,t] of [["gradient","Degradado"],["contour","Contornos"]]){const o=el("option","",t);o.value=v;style.append(o);}
 const styleKey="imis-lab:heat-style:v1";style.value=safeRead(styleKey)==="contour"?"contour":"gradient";
 style.onchange=()=>{safeSave(styleKey,style.value);updateHeat();};
 // Separación entre isolíneas, por capa; vacío = automática.
 const spacing=el("label"),stepPick=el("select"),chosen=new Map();spacing.append("Cada ",stepPick);
 stepPick.onchange=()=>{chosen.set(layer[0],Number(stepPick.value));updateHeat();};
 $("viewOptions").prepend(toggle);$("mapControls").querySelector(".switch").after(style,spacing);
 const labels=el("canvas","heat-labels");labels.setAttribute("aria-hidden","true");$("markerLeaders").before(labels);
 let contours=[],contourStep=0;
 const legend=el("div","heat-legend");legend.hidden=true;
 const low=el("span","num"),bar=el("span","heat-bar"),high=el("span","num"),here=el("strong","heat-here"),note=el("small","small-muted");
 legend.append(low,bar,high,here,note);$("viewport").after(legend);
 const time=el("div","timeline"),strip=el("div","controls"),curve=el("div","curve"),play=el("button","main","Reproducir"),slider=el("input"),stamp=el("strong","heat-stamp","Última lectura"),back=el("button","","Volver a la última lectura");
 const choice=(label,options,value)=>{const s=el("select");s.setAttribute("aria-label",label);for(const [v,t] of options){const o=el("option","",t);o.value=v;s.append(o);}s.value=value;return s;};
 const period=choice("Periodo",[["1","Último día"],["3","3 días"],["7","7 días"],["30","30 días"]],"3"),speed=choice("Velocidad",[["1","1 h/s"],["3","3 h/s"],["6","6 h/s"],["24","1 día/s"]],"3");
 slider.type="range";slider.min=0;slider.max=1;slider.value=1;slider.step=1;slider.setAttribute("aria-label","Instante del histórico");
 back.hidden=true;strip.append(play,stamp,period,speed,back);
 curve.id="sensorCurve";for(const id of ["curveBase","curveOver"]){const c=el("canvas");c.id=id;c.setAttribute("aria-hidden","true");curve.append(c);}
 const tip=el("div","tooltip");tip.id="curveTip";tip.hidden=true;curve.append(tip);
 const title=el("p","note");title.id="curveTitle";
 time.append(strip,title,curve,slider);legend.after(time);
 const heatFormat=v=>v.toLocaleString("es-ES",{maximumFractionDigits:range&&range[1]-range[0]<1?2:1})+(heatUnit?" "+heatUnit:"");

 const mappable=()=>!!layer[2]&&!["occupancy","opening"].includes(layer[2]);
 const mapDevices=()=>devices.filter(d=>d.category===layer[2]&&positions[d.device]);
 const valueAt=(e,k=frame)=>tl.data[Math.floor(k/tl.bins)]?.entities?.[e.entity_id]?.[k%tl.bins]??null;
 function samples(){
  if(!mappable())return [];
  return mapDevices().map(d=>{
   const e=entityFor(d,layer[3]);
   if(frame!==null){const v=e?valueAt(e):null;return v===null?null:{...positions[d.device],value:v,unit:unit(e)};}
   const s=e&&raw(e);
   return available(s)&&String(s.state).trim()!==""&&Number.isFinite(Number(s.state))?{...positions[d.device],value:Number(s.state),unit:unit(e)}:null;
  }).filter(Boolean);
 }
 async function updateHeat(){
  const serial=++heatSerial;
  if(!modelReady||!viewer)return;
  if(!grid){
   try{gridLoad??=siteJson("./assets/grid.json");grid=new HeatGrid(await gridLoad);}
   catch(e){gridLoad=null;toggle.title="Mapa no disponible: "+e.message;return;}
   if(serial!==heatSerial)return;
  }
  setupHeat();time.hidden=!mappable();
  if(!mappable()){pause();frame=null;slider.value=slider.max;}
  if(frame!==null)labelMarkers();
  stampTime();heatMap.onchange?.();
  // La curva necesita el histórico: se carga la primera vez que se muestra el plano.
  if(!tl&&!loadSerial)loadPeriod().then(ok=>{if(ok){slider.value=slider.max;if(frame===null)stampTime();heatMap.onchange?.();}});
  const list=samples();box.disabled=list.length<2&&frame===null;style.disabled=box.disabled||!on;spacing.hidden=true;contours=[];
  if(!on||list.length<2){field=null;legend.hidden=true;viewer.invalidate();return;}
  field=grid.field(list);heatUnit=list[0].unit;
  const v=list.map(s=>s.value);range=frame===null?[Math.min(...v),Math.max(...v)]:periodRange();
  const flat=range[0]===range[1],ramp=heatRamps[layer[3]]||heatRamps.other;
  const banded=style.value==="contour"&&!flat;
  if(banded)drawBands(ramp);
  else{
   const pixels=new Uint8Array(field.length*4);
   field.forEach((x,c)=>{if(Number.isFinite(x))pixels.set([...heatColor(ramp,flat?.3:(x-range[0])/(range[1]-range[0])),255],c*4);});
   viewer.heat.upload(pixels,grid.nx,grid.nz);viewer.heat.lines([]);
  }
  legend.hidden=false;low.textContent=flat?"":(frame===null?"":"≤ ")+heatFormat(range[0]);high.textContent=(frame===null||flat?"":"≥ ")+heatFormat(range[1]);
  bar.classList.toggle("banded",banded);bar.replaceChildren();
  if(banded){bar.style.background="none";bandLegend(ramp);}
  else bar.style.background=flat?"rgb("+heatColor(ramp,.3)+")":"linear-gradient(90deg,"+ramp.join()+")";
  showPointed();
  const ys=list.map(s=>s.y),same=Math.max(...ys)-Math.min(...ys)<.3;
  note.textContent=(flat?"Todos los sensores marcan lo mismo. ":"")+"Valores estimados entre "+list.length+" sensores"+(same?", todos a unos "+(ys.reduce((a,b)=>a+b)/ys.length).toLocaleString("es-ES",{maximumFractionDigits:2})+" m del suelo":"")+"; no se mide la variación con la altura."+(frame===null||flat?"":" La escala es la misma en todo el periodo.");
  viewer.invalidate();
 }
 // Tantos decimales como necesite el intervalo: 2,5 → 1; 0,0025 → 4.
 const levelText=v=>{let d=0;while(d<8&&Math.abs(contourStep*10**d-Math.round(contourStep*10**d))>1e-6)d++;return v.toLocaleString("es-ES",{minimumFractionDigits:d,maximumFractionDigits:d});};
 const bandColor=(ramp,k,n)=>heatColor(ramp,n<2?.5:k/(n-1));
 function currentLevels(){
  const steps=contourSteps(...range),want=chosen.get(layer[0]);
  return contourLevels(...range,steps.includes(want)?want:0);
 }
 function updateSpacing(){
  const steps=contourSteps(...range),key=steps.join()+heatUnit,want=chosen.get(layer[0]);spacing.hidden=false;
  // Solo se rehace si cambia, para no cerrar el desplegable durante la animación.
  if(stepPick.dataset.key!==key){
   stepPick.dataset.key=key;
   stepPick.replaceChildren(...[0,...steps].map(v=>{const o=el("option","",v?v.toLocaleString("es-ES",{maximumFractionDigits:6})+(heatUnit?" "+heatUnit:""):"automático");o.value=v;return o;}));
  }
  stepPick.value=steps.includes(want)?want:0;
 }
 function drawBands(ramp){
  updateSpacing();
  const {step,levels}=currentLevels(),colors=Array.from({length:levels.length+1},(_,k)=>bandColor(ramp,k,levels.length+1));
  contourStep=step;
  // Textura con más detalle que la rejilla, para que las bandas sigan a las isolíneas.
  const zoom=4,{nx,nz}=grid,W=nx*zoom,H=nz*zoom,pixels=new Uint8Array(W*H*4);
  for(let y=0;y<H;y++){
   const v=(y+.5)/zoom-.5,j=Math.floor(v),fv=v-j;
   for(let x=0;x<W;x++){
    const u=(x+.5)/zoom-.5,i=Math.floor(u),fu=u-i;let sum=0,total=0;
    for(let b=0;b<2;b++)for(let a=0;a<2;a++){
     const p=i+a,q=j+b;if(p<0||q<0||p>=nx||q>=nz)continue;
     const value=field[q*nx+p];if(value!==value)continue;
     const weight=(a?fu:1-fu)*(b?fv:1-fv);sum+=weight*value;total+=weight;
    }
    if(total<.02)continue;
    const value=sum/total;let k=0;while(k<levels.length&&value>=levels[k])k++;
    // Alfa premultiplicado: el borde se funde con la pared.
    const c=colors[k],o=(y*W+x)*4;pixels[o]=c[0]*total;pixels[o+1]=c[1]*total;pixels[o+2]=c[2]*total;pixels[o+3]=255*total;
   }
  }
  viewer.heat.upload(pixels,W,H);
  contours=levels.flatMap(level=>contourLines(grid,field,level).map(points=>({level,points})));
  viewer.heat.lines(contours);
 }
 function bandLegend(ramp){
  const {levels}=currentLevels(),n=levels.length+1,every=Math.ceil(n/9);
  for(let k=0;k<n;k++){
   const b=el("span");b.style.background="rgb("+bandColor(ramp,k,n)+")";
   if(k<levels.length&&k%every===0)b.append(el("i","",levelText(levels[k])));
   bar.append(b);
  }
 }
 // Rótulos de las isolíneas: uno por línea, donde no tape sensores ni otros rótulos.
 function drawLabels(){
  const w=viewer.canvas.clientWidth,h=viewer.canvas.clientHeight,dpr=Math.min(window.devicePixelRatio||1,2),pw=Math.round(w*dpr),ph=Math.round(h*dpr);
  if(labels.width!==pw||labels.height!==ph){labels.width=pw;labels.height=ph;}
  const ctx=labels.getContext("2d");ctx.setTransform(dpr,0,0,dpr,0,0);ctx.clearRect(0,0,w,h);
  if(!field||!contours.length)return;
  ctx.font='bold 11.5px "Helvetica Neue",Helvetica,Arial,sans-serif';ctx.textAlign="center";ctx.textBaseline="middle";ctx.lineWidth=3.5;ctx.lineJoin="round";
  const taken=markerNodes.filter(m=>!m.b.hidden).map(({b})=>{const x=parseFloat(b.style.left),y=parseFloat(b.style.top);return [x-b.offsetWidth/2,y-b.offsetHeight/2,x+b.offsetWidth/2,y+b.offsetHeight/2];});
  for(const {level,points} of contours){
   const line=points.map(p=>viewer.project({x:p[0],y:viewer.heat.lineY(),z:p[1]}));
   let length=0;for(let k=1;k<line.length;k++)length+=Math.hypot(line[k].x-line[k-1].x,line[k].y-line[k-1].y);
   if(length<55)continue;
   const text=levelText(level),half=ctx.measureText(text).width/2+3;
   for(const f of [.5,.35,.65,.2,.8]){
    const k=Math.max(1,Math.min(line.length-2,Math.round(f*(line.length-1)))),p=line[k];
    const box=[p.x-half,p.y-8,p.x+half,p.y+8];
    if(!p.visible||box[0]<0||box[1]<0||box[2]>w||box[3]>h||taken.some(t=>box[0]<t[2]&&box[2]>t[0]&&box[1]<t[3]&&box[3]>t[1]))continue;
    const a=line[Math.max(0,k-3)],b=line[Math.min(line.length-1,k+3)];let angle=Math.atan2(b.y-a.y,b.x-a.x);
    if(angle>Math.PI/2)angle-=Math.PI;else if(angle<-Math.PI/2)angle+=Math.PI;
    ctx.save();ctx.translate(p.x,p.y);ctx.rotate(angle);ctx.strokeStyle="#ffffffe6";ctx.strokeText(text,0,0);ctx.fillStyle="#1b1b19";ctx.fillText(text,0,0);ctx.restore();
    taken.push(box);break;
   }
  }
 }
 // Escala común a todo el periodo; los percentiles 1–99 evitan que un pico la aplane.
 function periodRange(){
  const key=layer[0];
  if(!tl.ranges.has(key)){
   const ids=mapDevices().map(d=>entityFor(d,layer[3])?.entity_id),all=[];
   for(const day of tl.data)for(const id of ids)for(const v of day.entities?.[id]||[])if(v!==null)all.push(v);
   all.sort((a,b)=>a-b);tl.ranges.set(key,[all[Math.floor((all.length-1)*.01)],all[Math.ceil((all.length-1)*.99)]]);
  }
  return tl.ranges.get(key);
 }
 // Cambia el texto de las etiquetas sin recrearlas, para poder pulsarlas durante la animación.
 function labelMarkers(){
  for(const {b} of markerNodes){
   const d=byId.get(b.dataset.device),e=d&&entityFor(d,layer[3]);if(!e||d.category!==layer[2])continue;
   const v=valueAt(e);let s=b.querySelector(".val");
   if(!s){s=el("span","val");b.append(s);}
   s.textContent=v===null?"—":new Intl.NumberFormat("es-ES",{maximumFractionDigits:2}).format(v)+(unit(e)?" "+unit(e):"");
   b.classList.toggle("offline",v===null);b.title=b.dataset.device+" · "+s.textContent;
  }
 }
 const stampOf=k=>new Date(tl.start+k*tl.step).toLocaleString("es-ES",{weekday:"short",day:"numeric",month:"short",hour:"2-digit",minute:"2-digit"});
 function stampTime(){
  back.hidden=frame===null;
  stamp.textContent=frame===null?"Última lectura":stampOf(frame);
  slider.setAttribute("aria-valuetext",stamp.textContent);
  if(frame!==null)slider.value=frame;
 }
 async function loadPeriod(){
  if(tl?.period===period.value)return true;
  const serial=++loadSerial;stamp.textContent="Cargando…";
  try{
   const last=Date.parse(siteStatus.last_day+"T00:00:00Z"),known=new Set(siteStatus.day_list),days=[];
   for(let k=Number(period.value)-1;k>=0;k--){const day=new Date(last-k*864e5).toISOString().slice(0,10);if(day>=siteStatus.first_day)days.push(day);}
   const data=await Promise.all(days.map(day=>known.has(day)?siteTimeline(day):{}));
   if(serial!==loadSerial)return false;
   const step=data.find(d=>d.step_ms).step_ms,bins=864e5/step;
   // El periodo empieza en el primer intervalo con datos.
   const first=data[0].entities?Math.min(...Object.values(data[0].entities).map(a=>a.findIndex(v=>v!==null))):0;
   tl={period:period.value,data,step,bins,start:Date.parse(days[0]+"T00:00:00Z"),first,count:days.length*bins,ranges:new Map()};
   slider.min=first;slider.max=tl.count-1;return true;
  }catch(e){if(serial===loadSerial){stamp.textContent="No se pudo cargar: "+e.message;}return false;}
 }
 function show(k){frame=Math.min(tl.count-1,Math.max(tl.first,Math.floor(k)));updateHeat();}
 function pause(){playing=false;play.textContent="Reproducir";}
 function tick(now){
  if(!playing)return;
  if(!modelVisible()||document.hidden){pause();return;}
  position+=Math.min(.25,(now-clock)/1000)*Number(speed.value)*36e5/tl.step;clock=now;
  if(position>=tl.count-1){show(tl.count-1);pause();return;}
  if(Math.floor(position)!==frame)show(position);
  requestAnimationFrame(tick);
 }
 play.onclick=async()=>{
  if(playing){pause();return;}
  if(!await loadPeriod())return;
  position=frame===null||frame>=tl.count-1?tl.first:frame;
  playing=true;play.textContent="Pausa";clock=performance.now();show(position);requestAnimationFrame(tick);
 };
 slider.oninput=async()=>{
  // Antes de cargar, el control solo indica la proporción recorrida.
  const fraction=(slider.value-slider.min)/(slider.max-slider.min),fresh=tl?.period!==period.value;
  pause();if(!await loadPeriod())return;
  show(fresh?tl.first+fraction*(tl.count-1-tl.first):Number(slider.value));
 };
 period.onchange=async()=>{const active=frame!==null;pause();frame=null;if(await loadPeriod()&&active)show(tl.first);else{slider.value=slider.max;updateHeat();}};
 back.onclick=()=>{pause();frame=null;slider.value=slider.max;buildMarkers();};
 // Lo que necesita ui.js para seguir el instante mostrado.
 Object.defineProperties(heatMap,{frame:{get:()=>frame},tl:{get:()=>tl}});
 Object.assign(heatMap,{valueAt,stamp:stampOf,range:periodRange,seek:k=>{if(tl){pause();show(k);}}});
 // Añade el dibujo a la instancia del visor, dentro de su mismo ciclo de render.
 function setupHeat(){
  if(viewer.heat)return;
  const gl=viewer.gl,program=viewer.makeProgram(`
   attribute vec2 aCorner;uniform vec3 uCenter,uRight,uUp,uOut;uniform vec2 uSpan;uniform vec4 uCamera,uRect;uniform float uY;varying vec2 vUV;
   void main(){
    vec3 p=vec3(uRect.x+aCorner.x*uRect.z,uY,uRect.y+aCorner.y*uRect.w)-uCenter;
    vec2 xy=vec2(2.0*dot(p,uRight),2.0*dot(p,uUp))/uSpan;float z=dot(p,uOut);
    if(uCamera.x>0.5){float d=uCamera.y-z,n=uCamera.z,f=uCamera.w;gl_Position=vec4(xy*uCamera.y,(f+n)/(f-n)*d-2.0*f*n/(f-n),d);}
    else gl_Position=vec4(xy,-z/40.0,1.0);
    vUV=aCorner;
   }`,`precision mediump float;varying vec2 vUV;uniform sampler2D uField;uniform float uAlpha;void main(){gl_FragColor=texture2D(uField,vUV)*uAlpha;}`);
  const L={};for(const n of ["uCenter","uRight","uUp","uOut","uSpan","uCamera","uRect","uY","uField","uAlpha"])L[n]=gl.getUniformLocation(program,n);
  const corner=gl.getAttribLocation(program,"aCorner"),quad=gl.createBuffer(),texture=gl.createTexture();
  gl.bindBuffer(gl.ARRAY_BUFFER,quad);gl.bufferData(gl.ARRAY_BUFFER,new Float32Array([0,0,1,0,0,1,1,1]),gl.STATIC_DRAW);
  // Isolíneas: cintas de grosor constante en pantalla.
  const ribbon=viewer.makeProgram(`
   attribute vec2 aPoint,aSide;uniform vec3 uCenter,uRight,uUp,uOut;uniform vec2 uSpan;uniform vec4 uCamera;uniform float uY,uHalf;
   void main(){
    vec3 p=vec3(aPoint.x+aSide.x*uHalf,uY,aPoint.y+aSide.y*uHalf)-uCenter;
    vec2 xy=vec2(2.0*dot(p,uRight),2.0*dot(p,uUp))/uSpan;float z=dot(p,uOut);
    if(uCamera.x>0.5){float d=uCamera.y-z,n=uCamera.z,f=uCamera.w;gl_Position=vec4(xy*uCamera.y,(f+n)/(f-n)*d-2.0*f*n/(f-n),d);}
    else gl_Position=vec4(xy,-z/40.0,1.0);
   }`,`precision mediump float;void main(){gl_FragColor=vec4(0.106,0.106,0.098,1.0)*0.8;}`);
  const R={};for(const n of ["uCenter","uRight","uUp","uOut","uSpan","uCamera","uY","uHalf"])R[n]=gl.getUniformLocation(ribbon,n);
  const point=gl.getAttribLocation(ribbon,"aPoint"),side=gl.getAttribLocation(ribbon,"aSide"),strip=gl.createBuffer();let stripCount=0;
  const lines=list=>{
   const v=[];
   for(const {points} of list)for(let k=1;k<points.length;k++){
    const [ax,az]=points[k-1],[bx,bz]=points[k],d=Math.hypot(bx-ax,bz-az);if(d<1e-6)continue;
    const sx=-(bz-az)/d,sz=(bx-ax)/d;
    v.push(ax,az,sx,sz,ax,az,-sx,-sz,bx,bz,sx,sz,bx,bz,sx,sz,ax,az,-sx,-sz,bx,bz,-sx,-sz);
   }
   stripCount=v.length/4;gl.bindBuffer(gl.ARRAY_BUFFER,strip);gl.bufferData(gl.ARRAY_BUFFER,new Float32Array(v),gl.DYNAMIC_DRAW);
  };
  const lineY=()=>viewer.view==="2D"?0:1.15;
  const upload=(pixels,width,height)=>{
   gl.activeTexture(gl.TEXTURE0);gl.bindTexture(gl.TEXTURE_2D,texture);
   gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,width,height,0,gl.RGBA,gl.UNSIGNED_BYTE,pixels);
   for(const k of [gl.TEXTURE_WRAP_S,gl.TEXTURE_WRAP_T])gl.texParameteri(gl.TEXTURE_2D,k,gl.CLAMP_TO_EDGE);
   for(const k of [gl.TEXTURE_MIN_FILTER,gl.TEXTURE_MAG_FILTER])gl.texParameteri(gl.TEXTURE_2D,k,gl.LINEAR);
   gl.bindTexture(gl.TEXTURE_2D,null);
  };
  const draw=()=>{
   if(!field)return;
   const sz=viewer.size(),{r,u,o}=viewer.basis(),flat=viewer.view==="2D",n=flat?1:heatSlices,total=flat?.62:.68;
   gl.useProgram(program);gl.uniform3fv(L.uCenter,viewer.center);gl.uniform3fv(L.uRight,r);gl.uniform3fv(L.uUp,u);gl.uniform3fv(L.uOut,o);
   gl.uniform2f(L.uSpan,sz.sx,sz.sy);gl.uniform4fv(L.uCamera,viewer.camera(sz));gl.uniform4f(L.uRect,grid.x0,grid.z0,grid.nx*grid.cell,grid.nz*grid.cell);
   gl.uniform1f(L.uAlpha,1-(1-total)**(1/n));gl.uniform1i(L.uField,0);gl.activeTexture(gl.TEXTURE0);gl.bindTexture(gl.TEXTURE_2D,texture);
   gl.bindBuffer(gl.ARRAY_BUFFER,quad);gl.enableVertexAttribArray(corner);gl.vertexAttribPointer(corner,2,gl.FLOAT,false,0,0);
   gl.enable(gl.BLEND);gl.blendFunc(gl.ONE,gl.ONE_MINUS_SRC_ALPHA);gl.depthMask(false);
   if(flat)gl.disable(gl.DEPTH_TEST);
   // Láminas horizontales de abajo arriba: la cámara siempre mira desde encima.
   for(let k=0;k<n;k++){gl.uniform1f(L.uY,flat?grid.height:.08+(grid.height-.12)*(k+.5)/n);gl.drawArrays(gl.TRIANGLE_STRIP,0,4);}
   if(stripCount&&contours.length){
    gl.useProgram(ribbon);gl.uniform3fv(R.uCenter,viewer.center);gl.uniform3fv(R.uRight,r);gl.uniform3fv(R.uUp,u);gl.uniform3fv(R.uOut,o);
    gl.uniform2f(R.uSpan,sz.sx,sz.sy);gl.uniform4fv(R.uCamera,viewer.camera(sz));gl.uniform1f(R.uY,lineY());gl.uniform1f(R.uHalf,.7*sz.sx/sz.w);
    gl.bindBuffer(gl.ARRAY_BUFFER,strip);
    for(const [a,offset] of [[point,0],[side,8]]){gl.enableVertexAttribArray(a);gl.vertexAttribPointer(a,2,gl.FLOAT,false,16,offset);}
    gl.drawArrays(gl.TRIANGLES,0,stripCount);
   }
   gl.enable(gl.DEPTH_TEST);gl.depthMask(true);gl.disable(gl.BLEND);gl.blendFunc(gl.SRC_ALPHA,gl.ONE_MINUS_SRC_ALPHA);gl.bindTexture(gl.TEXTURE_2D,null);
  };
  const render=viewer.render.bind(viewer),composite=viewer.compositeAO.bind(viewer);let done=false;
  // Con oclusión ambiental hay que dibujar antes de componer, mientras existe la profundidad.
  viewer.compositeAO=(...a)=>{draw();done=true;composite(...a);};
  viewer.render=()=>{done=false;render();if(!done&&viewer.ready&&!document.hidden&&viewer.canvas.clientWidth)draw();drawLabels();};
  viewer.heat={upload,lines,lineY};
 }
 $("modelCanvas").addEventListener("pointermove",e=>{
  const r=viewer?.canvas.getBoundingClientRect();if(!r)return;
  pointed=[e.clientX-r.left,e.clientY-r.top];showPointed();
 });
 $("modelCanvas").addEventListener("pointerleave",()=>{pointed=null;showPointed()});
 function showPointed(){
  const p=pointed&&field&&viewer.pointOnPlane(...pointed,viewer.view==="2D"?0:1.15);
  const c=p?grid.index(p.x,p.z):-1,v=c<0?NaN:field[c];
  here.textContent=Number.isFinite(v)?"Aquí ≈ "+heatFormat(v):"";
 }
 box.onchange=()=>{on=box.checked;updateHeat()};
 // app.js llama a buildMarkers al cambiar de capa, de datos o de vista.
 const markersBase=buildMarkers;
 buildMarkers=function(){markersBase();updateHeat();};
}else module.exports={HeatGrid,contourSteps,contourLevels,contourLines};
