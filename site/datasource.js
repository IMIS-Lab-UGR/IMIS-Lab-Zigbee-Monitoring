"use strict";
/* Fuente de datos estática para GitHub Pages: lee los archivos generados por
   site/build.py. Sustituye a web/datasource.js y se carga antes que app.js.
   El histórico lo consulta history.js con siteTimeline y siteDay. */
const siteCache=new Map();
let siteStatus=null;
async function siteJson(path){
 const r=await fetch(path,{cache:"no-cache"});
 if(!r.ok)throw Error("No se pudo cargar "+path+" ("+r.status+").");
 return r.json();
}
// Resumen de 10 minutos de todas las mediciones de un día.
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
const historicalSource={
 async status(){siteStatus=await siteJson("./api/status.json");siteAdapt(siteStatus);return siteStatus;},
 latest:()=>siteJson("./api/latest.json"),
};
// Quita de los selectores lo que no se publica; el router solo aparece con --include-private.
function siteAdapt(info){
 document.getElementById("routerCard").hidden=!info.private_included;
 for(const id of ["layer","filter"])for(const o of [...document.getElementById(id).options]){
  const category=id==="layer"?{occ:"occupancy",open:"opening"}[o.value]:o.value;
  if(!info.private_included&&["occupancy","opening"].includes(category))o.remove();
 }
}
