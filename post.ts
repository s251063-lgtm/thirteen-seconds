import * as THREE from "three";
import { UnrealBloomPass } from "three/examples/jsm/postprocessing/UnrealBloomPass.js";

const VS = `varying vec2 vUv; void main(){ vUv=uv; gl_Position=vec4(position.xy,0.,1.); }`;

/** HDR scene -> ambient occlusion -> bloom -> filmic grade. */
export class Post {
  private scene!: THREE.WebGLRenderTarget;
  private ao: THREE.WebGLRenderTarget;
  private comp: THREE.WebGLRenderTarget;
  private bloom: UnrealBloomPass;
  private quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2));
  private cam = new THREE.Camera();
  private aoM: THREE.ShaderMaterial;
  private compM: THREE.ShaderMaterial;
  private outM: THREE.ShaderMaterial;
  useAO = true;
  hurt = 0;
  threat = 0;
  fade = 1;
  desat = 0;

  constructor(private r: THREE.WebGLRenderer, private samples: number) {
    this.quad.frustumCulled = false;
    const half = { type: THREE.HalfFloatType, depthBuffer: false } as const;
    this.ao = new THREE.WebGLRenderTarget(2, 2, { depthBuffer: false });
    this.comp = new THREE.WebGLRenderTarget(2, 2, half);
    this.makeScene(2, 2);
    this.bloom = new UnrealBloomPass(new THREE.Vector2(256, 256), 0.32, 0.55, 1.2);
    this.aoM = new THREE.ShaderMaterial({
      uniforms: { tD: { value: null }, pI: { value: new THREE.Matrix4() }, P: { value: new THREE.Matrix4() }, res: { value: new THREE.Vector2() } },
      vertexShader: VS,
      fragmentShader: `
        varying vec2 vUv; uniform sampler2D tD; uniform mat4 pI,P; uniform vec2 res;
        vec3 vp(vec2 u){ float d=texture2D(tD,u).x; vec4 c=pI*vec4(vec3(u,d)*2.-1.,1.); return c.xyz/c.w; }
        void main(){
          vec3 p=vp(vUv); if(-p.z>60.){ gl_FragColor=vec4(1.); return; }
          vec2 e=1./res;
          vec3 r=vp(vUv+vec2(e.x,0.))-p,l=p-vp(vUv-vec2(e.x,0.)),t=vp(vUv+vec2(0.,e.y))-p,b=p-vp(vUv-vec2(0.,e.y));
          vec3 n=normalize(cross(abs(r.z)<abs(l.z)?r:l,abs(t.z)<abs(b.z)?t:b));
          float rot=6.2831*fract(52.9829189*fract(dot(gl_FragCoord.xy,vec2(.06711056,.00583715))));
          float R=.85,rad=R*P[1][1]*.5/-p.z,s=0.;
          for(int i=0;i<14;i++){
            float f=(float(i)+.5)/14.; float a=rot+f*6.2831*5.; vec2 o=vec2(cos(a),sin(a))*f*rad; o.x*=res.y/res.x;
            vec3 v=vp(vUv+o)-p; float vv=dot(v,v),vn=dot(v,n)-.012*-p.z*.12-.012;
            float w=max(0.,1.-vv/(R*R)); s+=w*w*max(vn,0.)/(sqrt(vv)+.02);
          }
          gl_FragColor=vec4(vec3(pow(clamp(1.-s/14.*2.6,0.,1.),1.35)),1.);
        }`,
      depthTest: false, depthWrite: false,
    });
    this.compM = new THREE.ShaderMaterial({
      uniforms: { tC: { value: null }, tA: { value: null }, tD: { value: null }, on: { value: 1 }, px: { value: new THREE.Vector2() }, nf: { value: new THREE.Vector2(0.1, 120) } },
      vertexShader: VS,
      fragmentShader: `
        varying vec2 vUv; uniform sampler2D tC,tA,tD; uniform float on; uniform vec2 px,nf;
        float lz(vec2 u){ float d=texture2D(tD,u).x*2.-1.; return 2.*nf.x*nf.y/(nf.y+nf.x-d*(nf.y-nf.x)); }
        void main(){
          vec3 c=max(texture2D(tC,vUv).rgb,0.);
          if(on>.5){
            float z=lz(vUv),s=0.,w=0.;
            for(int j=-2;j<=1;j++) for(int i=-2;i<=1;i++){ vec2 u=vUv+(vec2(i,j)+.5)*px; float k=1./(1.+abs(lz(u)-z)*18./max(z*.2,1.)); s+=texture2D(tA,u).r*k; w+=k; }
            float l=dot(c,vec3(.3,.6,.1)); c*=mix(s/w,1.,smoothstep(.8,2.5,l));
          }
          gl_FragColor=vec4(min(c,vec3(40.)),1.);
        }`,
      depthTest: false, depthWrite: false,
    });
    this.outM = new THREE.ShaderMaterial({
      uniforms: { t: { value: null }, time: { value: 0 }, hurt: { value: 0 }, threat: { value: 0 }, fade: { value: 1 }, desat: { value: 0 }, asp: { value: 1 } },
      vertexShader: VS,
      fragmentShader: `
        varying vec2 vUv; uniform sampler2D t; uniform float time,hurt,threat,fade,desat,asp;
        float h(vec2 p){ vec3 q=fract(vec3(p.xyx)*.1031); q+=dot(q,q.yzx+33.33); return fract((q.x+q.y)*q.z); }
        vec3 aces(vec3 x){ x*=.78; mat3 a=mat3(.59719,.076,.0284,.35458,.90834,.13383,.04823,.01566,.83777);
          mat3 b=mat3(1.60475,-.10208,-.00327,-.53108,1.10813,-.07276,-.07367,-.00605,1.07602);
          vec3 v=a*x; v=(v*(v+.0245786)-.000090537)/(v*(.983729*v+.4329510)+.238081); return clamp(b*v,0.,1.); }
        void main(){
          vec2 d=vUv-.5; float r2=dot(d*vec2(min(asp,1.6)/1.6,1.),d*vec2(min(asp,1.6)/1.6,1.));
          float ca=(.0016+.006*threat+.022*hurt)*r2*4.;
          vec2 j=vec2(h(vec2(time,1.)),h(vec2(time,2.)))-.5; vec2 u=vUv+j*.006*hurt;
          vec3 c=vec3(texture2D(t,u-d*ca).r,texture2D(t,u).g,texture2D(t,u+d*ca).b);
          c*=1.75;
          c=aces(c);
          c=pow(c,vec3(1./2.2));
          float l=dot(c,vec3(.3,.59,.11));
          c=mix(c,c*vec3(.93,1.,1.07),(1.-l)*.6);
          c=mix(vec3(l),c,1.06-desat);
          float vig=smoothstep(.62,.08,r2); c*=mix(.42,1.,vig);
          c=mix(c,vec3(.42,.0,.0)*(.4+l),(1.-vig)*clamp(threat*.45*(.75+.25*sin(time*9.))+hurt,0.,1.));
          c+=(h(gl_FragCoord.xy+fract(time)*511.)-.5)*(.032+.05*hurt)*(1.-l*.6);
          gl_FragColor=vec4(c*fade,1.);
        }`,
      depthTest: false, depthWrite: false,
    });
  }

  private makeScene(w: number, h: number) {
    this.scene?.depthTexture?.dispose();
    this.scene?.dispose();
    this.scene = new THREE.WebGLRenderTarget(w, h, { type: THREE.HalfFloatType, samples: this.samples });
    this.scene.depthTexture = new THREE.DepthTexture(w, h, THREE.UnsignedIntType);
  }

  setSize(w: number, h: number) {
    w = Math.max(2, w | 0);
    h = Math.max(2, h | 0);
    this.makeScene(w, h);
    this.ao.setSize(w >> 1, h >> 1);
    this.comp.setSize(w, h);
    this.bloom.setSize(w, h);
    this.outM.uniforms.asp.value = w / h;
  }

  private draw(m: THREE.Material, rt: THREE.WebGLRenderTarget | null) {
    this.quad.material = m;
    this.r.setRenderTarget(rt);
    this.r.render(this.quad, this.cam);
  }

  render(scene: THREE.Scene, cam: THREE.PerspectiveCamera, time: number) {
    const r = this.r;
    r.setRenderTarget(this.scene);
    r.clear();
    r.render(scene, cam);
    const D = this.scene.depthTexture;
    if (this.useAO) {
      const u = this.aoM.uniforms;
      u.tD.value = D;
      u.pI.value.copy(cam.projectionMatrixInverse);
      u.P.value.copy(cam.projectionMatrix);
      u.res.value.set(this.ao.width, this.ao.height);
      this.draw(this.aoM, this.ao);
    }
    const c = this.compM.uniforms;
    c.tC.value = this.scene.texture;
    c.tA.value = this.ao.texture;
    c.tD.value = D;
    c.on.value = this.useAO ? 1 : 0;
    c.px.value.set(1 / this.ao.width, 1 / this.ao.height);
    c.nf.value.set(cam.near, cam.far);
    this.draw(this.compM, this.comp);
    this.bloom.render(r, this.comp, this.comp, 0, false);
    const o = this.outM.uniforms;
    o.t.value = this.comp.texture;
    o.time.value = time % 100;
    o.hurt.value = this.hurt;
    o.threat.value = this.threat;
    o.fade.value = this.fade;
    o.desat.value = this.desat;
    this.draw(this.outM, null);
  }

  dispose() {
    this.scene.depthTexture?.dispose();
    [this.scene, this.ao, this.comp].forEach((t) => t.dispose());
    this.bloom.dispose();
    [this.aoM, this.compM, this.outM].forEach((m) => m.dispose());
  }
}
