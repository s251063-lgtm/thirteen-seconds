import * as THREE from "three";
import { COLS, ROWS, T, isWall, tileAt, type RGB } from "./map";

/* ------------------------------------------------------------------ */
/* PBR textures, synthesised on the GPU                                */
/* ------------------------------------------------------------------ */

const SURF = /* glsl */ `
precision highp float;
varying vec2 vUv;
float h21(vec2 p){ p=fract(p*vec2(123.34,456.21)); p+=dot(p,p+45.32); return fract(p.x*p.y); }
float vn(vec2 p,float per){ vec2 i=floor(p),f=fract(p); f=f*f*(3.-2.*f);
  float a=h21(mod(i,per)),b=h21(mod(i+vec2(1,0),per)),c=h21(mod(i+vec2(0,1),per)),d=h21(mod(i+vec2(1,1),per));
  return mix(mix(a,b,f.x),mix(c,d,f.x),f.y); }
float fbm(vec2 uv,float per){ float s=0.,a=.5; for(int i=0;i<6;i++){ s+=a*vn(uv*per,per); per*=2.; a*=.5; uv+=.0; } return s; }
float line(float x,float w){ float d=abs(fract(x+.5)-.5); return 1.-smoothstep(w,w*2.2,d); }
struct S{ float h; vec3 a; float r; float m; };
#if MODE==0
// polished concrete floor, 2 m slabs, damp patches
S surf(vec2 uv){ S s; float big=fbm(uv,4.); float mid=fbm(uv+.3,16.); float fine=fbm(uv,64.);
  float seam=max(line(uv.x*2.,.004),line(uv.y*2.,.004));
  float slab=h21(floor(mod(uv*2.,2.))+3.);
  float crack=1.-smoothstep(.0,.012,abs(fbm(uv+.7,6.)-.5)); crack*=smoothstep(.55,.7,big);
  float wet=smoothstep(.47,.6,big+.12*mid);
  s.a=mix(vec3(.13,.135,.14),vec3(.25,.25,.245),mid*.7+fine*.4)*(.85+.3*slab);
  s.a*=1.-.7*seam-.5*crack; s.a*=mix(1.,.5,wet);
  float scuff=smoothstep(.62,.7,vn(uv*vec2(12.,96.),96.)); s.a+=scuff*.015;
  s.r=mix(.5+.25*fine,.06+.05*fine,wet); s.r=mix(s.r,.9,seam);
  s.h=fine*.10*(1.-wet)+mid*.12-seam*.8-crack*.3; s.m=0.; return s; }
#elif MODE==1
// precast wall panels: 2 m wide, joint every 1.33 m, tie holes, drip stains
S surf(vec2 uv){ S s; float big=fbm(uv,5.),mid=fbm(uv+.4,20.),fine=fbm(uv,90.);
  float row=uv.y*3.; float seam=max(line(uv.x*2.,.005),line(row,.007));
  vec2 c=vec2(fract(uv.x*4.)-.5,(fract(row)-.5)); vec2 hc=vec2(abs(c.x)-.0,abs(abs(c.y)-.3)); float hole=1.-smoothstep(.028,.04,length(vec2(hc.x*1.,hc.y*1.33)));
  float drip=fbm(vec2(uv.x,uv.y*.0+.1),48.)*smoothstep(.45,.75,fbm(uv+vec2(.2,.0),8.));
  float pan=h21(floor(vec2(mod(uv.x*2.,2.),mod(row,3.)))+7.);
  s.a=mix(vec3(.30,.31,.31),vec3(.47,.47,.45),mid*.6+fine*.45)*(.8+.3*pan);
  s.a=mix(s.a,vec3(.12,.10,.075),drip*.75); s.a*=1.-.65*seam-.7*hole;
  float bubble=smoothstep(.77,.82,vn(uv*150.,150.)); s.a*=1.-.35*bubble;
  s.r=.72+.25*fine-.2*drip; s.h=fine*.14+big*.2-seam*1.1-hole*1.2-bubble*.35; s.m=0.; return s; }
#elif MODE==2
// worn painted steel, tinted by vertex colour
S surf(vec2 uv){ S s; float big=fbm(uv,6.),mid=fbm(uv+.2,24.),fine=fbm(uv,120.);
  float scr=smoothstep(.8,.86,vn(uv*vec2(200.,10.),200.))+smoothstep(.83,.88,vn(uv*vec2(14.,240.),240.));
  float chip=smoothstep(.665,.69,mid*.7+big*.45);
  float grime=smoothstep(.35,.75,big);
  s.a=mix(vec3(.82),vec3(.5,.48,.45),grime*.6)*(.88+.24*fine);
  s.a=mix(s.a,vec3(.42,.36,.3),chip); s.a=mix(s.a,vec3(.95),clamp(scr,0.,1.)*.3);
  s.r=mix(.38+.25*fine+.15*grime,.6,chip); s.m=mix(.35,.8,chip);
  s.h=fine*.05-chip*.35-scr*.12+mid*.06; return s; }
#else
// ceiling: ribbed dark decking
S surf(vec2 uv){ S s; float mid=fbm(uv,12.),fine=fbm(uv,80.);
  float rib=smoothstep(.2,.3,abs(fract(uv.x*8.)-.5)); float seam=line(uv.y*2.,.006);
  s.a=vec3(.11,.115,.12)*(.7+.6*mid)*(1.-.5*seam); s.r=.75+.2*fine; s.m=.3; s.h=rib*2.4+fine*.08-seam; return s; }
#endif
`;

const VS = `varying vec2 vUv; void main(){ vUv=uv; gl_Position=vec4(position.xy,0.,1.); }`;

export interface PBR { map: THREE.Texture; normalMap: THREE.Texture; roughnessMap: THREE.Texture }

function bakePBR(r: THREE.WebGLRenderer, mode: number, size: number, bump: number): PBR {
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2));
  const cam = new THREE.Camera();
  const go = (body: string, type: THREE.TextureDataType) => {
    const rt = new THREE.WebGLRenderTarget(size, size, {
      type, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter,
      wrapS: THREE.RepeatWrapping, wrapT: THREE.RepeatWrapping, depthBuffer: false,
      anisotropy: r.capabilities.getMaxAnisotropy(),
    });
    const m = new THREE.ShaderMaterial({
      vertexShader: VS, defines: { MODE: mode },
      fragmentShader: `${SURF}\nvoid main(){ ${body} }`, toneMapped: false,
    });
    quad.material = m;
    quad.frustumCulled = false;
    r.setRenderTarget(rt);
    r.render(quad, cam);
    r.setRenderTarget(null);
    m.dispose();
    return rt.texture;
  };
  const e = (1 / size).toFixed(8);
  return {
    map: go(`gl_FragColor=vec4(surf(vUv).a,1.);`, THREE.HalfFloatType),
    normalMap: go(
      `float e=${e}; float a=surf(vUv-vec2(e,0)).h-surf(vUv+vec2(e,0)).h; float b=surf(vUv-vec2(0,e)).h-surf(vUv+vec2(0,e)).h;
       gl_FragColor=vec4(normalize(vec3(a,b,${(2 / bump).toFixed(6)}))*.5+.5,1.);`,
      THREE.UnsignedByteType,
    ),
    roughnessMap: go(`S s=surf(vUv); gl_FragColor=vec4(1.,clamp(s.r,.04,1.),s.m,1.);`, THREE.UnsignedByteType),
  };
}

/* ------------------------------------------------------------------ */
/* Baked radiosity: one top-down irradiance map for the whole facility */
/* ------------------------------------------------------------------ */

export interface Emitter { x: number; y: number; z: number; c: RGB; i: number }

const RES = 8;

export function bakeLight(em: Emitter[]) {
  const w = COLS * RES, h = ROWS * RES;
  const px = (i: number) => ((i + 0.5) / RES) * T - T / 2;
  let buf = new Float32Array(w * h * 3);
  const open = new Uint8Array(w * h);
  for (let j = 0; j < h; j++)
    for (let i = 0; i < w; i++) open[j * w + i] = isWall((i / RES) | 0, (j / RES) | 0) ? 0 : 1;
  const R = 15;
  for (const e of em) {
    const i0 = Math.max(0, Math.floor(((e.x - R + 2) / T) * RES)), i1 = Math.min(w - 1, Math.ceil(((e.x + R + 2) / T) * RES));
    const j0 = Math.max(0, Math.floor(((e.z - R + 2) / T) * RES)), j1 = Math.min(h - 1, Math.ceil(((e.z + R + 2) / T) * RES));
    for (let j = j0; j <= j1; j++)
      for (let i = i0; i <= i1; i++) {
        const o = j * w + i;
        if (!open[o]) continue;
        const x = px(i), z = px(j), dx = x - e.x, dz = z - e.z, d = Math.hypot(dx, dz);
        if (d > R) continue;
        let vis = 1;
        const n = Math.ceil(d / 0.5);
        for (let k = 1; k < n && vis > 0; k++) {
          const tx = Math.round((e.x + (dx * k) / n) / T), tz = Math.round((e.z + (dz * k) / n) / T);
          const t = tileAt(tx, tz);
          if (t === "#") vis = 0;
          else if (t === "G") vis *= 0.94;
        }
        if (!vis) continue;
        const f = (vis * e.i * e.y * (1 - d / R)) / Math.pow(e.y * e.y + d * d, 1.35);
        buf[o * 3] += e.c[0] * f;
        buf[o * 3 + 1] += e.c[1] * f;
        buf[o * 3 + 2] += e.c[2] * f;
      }
  }
  // one soft bounce, diffused through open space only
  const blur = (src: Float32Array, r: number) => {
    const out = new Float32Array(src.length);
    for (let j = 0; j < h; j++)
      for (let i = 0; i < w; i++) {
        if (!open[j * w + i]) continue;
        let a = 0, b = 0, c = 0, n = 0;
        for (let v = -r; v <= r; v++)
          for (let u = -r; u <= r; u++) {
            const x = i + u, y = j + v;
            if (x < 0 || y < 0 || x >= w || y >= h || !open[y * w + x]) continue;
            const o = (y * w + x) * 3;
            a += src[o]; b += src[o + 1]; c += src[o + 2]; n++;
          }
        const o = (j * w + i) * 3;
        out[o] = a / n; out[o + 1] = b / n; out[o + 2] = c / n;
      }
    return out;
  };
  const bounce = blur(blur(blur(buf, 4), 4), 4);
  buf = blur(buf, 1);
  for (let k = 0; k < buf.length; k++) buf[k] = buf[k] * 0.8 + bounce[k] * 0.55;
  // bleed into walls so bilinear filtering never picks up black
  for (let pass = 0; pass < 3; pass++) {
    const add: number[] = [];
    for (let j = 1; j < h - 1; j++)
      for (let i = 1; i < w - 1; i++) {
        const o = j * w + i;
        if (open[o]) continue;
        for (const q of [o - 1, o + 1, o - w, o + w])
          if (open[q]) {
            add.push(o, buf[q * 3], buf[q * 3 + 1], buf[q * 3 + 2]);
            break;
          }
      }
    for (let k = 0; k < add.length; k += 4) {
      open[add[k]] = 1;
      buf[add[k] * 3] = add[k + 1]; buf[add[k] * 3 + 1] = add[k + 2]; buf[add[k] * 3 + 2] = add[k + 3];
    }
  }
  const data = new Uint16Array(w * h * 4);
  for (let k = 0; k < w * h; k++) {
    for (let q = 0; q < 3; q++) data[k * 4 + q] = THREE.DataUtils.toHalfFloat(buf[k * 3 + q]);
    data[k * 4 + 3] = THREE.DataUtils.toHalfFloat(1);
  }
  const t = new THREE.DataTexture(data, w, h, THREE.RGBAFormat, THREE.HalfFloatType);
  t.minFilter = t.magFilter = THREE.LinearFilter;
  t.needsUpdate = true;
  return t;
}

/* ------------------------------------------------------------------ */
/* Shared uniforms and shader patching                                 */
/* ------------------------------------------------------------------ */

export const U = {
  uBake: { value: null as THREE.Texture | null },
  uGain: { value: 1 },
  uEm: { value: 0 },
  uTime: { value: 0 },
  uRefl: { value: null as THREE.Texture | null },
  uReflM: { value: new THREE.Matrix4() },
  uReflOn: { value: 0 },
};

type Kind = "world" | "floor" | "flesh" | "cloth";

/** Adds baked light (and, per kind, planar reflections or organic detail) to a standard material. */
export function patch<M extends THREE.Material>(m: M, kind: Kind = "world"): M {
  m.onBeforeCompile = (s) => {
    Object.assign(s.uniforms, U);
    const organic = kind === "flesh" || kind === "cloth";
    s.vertexShader = s.vertexShader
      .replace("#include <common>", `#include <common>\nvarying vec3 vWP; varying vec3 vWN; varying vec3 vBP;`)
      .replace(
        "#include <project_vertex>",
        `#include <project_vertex>
        { vec4 q=vec4(transformed,1.); vec3 nn=objectNormal;
        #ifdef USE_INSTANCING
          q=instanceMatrix*q; nn=mat3(instanceMatrix)*nn;
        #endif
        vWP=(modelMatrix*q).xyz; vWN=normalize(mat3(modelMatrix)*nn); vBP=position; }`,
      );
    s.fragmentShader = s.fragmentShader
      .replace(
        "#include <common>",
        `#include <common>
        varying vec3 vWP; varying vec3 vWN; varying vec3 vBP;
        uniform sampler2D uBake; uniform float uGain,uEm,uTime;
        vec3 bakedLight(vec3 p,vec3 n){
          vec2 uv=((p.xz+n.xz*.8)/${T.toFixed(1)}+.5)/vec2(${COLS.toFixed(1)},${ROWS.toFixed(1)});
          vec3 b=texture2D(uBake,uv).rgb;
          b=mix(b,vec3(1.,.055,.02)*dot(b,vec3(.4,.4,.2))*1.25,uEm)*uGain;
          return b*(.68+.32*n.y)*(1.-.8*smoothstep(4.,10.,p.y));
        }
        ${organic ? `
        float hh(vec3 p){ p=fract(p*.3183099+.1); p*=17.; return fract(p.x*p.y*p.z*(p.x+p.y+p.z)); }
        float n3(vec3 x){ vec3 i=floor(x),f=fract(x); f=f*f*(3.-2.*f);
          return mix(mix(mix(hh(i),hh(i+vec3(1,0,0)),f.x),mix(hh(i+vec3(0,1,0)),hh(i+vec3(1,1,0)),f.x),f.y),
                     mix(mix(hh(i+vec3(0,0,1)),hh(i+vec3(1,0,1)),f.x),mix(hh(i+vec3(0,1,1)),hh(i+vec3(1,1,1)),f.x),f.y),f.z); }` : ""}
        ${kind === "floor" ? "uniform sampler2D uRefl; uniform mat4 uReflM; uniform float uReflOn;" : ""}`,
      )
      .replace(
        "#include <lights_fragment_maps>",
        `#include <lights_fragment_maps>
        vec3 bk=bakedLight(vWP,normalize(vWN));
        irradiance+=bk*3.1;
        radiance*=clamp(dot(bk,vec3(.5))*1.6,.03,1.3)*mix(vec3(1.),vec3(1.,.12,.08),uEm);`,
      );
    if (kind === "flesh")
      s.fragmentShader = s.fragmentShader
        .replace(
          "#include <color_fragment>",
          `#include <color_fragment>
          float vein=1.-smoothstep(.0,.055,abs(n3(vBP*vec3(9.,5.,9.))-.5)); vein*=smoothstep(.4,.62,n3(vBP*3.+4.));
          float blot=n3(vBP*13.);
          diffuseColor.rgb*=.72+.5*blot; diffuseColor.rgb=mix(diffuseColor.rgb,diffuseColor.rgb*vec3(.5,.36,.44),vein*.75);`,
        )
        .replace(
          "#include <normal_fragment_maps>",
          `vec3 wr=vec3(n3(vBP*vec3(40.,110.,40.)),n3(vBP*vec3(50.,95.,50.)+7.),n3(vBP*60.+3.))-.5;
           normal=normalize(normal+wr*.38);`,
        )
        .replace("#include <roughnessmap_fragment>", `float roughnessFactor=roughness*(.7+.55*n3(vBP*22.));`);
    if (kind === "cloth")
      s.fragmentShader = s.fragmentShader
        .replace(
          "#include <color_fragment>",
          `#include <color_fragment>
          diffuseColor.rgb*=.78+.42*n3(vBP*vec3(14.,9.,14.));
          diffuseColor.rgb*=.9+.2*n3(vBP*260.);`,
        )
        .replace(
          "#include <normal_fragment_maps>",
          `vec3 wr=vec3(n3(vBP*vec3(18.,34.,18.)),n3(vBP*vec3(22.,30.,22.)+7.),n3(vBP*24.+3.))-.5;
           normal=normalize(normal+wr*.45+(n3(vBP*300.)-.5)*.12);`,
        );
    if (kind === "floor")
      s.fragmentShader = s.fragmentShader.replace(
        "#include <opaque_fragment>",
        `if(uReflOn>.5){
          vec4 rp=uReflM*vec4(vWP,1.); vec3 vn=normalize(vNormal);
          vec2 ruv=rp.xy/rp.w+(normal-vn).xy*.055;
          float gl=1.-roughnessFactor;
          float fr=.05+.95*pow(1.-clamp(dot(normalize(vViewPosition),normal),0.,1.),4.2);
          vec3 rc=textureLod(uRefl,ruv,roughnessFactor*6.5).rgb;
          outgoingLight+=min(rc,vec3(6.))*fr*gl*gl*1.1;
        }
        #include <opaque_fragment>`,
      );
  };
  m.customProgramCacheKey = () => "bk-" + kind;
  return m;
}

export interface Mats {
  floor: THREE.MeshStandardMaterial;
  wall: THREE.MeshStandardMaterial;
  ceil: THREE.MeshStandardMaterial;
  metal: THREE.MeshStandardMaterial;
}

export function makeMaterials(r: THREE.WebGLRenderer, size: number): Mats {
  const mk = (mode: number, bump: number, kind: Kind, extra: THREE.MeshStandardMaterialParameters = {}) => {
    const t = bakePBR(r, mode, size, bump * (size / 1024));
    return patch(
      new THREE.MeshStandardMaterial({
        ...t, metalnessMap: t.roughnessMap, roughness: 1, metalness: 1, vertexColors: true, envMapIntensity: 0.9, ...extra,
      }),
      kind,
    );
  };
  return {
    floor: mk(0, 5, "floor", { envMapIntensity: 0.25 }),
    wall: mk(1, 6, "world"),
    metal: mk(2, 6, "world", { envMapIntensity: 1.3 }),
    ceil: mk(3, 5, "world"),
  };
}

/** Small studio of strip lights used only for image-based reflections. */
export function makeEnv(r: THREE.WebGLRenderer) {
  const s = new THREE.Scene();
  const box = (c: number, i: number, x: number, y: number, z: number, a: number, b: number, d: number) => {
    const m = new THREE.Mesh(new THREE.BoxGeometry(a, b, d), new THREE.MeshBasicMaterial({ color: new THREE.Color(c).multiplyScalar(i), side: THREE.DoubleSide }));
    m.position.set(x, y, z);
    s.add(m);
  };
  box(0x101418, 1, 0, 0, 0, 20, 10, 20);
  for (const x of [-5, 0, 5]) box(0xdfefff, 9, x, 4.6, 0, 0.7, 0.1, 13);
  box(0xffa050, 3, 9.7, 0, 3, 0.1, 1.2, 4);
  box(0x60a0ff, 3, -9.7, 1, -3, 0.1, 1.2, 4);
  const p = new THREE.PMREMGenerator(r);
  const t = p.fromScene(s, 0.02).texture;
  p.dispose();
  return t;
}
