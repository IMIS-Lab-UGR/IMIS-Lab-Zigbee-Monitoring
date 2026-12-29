"use strict";
const $=id=>document.getElementById(id);
const el=(tag,cls,text)=>{const n=document.createElement(tag);if(cls)n.className=cls;if(text!==undefined)n.textContent=text;return n};
const button=(text,cls,fn)=>{const b=el("button",cls,text);b.addEventListener("click",fn);return b};
const categoryLabels={temperature_humidity:"Temperatura y humedad",air_quality:"Calidad del aire",carbon_monoxide:"Monóxido de carbono",illuminance:"Iluminancia",occupancy:"Presencia",opening:"Apertura"};
const layers=[
 ["t-temp","Temperatura · T1–T10","temperature_humidity","temperature"],
 ["t-hum","Humedad · T1–T10","temperature_humidity","humidity"],
 ["aq-temp","Temperatura · AQ1–AQ10","air_quality","temperature"],
 ["aq-hum","Humedad · AQ1–AQ10","air_quality","humidity"],
 ["co2","CO₂ · AQ","air_quality","carbon_dioxide"],["pm","PM2.5 · AQ","air_quality","pm25"],
 ["voc","COV · AQ","air_quality","volatile_organic_compounds"],["hcho","Formaldehído · AQ","air_quality","formaldehyde"],
 ["co","CO · CO1–CO10","carbon_monoxide","carbon_monoxide"],["co-temp","Temperatura · CO","carbon_monoxide","temperature"],
 ["lux","Iluminancia · L","illuminance","illuminance"],["occ","Presencia","occupancy","occupancy"],["open","Apertura","opening","opening"],["all","Todos los dispositivos",null,null]];
let devices=[],byId=new Map(),entitySet=new Set(),entityById=new Map(),states=new Map(),hasSnapshot=false,live=false,viewer,positions={},selected="T1",editing=false,placing=false,layer=layers[0],page="overview",historyData=[],historyEntity=null,historyRange=null,historySerial=0,renderQueued=false,markerNodes=[],modelReady=false,draftHeight=1;
let historyPlot=null,historyHoverIndex=-1,historyUnit="";
let archiveStatus=null;
let inventoryReady=false,modelRequested=false,modelLoad=null,modelFailed=false,requestedView="2D";
const modelVisible=()=>page==="overview"||page==="map";

const coordSystem="aligned_centered_y_up_m";
function safeRead(key){try{return JSON.parse(localStorage.getItem(key))}catch{return null}}
function safeSave(key,value){try{localStorage.setItem(key,JSON.stringify(value));return true}catch{return false}}
const clone=o=>JSON.parse(JSON.stringify(o));
const available=s=>s!=null&&s.state!=="unknown"&&s.state!=="unavailable"&&s.state!==null&&s.state!=="";
// Only these verified read-only router entities are used by the interface.
// They remain separate from the 36 environmental devices and their inventory.
const routerPrefix="sensor.laboratorio_tp_link_router_";
const routerFields={
 used:"lte_total_statistics",rx:"lte_current_rx_speed",tx:"lte_current_tx_speed",
 isp:"lte_isp_name",network:"lte_network_type_info",connection:"connection_type",signal:"lte_signal_level",
 bands:"active_bands",rsrp:"lte_rsrp",rsrq:"lte_rsrq",snr:"lte_snr",
 clients:"total_clients",wired:"total_wired_clients",wifi:"total_main_wifi_clients",guest:"total_guest_wifi_clients",
 sim:"lte_sim_status_info",earfcn:"lte_anchor_e_arfcn"
};
const routerIds=new Set(Object.values(routerFields).map(s=>routerPrefix+s));
const routerQuotaKey="imis-lab:history-router-quota-gb:v1";
const defaultRouterQuota=5;
const validQuota=v=>typeof v==="number"&&Number.isFinite(v)&&v>=0.001&&v<=100000;
let routerQuota=validQuota(safeRead(routerQuotaKey))?safeRead(routerQuotaKey):defaultRouterQuota,routerRenderQueued=false;
const routerNumberFormat=(v,max=2,min=0)=>new Intl.NumberFormat("es-ES",{maximumFractionDigits:max,minimumFractionDigits:min}).format(v);
function routerState(key){return states.get(routerPrefix+routerFields[key]);}
function routerText(key){const s=routerState(key);return available(s)&&String(s.state).trim()?String(s.state):"—";}
function routerNumber(key){const s=routerState(key);if(!available(s)||!String(s.state).trim())return null;const n=Number(s.state);return Number.isFinite(n)?n:null;}
const byteFactors={B:1,kB:1000,KB:1000,MB:1e6,GB:1e9,TB:1e12,KiB:1024,MiB:1048576,GiB:1073741824,TiB:1099511627776};
function routerBytes(key,rate=false){
 const v=routerNumber(key);if(v===null||v<0)return null;
 // Home Assistant raw states use an unlocalized number and machine unit.
 // The three confirmed TP-Link entities report B or B/s.
 const u=String(routerState(key)?.attributes?.unit_of_measurement??(rate?"B/s":"B")).trim();
 const factor=Object.hasOwn(byteFactors,rate?u.replace(/\/s$/,""):u)?byteFactors[rate?u.replace(/\/s$/,""):u]:null;
 if(factor===null||(rate&&!u.endsWith("/s")))return null;
 const n=v*factor;return Number.isFinite(n)?n:null;
}
function routerGb(bytes){return bytes===null?"—":routerNumberFormat(bytes/1e9,3)+" GB";}
function routerRate(key){
 const bytes=routerBytes(key,true);if(bytes===null)return "—";
 // Rate labels use decimal byte units, not bits/s.
 if(bytes>=1e9)return routerNumberFormat(bytes/1e9,2)+" GB/s";
 if(bytes>=1e6)return routerNumberFormat(bytes/1e6,2)+" MB/s";
 return routerNumberFormat(bytes/1000,2)+" kB/s";
}
function routerNumericUnit(key,expected){
 const n=routerNumber(key);if(n===null)return "—";
 const u=routerState(key)?.attributes?.unit_of_measurement||expected;
 return routerNumberFormat(n,1)+(u?" "+u:"");
}
function routerSignal(){const n=routerNumber("signal");return n!==null&&n>=0&&n<=100?routerNumberFormat(n,0)+" %":"—";}
function routerUsage(){
 const bytes=routerBytes("used"),quotaBytes=routerQuota*1e9;
 if(bytes===null)return {bytes:null,percent:null,remaining:null,tone:"empty"};
 const percent=100*bytes/quotaBytes;
 return {bytes,percent,remaining:Math.max(0,quotaBytes-bytes),tone:percent>=90?"danger":percent>=70?"warning":"good"};
}
function renderRouter(){
 const u=routerUsage(),quota=routerNumberFormat(routerQuota,3)+" GB",pct=u.percent===null?"— %":routerNumberFormat(u.percent,1)+" %";
 const hasData=[...routerIds].some(id=>available(states.get(id)));
 const status=hasData?(live?"En directo":"Último dato"):"Sin datos";
 for(const id of ["routerMiniStatus","routerSystemStatus"]){$(id).textContent=status;$(id).classList.toggle("live",hasData&&live);}
 const used=u.bytes===null?"—":routerGb(u.bytes);
 $("routerMiniUsed").textContent=used;$("routerSystemUsed").textContent=used;
 $("routerMiniQuota").textContent="/ "+quota;$("routerSystemQuota").textContent=" / "+quota;
 $("routerMiniPercent").textContent=pct;$("routerSystemPercent").textContent=pct;
 $("routerMiniRemaining").textContent=u.remaining===null?"— libres*":routerGb(u.remaining)+" libres*";
 $("routerSystemRemaining").textContent="Saldo estimado: "+routerGb(u.remaining)+(u.percent!==null&&u.percent>100?" · Supera el cupo de referencia":"");
 for(const [container,bar] of [["routerMiniProgress","routerMiniBar"],["routerSystemProgress","routerSystemBar"]]){
  const el=$(container),fill=$(bar);fill.style.width=(u.percent===null?0:Math.min(100,u.percent))+"%";fill.className="router-progress-fill "+u.tone;
  el.setAttribute("aria-valuetext",u.percent===null?"Sin datos":pct+" del cupo de referencia");
  if(u.percent===null)el.removeAttribute("aria-valuenow");else el.setAttribute("aria-valuenow",String(Math.min(100,u.percent)));
 }
 $("routerMiniPercent").className="router-percent "+u.tone;$("routerSystemPercent").className="router-usage-percent "+u.tone;
 $("routerMiniOperator").textContent=routerText("isp");$("routerMiniNetwork").textContent=routerText("network");$("routerMiniSignal").textContent=routerSignal();
 $("routerMiniRX").textContent=routerRate("rx");$("routerMiniTX").textContent=routerRate("tx");
 $("routerUpdate").textContent=u.bytes!==null?"Último cambio: "+dateFormat(routerState("used")?.last_updated):"Sin lectura válida del contador";
 const detail=[
  ["Operador",routerText("isp")],["Tipo de red",routerText("network")],["Banda activa",routerText("bands")],
  ["Nivel de señal",routerSignal()],["RSRP",routerNumericUnit("rsrp","dBm")],["RSRQ",routerNumericUnit("rsrq","dB")],
  ["SNR",routerNumericUnit("snr","dB")],["Descarga actual",routerRate("rx")],["Subida actual",routerRate("tx")],
  ["Clientes conectados",routerNumericUnit("clients","")],["Por cable / Wi-Fi",routerText("wired")+" / "+routerText("wifi")],["Estado de la SIM",routerText("sim")]
 ];
 $("routerMetrics").replaceChildren(...detail.map(([label,val])=>{const box=el("div","router-metric");box.append(el("dt","",label),el("dd","",val));return box;}));
}
function scheduleRouterRender(){if(routerRenderQueued)return;routerRenderQueued=true;setTimeout(()=>{routerRenderQueued=false;renderRouter()},100)}
function raw(e){return states.get(e.entity_id)}
function value(e){const s=raw(e);if(!available(s))return "—";const v=s.state;if(v==="on")return "Activo";if(v==="off")return "Inactivo";const n=Number(v);if(Number.isFinite(n))return new Intl.NumberFormat("es-ES",{maximumFractionDigits:2}).format(n);return String(v);}
function unit(e){return raw(e)?.attributes?.unit_of_measurement||e.unit||""}
function name(e,d){return e.name.startsWith(d.device+" ")?e.name.slice(d.device.length+1):e.name}
function entityFor(d,kind){return d.entities.find(e=>e.role!=="unverified_measurement"&&(kind==="formaldehyde"?e.entity_id.includes("formaldehido"):e.device_class===kind))}
function primaryEntity(d){const kind={temperature_humidity:"temperature",air_quality:"carbon_dioxide",carbon_monoxide:"carbon_monoxide",illuminance:"illuminance",occupancy:"occupancy",opening:"opening"}[d.category];return entityFor(d,kind)}
function activeEntities(d){return d.entities.filter(e=>e.role!=="diagnostic"&&e.role!=="unverified_measurement")}
function format(e){return !e?"—":value(e)+(available(raw(e))&&unit(e)?" "+unit(e):"")}
function deviceAvailable(d){return activeEntities(d).some(e=>available(raw(e)))}
function stateLabel(d){if(!hasSnapshot)return"Sin datos";return deviceAvailable(d)?(live?"Disponible":"Último dato"):"No disponible"}
function dateFormat(t){if(!t)return"—";const d=new Date(t);return Number.isNaN(+d)?"—":d.toLocaleString("es-ES",{dateStyle:"short",timeStyle:"short"})}
function measurementRow(e,d,showHistory=true){const r=el("div","measure");const label=name(e,d);const numeric=true;
 if(showHistory&&numeric){const h=button(label,"",()=>openHistory(e.entity_id));h.title="Abrir historial de "+label;r.append(h)}else r.append(el("span","",label));
 const val=el("span","num",format(e));if(e.role==="unverified_measurement")val.title="Variable pendiente de verificación";r.append(val);r.title=e.entity_id;return r;
}
function stat(label,val,sub,unitText){const b=el("div","stat");b.append(el("div","label",label));const big=el("div","big",val);if(unitText){big.append(el("span",""," "+unitText))}b.append(big,el("div","sub",sub));return b}
function avg(kind,category){const e=devices.filter(d=>d.category===category).map(d=>entityFor(d,kind)).filter(Boolean);const nums=e.map(raw).filter(available).map(s=>Number(s.state)).filter(Number.isFinite);return {n:nums.length,total:e.length,m:nums.length?nums.reduce((a,b)=>a+b,0)/nums.length:null}}
function averageCard(label,kind,category,unit,precision){const a=avg(kind,category);return stat(label,a.m===null?"—":a.m.toLocaleString("es-ES",{maximumFractionDigits:precision,minimumFractionDigits:precision}),hasSnapshot?a.n+"/"+a.total+" sensores con datos":"Sin datos exportados",unit)}
function renderStats(){const n=devices.filter(deviceAvailable).length;$("stats").replaceChildren(stat("Dispositivos",String(devices.length),hasSnapshot?n+" con medición disponible · "+(live?"en directo":"último dato"):"202 entidades configuradas"),averageCard("Temperatura media","temperature","temperature_humidity","°C",1),averageCard("Humedad media","humidity","temperature_humidity","%",1),averageCard("CO₂ medio","carbon_dioxide","air_quality","ppm",0))}
function renderMini(){const items=devices.filter(d=>["T1","AQ1","CO1","L1","HP1","WS1"].includes(d.device));$("overviewDevices").replaceChildren(...items.map(d=>{const b=button("","mini-device",()=>selectDevice(d.device,true));b.append(el("strong","",d.device),el("small","muted",categoryLabels[d.category]),el("span","",format(primaryEntity(d))));return b}))}
function renderDetail(){const d=byId.get(selected);const box=$("deviceDetail");if(!d){box.replaceChildren(el("p","muted","Selecciona un sensor en el modelo."));return}const p=positions[selected],top=el("div","device-top"),heading=el("div");heading.append(el("h3","",selected),el("div","small-muted",categoryLabels[d.category]));top.append(heading,el("span","pill "+(live&&deviceAvailable(d)?"live":""),stateLabel(d)));
 const m=el("div","measure-list");let rows=d.entities.filter(e=>e.role==="measurement"||e.role==="status");if(!rows.length)rows=d.entities.filter(e=>e.role!=="unverified_measurement");rows.forEach(e=>m.append(measurementRow(e,d)));
 const battery=entityFor(d,"battery");if(battery)m.append(measurementRow(battery,d));
 let time=rows.map(e=>raw(e)?.last_updated).filter(Boolean).sort().at(-1);
 const coord=el("div","coord",p?"X "+p.x.toFixed(2)+" · Z "+p.z.toFixed(2)+" · H "+p.y.toFixed(2)+" m":"Sin ubicación");
 const children=[top,m,el("div","small-muted","Última actualización: "+dateFormat(time)),el("div","small-muted",p?(p.verified?"Posición confirmada":"Posición inicial estimada"):"Pendiente de ubicar"),coord];
 box.replaceChildren(...children)
}
function selectDevice(id,goMap=false,fromEdit=false){if(!byId.has(id))return;selected=id;draftHeight=positions[id]?.y??1;placing=false;if(goMap){const d=byId.get(id);const l=layers.find(a=>a[2]===d.category);if(l){layer=l;$("layer").value=l[0]}go("map")}else if(fromEdit&&layer[2]&&byId.get(id).category!==layer[2]){layer=layers.find(a=>a[2]===byId.get(id).category)||layers.at(-1);$("layer").value=layer[0]}
 updateEdit();buildMarkers();renderDetail();}
function buildMarkers(){if(!modelReady||!modelVisible())return;let list=devices.filter(d=>positions[d.device]&&(!layer[2]||d.category===layer[2]));if(editing&&positions[selected]&&!list.some(d=>d.device===selected))list.push(byId.get(selected));
 const frag=document.createDocumentFragment();markerNodes=list.map(d=>{const e=layer[2]===d.category?entityFor(d,layer[3]):primaryEntity(d);const p=positions[d.device];const b=button("","marker",()=>selectDevice(d.device));b.classList.toggle("estimated",!p.verified);b.classList.toggle("selected",selected===d.device);b.classList.toggle("offline",!available(raw(e||{entity_id:""})));b.dataset.device=d.device;b.append(el("span","",d.device));if(layer[0]!=="all"&&available(raw(e||{entity_id:""})))b.append(el("span","val",value(e)+(unit(e)?" "+unit(e):"")));b.title=d.device+" · "+format(e)+(p.verified?"":" · Posición aproximada");frag.append(b);return {b,p}});$("markers").replaceChildren(frag);positionMarkers();}
// Place screen-space labels, never modify the sensor's world coordinates.
// The closest free position of an axis-aligned rectangle lies on its desired
// coordinate, a viewport edge, an obstacle edge, or their intersection.
function layoutSensorLabels(items,w,h,reserved=[]){
 const margin=5,gap=5,anchorHalf=2.5;
 const obstacles=reserved.map(r=>({...r,gap:3}));
 for(const m of items)obstacles.push({left:m.ax-anchorHalf,right:m.ax+anchorHalf,top:m.ay-anchorHalf,bottom:m.ay+anchorHalf,gap:3});
 const layouts=[];
 const fit=(x,lo,hi)=>Math.min(hi,Math.max(lo,x));
 for(const m of items){
  const hw=m.w/2,hh=m.h/2,l=margin+hw,r=w-margin-hw,t=margin+hh,b=h-margin-hh;
  if(l>r||t>b)continue;
  const dx=fit(m.ax,l,r),dy=fit(m.ay-hh-9,t,b);
  const xs=new Set([dx,l,r]),ys=new Set([dy,t,b]);
  for(const a of obstacles){
   xs.add(fit(a.left-a.gap-hw,l,r));xs.add(fit(a.right+a.gap+hw,l,r));
   ys.add(fit(a.top-a.gap-hh,t,b));ys.add(fit(a.bottom+a.gap+hh,t,b));
  }
  const xc=[...xs].sort((a,b)=>Math.abs(a-dx)-Math.abs(b-dx)),yc=[...ys].sort((a,b)=>Math.abs(a-dy)-Math.abs(b-dy));
  let best=null,score=Infinity;
  for(const x of xc){
   const ds=(x-dx)**2;if(ds>=score)break;
   for(const y of yc){
    const dist=ds+(y-dy)**2;if(dist>=score)break;
    const rect={left:x-hw,right:x+hw,top:y-hh,bottom:y+hh};
    if(obstacles.some(a=>rect.left<a.right+a.gap-1e-6&&rect.right>a.left-a.gap+1e-6&&rect.top<a.bottom+a.gap-1e-6&&rect.bottom>a.top-a.gap+1e-6))continue;
    best={...m,...rect,x,y};score=dist;break;
   }
  }
  if(best){layouts.push(best);obstacles.push({left:best.left,right:best.right,top:best.top,bottom:best.bottom,gap});}
 }
 return layouts;
}
function drawMarkerLeaders(layouts,w,h){
 const canvas=$("markerLeaders"),dpr=Math.min(window.devicePixelRatio||1,2),pw=Math.round(w*dpr),ph=Math.round(h*dpr);
 if(canvas.width!==pw||canvas.height!==ph){canvas.width=pw;canvas.height=ph}
 const ctx=canvas.getContext("2d");if(!ctx)return;
 ctx.setTransform(dpr,0,0,dpr,0,0);ctx.clearRect(0,0,w,h);
 // Draw all lines first, then anchor dots so that close or shared locations remain apparent.
 const sorted=[...layouts].sort((a,b)=>Number(a.id===selected)-Number(b.id===selected));
 for(const m of sorted){
  const x=Math.max(m.left,Math.min(m.ax,m.right)),y=Math.max(m.top,Math.min(m.ay,m.bottom)),chosen=m.id===selected;
  ctx.beginPath();ctx.moveTo(m.ax,m.ay);ctx.lineTo(x,y);ctx.strokeStyle=chosen?"#007d83":"#496e7a";ctx.lineWidth=chosen?1.5:1;ctx.stroke();
 }
 for(const m of sorted){
  ctx.beginPath();ctx.arc(m.ax,m.ay,m.id===selected?3.5:2.6,0,Math.PI*2);ctx.fillStyle=m.id===selected?"#007d83":"#467582";ctx.fill();ctx.strokeStyle="#fff";ctx.lineWidth=1;ctx.stroke();
 }
}
function positionMarkers(){
 if(!viewer)return;
 const w=viewer.canvas.clientWidth,h=viewer.canvas.clientHeight;if(!w||!h)return;
 const container=$("markers"),status=$("markerStatus");
 container.classList.remove("compact-labels");
 const candidates=[];
 for(const {b,p} of markerNodes){
  const s=viewer.project(p),visible=s.visible&&s.x>=0&&s.x<=w&&s.y>=0&&s.y<=h;
  b.hidden=!visible;
  if(visible)candidates.push({b,id:b.dataset.device,ax:s.x,ay:s.y});
 }
 // Measure rendered text once, including actual value/unit widths and responsive CSS.
 const measure=()=>candidates.map(m=>({...m,w:m.b.offsetWidth||28,h:m.b.offsetHeight||20}));
 const reserved=["viewHelp","viewNorth"].map(id=>$(id)).filter(n=>n&&n.offsetWidth&&n.offsetHeight).map(n=>({left:n.offsetLeft,right:n.offsetLeft+n.offsetWidth,top:n.offsetTop,bottom:n.offsetTop+n.offsetHeight}));
 let items=measure(),layouts=layoutSensorLabels(items,w,h,reserved),compact=false;
 if(layouts.length<items.length){
  // On a very small screen prefer compact IDs rather than overlapping values.
  container.classList.add("compact-labels");compact=true;
  items=measure();layouts=layoutSensorLabels(items,w,h,reserved);
 }
 if(layouts.length<items.length&&items.some(m=>m.id===selected)&&!layouts.some(m=>m.id===selected)){
  layouts=layoutSensorLabels([...items].sort((a,b)=>Number(b.id===selected)-Number(a.id===selected)),w,h,reserved);
 }
 const byLabel=new Map(layouts.map(m=>[m.b,m]));
 for(const m of candidates){
  const pos=byLabel.get(m.b);m.b.hidden=!pos;
  if(pos){m.b.style.left=pos.x+"px";m.b.style.top=pos.y+"px";}
 }
 drawMarkerLeaders(layouts,w,h);
 const missing=items.length-layouts.length;
 status.hidden=!compact&&!missing;
 status.textContent=missing?missing+" etiquetas sin espacio · acerca el modelo":compact?"Vista compacta · selecciona un sensor para consultar su valor":"";
}
function setView(v){requestedView=v;if(!modelReady){ensureModel(v);return;}viewer.setView(v);$("view2").classList.toggle("sel",v==="2D");$("view3").classList.toggle("sel",v==="3D");$("view2").setAttribute("aria-pressed",v==="2D");$("view3").setAttribute("aria-pressed",v==="3D");updateEdit();}
function updateViewControls(){
 const in3D=viewer?.ready&&viewer.view==="3D";
 $("projection").disabled=!in3D;$("projection").value=in3D?viewer.projection:"orthographic";
 $("ao").disabled=!in3D||!viewer?.aoSupported;$("ao").checked=!!(in3D&&viewer?.ao);
 $("aoLabel").title=!viewer?.aoSupported?"AO requiere compatibilidad con WebGL 2":!in3D?"Disponible en vista 3D":"Oclusión ambiental: sombras suaves de contacto";
}
function updateEdit(){updateViewControls();$("viewHelp").textContent=viewer?.view==="3D"?"Arrastra para girar · Mayús + arrastra para desplazar · rueda: zoom":"Arrastra para desplazar · rueda: zoom";$("view3").disabled=modelFailed;}
function validatePos(data){if(data?.schema_version!==1||data.model!=="IMIS_Lab_model.glb"||data.coordinate_system!==coordSystem||!data.positions||typeof data.positions!=="object"||Array.isArray(data.positions)||Object.keys(data.positions).some(id=>!byId.has(id)))throw Error("El archivo de posiciones no corresponde al formato de IMIS-Lab.");const out={};for(const d of devices){const id=d.device,p=data.positions[id];if(p===null||p===undefined){out[id]=null;continue}if(!p||![p.x,p.y,p.z].every(Number.isFinite)||Math.abs(p.x)>20||Math.abs(p.z)>10||p.y<0||p.y>4)throw Error("Coordenadas no válidas para "+id);out[id]={x:p.x,y:p.y,z:p.z,verified:p.verified===true}}return out}
function download(name,data,type){const a=el("a");const url=URL.createObjectURL(new Blob([data],{type}));a.href=url;a.download=name;document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),2000)}
function renderSensors(){const q=$("search").value.trim().toLowerCase(),filter=$("filter").value,diag=$("diagToggle").checked;const list=devices.filter(d=>(!filter||d.category===filter)&&(!q||[d.device,categoryLabels[d.category],...d.entities.map(e=>e.entity_id+" "+e.name)].join(" ").toLowerCase().includes(q)));
 const cards=list.map(d=>{const c=el("article","sensor-card");const head=el("div","device-top");head.append(el("h3","",d.device),el("span","pill "+(live&&deviceAvailable(d)?"live":""),stateLabel(d)));c.append(head,el("div","category",categoryLabels[d.category]));const m=el("div","measure-list");d.entities.filter(e=>diag||e.role==="measurement"||e.role==="status"||e.device_class==="battery").forEach(e=>m.append(measurementRow(e,d)));c.append(m,button("Ver en el modelo","secondary",()=>selectDevice(d.device,true)));return c});
 $("sensorGrid").replaceChildren(...(cards.length?cards:[el("p","muted","No hay sensores que coincidan con el filtro.")]));
}
function renderSystem(){const avail=devices.filter(deviceAvailable).length,known=[...entitySet].filter(e=>available(states.get(e))).length,placed=Object.values(positions).filter(Boolean).length,verified=Object.values(positions).filter(p=>p?.verified).length;$("systemStats").replaceChildren(stat("Dispositivos con datos",hasSnapshot?String(avail):"—","de "+devices.length),stat("Entidades disponibles",hasSnapshot?String(known):"—","de "+entitySet.size),stat("Posiciones",placed+"/"+devices.length,"ubicadas"),stat("Confirmadas",String(verified),"requieren revisión física"));
 const table=el("table"),head=el("thead"),tr=el("tr");["Dispositivo","Estado","Batería","RSSI","Última actualización","Posición"].forEach(x=>tr.append(el("th","",x)));head.append(tr);table.append(head);const body=el("tbody");for(const d of devices){const r=el("tr"),e=entityFor(d,"battery"),signal=entityFor(d,"signal_strength"),last=d.entities.map(a=>raw(a)?.last_updated).filter(Boolean).sort().at(-1);
 const vals=[d.device,stateLabel(d),format(e),format(signal),dateFormat(last),!positions[d.device]?"Pendiente":positions[d.device].verified?"Confirmada":"Estimada"];for(const v of vals)r.append(el("td","",v));body.append(r)}table.append(body);$("systemTable").replaceChildren(table)}
function renderAll(){renderRouter();renderStats();renderMini();buildMarkers();if(!editing)renderDetail();if(page==="sensors")renderSensors();if(page==="system")renderSystem()}
function scheduleRender(){if(renderQueued)return;renderQueued=true;setTimeout(()=>{renderQueued=false;renderAll()},180)}
const titles={overview:["Vista general","Monitorización ambiental"],map:["Modelo del lab","Modelo del laboratorio"],sensors:["Sensores","Sensores y mediciones"],history:["Histórico","Histórico y exportación"],system:["Sistema","Estado y configuración"]};
function go(next){if(!titles[next])return;if(next!=="history")clearHistoryHover();page=next;for(const id of Object.keys(titles))$(id).hidden=id!==next;document.querySelectorAll(".nav").forEach(n=>n.classList.toggle("active",n.dataset.page===next));$("currentPage").textContent=titles[next][0];$("pageTitle").textContent=titles[next][1];
 if(next==="map"){$("mapMount").append($("workspace"));ensureModel();}else if(next==="overview")$("overview").insertBefore($("workspace"),$("overviewList"));if(next==="sensors")renderSensors();if(next==="system"){renderSystem();renderRouter();}if(next==="history")plotHistory();if(modelReady&&modelVisible()){buildMarkers();viewer.invalidate();}window.scrollTo(0,0)}
function setSnapshot(all){const next=new Map();for(const s of all)if(entitySet.has(s.entity_id)||routerIds.has(s.entity_id))next.set(s.entity_id,s);states=next;hasSnapshot=true;scheduleRender()}
async function refreshSnapshot(){
 const info=await historicalSource.status(), latest=await historicalSource.latest();
 archiveStatus=info;setSnapshot(latest.states);
 $("webVersion").textContent="IMIS-Lab · v"+info.version+(info.preview?" · PREVIEW":"");
 $("connection").className="connection "+(info.offline?"wait":"live");
 $("connection").lastElementChild.textContent=info.offline?"Caché local":"GitHub · Histórico";
 $("notice").className="notice "+(info.offline?"":"live");
 $("notice").textContent=(info.preview?"Vista previa local · ":info.offline?"Modo sin conexión · ":"Datos sincronizados · ")+"Última instantánea: "+dateFormat(info.generated_at_utc)+" · No son datos en directo.";
 $("archiveInfo").textContent="Histórico disponible: "+(info.first_day||"—")+" a "+(info.last_day||"—")+" (UTC) · "+info.days+" días en el índice. Versión consultada: "+info.commit.slice(0,8)+".";
 $("exportCurrent").disabled=false;$("historyLoad").disabled=false;
 return info;
}
function csvCell(v){let s=String(v??"");if(/^[=+@\-]/.test(s)&&!/^[-+]?[0-9]+(?:\.[0-9]+)?$/.test(s))s="'"+s;return '"'+s.replaceAll('"','""')+'"'}
function csv(name,rows){download(name,"\uFEFF"+rows.map(r=>r.map(csvCell).join(",")).join("\r\n")+"\r\n","text/csv;charset=utf-8")}
function exportCurrent(){if(!hasSnapshot)return;const rows=[["device","entity_id","state","unit","last_updated","connection"]];for(const d of devices)for(const e of d.entities){const s=raw(e);rows.push([d.device,e.entity_id,s?.state??"",unit(e),s?.last_updated??"",live?"live":"last_received"])}csv("IMIS_Lab_estados.csv",rows)}
function localDate(d){return new Date(+d-d.getTimezoneOffset()*60000).toISOString().slice(0,16)}
function openHistory(id){$("histEntity").value=id;invalidateHistory();go("history");if(hasSnapshot)loadHistory()}
function invalidateHistory(){historySerial++;$("historyLoad").disabled=!hasSnapshot;historyData=[];historyEntity=null;historyRange=null;historyUnit="";$("historyCSV").disabled=true;$("histMessage").textContent="Selecciona una variable y un intervalo.";$("histSummary").replaceChildren();plotHistory()}
async function loadHistory(){
 if(!hasSnapshot)return;const id=$("histEntity").value,start=new Date($("start").value),end=new Date($("end").value);
 if(!entitySet.has(id)||!Number.isFinite(+start)||!Number.isFinite(+end)||end<=start||end-start>31*86400000){$("histMessage").textContent="Selecciona un intervalo válido de hasta 31 días.";return}
 const seq=++historySerial;$("historyLoad").disabled=true;$("historyCSV").disabled=true;$("histMessage").textContent="Consultando archivos diarios desde GitHub o la caché…";historyData=[];historyEntity=null;historyRange=null;historyUnit="";$("histSummary").replaceChildren();plotHistory();
 try{const data=await historicalSource.history(id,start.toISOString(),end.toISOString());if(seq!==historySerial)return;
  historyData=data.rows;historyEntity=id;historyRange=[+start,+end];historyUnit=historyData.find(r=>r.unit)?.unit||unit(entityById.get(id))||"";
  const valid=historyData.filter(validHistoryRecord),missing=data.missing_days||[];
  $("histMessage").textContent=valid.length?valid.length.toLocaleString("es-ES")+" muestras · "+entityById.get(id).name+" · "+data.loaded_days.length+" días consultados":"No hay valores gráficos para este intervalo.";
  if(missing.length)$("histMessage").textContent+=" · Sin archivo disponible: "+missing.join(", ")+" (UTC).";
  $("historyCSV").disabled=!historyData.length;
  const nums=valid.map(r=>historyValue(r.state)),binary=id.startsWith("binary_sensor.");
  $("histSummary").replaceChildren(...(nums.length?(binary?[el("span","","Registros activos: "+nums.filter(v=>v===1).length),el("span","","Registros inactivos: "+nums.filter(v=>v===0).length)]:[el("span","","Mín: "+nums.reduce((a,b)=>Math.min(a,b),Infinity).toFixed(2)),el("span","","Máx: "+nums.reduce((a,b)=>Math.max(a,b),-Infinity).toFixed(2)),el("span","","Media de registros: "+(nums.reduce((a,b)=>a+b,0)/nums.length).toFixed(2))]):[]));plotHistory()
 }catch(e){if(seq===historySerial)$("histMessage").textContent=e.message;}finally{if(seq===historySerial)$("historyLoad").disabled=false}
}
function historyValue(state){if(state==="on")return 1;if(state==="off")return 0;return typeof state==="number"||typeof state==="string"&&state.trim()!==""?Number(state):NaN;}
function validHistoryRecord(r){return r!=null&&Number.isFinite(historyValue(r.state))&&Number.isFinite(+new Date(r.time));}
function clearHistoryHover(){
 historyHoverIndex=-1;
 const tip=$("historyTooltip"),overlay=$("historyHoverCanvas");
 if(tip)tip.hidden=true;
 if(overlay){const ctx=overlay.getContext("2d");if(ctx){ctx.setTransform(1,0,0,1,0,0);ctx.clearRect(0,0,overlay.width||0,overlay.height||0)}}
}
function plotHistory(){
 clearHistoryHover();historyPlot=null;$("historyHint").hidden=true;
 const c=$("historyChart"),overlay=$("historyHoverCanvas");if(!c||!c.clientWidth)return;
 const w=c.clientWidth,h=c.clientHeight||300,dp=Math.min(window.devicePixelRatio||1,2);
 c.width=Math.round(w*dp);c.height=Math.round(h*dp);overlay.width=c.width;overlay.height=c.height;
 const ctx=c.getContext("2d");if(!ctx)return;
 ctx.setTransform(dp,0,0,dp,0,0);ctx.clearRect(0,0,w,h);
 // Use a narrower left margin on small displays but retain the full y-axis.
 const pad={l:w<340?48:55,r:17,t:20,b:42},values=historyData.filter(validHistoryRecord);
 if(!values.length||!historyRange||w<=pad.l+pad.r||h<=pad.t+pad.b){
  ctx.fillStyle="#8a9ba2";ctx.font="13px system-ui";ctx.textAlign="center";ctx.fillText("Sin historial cargado",w/2,h/2);return;
 }
 let t0=historyRange[0],t1=historyRange[1],v0=Infinity,v1=-Infinity;
 if(!Number.isFinite(t0)||!Number.isFinite(t1)||t1<=t0)return;
 for(const r of values){v0=Math.min(v0,historyValue(r.state));v1=Math.max(v1,historyValue(r.state));}
 const binary=historyEntity?.startsWith("binary_sensor.");if(binary){v0=-.15;v1=1.15}else if(v0===v1){v0-=.5;v1+=.5}else{const p=(v1-v0)*.08;v0-=p;v1+=p}
 const X=t=>pad.l+(t-t0)/(t1-t0)*(w-pad.l-pad.r),Y=v=>h-pad.b-(v-v0)/(v1-v0)*(h-pad.t-pad.b);
 const samples=values.map(r=>({time:r.time,t:+new Date(r.time),state:r.state,value:historyValue(r.state)})).filter(r=>r.t>=t0&&r.t<=t1).map(r=>({...r,x:X(r.t),y:Y(r.value)})).sort((a,b)=>a.t-b.t);
 historyPlot={w,h,pad,dp,samples,label:entityById.get(historyEntity)?.name||"Medición",unit:historyUnit};
 $("historyHint").hidden=!samples.length;
 ctx.font="11px system-ui";ctx.textAlign="right";
 for(const v of (binary?[0,1]:Array.from({length:5},(_,i)=>v0+i*(v1-v0)/4))){const y=Y(v);ctx.strokeStyle="#e0e8eb";ctx.beginPath();ctx.moveTo(pad.l,y);ctx.lineTo(w-pad.r,y);ctx.stroke();ctx.fillStyle="#617880";ctx.fillText(binary?(v===1?"Activo":"Inactivo"):v.toFixed(2),pad.l-6,y+4)}
 ctx.textAlign="center";
 // Limit tick count on narrow layouts so date labels do not overlap.
 const ticks=w<380?3:w<580?4:5;
 for(let i=0;i<ticks;i++){const t=t0+(t1-t0)*i/(ticks-1);ctx.fillStyle="#617880";ctx.fillText(new Date(t).toLocaleString("es-ES",{day:"2-digit",month:"2-digit",hour:"2-digit",minute:"2-digit"}),Math.max(47,Math.min(w-47,X(t))),h-14)}
 ctx.save();ctx.beginPath();ctx.rect(pad.l,pad.t,w-pad.l-pad.r,h-pad.t-pad.b);ctx.clip();ctx.beginPath();ctx.strokeStyle="#007d83";ctx.lineWidth=1.6;
 let previous=null;
 for(const r of historyData){if(!validHistoryRecord(r)){previous=null;continue}const x=X(+new Date(r.time)),y=Y(historyValue(r.state));if(previous&&!r.breakBefore){if(binary)ctx.lineTo(x,previous.y);ctx.lineTo(x,y)}else ctx.moveTo(x,y);previous={x,y};}
 ctx.stroke();
 // Sparse data (including a single stored observation) show distinct markers.
 if(samples.length<=75){ctx.fillStyle="#007d83";for(const s of samples){ctx.beginPath();ctx.arc(s.x,s.y,2.4,0,Math.PI*2);ctx.fill();}}
 ctx.restore();
}
const historyDateFormat=new Intl.DateTimeFormat("es-ES",{year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",second:"2-digit",hourCycle:"h23",timeZoneName:"short"});
function formatHistoryValue(state,unitText){
 // Show the actual stored numeric state, not the interpolated line value.
 // Preserve the reported decimal places across normal sensor ranges.
 if(state==="on")return "Activo";if(state==="off")return "Inactivo";const raw=String(state).trim(),num=Number(raw);
 const m=raw.match(/^[-+]?(?:\d+)?(?:\.(\d*))?(?:e([-+]?\d+))?$/i);
 const decimals=m?Math.max(0,(m[1]?.length||0)-Number(m[2]||0)):0;
 const display=Number.isFinite(num)&&decimals<=20&&Math.abs(num)<1e21?new Intl.NumberFormat("es-ES",{minimumFractionDigits:decimals,maximumFractionDigits:decimals}).format(num):raw;
 return display+(unitText?" "+unitText:"");
}
// Select the closest observation in time (binary search, O(log N)); if
// several share its timestamp, prefer the one whose y position is nearest.
function nearestHistorySample(samples,x,y){
 if(!samples.length)return -1;
 let lo=0,hi=samples.length;
 while(lo<hi){const mid=(lo+hi)>>1;if(samples[mid].x<x)lo=mid+1;else hi=mid;}
 let index=lo===0?0:lo===samples.length?lo-1:Math.abs(samples[lo-1].x-x)<=Math.abs(samples[lo].x-x)?lo-1:lo;
 const target=samples[index].t;let first=index,last=index;
 while(first>0&&samples[first-1].t===target)first--;
 while(last+1<samples.length&&samples[last+1].t===target)last++;
 for(let i=first;i<=last;i++)if(Math.abs(samples[i].y-y)<Math.abs(samples[index].y-y))index=i;
 return index;
}
function showHistorySample(index,announce=false){
 const model=historyPlot;if(!model||index<0||index>=model.samples.length){clearHistoryHover();return;}
 if(index===historyHoverIndex&&!announce)return;
 historyHoverIndex=index;
 const s=model.samples[index],{w,h,pad,dp}=model,canvas=$("historyHoverCanvas"),ctx=canvas.getContext("2d");
 if(!ctx)return;
 ctx.setTransform(dp,0,0,dp,0,0);ctx.clearRect(0,0,w,h);
 ctx.save();ctx.beginPath();ctx.rect(pad.l,pad.t,w-pad.l-pad.r,h-pad.t-pad.b);ctx.clip();
 ctx.lineWidth=1;ctx.strokeStyle="#7e9ca5";ctx.setLineDash([4,4]);
 ctx.beginPath();ctx.moveTo(s.x,pad.t);ctx.lineTo(s.x,h-pad.b);ctx.moveTo(pad.l,s.y);ctx.lineTo(w-pad.r,s.y);ctx.stroke();
 ctx.setLineDash([]);ctx.restore();
 ctx.beginPath();ctx.arc(s.x,s.y,5,0,Math.PI*2);ctx.fillStyle="#ffffff";ctx.fill();ctx.strokeStyle="#007d83";ctx.lineWidth=2;ctx.stroke();
 ctx.beginPath();ctx.arc(s.x,s.y,2.1,0,Math.PI*2);ctx.fillStyle="#007d83";ctx.fill();
 const tip=$("historyTooltip"),val=formatHistoryValue(s.state,model.unit),time=historyDateFormat.format(new Date(s.time));
 $("historyTooltipLabel").textContent=model.label;$("historyTooltipValue").textContent=val;$("historyTooltipTime").textContent=time;
 tip.title=s.time;tip.hidden=false;
 const tw=tip.offsetWidth||160,th=tip.offsetHeight||78,gap=12,margin=5;
 // Position next to the selected point, switching sides near chart boundaries.
 let x=s.x+gap,y=s.y-th-gap;if(x+tw>w-margin)x=s.x-tw-gap;if(y<margin)y=s.y+gap;
 x=Math.max(margin,Math.min(w-tw-margin,x));y=Math.max(margin,Math.min(h-th-margin,y));
 tip.style.left=x+"px";tip.style.top=y+"px";
 if(announce)$("historyKeyboardAnnouncement").textContent=model.label+" · "+val+" · "+time;
}
function historyPointer(e){
 const model=historyPlot,c=$("historyChart");
 if(!model||!model.samples.length){clearHistoryHover();return;}
 const r=c.getBoundingClientRect();if(!r.width||!r.height)return;
 const x=(e.clientX-r.left)*model.w/r.width,y=(e.clientY-r.top)*model.h/r.height,{pad,w,h}=model;
 if(x<pad.l||x>w-pad.r||y<pad.t||y>h-pad.b){clearHistoryHover();return;}
 showHistorySample(nearestHistorySample(model.samples,x,y));
}
function historyKey(e){
 const model=historyPlot;
 if(e.key==="Escape"){clearHistoryHover();return;}
 if(!model?.samples.length||!["ArrowLeft","ArrowRight","Home","End"].includes(e.key))return;
 e.preventDefault();
 const n=model.samples.length;let i=historyHoverIndex;
 if(e.key==="Home")i=0;else if(e.key==="End")i=n-1;
 else if(i<0)i=e.key==="ArrowLeft"?n-1:0;else i=Math.min(n-1,Math.max(0,i+(e.key==="ArrowLeft"?-1:1)));
 showHistorySample(i,true);
}
function exportHistory(){if(!historyEntity||!historyData.length)return;const e=entityById.get(historyEntity);csv("IMIS_Lab_historial.csv",[["entity_id","timestamp_utc","state","unit","quality","last_changed_utc"],...historyData.map(r=>[historyEntity,r.time,r.state,r.unit||unit(e),r.quality,r.last_changed])])}
function fallbackModel(message){
 modelFailed=true;const image=$("fallbackPlan");image.src="./assets/fallback-plan.png?v=1";image.hidden=false;
 $("viewport").classList.remove("unloaded");$("viewport").classList.add("fallback");$("viewMessage").hidden=false;
 $("viewMessage").textContent=message+" · Vista de planta estática";
 for(const id of ["view2","view3","zoomIn","zoomOut","resetView","projection","ao"])$(id).disabled=true;
 renderDetail();
}
function loadViewerScript(){
 if(typeof window.LabViewer==="function")return Promise.resolve();
 return new Promise((resolve,reject)=>{const script=document.createElement("script");script.src="./viewer.js";script.onload=resolve;script.onerror=()=>reject(Error("No se pudo cargar el visor."));document.head.append(script)});
}
function ensureModel(preferred){
 if(preferred)requestedView=preferred;
 modelRequested=true;
 if(modelReady)return Promise.resolve(true);
 if(modelFailed)return Promise.resolve(false);
 if(!inventoryReady)return Promise.resolve(false);
 if(modelLoad)return modelLoad;
 $("viewMessage").textContent="Cargando geometría bajo demanda…";
 $("viewport").classList.remove("unloaded");
 modelLoad=(async()=>{
  try{
   await loadViewerScript();viewer=new LabViewer($("modelCanvas"));
   viewer.onRender=positionMarkers;viewer.onAOChange=updateViewControls;
   await viewer.load("./assets/lab.glb?v=1");
   modelReady=true;$("viewMessage").hidden=true;
   viewer.showWalls=$("walls").checked;viewer.showFurniture=$("furniture").checked;
   for(const id of ["zoomIn","zoomOut","resetView"])$(id).disabled=false;
   setView(requestedView);buildMarkers();renderDetail();return true;
  }catch(e){fallbackModel(e.message);return false;}
 })();
 return modelLoad;
}
async function initialize(){
 try{
  const [inventory,locationConfig]=await Promise.all(["./assets/inventory.json","./assets/positions.json"].map(async path=>{const r=await fetch(path,{cache:"no-cache"});if(!r.ok)throw Error("Falta "+path);return r.json()}));
  devices=inventory.devices;byId=new Map(devices.map(d=>[d.device,d]));for(const d of devices)for(const e of d.entities){entitySet.add(e.entity_id);entityById.set(e.entity_id,e)}
  for(const e of inventory.router_entities||[]){entitySet.add(e.entity_id);entityById.set(e.entity_id,e);}
  positions=validatePos(locationConfig);
  for(const l of layers){const o=el("option","",l[1]);o.value=l[0];$("layer").append(o)}
  for(const [key,label] of Object.entries(categoryLabels)){const o=el("option","",label);o.value=key;$("filter").append(o)}
  for(const d of devices)for(const e of d.entities){const o=el("option","",d.device+" · "+name(e,d));o.value=e.entity_id;$("histEntity").append(o)}
  for(const e of inventory.router_entities||[]){const o=el("option","","Router · "+e.name);o.value=e.entity_id;$("histEntity").append(o)}
  inventoryReady=true;updateEdit();if(modelRequested)ensureModel();
  const info=await refreshSnapshot();
  const end=info.last_day?new Date(Date.parse(info.last_day+"T00:00:00Z")+86400000):new Date(info.generated_at_utc);
  $("start").value=localDate(new Date(+end-86400000));$("end").value=localDate(end);
  renderAll();
 }catch(e){$("notice").className="notice error";$("notice").textContent="Error de carga: "+e.message;}
}
$("routerDetails").onclick=()=>go("system");
$("refreshLocal").onclick=()=>location.reload();
$("routerQuotaInput").value=String(routerQuota);
$("routerQuotaForm").onsubmit=e=>{e.preventDefault();const n=$("routerQuotaInput").valueAsNumber;if(!validQuota(n)){$("routerQuotaNotice").textContent="Introduce un cupo válido.";return;}routerQuota=n;const saved=safeSave(routerQuotaKey,routerQuota);$("routerQuotaNotice").textContent=saved?"Cupo guardado en este navegador.":"Cupo aplicado solo durante esta sesión.";renderRouter();};
document.querySelectorAll(".nav").forEach(b=>b.onclick=()=>go(b.dataset.page));document.querySelectorAll("[data-go]").forEach(b=>b.onclick=()=>go(b.dataset.go));
$("loadModel").onclick=()=>ensureModel();
$("view2").onclick=()=>setView("2D");$("view3").onclick=()=>setView("3D");$("resetView").onclick=()=>viewer?.reset();$("zoomOut").onclick=()=>viewer?.zoomBy(1/1.2);$("zoomIn").onclick=()=>viewer?.zoomBy(1.2);
$("projection").onchange=()=>{viewer?.setProjection($("projection").value);updateViewControls()};
$("ao").onchange=()=>{viewer?.setAO($("ao").checked);updateViewControls()};
$("layer").onchange=()=>{layer=layers.find(l=>l[0]===$("layer").value)||layers[0];const candidates=devices.filter(d=>d.category===layer[2]);if(!editing&&candidates.length&&byId.get(selected)?.category!==layer[2])selected=candidates[0].device;buildMarkers();renderDetail()};
$("walls").onchange=()=>{if(viewer){viewer.showWalls=$("walls").checked;viewer.invalidate()}};$("furniture").onchange=()=>{if(viewer){viewer.showFurniture=$("furniture").checked;viewer.invalidate()}};
$("search").oninput=renderSensors;$("filter").onchange=renderSensors;$("diagToggle").onchange=renderSensors;$("exportCurrent").onclick=exportCurrent;
$("historyLoad").onclick=loadHistory;$("historyCSV").onclick=exportHistory;$("histEntity").onchange=invalidateHistory;$("start").onchange=invalidateHistory;$("end").onchange=invalidateHistory;
const historyCanvas=$("historyChart");
historyCanvas.addEventListener("pointermove",historyPointer);
historyCanvas.addEventListener("pointerdown",historyPointer);
historyCanvas.addEventListener("pointerleave",e=>{if(e.pointerType!=="touch")clearHistoryHover()});
historyCanvas.addEventListener("pointercancel",clearHistoryHover);
historyCanvas.addEventListener("blur",clearHistoryHover);
historyCanvas.addEventListener("keydown",historyKey);
new ResizeObserver(plotHistory).observe(historyCanvas);
document.addEventListener("visibilitychange",()=>{if(!document.hidden&&modelReady&&modelVisible()){buildMarkers();viewer.invalidate();}});
initialize();
