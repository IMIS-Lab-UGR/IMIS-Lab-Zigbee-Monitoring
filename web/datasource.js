"use strict";
// Only the random-path, loopback server is queried. No Home Assistant or GitHub credentials in the browser.
async function historicalFetch(path, params){
 const r=await fetch("./api/"+path+(params?"?"+new URLSearchParams(params):""),{cache:"no-store"});
 let data;try{data=await r.json()}catch{throw Error("El lanzador no respondió correctamente.")}
 if(!r.ok)throw Error(data.message||"Error al consultar datos locales.");
 return data;
}
const historicalSource={
 status:()=>historicalFetch("status"),
 latest:()=>historicalFetch("latest"),
 history:(entity,start,end)=>historicalFetch("history",{entity,start,end})
};
