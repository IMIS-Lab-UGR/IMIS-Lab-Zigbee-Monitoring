"use strict";
/* Tiny local GLB renderer for this asset's non-indexed triangle primitives.
   No third-party CDN or network dependency. Coordinates: aligned, centred Y-up metres. */
class LabViewer {
 constructor(canvas) {
  this.canvas=canvas; const gl2=canvas.getContext("webgl2",{antialias:true,alpha:false}); this.is2=!!gl2; this.gl=gl2 || canvas.getContext("webgl",{antialias:true,alpha:false});
  if(!this.gl)throw Error("WebGL no disponible. Activa la aceleración gráfica del navegador.");
  this.view="2D";this.projection="perspective";this.ao=false;this.aoSupported=false;this.aoTarget=null;this.center=[0,0,0];this.angle=.32;this.elevation=1.05;this.zoom=1;this.width=17.56565;this.depth=7.08948;this.showWalls=true;this.showFurniture=true;this.editing=false;this.meshes=[];this.pending=false;
  this.setup();this.bind();this.resizeObserver=new ResizeObserver(()=>this.invalidate());this.resizeObserver.observe(canvas);
 }
 setup(){
  const gl=this.gl, is2=this.is2;
  const vsCore=`precision highp float;
  ATTR vec3 aPos; ATTR vec3 aNormal; uniform vec3 uCenter,uRight,uUp,uOut; uniform vec2 uSpan; uniform vec4 uCamera;
  VARY vec3 vNorm; VARY vec3 vViewNorm;
  void main(){
    vec3 p=aPos-uCenter;vec2 xy=vec2(2.0*dot(p,uRight),2.0*dot(p,uUp))/uSpan;
    float z=dot(p,uOut);
    if(uCamera.x>0.5){
      float d=uCamera.y-z,n=uCamera.z,f=uCamera.w;
      gl_Position=vec4(xy*uCamera.y,(f+n)/(f-n)*d-2.0*f*n/(f-n),d);
    }else{gl_Position=vec4(xy,-z/40.0,1.0);}
    vNorm=aNormal;vViewNorm=vec3(dot(aNormal,uRight),dot(aNormal,uUp),-dot(aNormal,uOut));
  }`;
  const fsCore=`precision mediump float; VARY vec3 vNorm; uniform vec4 uColor;
  void main(){vec3 n=normalize(vNorm);float light=0.67+0.33*max(dot(n,normalize(vec3(-0.45,0.9,0.6))),0.0);vec3 c=pow(max(uColor.rgb,vec3(0.0)),vec3(1.0/2.2));OUT=vec4(c*light,uColor.a);}`;
  const vs=is2?"#version 300 es\n"+vsCore.replaceAll("ATTR","in").replaceAll("VARY","out"):vsCore.replace(" VARY vec3 vViewNorm;","").replace("vViewNorm=vec3(dot(aNormal,uRight),dot(aNormal,uUp),-dot(aNormal,uOut));","").replaceAll("ATTR","attribute").replaceAll("VARY","varying");
  const fs=is2?"#version 300 es\n"+fsCore.replace("precision mediump float;","precision highp float; layout(location=0) out vec4 fragColor; layout(location=1) out vec4 fragNormal; in vec3 vViewNorm;").replace("VARY","in").replace("OUT","fragColor").replace("vec4(c*light,uColor.a);}","vec4(c*light,uColor.a);fragNormal=vec4(normalize(vViewNorm)*0.5+0.5,1.0);}")
    :fsCore.replace("VARY","varying").replace("OUT","gl_FragColor");
  const p=this.makeProgram(vs,fs);
  this.program=p;this.loc={};["uCenter","uRight","uUp","uOut","uSpan","uCamera","uColor"].forEach(n=>this.loc[n]=gl.getUniformLocation(p,n));["aPos","aNormal"].forEach(n=>this.loc[n]=gl.getAttribLocation(p,n));gl.enable(gl.DEPTH_TEST);gl.disable(gl.CULL_FACE);gl.blendFunc(gl.SRC_ALPHA,gl.ONE_MINUS_SRC_ALPHA);
  if(is2){try{this.setupAO();this.aoSupported=true}catch(e){console.warn("AO no disponible:",e);}}
 }
 makeProgram(vs,fs){
  const gl=this.gl;
  const compile=(kind,src)=>{const sh=gl.createShader(kind);gl.shaderSource(sh,src);gl.compileShader(sh);if(!gl.getShaderParameter(sh,gl.COMPILE_STATUS)){const msg=gl.getShaderInfoLog(sh);gl.deleteShader(sh);throw Error(msg)}return sh};
  const v=compile(gl.VERTEX_SHADER,vs),f=compile(gl.FRAGMENT_SHADER,fs),p=gl.createProgram();
  gl.attachShader(p,v);gl.attachShader(p,f);gl.linkProgram(p);gl.deleteShader(v);gl.deleteShader(f);
  if(!gl.getProgramParameter(p,gl.LINK_STATUS)){const msg=gl.getProgramInfoLog(p);gl.deleteProgram(p);throw Error(msg)}return p;
 }
 // Geometry normals + view-space depth, followed by a bilateral smoothing pass.
 // Both passes are refreshed at every camera change, not cached in screen space.
 setupAO(){
  const gl=this.gl;
  const vs=`#version 300 es
  precision highp float; out vec2 uv;
  void main(){vec2 p=vec2(float((gl_VertexID<<1)&2),float(gl_VertexID&2));uv=p;gl_Position=vec4(p*2.0-1.0,0.0,1.0);}`;
  const common=`precision highp float; precision highp sampler2D;
  in vec2 uv; out vec4 fragColor;
  uniform sampler2D uDepth,uNormal;
  uniform vec2 uSpan,uResolution; uniform vec4 uCamera;
  float linearDepth(float d){
    if(uCamera.x>0.5){float n=uCamera.z,f=uCamera.w;return (2.0*n*f)/(f+n-(2.0*d-1.0)*(f-n));}
    return uCamera.y+(d-0.5)*80.0;
  }
  vec3 positionAt(vec2 t,float d){
    float z=linearDepth(d);float scale=uCamera.x>0.5?z/uCamera.y:1.0;
    return vec3((t-0.5)*uSpan*scale,z);
  }
  vec3 normalAt(vec2 t){return normalize(texture(uNormal,t).rgb*2.0-1.0);}
  `;
  const raw=`#version 300 es
  ${common}
  void main(){
    float d=texture(uDepth,uv).r;if(d>=0.999999){fragColor=vec4(0.0,0.0,0.0,1.0);return;}
    vec3 p=positionAt(uv,d),normal=normalAt(uv);
    vec3 eye=uCamera.x>0.5?normalize(-p):vec3(0.0,0.0,-1.0);
    if(dot(normal,eye)<0.0)normal=-normal;
    float scale=uCamera.x>0.5?uCamera.y/max(0.05,p.z):1.0;
    float pixelsPerMetre=uResolution.y/uSpan.y*scale;
    // Keep contact darkening local in world space, even with large zoom.
    // The pixel cap is reflected in the world radius rather than letting it
    // change the strength or shape of the occlusion kernel.
    float radius=min(0.36,88.0/max(0.01,pixelsPerMetre));
    float screenRadius=radius*pixelsPerMetre;
    if(screenRadius<1.6){fragColor=vec4(0.0,0.0,0.0,1.0);return;}
    vec2 px=1.0/uResolution;
    // Rotate the kernel for each pixel; bilateral resolve removes the fine noise.
    float phase=6.2831853*fract(52.9829189*fract(dot(gl_FragCoord.xy,vec2(0.06711056,0.00583715))));
    float occ=0.0;
    for(int i=0;i<24;i++){
      float a=float(i)*2.39996323+phase;
      float ring=sqrt((float(i)+0.5)/24.0);
      vec2 t=uv+vec2(cos(a),sin(a))*screenRadius*ring*px;
      if(any(lessThanEqual(t,vec2(0.0)))||any(greaterThanEqual(t,vec2(1.0))))continue;
      float sd=texture(uDepth,t).r;if(sd>=0.999999)continue;
      vec3 delta=positionAt(t,sd)-p;float len=length(delta);
      if(len<0.008||len>=radius)continue;
      float hemi=smoothstep(0.08,0.55,dot(normal,delta/len));
      float rangeWeight=1.0-smoothstep(radius*0.15,radius,len);
      occ+=hemi*rangeWeight;
    }
    float shade=clamp(occ/24.0*1.65,0.0,0.32);
    fragColor=vec4(shade,shade,shade,1.0);
  }`;
  const resolve=`#version 300 es
  ${common}
  uniform sampler2D uScene,uOcclusion;
  void main(){
    vec4 c=texture(uScene,uv);float d=texture(uDepth,uv).r;
    if(d>=0.999999){fragColor=c;return;}
    vec3 p=positionAt(uv,d),normal=normalAt(uv);
    float scale=uCamera.x>0.5?p.z/uCamera.y:1.0;
    // World-space threshold and normal similarity prevent blur over geometry edges.
    float worldPixel=uSpan.y/uResolution.y*abs(scale);
    float tolerance=max(0.025,worldPixel*6.0);
    float sum=0.0,total=0.0;
    for(int y=-2;y<=2;y++)for(int x=-2;x<=2;x++){
      vec2 off=vec2(float(x),float(y));vec2 t=uv+off/uResolution;
      if(any(lessThan(t,vec2(0.0)))||any(greaterThan(t,vec2(1.0))))continue;
      float sd=texture(uDepth,t).r;if(sd>=0.999999)continue;
      float nd=max(0.0,dot(normal,normalAt(t)));
      float dz=abs(dot(positionAt(t,sd)-p,normal));
      float weight=exp(-0.25*dot(off,off))*pow(nd,12.0)*(1.0-smoothstep(tolerance*0.25,tolerance,dz));
      sum+=texture(uOcclusion,t).r*weight;total+=weight;
    }
    float shade=total>0.0001?sum/total:texture(uOcclusion,uv).r;
    fragColor=vec4(c.rgb*(1.0-shade),c.a);
  }`;
  this.aoProgram=this.makeProgram(vs,raw);this.aoResolve=this.makeProgram(vs,resolve);
  this.aoLoc={};this.aoResolveLoc={};
  ["uDepth","uNormal","uSpan","uResolution","uCamera"].forEach(n=>this.aoLoc[n]=gl.getUniformLocation(this.aoProgram,n));
  ["uScene","uDepth","uNormal","uOcclusion","uSpan","uResolution","uCamera"].forEach(n=>this.aoResolveLoc[n]=gl.getUniformLocation(this.aoResolve,n));
  this.aoVAO=gl.createVertexArray();
 }
 releaseAO(){
  const gl=this.gl,t=this.aoTarget;if(!t)return;
  gl.deleteFramebuffer(t.fbo);gl.deleteFramebuffer(t.aoFbo);
  for(const tex of [t.color,t.normal,t.depth,t.occlusion])gl.deleteTexture(tex);
  this.aoTarget=null;
 }
 ensureAO(w,h){
  const gl=this.gl,t=this.aoTarget;if(t&&t.w===w&&t.h===h)return true;
  this.releaseAO();
  const target={w,h,fbo:gl.createFramebuffer(),aoFbo:gl.createFramebuffer(),color:gl.createTexture(),normal:gl.createTexture(),depth:gl.createTexture(),occlusion:gl.createTexture()};this.aoTarget=target;
  const setupTex=(tex,internal,format,type,filter)=>{
    gl.bindTexture(gl.TEXTURE_2D,tex);gl.texImage2D(gl.TEXTURE_2D,0,internal,w,h,0,format,type,null);
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,filter);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,filter);
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE);
  };
  gl.activeTexture(gl.TEXTURE0);
  setupTex(target.color,gl.RGBA8,gl.RGBA,gl.UNSIGNED_BYTE,gl.NEAREST);
  setupTex(target.normal,gl.RGBA8,gl.RGBA,gl.UNSIGNED_BYTE,gl.NEAREST);
  setupTex(target.depth,gl.DEPTH_COMPONENT24,gl.DEPTH_COMPONENT,gl.UNSIGNED_INT,gl.NEAREST);
  // One-channel occlusion mask; normal and depth remain at full resolution.
  setupTex(target.occlusion,gl.R8,gl.RED,gl.UNSIGNED_BYTE,gl.NEAREST);gl.bindTexture(gl.TEXTURE_2D,null);
  gl.bindFramebuffer(gl.FRAMEBUFFER,target.fbo);
  gl.framebufferTexture2D(gl.FRAMEBUFFER,gl.COLOR_ATTACHMENT0,gl.TEXTURE_2D,target.color,0);
  gl.framebufferTexture2D(gl.FRAMEBUFFER,gl.COLOR_ATTACHMENT1,gl.TEXTURE_2D,target.normal,0);
  gl.framebufferTexture2D(gl.FRAMEBUFFER,gl.DEPTH_ATTACHMENT,gl.TEXTURE_2D,target.depth,0);
  gl.drawBuffers([gl.COLOR_ATTACHMENT0,gl.COLOR_ATTACHMENT1]);
  const sceneOk=gl.checkFramebufferStatus(gl.FRAMEBUFFER)===gl.FRAMEBUFFER_COMPLETE;
  gl.bindFramebuffer(gl.FRAMEBUFFER,target.aoFbo);
  gl.framebufferTexture2D(gl.FRAMEBUFFER,gl.COLOR_ATTACHMENT0,gl.TEXTURE_2D,target.occlusion,0);
  gl.drawBuffers([gl.COLOR_ATTACHMENT0]);
  const ok=sceneOk&&gl.checkFramebufferStatus(gl.FRAMEBUFFER)===gl.FRAMEBUFFER_COMPLETE;
  gl.bindFramebuffer(gl.FRAMEBUFFER,null);
  if(!ok){this.releaseAO();this.ao=false;this.aoSupported=false;this.onAOChange?.();return false;}return true;
 }
 compositeAO(sz,cam,w,h){
  const gl=this.gl,t=this.aoTarget;
  const bind=(L,name,unit,tex)=>{gl.activeTexture(gl.TEXTURE0+unit);gl.bindTexture(gl.TEXTURE_2D,tex);gl.uniform1i(L[name],unit)};
  const shared=L=>{gl.uniform2f(L.uSpan,sz.sx,sz.sy);gl.uniform2f(L.uResolution,w,h);gl.uniform4fv(L.uCamera,cam)};
  gl.disable(gl.DEPTH_TEST);gl.bindVertexArray(this.aoVAO);gl.viewport(0,0,w,h);
  gl.bindFramebuffer(gl.FRAMEBUFFER,t.aoFbo);gl.useProgram(this.aoProgram);
  let L=this.aoLoc;bind(L,"uDepth",0,t.depth);bind(L,"uNormal",1,t.normal);shared(L);
  gl.drawArrays(gl.TRIANGLES,0,3);
  gl.bindFramebuffer(gl.FRAMEBUFFER,null);gl.useProgram(this.aoResolve);
  L=this.aoResolveLoc;bind(L,"uScene",0,t.color);bind(L,"uDepth",1,t.depth);bind(L,"uNormal",2,t.normal);bind(L,"uOcclusion",3,t.occlusion);shared(L);
  gl.drawArrays(gl.TRIANGLES,0,3);
  for(let i=3;i>=0;i--){gl.activeTexture(gl.TEXTURE0+i);gl.bindTexture(gl.TEXTURE_2D,null)}
  gl.bindVertexArray(null);gl.enable(gl.DEPTH_TEST);
 }
 setProjection(value){if(value!=="perspective"&&value!=="orthographic")return;this.projection=value;this.invalidate();}
 setAO(value){this.ao=!!value&&this.aoSupported;if(!this.ao)this.releaseAO();this.invalidate();}

 async load(url){
  const res=await fetch(url);if(!res.ok)throw Error("No se pudo cargar el archivo GLB");
  const b=await res.arrayBuffer(),dv=new DataView(b);if(dv.getUint32(0,true)!==0x46546c67||dv.getUint32(4,true)!==2)throw Error("GLB incompatible");
  const jl=dv.getUint32(12,true),j=JSON.parse(new TextDecoder().decode(new Uint8Array(b,20,jl))),bin=20+jl+8;
  const raw=(id)=>{const a=j.accessors[id],v=j.bufferViews[a.bufferView];if(a.componentType!==5126||a.type!=="VEC3"||v.byteStride)throw Error("Atributo GLB no compatible");return new Float32Array(b,bin+(v.byteOffset||0)+(a.byteOffset||0),a.count*3)};
  const c=Math.cos(35*Math.PI/180),s=Math.sin(35*Math.PI/180);let lo=[Infinity,Infinity,Infinity],hi=[-Infinity,-Infinity,-Infinity];
  const pending=[];
  for(const node of j.nodes){if(node.mesh==null)continue;for(const p of j.meshes[node.mesh].primitives){
    if(p.indices!=null||p.mode!==4)throw Error("Formato de malla inesperado");
    const v=raw(p.attributes.POSITION),n=raw(p.attributes.NORMAL),pos=new Float32Array(v.length),norm=new Float32Array(n.length);
    for(let i=0;i<v.length;i+=3){pos[i]=c*v[i]-s*v[i+2];pos[i+1]=v[i+1];pos[i+2]=s*v[i]+c*v[i+2];norm[i]=c*n[i]-s*n[i+2];norm[i+1]=n[i+1];norm[i+2]=s*n[i]+c*n[i+2];for(let k=0;k<3;k++){lo[k]=Math.min(lo[k],pos[i+k]);hi[k]=Math.max(hi[k],pos[i+k]);}}
    const col=j.materials[p.material]?.pbrMetallicRoughness?.baseColorFactor||[.7,.7,.7,1];pending.push({pos,norm,col,type:node.extras?.ifc_type||"",name:node.name});
  }}
  this.width=hi[0]-lo[0];this.depth=hi[2]-lo[2];this.bounds={x:[-this.width/2,this.width/2],z:[-this.depth/2,this.depth/2],y:[lo[1],hi[1]]};const cx=(lo[0]+hi[0])/2,cz=(lo[2]+hi[2])/2;
  const gl=this.gl,make=(a)=>{const b=gl.createBuffer();gl.bindBuffer(gl.ARRAY_BUFFER,b);gl.bufferData(gl.ARRAY_BUFFER,a,gl.STATIC_DRAW);return b};
  for(const d of pending){let mid=[0,0,0];for(let i=0;i<d.pos.length;i+=3){d.pos[i]-=cx;d.pos[i+2]-=cz;mid[0]+=d.pos[i];mid[1]+=d.pos[i+1];mid[2]+=d.pos[i+2]};mid=mid.map(v=>v/(d.pos.length/3));this.meshes.push({pos:make(d.pos),norm:make(d.norm),count:d.pos.length/3,col:d.col,type:d.type,name:d.name,mid})}
  this.ready=true;this.invalidate();
 }
 basis(angle=this.angle,elevation=this.elevation){if(this.view==="2D")return {r:[1,0,0],u:[0,0,-1],o:[0,1,0]};
  const a=angle,e=elevation,r=[Math.cos(a),0,-Math.sin(a)],o=[Math.sin(a)*Math.cos(e),Math.sin(e),Math.cos(a)*Math.cos(e)];return{r,u:[o[1]*r[2]-o[2]*r[1],o[2]*r[0]-o[0]*r[2],o[0]*r[1]-o[1]*r[0]],o}}
 dot(a,b){return a[0]*b[0]+a[1]*b[1]+a[2]*b[2]}
 size(){const w=this.canvas.clientWidth||1,h=this.canvas.clientHeight||1,ratio=w/h;
  let base=this.view==="2D"?Math.max(this.width*1.14,this.depth*ratio*1.2):Math.max(this.width*1.22,(this.depth+3)*ratio*1.04);
  if(this.view==="3D"){
    // Fit the initial camera to the complete model, including perspective enlargement.
    // Use the reset orientation, not the current orbit angle, to avoid automatic zoom while rotating.
    const perspective=this.projection==="perspective",bounds=this.bounds;
    if(bounds){
      const {r,u,o}=this.basis(.32,1.05),tan=Math.tan(Math.PI/8),margin=.88;
      for(const x of bounds.x)for(const y of bounds.y)for(const z of bounds.z){
        const p=[x,y-1,z],half=Math.max(Math.abs(this.dot(p,r)),ratio*Math.abs(this.dot(p,u)))/margin;
        const required=perspective?2*(half+ratio*tan*this.dot(p,o)):2*half;
        base=Math.max(base,required);
      }
    }else if(perspective)base*=1.14;
  }
  return {w,h,sx:base/this.zoom,sy:base/ratio/this.zoom};}
 camera(sz=this.size()){const perspective=this.view==="3D"&&this.projection==="perspective";const D=sz.sy/(2*Math.tan(Math.PI/8));return [perspective?1:0,D,0.05,D+80];}
 project(p){const{r,u,o}=this.basis(),sz=this.size(),{w,h,sx,sy}=sz,cam=this.camera(sz),rel=[p.x-this.center[0],p.y-this.center[1],p.z-this.center[2]];
  const depth=this.dot(rel,o),d=cam[1]-depth,perspective=cam[0]===1,scale=perspective?cam[1]/Math.max(cam[2],d):1;
  return{x:(.5+this.dot(rel,r)/sx*scale)*w,y:(.5-this.dot(rel,u)/sy*scale)*h,depth,visible:perspective?d>=cam[2]&&d<=cam[3]:Math.abs(depth)<=40};}
 pointOnPlane(px,py,y){const{r,u,o}=this.basis(),sz=this.size(),{w,h,sx,sy}=sz,cam=this.camera(sz);
  const p=this.center.map((v,k)=>v+r[k]*(px/w-.5)*sx+u[k]*(.5-py/h)*sy);
  const origin=cam[0]===1?this.center.map((v,k)=>v+o[k]*cam[1]):p;
  const dir=cam[0]===1?p.map((v,k)=>v-origin[k]):o;
  if(Math.abs(dir[1])<.001)return null;const t=(y-origin[1])/dir[1];if(cam[0]===1&&t<0)return null;
  return{x:origin[0]+dir[0]*t,y,z:origin[2]+dir[2]*t};}
 invalidate(){if(this.pending)return;this.pending=true;requestAnimationFrame(()=>{this.pending=false;this.render()})}
 render(){if(!this.ready||document.hidden||!this.canvas.clientWidth||!this.canvas.clientHeight)return;const gl=this.gl,sz=this.size(),dpr=Math.min(window.devicePixelRatio||1,1.65),w=Math.max(1,Math.round(sz.w*dpr)),h=Math.max(1,Math.round(sz.h*dpr));if(this.canvas.width!==w||this.canvas.height!==h){this.canvas.width=w;this.canvas.height=h}
 const cam=this.camera(sz),useAO=this.ao&&this.aoSupported&&this.view==="3D"&&this.ensureAO(w,h);
 if(this.is2)gl.bindFramebuffer(gl.FRAMEBUFFER,useAO?this.aoTarget.fbo:null);
 if(useAO)gl.drawBuffers([gl.COLOR_ATTACHMENT0,gl.COLOR_ATTACHMENT1]);
 gl.viewport(0,0,w,h);gl.clearColor(.944,.961,.965,1);gl.clear(gl.COLOR_BUFFER_BIT|gl.DEPTH_BUFFER_BIT);gl.useProgram(this.program);const {r,u,o}=this.basis(),L=this.loc;gl.uniform3fv(L.uCenter,this.center);gl.uniform3fv(L.uRight,r);gl.uniform3fv(L.uUp,u);gl.uniform3fv(L.uOut,o);gl.uniform2f(L.uSpan,sz.sx,sz.sy);gl.uniform4fv(L.uCamera,cam);
 const view=this.meshes.filter(m=>{if(!this.showWalls&&["IFCWALL","IFCDOOR","IFCWINDOW"].includes(m.type))return false;if(!this.showFurniture&&m.type==="IFCFURNISHINGELEMENT")return false;if(m.type==="IFCLIGHTFIXTURE"&&this.view==="2D")return false;return true});
 const draw=m=>{gl.bindBuffer(gl.ARRAY_BUFFER,m.pos);gl.enableVertexAttribArray(L.aPos);gl.vertexAttribPointer(L.aPos,3,gl.FLOAT,false,0,0);gl.bindBuffer(gl.ARRAY_BUFFER,m.norm);gl.enableVertexAttribArray(L.aNormal);gl.vertexAttribPointer(L.aNormal,3,gl.FLOAT,false,0,0);gl.uniform4fv(L.uColor,m.col);gl.drawArrays(gl.TRIANGLES,0,m.count)};
 gl.disable(gl.BLEND);gl.depthMask(true);view.filter(m=>m.col[3]>=.999).forEach(draw);if(useAO)gl.drawBuffers([gl.COLOR_ATTACHMENT0,gl.NONE]);gl.enable(gl.BLEND);gl.depthMask(false);view.filter(m=>m.col[3]<.999).sort((a,b)=>this.dot(a.mid,o)-this.dot(b.mid,o)).forEach(draw);gl.depthMask(true);gl.disable(gl.BLEND);if(useAO)this.compositeAO(sz,cam,w,h);this.onRender?.();
 }
 setView(view){this.view=view;this.center=[0,view==="3D"?1:0,0];this.zoom=1;this.invalidate()}
 reset(){this.center=[0,this.view==="3D"?1:0,0];this.zoom=1;this.angle=.32;this.elevation=1.05;this.invalidate()}
 zoomBy(f){this.zoom=Math.min(6,Math.max(.5,this.zoom*f));this.invalidate()}
 bind(){let drag=null;const c=this.canvas;
  c.addEventListener("contextmenu",e=>e.preventDefault());
  c.addEventListener("pointerdown",e=>{c.setPointerCapture(e.pointerId);drag={id:e.pointerId,x:e.clientX,y:e.clientY,sx:e.clientX,sy:e.clientY,moved:false,pan:e.button===2||e.shiftKey||this.view==="2D"};c.classList.add("drag")});
  c.addEventListener("pointermove",e=>{if(!drag||drag.id!==e.pointerId)return;const dx=e.clientX-drag.x,dy=e.clientY-drag.y;drag.x=e.clientX;drag.y=e.clientY;if(Math.hypot(e.clientX-drag.sx,e.clientY-drag.sy)>4)drag.moved=true;if(!drag.moved)return;
    if(drag.pan){const{r,u}=this.basis(),s=this.size();this.center=this.center.map((v,k)=>v-dx*s.sx/s.w*r[k]+dy*s.sy/s.h*u[k])}
    else{this.angle-=dx*.006;this.elevation=Math.max(.15,Math.min(1.54,this.elevation+dy*.006))}this.invalidate()});
  const stop=e=>{if(!drag||drag.id!==e.pointerId)return;const moved=drag.moved;drag=null;c.classList.remove("drag");if(!moved&&e.type==="pointerup"&&e.button===0){const r=c.getBoundingClientRect();this.onClick?.(e.clientX-r.left,e.clientY-r.top)}};
  c.addEventListener("pointerup",stop);c.addEventListener("pointercancel",stop);c.addEventListener("wheel",e=>{e.preventDefault();this.zoomBy(Math.exp(-e.deltaY*.0012))},{passive:false});
 }
}
window.LabViewer=LabViewer;
