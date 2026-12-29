"use strict";
/* Fuente de datos estática para GitHub Pages. Sustituye a web/datasource.js y
   ofrece la misma interfaz (status, latest, history) leyendo archivos generados
   por site/build.py. Se carga antes que app.js. */
const siteCache=new Map();
let siteStatus=null,siteInventory=null;
async function siteJson(path){
 const r=await fetch(path,{cache:"no-cache"});
 if(!r.ok)throw Error("No se pudo cargar "+path+" ("+r.status+").");
 return r.json();
}
// Resumen de 10 minutos de todas las mediciones de un día, para animar el mapa.
const siteTimeline=day=>siteGzip("timeline/"+day);
const siteDay=(day,device)=>siteGzip("history/"+day+"/"+device);
async function siteGzip(key){
 if(!siteCache.has(key)){
  const load=(async()=>{
   const r=await fetch("./api/"+key+".json.gz",{cache:"no-cache"});
   if(r.status===404)return {}; // Ese día no hay registros.
   if(!r.ok)throw Error("No se pudo cargar el histórico ("+r.status+").");
   const bytes=new Uint8Array(await r.arrayBuffer());
   // Algunos servidores ya entregan el archivo descomprimido.
   if(bytes[0]!==0x1f||bytes[1]!==0x8b)return JSON.parse(new TextDecoder().decode(bytes));
   if(typeof DecompressionStream!=="function")throw Error("Actualiza el navegador para consultar el histórico.");
   return new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"))).json();
  })();
  siteCache.set(key,load);load.catch(()=>siteCache.delete(key));
 }
 return siteCache.get(key);
}
async function siteDevice(entity){
 siteInventory??=siteJson("./assets/inventory.json");
 const inv=await siteInventory;
 for(const d of inv.devices)if(d.entities.some(e=>e.entity_id===entity))return d.device;
 const r=inv.router_entities.find(e=>e.entity_id===entity);
 if(r)return r.device;
 throw Error("Variable desconocida.");
}
const historicalSource={
 async status(){siteStatus=await siteJson("./api/status.json");siteAdapt(siteStatus);return siteStatus;},
 latest:()=>siteJson("./api/latest.json"),
 async history(entity,start,end){
  const t0=Date.parse(start),t1=Date.parse(end),device=await siteDevice(entity),known=new Set(siteStatus.day_list);
  const loaded=[],missing=[];
  for(let t=Math.floor(t0/864e5)*864e5;t<t1;t+=864e5){const day=new Date(t).toISOString().slice(0,10);(known.has(day)?loaded:missing).push(day);}
  const hide=document.getElementById("hideSuspect").checked,rows=[];let suspect=0;
  for(const file of await Promise.all(loaded.map(day=>siteDay(day,device)))){
   const e=file[entity];if(!e)continue;
   const bad=new Set(e.x);let t=0;
   for(let i=0;i<e.s.length;i++){
    t+=e.t[i];if(t<t0||t>=t1)continue;
    if(bad.has(i)){suspect++;if(hide)continue;}
    const time=new Date(t).toISOString();
    rows.push({time,state:e.s[i],unit:e.unit,quality:bad.has(i)?"suspect":e.q[i]||"recorded",last_changed:e.c[i]||time});
   }
  }
  document.getElementById("suspectCount").textContent=suspect?" ("+suspect.toLocaleString("es-ES")+(hide?" ocultas)":" incluidas)"):"";
  return {rows,loaded_days:loaded,missing_days:missing};
 }
};
// Ajusta la interfaz al contenido publicado, sin modificar index.html ni app.js.
function siteAdapt(info){
 for(const id of ["layer","filter"])for(const o of [...document.getElementById(id).options]){
  const category=id==="layer"?{occ:"occupancy",open:"opening"}[o.value]:o.value;
  if(!info.private_included&&["occupancy","opening"].includes(category))o.remove();
 }
 if(!info.private_included){
  document.querySelector(".router-mini").style.display="none";
  document.getElementById("routerCard").style.display="none";
 }
}
{
 const label=document.createElement("label");label.className="check";
 label.title="PM2.5: picos aislados. CO₂: valores por debajo de 300 ppm. Los datos originales no se modifican.";
 label.style.cssText="display:flex;flex-direction:row;align-items:center;gap:6px";
 const box=document.createElement("input");box.type="checkbox";box.id="hideSuspect";box.checked=true;
 const count=document.createElement("span");count.id="suspectCount";
 label.append(box," Ocultar lecturas dudosas",count);
 box.addEventListener("change",()=>loadHistory());
 document.querySelector(".history-toolbar").append(label);
 const note=document.getElementById("archiveInfo").nextElementSibling;
 if(note)note.textContent="Página estática de solo lectura generada desde el repositorio. No conecta con Home Assistant.";
}
