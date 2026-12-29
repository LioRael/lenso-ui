// Same five rows as fusionSample. Storage avoids a uniform-array limit for large groups.
export const fusionWGSL = fusionFieldWGSL(false);
export function fusionFieldWGSL(repair: boolean) {
  return `
${repair ? "var<private> uncertainArc:bool;" : ""}
fn arcField(pt: vec2f, h: vec2f, rx: vec4f, ry: vec4f) -> vec3f {
  let sides=h-abs(pt);
  var result=select(vec3f(0,sign(pt.y),sides.y),vec3f(sign(pt.x),0,sides.x),sides.x<sides.y);
  for(var i=0;i<4;i++){
    let dir=vec2f(select(1.,-1.,i==0||i==3),select(1.,-1.,i<2));
    let r=vec2f(rx[i],ry[i]);
    let q=dir*pt-h+r;
    ${repair ? "if(abs(min(q.x,q.y))<=p[2].y){uncertainArc=true;}" : ""}
    if(any(q<vec2f(0))||all(q==vec2f(0))){continue;}
    if(min(r.x,r.y)<=0.){
      if(-length(q)<result.z){result=vec3f(dir*normalize(q),-length(q));}
      continue;
    }
    var uv=normalize(q/r);
    if(length(q/r)<1.){
      let delta=r.x*r.x-r.y*r.y;
      if(delta>0. && uv.x*delta>q.x*r.x){
        uv.x=q.x*r.x/delta;
        uv.y=sqrt(max(0.,1.-uv.x*uv.x));
      }else if(delta<0. && -uv.y*delta>q.y*r.y){
        uv.y=-q.y*r.y/delta;
        uv.x=sqrt(max(0.,1.-uv.y*uv.y));
      }
    }
    for(var j=0;j<3;j++){
      let a=r*uv;
      let t=vec2f(-uv.y,uv.x);
      let tangent=r*t;
      let curvature=dot(tangent,tangent)+dot(q-a,a);
      if(curvature<=0.){break;}
      uv=normalize(max(vec2f(0.),uv+t*(dot(q-a,tangent)/curvature)));
    }
    let n=normalize(uv/r);
    let d=dot(uv*r-q,n);
    if(d<result.z){result=vec3f(dir*n,d);}
  }
  return result;
}
fn field(pt:vec2f, i:u32)->vec3f {
  let stride=u32(p[10].x);
  let rect=p[11u+i];
  let r=p[11u+i+stride];
  let ry=p[11u+i+2u*stride];
  let axes=p[11u+i+3u*stride];
  let proj=p[11u+i+4u*stride];
  let basis=mat2x2f(axes.xy,axes.zw);
  let h=rect.zw*.5;
  let off=(pt-rect.xy-h)*basis;
  let w=1.-dot(proj.xy,off);
  if(w<=1.e-5){return vec3f(0,0,-1.e6);}
  let local=off/w;
  let warped=any(proj.xy!=vec2f(0))||abs(dot(axes.xy,axes.zw))>1.e-6;
  if(ry.x>=0.||warped){
    let f=arcField(local+proj.zw,h,r,select(r,ry,ry.x>=0.));
    let n=basis*(f.xy+proj.xy*(dot(local,f.xy)+f.z));
    if(warped){
      let stretch=length(n);
      return vec3f(n,f.z*w)/select(length(axes.xy),stretch,stretch>0.);
    }
    return vec3f(n,f.z);
  }
  let radius=select(select(r.z,r.w,local.x<0.),select(r.y,r.x,local.x<0.),local.y<0.);
  let q=abs(local)-h+radius;
  let outside=max(q,vec2f(0));
  let radial=length(outside);
  var n=select(vec2f(0,sign(local.y)),vec2f(sign(local.x),0),q.x>q.y);
  if(radial>0.){n=outside/radial*sign(local);}
  return vec3f(basis*n,radius-radial-min(max(q.x,q.y),0.));
}
fn unionField(pt:vec2f)->vec3f {
  let count=u32(p[9].y);
  let radius=p[9].z;
  var v=field(pt,0u);
  for(var i=1u;i<count;i++){
    let other=field(pt,i);
    var weight=select(0.,1.,other.z>v.z);
    if(radius>0.){weight=saturate(.5+.5*(other.z-v.z)/radius);}
    v=mix(v,other,weight);
    v.z+=radius*weight*(1.-weight);
  }
  if(p[9].w<1.){v=mix(field(pt,count),v,p[9].w);}
  return vec3f(v.xy/max(length(v.xy),.00001),v.z);
}`;
}
