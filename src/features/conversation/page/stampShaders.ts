// SPDX-License-Identifier: AGPL-3.0-only
// No White Noise source. How the stamp looks: beech, a turned handle, a rubber foot wet with ink, and one window for light.
// kind: 0 the block, 1 the handle, 2 the foot, 3 the shadow on the page.
export const vertexShader = `#version 300 es
precision highp float;
layout(location=0)in vec4 a;
layout(location=1)in vec4 b;
uniform vec2 half_,size;
uniform vec3 at,eye;
uniform mat3 R;
uniform float q,kind,lift;
out vec3 P,N;
void main(){
  vec3 p,n;
  if(kind<.5||kind>1.5&&kind<2.5){
    p=vec3(a.xy*(half_-5.)+a.zw*(5.-b.x),b.y);
    n=vec3(a.zw*b.z,b.w);
  }
  else if(kind<1.5){
    p=vec3(a.xyz*q)+vec3(0,0,lift);
    n=b.xyz;
  }
  else{
    p=vec3(a.xy*(half_+190.),0.);
    n=vec3(0,0,1);
  }
  P=p;
  N=n;
  vec3 w=kind>2.5?vec3(p.xy+at.xy,0.):R*p+at;
  float W=(eye.z-w.z)/eye.z;
  vec2 s=(w.xy-eye.xy)+eye.xy*W;
  // The ball is drawn as its own middle sees it, so it is a true circle wherever it stands and however the stamp leans
  if(kind>.5&&kind<1.5&&a.w>.5){
    vec3 c=R*vec3(0,0,lift+46.*q)+at,d=w-c,f=normalize(eye-c),rt=normalize(cross(vec3(0,1,0),f)),up=cross(f,rt);
    float C=(eye.z-c.z)/eye.z;
    vec2 m=(c.xy-eye.xy)/C+eye.xy+vec2(dot(d,rt),dot(d,up))/C;
    s=m*W;
  }
  gl_Position=vec4(2.*s.x/size.x-W,W-2.*s.y/size.y,-w.z/700.*W,W);
}`;

export const fragmentShader = `#version 300 es
precision highp float;
in vec3 P,N;
out vec4 o;
uniform vec2 half_;
uniform vec3 at,eye,ink;
uniform mat3 R;
uniform float q,kind,lift,night,sd;
float h1(vec3 p){
  p=fract(p*.3183099+.1);
  p*=17.;
  return fract(p.x*p.y*p.z*(p.x+p.y+p.z));
}
float ns(vec3 x){
  vec3 i=floor(x),f=fract(x);
  f=f*f*(3.-2.*f);
  return mix(mix(mix(h1(i),h1(i+vec3(1,0,0)),f.x),mix(h1(i+vec3(0,1,0)),h1(i+vec3(1,1,0)),f.x),f.y),mix(mix(h1(i+vec3(0,0,1)),h1(i+vec3(1,0,1)),f.x),mix(h1(i+vec3(0,1,1)),h1(i+vec3(1,1,1)),f.x),f.y),f.z);
}
float fb(vec3 p){
  return ns(p)*.55+ns(p*2.1+3.)*.3+ns(p*4.3+7.)*.15;
}
const vec3 L0=vec3(-.46,-.5,.735);
// solid wood: x runs along the grain, so the ends show rings and the faces show streaks
vec4 wood(vec3 p,float tight){
  p+=vec3(sd*91.,sd*13.,0);
  float wob=fb(vec3(p.x*.011,p.y*.05,p.z*.05))*15.;
  float d=length(vec2(p.y*.75+wob,p.z*1.1+64.));
  float r=fract(d/tight+.35*ns(vec3(p.x*.02,p.yz*.1)));
  float late=smoothstep(.45,.93,r)*(1.-smoothstep(.93,1.,r));
  float fib=fb(vec3(p.x*.045,p.y*1.5,p.z*1.5)),pore=smoothstep(.7,.86,ns(vec3(p.x*.13+4.,p.y*2.3,p.z*2.3)))*(.4+.6*late);
  float fleck=smoothstep(.74,.88,ns(vec3(p.x*.22,p.y*1.1+9.,p.z*1.1)));
  return vec4(late,fib,pore,fleck);
}
vec3 env(vec3 d){
  float up=d.z;
  vec3 c=mix(vec3(.16,.115,.08),vec3(.62,.56,.48),smoothstep(-.3,1.,up));
  vec2 w=vec2(dot(d,normalize(vec3(.74,-.67,0))),dot(d,normalize(vec3(.46,.5,.68)))) ;
  float f=dot(d,L0);
  vec2 s=smoothstep(vec2(.34),vec2(.27),abs(w));
  float bars=smoothstep(.012,.035,abs(w.x))*smoothstep(.012,.035,abs(w.y));
  return c+vec3(3.4,3.15,2.8)*s.x*s.y*bars*step(0.,f);
}
float ball(vec3 p,vec3 L,vec3 c,float r){
  vec3 v=c-p;
  float t=dot(v,L);
  if(t<0.)return 1.;
  float d=length(v-L*t);
  return smoothstep(-.16*t,.2*t,d-r);
}
float ggx(float nh,float a){
  a*=a;
  float k=nh*nh*(a*a-1.)+1.;
  return a*a/(3.1416*k*k);
}
float boxs(vec2 p,vec2 h,float s){
  vec2 a=(p+h)/s,b=(p-h)/s;
  vec2 e=.5*(tanh(a*1.1)-tanh(b*1.1));
  return e.x*e.y;
}
void main(){
  vec3 L=normalize(L0);
  if(kind>2.5){
    vec2 g=vec2(R[0][2],R[1][2]);
    vec2 p=P.xy;
    float z=at.z+dot(g,p);
    vec2 off=-L.xy/L.z;
    z=max(0.,at.z+dot(g,clamp(p-off*z,-half_,half_)));
    float s=2.2+z*.24;
    float a=boxs(p-off*z,half_-1.,s)*mix(.62,.3,smoothstep(0.,120.,z));
    o=vec4(vec3(.11,.055,.04)*a*(1.-night*.7),a*mix(1.,1.25,night));
    return;
  }
  vec3 n=normalize(N),l=L*R,v=normalize((eye-at)*R-P);
  vec3 alb;
  float rough,coat,ao=1.,sh=1.;
  float wetk=0.;
  vec3 bc=vec3(0,0,lift+46.*q);
  float br=22.5*q;
  if(kind<.5){
    vec4 w=wood(P,8.5);
    alb=mix(vec3(.60,.34,.15),vec3(.42,.205,.075),w.x*.8);
    alb*=.8+.36*w.y;
    alb*=1.-.42*w.z;
    alb+=vec3(.05,.035,.02)*w.w;
    alb*=.93+.14*fb(P*vec3(.012,.03,.03)+sd);
    float e=length(vec2(max(abs(P.x)-half_.x+7.,0.),max(abs(P.y)-half_.y+7.,0.)));
    alb*=1.-.2*smoothstep(2.,7.,e)*fb(P*.25);
    rough=.5+.2*w.y;
    coat=.28;
    n=normalize(n+vec3(0,(w.y-.5)*.16-w.z*.1,0)*step(.5,n.z)+(fb(P*.4)-.5)*.05);
    float r=length(P.xy);
    if(n.z>.4){
      ao=1.-.62*exp(-max(r-19.*q,0.)/(6.*q));
    }
    ao*=mix(.55,1.,smoothstep(0.,9.,P.z-7.));
    sh=ball(P,l,bc,br);
    vec3 a0=vec3(0,0,lift),ax=vec3(0,0,1);
    for(int i=1;i<5;i++)sh=min(sh,mix(.25,1.,ball(P,l,a0+ax*float(i)*6.*q,(i==1?14.:9.)*q)));
  }
  else if(kind<1.5){
    vec3 g=P-vec3(0,0,lift);
    vec4 w=wood(vec3(g.z,g.x*.9+20.,g.y*.9),6.5);
    alb=mix(vec3(.43,.19,.083),vec3(.23,.085,.034),w.x*.85);
    alb*=.78+.44*w.y;
    alb*=1.-.4*w.z;
    rough=.36;
    coat=1.;
    n=normalize(n+(w.y-.5)*.035);
    float z=g.z/q;
    if(z<28.){
      sh=ball(P,l,bc,br*.98);
      ao=mix(.5,1.,smoothstep(28.,14.,z))*mix(.45,1.,smoothstep(0.,4.,z));
    }
    ao*=mix(1.,.72,smoothstep(.2,-.9,n.z));
    ao*=1.-.5*exp(-pow((z-5.4)/.7,2.));
  }
  else{
    float wet=1.-smoothstep(4.2,5.4,P.z+(fb(P*.35)-.5)*2.4);
    wetk=wet;
    vec3 rub=vec3(.12,.085,.078)*(.85+.3*fb(P*.9));
    alb=mix(rub,ink*(.82+.3*fb(P*.11)),wet);
    rough=mix(.75,.2,wet);
    coat=mix(.1,2.2,wet);
    vec3 e=vec3(.6,0,0);
    float k=fb(P*.16);
    n=normalize(n+wet*vec3(fb(P*.16+e.xyy)-k,fb(P*.16+e.yxy)-k,0)*1.1);
    ao=mix(1.,.6,smoothstep(4.,7.,P.z));
  }
  if(kind>1.5)alb*=1.+1.1*wetk;
  float nl=dot(n,l),dif=max(nl,0.)*sh;
  vec3 hv=normalize(l+v);
  float nv=max(dot(n,v),.02),f=.04+.96*pow(1.-max(dot(hv,v),0.),5.),fr=.04+.96*pow(1.-nv,5.);
  vec3 wn=R*n,amb=mix(vec3(.24,.165,.115),vec3(.5,.47,.43),.5+.5*wn.z);
  vec3 key=vec3(2.05,1.93,1.74);
  vec3 c=alb*(key*dif+amb*ao*1.05)+alb*alb*vec3(.32,.2,.12)*(1.-sh*max(nl,0.))*ao*.5;
  c+=key*f*ggx(max(dot(n,hv),0.),rough)*dif*.55;
  vec3 rf=R*reflect(-v,n);
  c+=env(rf)*fr*coat*mix(1.,.3,rough)*ao*mix(.35,1.,sh);
  c*=mix(vec3(1),vec3(.5,.43,.4),night);
  c=c*(1.+c*.12)/(1.+c*.42);
  o=vec4(pow(max(c,0.),vec3(1./2.2)),1);
}`;
