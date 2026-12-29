"use strict";
/* Histórico interactivo. Carga de una vez el resumen de 10 minutos de todos los
   sensores para el periodo elegido; al acercar, pide las lecturas originales de
   los sensores seleccionados. Sustituye a la gráfica de app.js. */
{
 const DAY=864e5,MIN_SPAN=6e5,RAW_SPAN=3*DAY,MAX_DAYS=92,MAX_SEL=6;
 const colors=["#257de0","#f47230","#00b894","#f2a600","#ee7fac","#008a17"];
 const main=$("hMain"),over=$("hOver"),strip=$("hStrip"),tip=$("hTip"),wrap=$("hWrap"),pad={l:52,r:12,t:10,b:26};
 const font='12px "Helvetica Neue",Helvetica,Arial,sans-serif';
 let vars=[],cur=null,P=null,view=null,sel=new Map(),hover=null,drag=null,plot=null,serial=0,rawSerial=0,rawTimer=0,queued=false;
 const raws=new Map(); // entidad -> {a,b,s}
 const iso=t=>new Date(t).toISOString().slice(0,10),clamp=(x,a,b)=>Math.min(b,Math.max(a,x));
 const num=(v,n)=>v.toLocaleString("es-ES",{minimumFractionDigits:n,maximumFractionDigits:n});
 const when=t=>new Date(t).toLocaleString("es-ES",{weekday:"short",day:"numeric",month:"short",hour:"2-digit",minute:"2-digit",second:"2-digit"});

 // Variables: primero las del plano; después, estados y diagnóstico.
 function buildVars(){
  const digits={temperature:1,humidity:1,carbon_dioxide:0,pm25:0,volatile_organic_compounds:0,formaldehyde:2,carbon_monoxide:0,illuminance:0},used=new Set();
  const add=(label,items,n,group)=>{if(!items.length)return;items.forEach(x=>used.add(x.e.entity_id));items.sort((a,b)=>a.d.device.localeCompare(b.d.device,"es",{numeric:true}));
   const ids=items.map(x=>x.d.device),first=items[0].e;
   vars.push({label,group,items,n,unit:unit(first),binary:first.entity_id.startsWith("binary_sensor."),summary:first.role==="measurement"&&!first.entity_id.startsWith("binary_sensor."),range:ids.length>1?ids[0]+"–"+ids.at(-1):ids[0]});};
  for(const l of layers){if(!l[2])continue;add(l[1].split(" · ")[0],devices.filter(d=>d.category===l[2]).map(d=>({d,e:entityFor(d,l[3])})).filter(x=>x.e),digits[l[3]]??1,"Medidas");}
  const rest=new Map();
  for(const d of devices)for(const e of d.entities){
   if(used.has(e.entity_id))continue;
   const n=name(e,d),key=d.category+"|"+n.replace(d.device,"Alarma");if(!rest.has(key))rest.set(key,[]);
   if(!rest.get(key).some(x=>x.d===d))rest.get(key).push({d,e});
  }
  for(const [key,items] of rest){const n=key.split("|")[1];add((items[0].d.category==="illuminance"&&n==="Alarma"?"Estado":n)+(items[0].e.role==="unverified_measurement"?" (sin verificar)":""),items,0,"Estado y diagnóstico");}
  const pick=$("hVar"),groups=new Map();
  vars.forEach((v,i)=>{if(!groups.has(v.group)){const g=el("optgroup");g.label=v.group;groups.set(v.group,g);pick.append(g);}const o=el("option","",v.label+", "+v.range);o.value=i;groups.get(v.group).append(o);});
 }
 function setVar(v,device){
  const same=cur&&cur.items[0].d.category===v.items[0].d.category;cur=v;$("hVar").value=vars.indexOf(v);
  if(device||!same){sel=new Map([[device||v.items[0].d.device,0]]);}
  for(const k of [...sel.keys()])if(!v.items.some(x=>x.d.device===k))sel.delete(k);
  if(!sel.size)sel.set(v.items[0].d.device,0);
  buildSensors();changed();
 }
 function buildSensors(){
  $("hSensors").replaceChildren(...cur.items.map(({d})=>{
   const b=button("","pick",()=>{
    if(sel.has(d.device)){if(sel.size>1)sel.delete(d.device);}
    else if(sel.size<MAX_SEL){const taken=new Set(sel.values());sel.set(d.device,colors.findIndex((_,i)=>!taken.has(i)));}
    buildSensors();changed();
   }),on=sel.has(d.device),dot=el("i");
   if(on)dot.style.background=colors[sel.get(d.device)];
   b.append(dot,d.device);b.setAttribute("aria-pressed",on);b.disabled=!on&&sel.size>=MAX_SEL;b.dataset.device=d.device;return b;
  }));
 }
 const chosen=()=>cur.items.filter(x=>sel.has(x.d.device));

 // Series: {t:[ms], v:[valor o NaN]}.
 function summarySeries(e){
  if(!P.cache.has(e.entity_id)){
   const t=[],v=[];
   P.data.forEach((day,k)=>{
    const a=day.entities?.[e.entity_id],step=day.step_ms||6e5;
    if(!a){t.push(P.days[k]);v.push(NaN);return;}
    a.forEach((x,i)=>{t.push(P.days[k]+(i+.5)*step);v.push(x===null?NaN:x);});
   });
   P.cache.set(e.entity_id,{t,v});
  }
  return P.cache.get(e.entity_id);
 }
 async function readRaw(e,device,a,b,withBad){
  const days=[];for(let t=Math.floor(a/DAY)*DAY;t<b;t+=DAY)if(siteStatus.day_list.includes(iso(t)))days.push(iso(t));
  const rows=[];
  for(const file of await Promise.all(days.map(day=>siteDay(day,device)))){
   const f=file[e.entity_id];if(!f)continue;const bad=new Set(f.x);let t=0;
   for(let i=0;i<f.s.length;i++){t+=f.t[i];if(bad.has(i)&&!withBad)continue;rows.push([t,f.s[i],bad.has(i)?"suspect":f.q[i]||"recorded"]);}
  }
  return rows;
 }
 const wantsRaw=()=>!cur.summary||view[1]-view[0]<=RAW_SPAN||!$("hideSuspect").checked;
 const covered=e=>{const r=raws.get(e.entity_id);return r&&r.a<=view[0]&&r.b>=view[1]&&r.bad===!$("hideSuspect").checked;};
 // Con muy pocas lecturas en la vista (sensores que apenas cambian) vale más el resumen.
 function seriesFor(e){
  if(wantsRaw()&&covered(e)){const s=raws.get(e.entity_id).s;if(!cur.summary)return s;const i=lower(s.t,view[0]),j=lower(s.t,view[1]);if(j-i>=5)return s;}
  return cur.summary?summarySeries(e):{t:[],v:[]};
 }
 function requestRaw(){
  clearTimeout(rawTimer);if(!P||!wantsRaw())return;
  const need=chosen().filter(x=>!covered(x.e));if(!need.length)return;
  rawTimer=setTimeout(async()=>{
   const id=++rawSerial,bad=!$("hideSuspect").checked,span=view[1]-view[0],a=Math.max(P.t0,Math.floor((view[0]-span/2)/DAY)*DAY-DAY),b=Math.min(P.t1,view[1]+span/2);
   try{
    const got=await Promise.all(need.map(x=>readRaw(x.e,x.d.device,a,b,bad)));
    need.forEach((x,i)=>raws.set(x.e.entity_id,{a:Math.max(P.t0,a),b,bad,s:{t:got[i].map(r=>r[0]),v:got[i].map(r=>historyValue(r[1])),q:got[i]}}));
   }catch(e){if(id===rawSerial)$("hNote").textContent=e.message;return;}
   redraw();
  },150);
 }

 async function loadPeriod(a,b,keep){
  const min=Date.parse(siteStatus.first_day+"T00:00:00Z"),max=Date.parse(siteStatus.last_day+"T00:00:00Z")+DAY;
  a=Math.max(a,min);b=Math.min(b,max);
  if(!(b>a)){$("hNote").textContent="No hay datos entre esas fechas. El archivo va del "+dayText(min)+" al "+dayText(max-1)+".";return;}
  if(b-a>MAX_DAYS*DAY){$("hNote").textContent="Elige un periodo de "+MAX_DAYS+" días como máximo.";return;}
  const id=++serial,days=[];$("hNote").textContent="Cargando todos los sensores…";
  for(let t=Math.floor(a/DAY)*DAY;t<b;t+=DAY)days.push(t);
  try{
   const data=await Promise.all(days.map(t=>siteStatus.day_list.includes(iso(t))?siteTimeline(iso(t)):{}));
   if(id!==serial)return;
   // Recorta el tramo inicial sin datos.
   const first=Math.min(...Object.values(data[0].entities||{}).map(v=>v.findIndex(x=>x!==null)).filter(i=>i>=0));
   if(Number.isFinite(first))a=Math.max(a,days[0]+first*data[0].step_ms);
   P={t0:a,t1:b,days,data,cache:new Map()};raws.clear();
   view=keep&&view&&view[0]>=a&&view[1]<=b?view:[a,b];
   $("hFrom").value=localDate(new Date(a)).slice(0,10);$("hTo").value=iso(b-1);
   changed();
  }catch(e){if(id===serial)$("hNote").textContent=e.message;}
 }
 const dayText=t=>new Date(t).toLocaleDateString("es-ES",{day:"numeric",month:"long",timeZone:"UTC"});
 function preset(){const end=Date.parse(siteStatus.last_day+"T00:00:00Z")+DAY;return loadPeriod(end-Number($("hPeriod").value)*DAY,end);}

 const lower=(a,x)=>{let l=0,h=a.length;while(l<h){const m=(l+h)>>1;if(a[m]<x)l=m+1;else h=m;}return l;};
 function setView(a,b){
  const span=clamp(b-a,MIN_SPAN,P.t1-P.t0);if(b-a!==span){const c=(a+b)/2;a=c-span/2;}
  a=clamp(a,P.t0,P.t1-span);view=[a,a+span];changed();
 }
 const zoom=(f,at=.5)=>{const s=view[1]-view[0],c=view[0]+at*s;setView(c-at*s*f,c+(1-at)*s*f);};
 const pan=f=>{const s=view[1]-view[0];setView(view[0]+f*s,view[1]+f*s);};
 function changed(){if(P&&cur){requestRaw();redraw();}}
 function redraw(){if(queued)return;queued=true;requestAnimationFrame(()=>{queued=false;draw();});}

 function fit(c,w,h){const d=Math.min(window.devicePixelRatio||1,2);if(c.width!==Math.round(w*d)||c.height!==Math.round(h*d)){c.width=Math.round(w*d);c.height=Math.round(h*d);}const x=c.getContext("2d");x.setTransform(d,0,0,d,0,0);x.clearRect(0,0,w,h);return x;}
 // Traza una serie; con más de dos puntos por píxel dibuja mínimo y máximo de cada columna.
 function trace(ctx,s,X,Y,a,b,color,width){
  const i0=Math.max(0,lower(s.t,a)-1),i1=Math.min(s.t.length,lower(s.t,b)+1),dense=i1-i0>2*(X(b)-X(a));
  ctx.strokeStyle=color;ctx.lineWidth=width;ctx.lineJoin="round";ctx.beginPath();let pen=false,last=0,py=0;
  const to=(x,y)=>{if(pen)ctx.lineTo(x,y);else ctx.moveTo(x,y);pen=true;};
  if(dense){
   for(let i=i0;i<i1;){
    const px=Math.round(X(s.t[i]));let lo=Infinity,hi=-Infinity,f=NaN,l=NaN;
    for(;i<i1&&Math.round(X(s.t[i]))===px;i++){const v=s.v[i];if(v!==v)continue;if(f!==f)f=v;l=v;if(v<lo)lo=v;if(v>hi)hi=v;}
    if(f!==f){pen=false;continue;}
    to(px,Y(f));to(px,Y(lo));to(px,Y(hi));to(px,Y(l));
   }
  }else for(let i=i0;i<i1;i++){
   const v=s.v[i];if(v!==v||pen&&s.t[i]-last>DAY&&!cur.binary)pen=false;if(v!==v)continue;
   const x=X(s.t[i]),y=Y(v);if(pen&&s.q)ctx.lineTo(x,py); // Entre lecturas se mantiene la última.
   to(x,y);last=s.t[i];py=y;
  }
  ctx.stroke();
  if(i1-i0<60){ctx.fillStyle=color;for(let i=i0;i<i1;i++)if(s.v[i]===s.v[i]){ctx.beginPath();ctx.arc(X(s.t[i]),Y(s.v[i]),2.3,0,7);ctx.fill();}}
 }
 function timeTicks(a,b,w){
  const M=6e4,H=36e5,steps=[M,2*M,5*M,10*M,30*M,H,2*H,3*H,6*H,12*H,DAY,2*DAY,7*DAY,14*DAY,28*DAY],step=steps.find(s=>(b-a)/s<=w/86)||28*DAY,out=[],d=new Date(a);
  if(step>=DAY){d.setHours(0,0,0,0);for(;+d<=b;d.setDate(d.getDate()+step/DAY))if(+d>=a)out.push([+d,1]);}
  else{d.setHours(0,0,0,0);for(let t=+d;t<=b;t+=step)if(t>=a){const x=new Date(t);out.push([t,x.getHours()===0&&x.getMinutes()===0]);}}
  return out.map(([t,day])=>[t,day?new Date(t).toLocaleDateString("es-ES",{weekday:"short",day:"numeric",month:"short"}):new Date(t).toLocaleTimeString("es-ES",{hour:"2-digit",minute:"2-digit"}),day]);
 }
 // Estadística ponderada por el tiempo que se mantiene cada valor.
 function stats(s,a,b){
  let lo=Infinity,hi=-Infinity,sum=0,total=0;
  for(let i=Math.max(0,lower(s.t,a)-1);i<s.t.length&&s.t[i]<b;i++){
   const v=s.v[i],end=Math.min(b,i+1<s.t.length?s.t[i+1]:b,cur.binary?b:s.t[i]+DAY),from=Math.max(a,s.t[i]);
   if(v!==v||end<=from)continue;
   lo=Math.min(lo,v);hi=Math.max(hi,v);sum+=v*(end-from);total+=end-from;
  }
  return total?{lo,hi,mean:sum/total}:null;
 }
 function draw(){
  const w=main.clientWidth,h=main.clientHeight;if(!w||!P||!cur)return;
  const [a,b]=view,list=chosen().map(x=>({...x,s:seriesFor(x.e),color:colors[sel.get(x.d.device)]})),others=cur.summary&&$("hOthers").checked?cur.items.filter(x=>!sel.has(x.d.device)).map(x=>summarySeries(x.e)):[];
  let lo=Infinity,hi=-Infinity;
  for(const s of [...list.map(x=>x.s),...others])for(let i=Math.max(0,lower(s.t,a)-1),n=lower(s.t,b);i<n;i++){const v=s.v[i];if(v<lo)lo=v;if(v>hi)hi=v;}
  const none=lo===Infinity;
  if(cur.binary){lo=-.15;hi=1.15;}else if(none){lo=0;hi=1;}else if(lo===hi){lo-=1;hi+=1;}else{const m=(hi-lo)*.06;lo-=m;hi+=m;}
  const X=t=>pad.l+(t-a)/(b-a)*(w-pad.l-pad.r),Y=v=>pad.t+(hi-v)/(hi-lo)*(h-pad.t-pad.b),ctx=fit(main,w,h);
  ctx.font=font;ctx.lineWidth=1;ctx.textAlign="right";ctx.textBaseline="middle";
  const {step,levels}=cur.binary?{step:1,levels:[0,1]}:contourLevels(lo,hi,0,5),dec=Math.max(0,Math.ceil(-Math.log10(step)-1e-9)+(String(step).match(/25/)?1:0));
  for(const v of levels){ctx.strokeStyle="#e4e4df";ctx.beginPath();ctx.moveTo(pad.l,Y(v));ctx.lineTo(w-pad.r,Y(v));ctx.stroke();ctx.fillStyle="#62625d";ctx.fillText(cur.binary?(v?"Sí":"No"):num(v,dec),pad.l-7,Y(v));}
  ctx.textAlign="center";ctx.textBaseline="alphabetic";
  for(const [t,label,day] of timeTicks(a,b,w-pad.l-pad.r)){const x=X(t);ctx.strokeStyle=day?"#c4c4bd":"#ededE8";ctx.beginPath();ctx.moveTo(x,pad.t);ctx.lineTo(x,h-pad.b);ctx.stroke();ctx.fillStyle="#62625d";ctx.fillText(label,clamp(x,pad.l+12,w-30),h-8);}
  ctx.save();ctx.beginPath();ctx.rect(pad.l,pad.t-3,w-pad.l-pad.r,h-pad.t-pad.b+6);ctx.clip();
  for(const s of others)trace(ctx,s,X,Y,a,b,"#d3d3cd",1);
  for(const x of list)trace(ctx,x.s,X,Y,a,b,x.color,1.7);
  ctx.restore();
  if(none){ctx.fillStyle="#62625d";ctx.fillText(wantsRaw()&&!chosen().every(x=>covered(x.e))?"Cargando…":"Sin registros en este tramo",pad.l+(w-pad.l-pad.r)/2,h/2);}
  plot={X,Y,w,h,list,a,b};
  drawHover();drawStrip();drawTable(list);
  const full=b-a>=P.t1-P.t0-1,detail=list.some(x=>x.s===raws.get(x.e.entity_id)?.s);
  $("hReset").disabled=$("hOut").disabled=$("hLeft").disabled=$("hRight").disabled=full;$("hIn").disabled=b-a<=MIN_SPAN;
  $("hNote").textContent=when(a).replace(/:\d\d$/,"")+" – "+when(b).replace(/:\d\d$/,"")+". "+(detail?"Todas las lecturas.":!cur.summary?"":wantsRaw()?"Medias de 10 minutos.":"Medias de 10 minutos; acerca a menos de 3 días para ver todas las lecturas.");
 }
 function drawTable(list){
  const u=cur.unit?" "+cur.unit:"",row=(cells,tag)=>{const r=el("tr");for(const c of cells){const x=el(tag);x.append(c);r.append(x);}return r;},head=el("thead"),body=el("tbody");
  head.append(row(cur.binary?["Sensor","Tiempo activo"]:["Sensor","Media","Mín.","Máx."],"th"));
  for(const x of list){const s=stats(x.s,view[0],view[1]),n=x.s===raws.get(x.e.entity_id)?.s?cur.n:Math.max(cur.n,cur.n===2?2:1),first=el("span","key"),dot=el("i");dot.style.background=x.color;first.append(dot,x.d.device);
   body.append(row(!s?[first,"—",...(cur.binary?[]:["—","—"])]:cur.binary?[first,num(s.mean*100,1)+" %"]:[first,num(s.mean,Math.max(1,cur.n))+u,num(s.lo,n)+u,num(s.hi,n)+u],"td"));}
  $("hTable").replaceChildren(head,body);
 }
 // Muestra más próxima; con held, la última registrada hasta ese instante (un día como máximo).
 function nearest(s,t,held){let i=lower(s.t,t);if(held){if(!(i<s.t.length&&s.t[i]===t))i--;return i>=0&&(cur.binary||t-s.t[i]<=DAY)?i:-1;}if(i>0&&(i===s.t.length||t-s.t[i-1]<s.t[i]-t))i--;return i<s.t.length?i:-1;}
 function drawHover(){
  if(!plot)return;const {X,Y,w,h,list}=plot,ctx=fit(over,w,h);
  if(drag?.mode==="zoom"&&Math.abs(drag.x-drag.x0)>4){const x0=clamp(drag.x0,pad.l,w-pad.r),x1=clamp(drag.x,pad.l,w-pad.r);ctx.fillStyle="#1746c71f";ctx.fillRect(Math.min(x0,x1),pad.t,Math.abs(x1-x0),h-pad.t-pad.b);ctx.strokeStyle="#1746c7";ctx.beginPath();for(const x of [x0,x1]){ctx.moveTo(x,pad.t);ctx.lineTo(x,h-pad.b);}ctx.stroke();}
  tip.hidden=hover===null;if(hover===null)return;
  // El cursor se ajusta a la muestra más próxima si está cerca.
  let t=hover;for(const x of list){const i=nearest(x.s,hover),at=x.s.t[i];if(i>=0&&at>=plot.a&&at<=plot.b&&Math.abs(X(at)-X(hover))<10){t=at;break;}}
  const points=list.map(x=>({x,i:nearest(x.s,t,!!x.s.q)})).filter(p=>p.i>=0&&p.x.s.v[p.i]===p.x.s.v[p.i]);
  ctx.strokeStyle="#62625d";ctx.lineWidth=1;ctx.beginPath();ctx.moveTo(X(t),pad.t);ctx.lineTo(X(t),h-pad.b);ctx.stroke();
  const rows=points.map(({x,i})=>{const v=x.s.v[i],px=X(x.s.q?t:x.s.t[i]);if(!cur.binary&&px>=pad.l&&px<=w-pad.r){ctx.fillStyle=x.color;ctx.strokeStyle="#fff";ctx.lineWidth=1.5;ctx.beginPath();ctx.arc(px,Y(v),4.5,0,7);ctx.fill();ctx.stroke();}
   const r=el("div","key"),dot=el("i");dot.style.background=x.color;const digits=x.s===raws.get(x.e.entity_id)?.s?cur.n:Math.max(1,cur.n);r.append(dot,x.d.device+" ",el("b","",cur.binary?(v?"Sí":"No"):num(v,digits)+(cur.unit?" "+cur.unit:"")));return r;});
  tip.replaceChildren(el("div","",when(t)),...(rows.length?rows:[el("div","","Sin dato")]));
  const tw=tip.offsetWidth,x=X(t);tip.style.left=(x+tw+14>w?Math.max(0,x-tw-12):x+12)+"px";tip.style.top=pad.t+"px";
 }
 // Vista completa del periodo, con la ventana visible.
 const SX=t=>pad.l+(t-P.t0)/(P.t1-P.t0)*(strip.clientWidth-pad.l-pad.r),ST=x=>P.t0+(x-pad.l)/(strip.clientWidth-pad.l-pad.r)*(P.t1-P.t0);
 function drawStrip(){
  const w=strip.clientWidth,h=strip.clientHeight,ctx=fit(strip,w,h),list=chosen().map(x=>({s:cur.summary?summarySeries(x.e):seriesFor(x.e),c:colors[sel.get(x.d.device)]}));
  let lo=Infinity,hi=-Infinity;for(const {s} of list)for(const v of s.v){if(v<lo)lo=v;if(v>hi)hi=v;}
  if(!(hi>lo)){lo-=1;hi+=1;}
  const Y=v=>5+(hi-v)/(hi-lo)*(h-10);
  ctx.save();ctx.beginPath();ctx.rect(pad.l,0,w-pad.l-pad.r,h);ctx.clip();for(const {s,c} of list)trace(ctx,s,SX,Y,P.t0,P.t1,c,1);ctx.restore();
  const x0=SX(view[0]),x1=SX(view[1]);ctx.fillStyle="#ffffffb8";ctx.fillRect(pad.l,0,x0-pad.l,h);ctx.fillRect(x1,0,w-pad.r-x1,h);
  ctx.strokeStyle="#d5d5cf";ctx.strokeRect(pad.l+.5,.5,w-pad.l-pad.r-1,h-1);ctx.strokeStyle="#1b1b19";ctx.strokeRect(x0+.5,.5,Math.max(1,x1-x0-1),h-1);
  ctx.fillStyle="#1b1b19";for(const x of [x0,x1])ctx.fillRect(x-2.5,h/2-9,5,18);
 }

 // Gráfica: arrastrar amplía el tramo; Mayús o el dedo desplazan; rueda y pellizco acercan.
 const pos=(e,c)=>e.clientX-c.getBoundingClientRect().left,frac=x=>clamp((x-pad.l)/(main.clientWidth-pad.l-pad.r),0,1),touches=new Map();
 main.addEventListener("wheel",e=>{
  if(!P)return;const side=e.shiftKey||Math.abs(e.deltaX)>Math.abs(e.deltaY),d=(side?e.deltaX||e.deltaY:e.deltaY)*(e.deltaMode===1?16:1),full=view[1]-view[0]>=P.t1-P.t0-1;
  if(full&&(side||d>0))return; // Sin nada que alejar, la página se desplaza con normalidad.
  e.preventDefault();if(side)pan(d/900);else zoom(Math.exp(clamp(d,-200,200)*.0022),frac(pos(e,main)));
 },{passive:false});
 main.addEventListener("pointerdown",e=>{
  if(!P||e.button)return;main.setPointerCapture(e.pointerId);const x=pos(e,main);
  if(e.pointerType==="touch"){touches.set(e.pointerId,x);drag=touches.size===2?{mode:"pinch",xs:[...touches.values()],view:[...view]}:{mode:"pan",x0:x,view:[...view]};}
  else drag={mode:e.shiftKey?"pan":"zoom",x0:x,x,view:[...view]};
 });
 main.addEventListener("pointermove",e=>{
  if(!P)return;const x=pos(e,main);hover=view[0]+frac(x)*(view[1]-view[0]);
  if(drag?.mode==="zoom")drag.x=x;
  else if(drag?.mode==="pan"){const s=drag.view[1]-drag.view[0],k=(drag.x0-x)/(main.clientWidth-pad.l-pad.r)*s;setView(drag.view[0]+k,drag.view[1]+k);}
  else if(drag?.mode==="pinch"&&touches.has(e.pointerId)){
   touches.set(e.pointerId,x);const [p,q]=drag.xs,[r,u]=[...touches.values()],s=drag.view[1]-drag.view[0],f=Math.abs(p-q)/Math.max(20,Math.abs(r-u)),c=drag.view[0]+frac((p+q)/2)*s,at=frac((r+u)/2);
   hover=null;setView(c-at*s*f,c+(1-at)*s*f);
  }
  drawHover();
 });
 const release=e=>{
  touches.delete(e.pointerId);const d=drag;drag=null;
  if(d?.mode==="zoom"&&e.type==="pointerup"&&Math.abs(d.x-d.x0)>4){const s=view[1]-view[0],p=[frac(d.x0),frac(d.x)].sort((m,n)=>m-n);hover=null;setView(view[0]+p[0]*s,view[0]+p[1]*s);}
  if(e.pointerType==="touch"&&e.type==="pointercancel")hover=null;
  drawHover();
 };
 main.addEventListener("pointerup",release);main.addEventListener("pointercancel",release);
 main.addEventListener("pointerleave",()=>{if(!drag){hover=null;drawHover();}});
 main.addEventListener("dblclick",()=>P&&setView(P.t0,P.t1));
 main.addEventListener("keydown",e=>{
  const act={ArrowLeft:()=>pan(-.15),ArrowRight:()=>pan(.15),"+":()=>zoom(.6),"-":()=>zoom(1/.6),Escape:()=>setView(P.t0,P.t1)}[e.key];
  if(P&&act){e.preventDefault();act();}
 });
 let grip=null;
 strip.addEventListener("pointerdown",e=>{
  if(!P)return;strip.setPointerCapture(e.pointerId);const x=pos(e,strip),x0=SX(view[0]),x1=SX(view[1]),near=9;
  const edge=Math.abs(x-x0)<near||Math.abs(x-x1)<near?(Math.abs(x-x0)<Math.abs(x-x1)?0:1):-1;
  if(edge<0&&(x<x0||x>x1)){const c=ST(x),s=(view[1]-view[0])/2;setView(c-s,c+s);}
  grip={edge,x,view:[...view]};
 });
 strip.addEventListener("pointermove",e=>{
  if(!P)return;const x=pos(e,strip);
  if(!grip){strip.style.cursor=Math.min(Math.abs(x-SX(view[0])),Math.abs(x-SX(view[1])))<9?"ew-resize":"grab";return;}
  const k=ST(x)-ST(grip.x),v=grip.view;
  if(grip.edge<0)setView(v[0]+k,v[1]+k);
  else if(grip.edge===0)setView(clamp(v[0]+k,P.t0,v[1]-MIN_SPAN),v[1]);else setView(v[0],clamp(v[1]+k,v[0]+MIN_SPAN,P.t1));
 });
 for(const t of ["pointerup","pointercancel"])strip.addEventListener(t,()=>{grip=null;});

 $("hIn").onclick=()=>zoom(.5);$("hOut").onclick=()=>zoom(2);$("hLeft").onclick=()=>pan(-.5);$("hRight").onclick=()=>pan(.5);$("hReset").onclick=()=>setView(P.t0,P.t1);
 $("hVar").onchange=()=>setVar(vars[$("hVar").value]);$("hOthers").onchange=redraw;$("hideSuspect").onchange=changed;
 $("hPeriod").onchange=()=>{if($("hPeriod").value)preset();};
 $("hFrom").onchange=$("hTo").onchange=()=>{const a=+new Date($("hFrom").value+"T00:00"),b=new Date($("hTo").value+"T00:00");b.setDate(b.getDate()+1);if(Number.isFinite(a)&&Number.isFinite(+b)){$("hPeriod").value="";loadPeriod(a,+b);}};
 $("hCSV").onclick=async()=>{
  const b=$("hCSV"),[from,to]=view;b.disabled=true;
  try{
   const rows=[["timestamp_utc","sensor","entity_id","state","unit","quality"]];
   for(const x of chosen())for(const [t,s,q] of await readRaw(x.e,x.d.device,from,to,!$("hideSuspect").checked))if(t>=from&&t<to)rows.push([new Date(t).toISOString(),x.d.device,x.e.entity_id,s,cur.unit,q]);
   csv("IMIS_Lab_"+iso(from)+"_"+iso(to-1)+".csv",rows);
  }catch(e){$("hNote").textContent=e.message;}finally{b.disabled=false;}
 };

 // Entradas desde el resto de la página.
 const start=async()=>{if(vars.length||!siteStatus||!devices.length)return;buildVars();setVar(vars[0]);await preset();};
 plotHistory=()=>{if(page==="history"){start();redraw();}};
 openHistory=id=>{go("history");const v=vars.find(v=>v.items.some(x=>x.e.entity_id===id));if(v)setVar(v,v.items.find(x=>x.e.entity_id===id).d.device);window.scrollTo(0,0);};
 new ResizeObserver(redraw).observe(wrap);
}
