"use strict";
/* Interfaz propia de la web publicada: tablas de lecturas, panel del sensor y
   curva temporal. Sustituye funciones de presentación de app.js y sigue el
   instante que muestra el mapa (heatMap, en heatmap.js). */
{
 const decimals={temperature:1,humidity:1,carbon_dioxide:0,pm25:1,volatile_organic_compounds:0,formaldehyde:2,carbon_monoxide:0,illuminance:0};
 const fixed=(v,n)=>v.toLocaleString("es-ES",{minimumFractionDigits:n,maximumFractionDigits:n});
 // Valor de una entidad en el instante mostrado: el reproducido o la última instantánea.
 const numeric=e=>{
  if(heatMap.frame!==null)return heatMap.valueAt(e);
  const s=raw(e);return available(s)&&String(s.state).trim()!==""&&Number.isFinite(Number(s.state))?Number(s.state):null;
 };
 const instant=()=>heatMap.frame===null?"última lectura":heatMap.stamp(heatMap.frame);
 const variable=l=>l[1].split(" · ");

 // Lecturas de todas las variables; cada fila elige lo que muestra el plano.
 let readings=null;
 function buildReadings(){
  const table=el("table","readings"),caption=el("caption"),head=el("tr"),body=el("tbody");
  for(const t of ["","Media","Mín.","Máx."])head.append(el("th","",t));
  const rows=layers.filter(l=>l[2]&&!["occupancy","opening"].includes(l[2])).map(l=>{
   const title=variable(l)[0],ids=devices.filter(d=>d.category===l[2]).map(d=>d.device).sort((a,b)=>a.localeCompare(b,"es",{numeric:true})),group=ids[0]+"–"+ids.at(-1),row=el("tr"),first=el("td"),pick=button(title,"link",()=>{$("layer").value=l[0];$("layer").onchange();});
   first.append(pick,el("small","",group));row.append(first);
   const cells=[0,1,2].map(()=>{const c=el("td");row.append(c);return c;});body.append(row);
   return {l,row,pick,cells};
  });
  const thead=el("thead");thead.append(head);table.append(caption,thead,body);$("stats").replaceChildren(table);
  readings={caption,rows};
 }
 function updateReadings(){
  if(!devices.length)return;
  if(!readings)buildReadings();
  readings.caption.textContent="Laboratorio, "+instant();
  for(const {l,row,pick,cells} of readings.rows){
   const es=devices.filter(d=>d.category===l[2]).map(d=>entityFor(d,l[3])).filter(Boolean),v=es.map(numeric).filter(x=>x!==null),n=decimals[l[3]]??1,u=es[0]?unit(es[0]):"";
   const out=v.length?[v.reduce((a,b)=>a+b)/v.length,Math.min(...v),Math.max(...v)].map(x=>fixed(x,n)):["—","—","—"];
   cells.forEach((c,i)=>{c.textContent=out[i]+(i===0&&v.length&&u?" "+u:"");});
   row.classList.toggle("on",layer===l);pick.setAttribute("aria-pressed",layer===l);
  }
 }

 let detail=null;
 function updateDetail(){
  const d=byId.get(selected);if(!d)return;
  if(detail?.d!==d){
   const table=el("table"),body=el("tbody"),title=el("h2"),note=el("p","note"),p=positions[d.device];
   title.append(d.device+" ",el("span","",categoryLabels[d.category].toLowerCase()));
   const list=d.entities.filter(e=>e.role==="measurement"||e.role==="status"||e.device_class==="battery").sort((a,b)=>(b.role==="measurement")-(a.role==="measurement"));
   const rows=list.map(e=>{const row=el("tr"),a=el("td"),b=el("td"),link=button(name(e,d),"link",()=>openHistory(e.entity_id));link.title="Ver histórico";a.append(link);row.append(a,b);body.append(row);return {e,row,b};});
   table.append(body);
   $("deviceDetail").replaceChildren(title,table,note);
   detail={d,rows,note,place:p?"Posición aproximada en el plano, a "+fixed(p.y,2)+" m del suelo.":"Sin posición en el plano."};
   if(p?.verified)detail.place="A "+fixed(p.y,2)+" m del suelo.";
  }
  const replay=heatMap.frame!==null;
  for(const {e,row,b} of detail.rows){
   // El resumen temporal solo contiene mediciones, no estados ni batería.
   row.hidden=replay&&e.role!=="measurement";
   if(!replay)b.textContent=format(e);
   else{const v=numeric(e);b.textContent=v===null?"—":fixed(v,entityDecimals(e))+(unit(e)?" "+unit(e):"");}
  }
  const last=detail.rows.map(({e})=>raw(e)?.last_updated).filter(Boolean).sort().at(-1);
  detail.note.textContent=(replay?"Media de 10 minutos, "+instant()+". ":"Actualizado: "+dateFormat(last)+". ")+detail.place;
 }
 const entityDecimals=e=>e.entity_id.includes("formaldehido")?2:decimals[e.device_class]??1;

 // Curva del sensor seleccionado; el resto de sensores de la capa, en gris.
 const curve=$("sensorCurve"),base=$("curveBase"),over=$("curveOver"),tip=$("curveTip"),pad={l:44,r:0,t:8,b:20};
 let plot=null,hover=null;
 function drawCurve(){
  const tl=heatMap.tl,w=curve.clientWidth,h=curve.clientHeight;
  if(!tl||!w||!layer[2])return;
  const key=[tl.period,layer[0],selected,w].join();
  if(plot?.key!==key){
   const ink="#1b1b19",dpr=Math.min(window.devicePixelRatio||1,2),list=devices.filter(d=>d.category===layer[2]).map(d=>({d,e:entityFor(d,layer[3])})).filter(x=>x.e);
   const main=list.find(x=>x.d.device===selected)||list[0],series=e=>{const a=[];for(let k=tl.first;k<tl.count;k++)a.push(heatMap.valueAt(e,k));return a;};
   const own=series(main.e),values=own.filter(v=>v!==null);let [lo,hi]=heatMap.range();
   for(const v of values){lo=Math.min(lo,v);hi=Math.max(hi,v);}
   if(!(hi>lo)){lo-=1;hi+=1;}
   const X=k=>pad.l+(k-tl.first)/(tl.count-1-tl.first)*(w-pad.l-pad.r),Y=v=>pad.t+(hi-v)/(hi-lo)*(h-pad.t-pad.b);
   for(const c of [base,over]){c.width=Math.round(w*dpr);c.height=Math.round(h*dpr);}
   const ctx=base.getContext("2d");ctx.setTransform(dpr,0,0,dpr,0,0);
   ctx.font='12px "Helvetica Neue",Helvetica,Arial,sans-serif';ctx.fillStyle="#62625d";ctx.lineWidth=1;ctx.strokeStyle="#e4e4df";
   // Medianoches locales.
   const day=new Date(tl.start+tl.first*tl.step);day.setHours(0,0,0,0);
   const gap=(w-pad.l)/((tl.count-tl.first)*tl.step/864e5),every=Math.ceil(62/gap);
   for(let n=0;;n++){
    const t=new Date(day);t.setDate(t.getDate()+n);const k=(t-tl.start)/tl.step;if(k>tl.count-1)break;if(k<tl.first)continue;
    ctx.beginPath();ctx.moveTo(X(k),pad.t);ctx.lineTo(X(k),h-pad.b);ctx.stroke();
    if(n%every===0&&X(k)<w-45)ctx.fillText(t.toLocaleDateString("es-ES",{weekday:"short",day:"numeric"}),X(k)+3,h-5);
   }
   const n=decimals[layer[3]]??1;ctx.textAlign="right";ctx.fillText(fixed(hi,n),pad.l-7,pad.t+8);ctx.fillText(fixed(lo,n),pad.l-7,h-pad.b);
   ctx.save();ctx.beginPath();ctx.rect(pad.l,pad.t-2,w-pad.l,h-pad.t-pad.b+4);ctx.clip();
   const line=(a,color,width)=>{ctx.strokeStyle=color;ctx.lineWidth=width;ctx.lineJoin="round";ctx.beginPath();let pen=false;a.forEach((v,i)=>{if(v===null){pen=false;return;}const x=X(tl.first+i),y=Y(v);if(pen)ctx.lineTo(x,y);else ctx.moveTo(x,y);pen=true;});ctx.stroke();};
   for(const x of list)if(x!==main)line(series(x.e),"#cfcfc9",1);
   line(own,ink,1.8);ctx.restore();
   $("curveTitle").textContent=main.d.device+", "+variable(layer)[0].replace(/^[A-ZÁÉÍÓÚ](?=[a-zé])/,c=>c.toLowerCase())+(list.length>1?" (en gris, los demás sensores)":"");
   plot={key,X,Y,main,dpr,w,h,n,unit:unit(main.e)};
  }
  const {X,Y,main,dpr}=plot,ctx=over.getContext("2d");ctx.setTransform(dpr,0,0,dpr,0,0);ctx.clearRect(0,0,w,h);
  const mark=(k,color)=>{const v=heatMap.valueAt(main.e,k);ctx.strokeStyle=ctx.fillStyle=color;ctx.lineWidth=1.5;ctx.beginPath();ctx.moveTo(X(k),pad.t-4);ctx.lineTo(X(k),h-pad.b);ctx.stroke();if(v!==null){ctx.beginPath();ctx.arc(X(k),Y(v),4,0,7);ctx.fill();ctx.strokeStyle="#fff";ctx.stroke();}};
  if(hover!==null)mark(hover,"#8b8b84");
  if(heatMap.frame!==null)mark(heatMap.frame,"#1746c7");
  tip.hidden=hover===null;
  if(hover!==null){
   const v=heatMap.valueAt(main.e,hover);
   tip.replaceChildren(el("strong","",v===null?"Sin dato":fixed(v,plot.n)+(plot.unit?" "+plot.unit:"")),heatMap.stamp(hover));
   const x=X(hover),tw=tip.offsetWidth;tip.style.left=(x+tw+12>w?x-tw-10:x+10)+"px";
  }
 }
 const at=e=>{const tl=heatMap.tl,r=curve.getBoundingClientRect(),f=(e.clientX-r.left-pad.l)/(r.width-pad.l-pad.r);return tl?Math.round(tl.first+Math.min(1,Math.max(0,f))*(tl.count-1-tl.first)):null;};
 curve.addEventListener("pointermove",e=>{hover=at(e);if(e.buttons&1&&hover!==null)heatMap.seek(hover);drawCurve();});
 curve.addEventListener("pointerdown",e=>{const k=at(e);if(k!==null){curve.setPointerCapture(e.pointerId);heatMap.seek(k);}});
 for(const t of ["pointerleave","pointercancel"])curve.addEventListener(t,()=>{hover=null;drawCurve();});
 new ResizeObserver(drawCurve).observe(curve);

 const shownValue=e=>{const s=raw(e),v=available(s)?Number(s.state):NaN;return e.role==="measurement"&&Number.isFinite(v)?fixed(v,entityDecimals(e)):value(e);};
 // Una tabla por tipo de sensor.
 const columns=(d,diag)=>d.entities.filter(e=>diag||e.role==="measurement"||e.role==="status"||e.device_class==="battery");
 renderSensors=function(){
  const q=$("search").value.trim().toLowerCase(),kind=$("filter").value,diag=$("diagToggle").checked,out=[];
  for(const [category,label] of Object.entries(categoryLabels)){
   const all=devices.filter(d=>d.category===category),list=all.filter(d=>(!kind||category===kind)&&(!q||[d.device,label,...d.entities.map(e=>e.name)].join(" ").toLowerCase().includes(q)));
   if(!list.length)continue;
   const names=[...new Set(all.flatMap(d=>columns(d,diag).map(e=>name(e,d))))];
   // Algunas entidades se llaman igual que el dispositivo: es su estado principal.
   const box=el("div","group scroll"),table=el("table"),head=el("tr"),body=el("tbody"),thead=el("thead");
   head.append(el("th","","Sensor"));
   const title=n=>{const e=all.flatMap(d=>d.entities.filter(x=>name(x,d)===n)).find(unit);return (all.some(d=>d.device===n)?"Alarma":n)+(e?", "+unit(e):"");};
   const shown=names.filter(n=>!all.some(d=>d.device===n)),own=names.length!==shown.length;
   for(const n of shown)head.append(el("th","",title(n)));
   if(own)head.append(el("th","","Alarma"));
   head.append(el("th","","Actualizado"));thead.append(head);
   for(const d of list){
    const row=el("tr"),first=el("td");first.append(positions[d.device]?button(d.device,"link",()=>selectDevice(d.device,true)):el("span","",d.device));row.append(first);
    const cell=e=>{const c=el("td");if(e)c.append(button(shownValue(e),"link",()=>openHistory(e.entity_id)));else c.textContent="—";row.append(c);};
    for(const n of shown)cell(columns(d,diag).find(e=>name(e,d)===n));
    if(own)cell(columns(d,diag).find(e=>name(e,d)===d.device));
    row.append(el("td","",dateFormat(d.entities.map(e=>raw(e)?.last_updated).filter(Boolean).sort().at(-1))));body.append(row);
   }
   table.append(el("caption","",label),thead,body);box.append(table);out.push(box);
  }
  $("sensorGrid").replaceChildren(...(out.length?out:[el("p","note","Ningún sensor coincide con la búsqueda.")]));
 };
 $("search").oninput=$("filter").onchange=$("diagToggle").onchange=()=>renderSensors();

 // Aviso superior con la fecha de los datos.
 const refreshBase=refreshSnapshot;
 refreshSnapshot=async()=>{const info=await refreshBase();dataNotice(info);return info;};
 const dataNotice=info=>{$("notice").textContent="Última lectura: "+dateFormat(info.generated_at_utc)+". Histórico hasta el "+new Date(info.last_day+"T12:00:00Z").toLocaleDateString("es-ES",{day:"numeric",month:"long"})+". La página no se actualiza en directo.";};
 renderMini=()=>{};
 renderStats=updateReadings;
 renderDetail=()=>{updateDetail();drawCurve();};
 heatMap.onchange=()=>{updateReadings();updateDetail();drawCurve();};
 // El plano está siempre en la primera página.
 const goBase=go;
 go=next=>goBase(next==="map"?"overview":next);
 document.addEventListener("click",e=>{const o=document.querySelector(".view-options[open]");if(o&&!o.contains(e.target))o.open=false;});
 ensureModel();
 // app.js puede haber terminado de iniciarse antes de cargar este archivo.
 if(devices.length)refreshSnapshot().catch(()=>{});
}
