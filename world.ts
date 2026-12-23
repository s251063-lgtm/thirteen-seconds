import * as THREE from "three";
import { Geo, rng, v3 } from "./geo";
import {
  COLS, GATE_H, GATE_TILE_H, GATE_W, ROWS, T, ceilingAt, isWall, tileAt, zoneColor,
  type Level, type RGB,
} from "./map";
import { U, bakeLight, makeMaterials, type Emitter } from "./materials";

export interface Lamp extends Emitter { flicker: boolean }

const STENCIL = '"Saira Stencil One"';
const mul = (c: RGB, k: number): RGB => [c[0] * k, c[1] * k, c[2] * k];

function canvasTex(w: number, h: number, draw: (g: CanvasRenderingContext2D) => void, srgb = true) {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  draw(c.getContext("2d")!);
  const t = new THREE.CanvasTexture(c);
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  return t;
}

/** Adds a per-instance atlas cell to a basic material. */
function atlasMaterial(map: THREE.Texture, cols: number, rows: number) {
  const m = new THREE.MeshBasicMaterial({ map, transparent: true, depthWrite: false, toneMapped: false });
  m.onBeforeCompile = (s) => {
    s.vertexShader = s.vertexShader
      .replace("#include <common>", "#include <common>\nattribute float cell;")
      .replace(
        "#include <uv_vertex>",
        `#include <uv_vertex>
        vMapUv=(uv+vec2(mod(cell,${cols}.),${rows - 1}.-floor(cell/${cols}.)))/vec2(${cols}.,${rows}.);`,
      );
  };
  m.customProgramCacheKey = () => `atlas${cols}x${rows}`;
  return m;
}

const STEEL: RGB = [0.2, 0.215, 0.23];
const DARK: RGB = [0.065, 0.07, 0.078];
const HAZ: RGB = [0.82, 0.4, 0.03];
const BLACK: RGB = [0.025, 0.025, 0.028];

export class World {
  scene = new THREE.Scene();
  lamps: Lamp[] = [];
  floor: THREE.Mesh;
  private slabs: THREE.InstancedMesh;
  private digits: THREE.InstancedMesh;
  private strips: THREE.InstancedMesh;
  private lampMesh: THREE.InstancedMesh;
  cones: THREE.InstancedMesh;
  private glass: THREE.Mesh;
  private shards: THREE.InstancedMesh;
  private shardV: { p: THREE.Vector3; v: THREE.Vector3; r: THREE.Euler; w: THREE.Vector3; s: number }[] = [];
  private shardsLive = false;
  private beacons: THREE.Mesh[] = [];
  private lampGlow: THREE.MeshBasicMaterial;
  private M = new THREE.Matrix4();

  constructor(r: THREE.WebGLRenderer, public level: Level, texSize: number) {
    const mats = makeMaterials(r, texSize);
    const rand = rng(1313);
    const floor = new Geo(), ceil = new Geo(), glow = new Geo(), glassG = new Geo(), liquid = new Geo();
    const extraEm: Emitter[] = [];
    // static geometry is split into 5x5-tile chunks so lights and cameras can cull it
    const chunks = new Map<string, { wall: Geo; metal: Geo }>();
    let wall!: Geo, metal!: Geo;
    const enter = (x: number, z: number) => {
      const k = `${(x / 5) | 0},${(z / 5) | 0}`;
      let c = chunks.get(k);
      if (!c) chunks.set(k, (c = { wall: new Geo(), metal: new Geo() }));
      wall = c.wall;
      metal = c.metal;
    };

    /* ---------- shell ---------- */
    for (let z = 0; z < ROWS; z++)
      for (let x = 0; x < COLS; x++) {
        if (isWall(x, z)) continue;
        enter(x, z);
        const wx = x * T, wz = z * T, H = ceilingAt(x, z), c = tileAt(x, z);
        const ring = x === 1 || x === COLS - 2 || z === 1 || z === ROWS - 2;
        floor.poly([v3(wx - 2, 0, wz - 2), v3(wx + 2, 0, wz - 2), v3(wx + 2, 0, wz + 2), v3(wx - 2, 0, wz + 2)], v3(0, 1, 0));
        ceil.poly([v3(wx - 2, H, wz - 2), v3(wx + 2, H, wz - 2), v3(wx + 2, H, wz + 2), v3(wx - 2, H, wz + 2)], v3(0, -1, 0));
        for (const [i, j] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          const nH = ceilingAt(x + i, z + j), solid = nH === 0;
          if (!solid && nH >= H) continue;
          const lo = solid ? 0 : nH, cx = wx + i * 2, cz = wz + j * 2, tx = Math.abs(j) * 2, tz = Math.abs(i) * 2;
          const n = v3(-i, 0, -j);
          wall.poly([v3(cx - tx, lo, cz - tz), v3(cx + tx, lo, cz + tz), v3(cx + tx, H, cz + tz), v3(cx - tx, H, cz - tz)], n);
          const bar = (y: number, hh: number, d: number, col: RGB, len = 4) =>
            metal.box(cx - i * d / 2, y, cz - j * d / 2, tx ? len : d, hh, tz ? len : d, col, 0.02);
          if (solid) {
            bar(0.16, 0.32, 0.1, DARK);
            if (c !== "G") {
              bar(1.15, 0.13, 0.07, mul(zoneColor(x, z), 0.22));
              // structural rib on every tile boundary
              metal.box(cx - i * 0.1 - (tx ? 2 : 0), H / 2, cz - j * 0.1 - (tz ? 2 : 0), tx ? 0.28 : 0.2, H, tz ? 0.28 : 0.2, STEEL, 0.03);
            }
            bar(H - 0.12, 0.24, 0.14, DARK);
          } else bar(lo + 0.1, 0.2, 0.1, DARK);
        }
        // ceiling services
        if (ring && c !== "G") {
          const along = z === 1 || z === ROWS - 2 ? 0 : 1;
          [[-1.45, 0.11, STEEL], [-1.15, 0.07, [0.3, 0.09, 0.05]], [1.4, 0.16, [0.16, 0.17, 0.17]]].forEach(([o, rad, col]) => {
            const off = o as number, y = H - 0.36;
            const a = along ? v3(wx + off, y, wz - 2) : v3(wx - 2, y, wz + off);
            const b = along ? v3(wx + off, y, wz + 2) : v3(wx + 2, y, wz + off);
            metal.cyl(a, b, rad as number, col as RGB, 10);
            const mid = a.clone().lerp(b, 0.5);
            metal.box(mid.x, y, mid.z, along ? (rad as number) * 2.7 : 0.09, (rad as number) * 2.7, along ? 0.09 : (rad as number) * 2.7, DARK, 0.01);
          });
        } else if (c !== "G" && H < 6 && x % 2) metal.box(wx, H - 0.16, wz, 0.18, 0.32, 4, DARK, 0.02);
        else if (H > 6 && x % 2) {
          metal.box(wx, H - 0.35, wz, 0.24, 0.7, 4, DARK, 0.02);
          if (z % 2) metal.box(wx, H - 0.55, wz, 4, 0.2, 0.2, STEEL, 0.02);
        }

        /* ---------- props ---------- */
        if (c === "S") {
          metal.box(wx, 1.5, wz, 1.4, 3, 3.96, [0.05, 0.055, 0.065], 0.04);
          for (let k = 0; k < 4; k++)
            for (const s of [-1, 1]) {
              const zz = wz - 1.48 + k * 0.99;
              metal.box(wx + s * 0.71, 1.5, zz, 0.05, 2.8, 0.88, [0.09, 0.1, 0.115], 0.02);
              for (let q = 0; q < 11; q++) {
                metal.box(wx + s * 0.745, 0.35 + q * 0.23, zz, 0.03, 0.17, 0.78, [0.03, 0.033, 0.04], 0.008);
                for (let l = 0; l < 4; l++)
                  if (rand() > 0.35) {
                    const col: RGB = rand() > 0.88 ? [5, 1.3, 0.2] : rand() > 0.5 ? [0.3, 1.8, 5] : [0.3, 4, 1.6];
                    glow.box(wx + s * 0.765, 0.35 + q * 0.23, zz - 0.3 + l * 0.055, 0.012, 0.022, 0.03, col, 0);
                  }
              }
            }
          extraEm.push({ x: wx, y: 2, z: wz, c: [0.1, 0.4, 1], i: 1.4 });
        }
        if (c === "P") {
          wall.box(wx, H / 2, wz, 1.4, H, 1.4, [1, 1, 1], 0.12);
          metal.box(wx, 0.35, wz, 1.6, 0.7, 1.6, DARK, 0.05);
          for (let k = 0; k < 4; k++) metal.box(wx, 1 + k * 0.26, wz, 1.46, 0.26, 1.46, k % 2 ? BLACK : HAZ, 0.02);
          metal.box(wx, 6.2, wz, 1.6, 0.25, 1.6, STEEL, 0.04);
          for (const s of [-1, 1]) glow.box(wx + s * 0.72, 3.4, wz, 0.03, 1.6, 0.06, [3, 3.4, 3.8], 0);
        }
        if (c === "T") {
          metal.cyl(v3(wx, 0, wz), v3(wx, 0.55, wz), 1.2, DARK, 28, 1.1, true);
          metal.cyl(v3(wx, 3.5, wz), v3(wx, 4.2, wz), 1.1, DARK, 28, 0.8, true);
          for (let k = 0; k < 4; k++) {
            const a = k * Math.PI / 2 + 0.6;
            metal.cyl(v3(wx + Math.cos(a) * 1.06, 0.5, wz + Math.sin(a) * 1.06), v3(wx + Math.cos(a) * 1.06, 3.6, wz + Math.sin(a) * 1.06), 0.06, STEEL, 8);
          }
          metal.cyl(v3(wx, 4.1, wz), v3(wx, H, wz), 0.22, STEEL, 12);
          liquid.cyl(v3(wx, 0.55, wz), v3(wx, 3.3, wz), 0.93, [0.05, 0.5, 0.36], 28, 0.93, true);
          glassG.cyl(v3(wx, 0.55, wz), v3(wx, 3.5, wz), 1.02, [1, 1, 1], 36);
          // suspended silhouette
          metal.cyl(v3(wx, 1.2, wz), v3(wx + 0.05, 2.2, wz), 0.12, [0.01, 0.02, 0.02], 10, 0.24, true);
          extraEm.push({ x: wx, y: 2, z: wz, c: [0.15, 1, 0.7], i: 2.6 });
        }
        if (c === "E") {
          metal.box(wx, 0.3, wz, 2.6, 0.6, 3, DARK, 0.06);
          metal.cyl(v3(wx, 1.6, wz - 1.4), v3(wx, 1.6, wz + 1.4), 1.02, [0.17, 0.2, 0.19], 28, 1.02, true);
          for (let k = 0; k < 6; k++) metal.cyl(v3(wx, 1.6, wz - 1.2 + k * 0.44), v3(wx, 1.6, wz - 1.08 + k * 0.44), 1.1, k % 5 ? STEEL : HAZ, 28, 1.1, true);
          for (const s of [-1, 1]) {
            glow.box(wx + s * 1.03, 1.6, wz, 0.04, 0.16, 2.1, [7, 1.9, 0.25], 0);
            metal.box(wx + s * 0.8, 0.8, wz + 1.1, 0.5, 0.9, 0.5, HAZ, 0.05);
          }
          metal.cyl(v3(wx, 2.6, wz), v3(wx, H, wz), 0.3, STEEL, 16);
          extraEm.push({ x: wx, y: 2, z: wz, c: [1, 0.35, 0.08], i: 2.2 });
        }
        if (c === "D") {
          metal.box(wx, 0.5, wz, 2.9, 1, 1.1, [0.13, 0.145, 0.16], 0.05);
          metal.box(wx, 1.04, wz, 3, 0.09, 1.2, DARK, 0.03);
          for (let k = -1; k <= 1; k++) {
            metal.box(wx + k * 0.92, 1.36, wz - 0.2, 0.84, 0.52, 0.07, DARK, 0.02);
            glow.box(wx + k * 0.92, 1.36, wz - 0.155, 0.76, 0.44, 0.02, k ? [0.12, 0.6, 1.1] : [1.2, 0.42, 0.06], 0);
            for (let q = 0; q < 4; q++)
              glow.box(wx + k * 0.92 - 0.1 - rand() * 0.1, 1.23 + q * 0.09, wz - 0.143, 0.25 + rand() * 0.25, 0.025, 0.004, [1.6, 3, 3.6], 0);
            metal.box(wx + k * 0.92, 1.1, wz + 0.25, 0.66, 0.03, 0.24, BLACK, 0.01);
          }
          extraEm.push({ x: wx, y: 1.6, z: wz, c: [0.3, 0.65, 1], i: 0.8 });
        }
        if (c === "C") {
          const m = new THREE.Matrix4().makeRotationY((rand() - 0.5) * 0.12).setPosition(wx, 0, wz);
          const col: RGB = [[0.2, 0.24, 0.17], [0.3, 0.17, 0.08], [0.15, 0.19, 0.23]][(rand() * 3) | 0] as RGB;
          metal.box(0, 0.65, 0, 2.44, 1.28, 2.44, col, 0.05, m);
          for (const a of [-1, 1])
            for (const b of [-1, 1]) {
              metal.box(a * 1.14, 0.65, b * 1.14, 0.22, 1.33, 0.22, DARK, 0.03, m);
              metal.box(0, 0.65 + a * 0.55, b * 1.2, 2.3, 0.12, 0.1, DARK, 0.02, m);
              metal.box(b * 1.2, 0.65 + a * 0.55, 0, 0.1, 0.12, 2.3, DARK, 0.02, m);
            }
          for (const b of [-1, 1]) metal.box(0, 0.65, b * 1.225, 0.8, 0.3, 0.02, HAZ, 0.005, m);
        }
        // loose drums hug the walls of the outer ring (visual only, tucked beside ribs)
        if (ring && c === "." && isWall(x, z) === false && rand() > 0.82) {
          const side = isWall(x - 1, z) ? [-1.62, 0.6] : isWall(x, z - 1) ? [0.7, -1.62] : null;
          if (side) {
            const col: RGB = rand() > 0.5 ? [0.5, 0.2, 0.03] : [0.08, 0.2, 0.26];
            metal.cyl(v3(wx + side[0], 0, wz + side[1]), v3(wx + side[0], 0.92, wz + side[1]), 0.3, col, 18, 0.3, true);
            for (const y of [0.3, 0.6]) metal.cyl(v3(wx + side[0], y, wz + side[1]), v3(wx + side[0], y + 0.05, wz + side[1]), 0.32, col, 18);
          }
        }
      }

    /* ---------- containment chamber ---------- */
    const kx = 13 * T, kz = 11 * T;
    enter(13, 11);
    metal.cyl(v3(kx, 0, kz), v3(kx, 0.06, kz), 2.4, DARK, 40, 2.3, true);
    metal.cyl(v3(kx, 4.6, kz), v3(kx, 5.6, kz), 1.75, DARK, 40, 1.3, true);
    metal.cyl(v3(kx, 4.4, kz), v3(kx, 4.62, kz), 1.9, HAZ, 40, 1.9, true);
    for (let k = 0; k < 3; k++) metal.cyl(v3(kx + Math.cos(k * 2.1) * 0.8, 5.5, kz + Math.sin(k * 2.1) * 0.8), v3(kx + Math.cos(k * 2.1) * 1.3, 10, kz + Math.sin(k * 2.1) * 1.3), 0.17, STEEL, 12);
    glow.cyl(v3(kx, 4.41, kz), v3(kx, 4.38, kz), 1.2, [1.7, 2, 2.15], 32, 1.2, true);
    extraEm.push({ x: kx, y: 4, z: kz, c: [0.8, 0.95, 1], i: 7 });

    /* ---------- gate frames ---------- */
    const nG = level.gates.length;
    for (const g of level.gates) {
      enter(g.tx, g.tz);
      const m = new THREE.Matrix4().makeRotationY(g.alongZ ? 0 : Math.PI / 2).setPosition(g.x, 0, g.z);
      for (const s of [-1, 1]) {
        metal.box(s * (GATE_W / 2 + 0.175), GATE_TILE_H / 2, 0, 0.35, GATE_TILE_H, 1.1, STEEL, 0.05, m);
        for (let k = 0; k < 6; k++) metal.box(s * (GATE_W / 2 + 0.17), 0.25 + k * 0.3, 0, 0.36, 0.3, 1.14, k % 2 ? BLACK : HAZ, 0.015, m);
        metal.box(0, GATE_TILE_H - 0.1, s * 0.42, 4, 0.22, 0.26, STEEL, 0.03, m);
        // floor hazard bands
        for (let k = 0; k < 11; k++) metal.box(-1.5 + k * 0.3, 0.006, s * 0.72, 0.3, 0.016, 0.2, k % 2 ? BLACK : HAZ, 0, m);
        // sign housings above both mouths
        metal.box(0, GATE_TILE_H + 0.42, s * 2.06, 2.3, 0.6, 0.1, DARK, 0.03, m);
      }
      metal.box(0, 0.004, 0, GATE_W, 0.02, 0.5, BLACK, 0, m);
    }

    /* ---------- lamps ---------- */
    for (let z = 0; z < ROWS; z++)
      for (let x = 0; x < COLS; x++) {
        const c = tileAt(x, z);
        if (c === "#" || c === "G") continue;
        const H = ceilingAt(x, z), ring = x === 1 || x === COLS - 2 || z === 1 || z === ROWS - 2;
        const put = H > 6 ? x % 3 === 1 && z % 3 === 0 && !(x === 13 && z === 11) : ring ? (x + z) % 3 === 0 : (x % 2 === 1 && z % 3 === 0) || (x === 9 || x === 17);
        if (!put || c === "P") continue;
        enter(x, z);
        const dead = ring && rand() < 0.14;
        const col = zoneColor(x, z), y = H > 6 ? 7.2 : H - 0.3;
        if (!dead) this.lamps.push({ x: x * T, y, z: z * T, c: col, i: H > 6 ? 15 : ring ? 6.4 : 5.8, flicker: rand() < 0.12 });
        const wide = H > 6 ? 1.1 : 0.42;
        metal.box(x * T, y + 0.1, z * T, wide, 0.14, H > 6 ? 1.1 : 1.8, DARK, 0.03);
        if (H > 6) metal.cyl(v3(x * T, y, z * T), v3(x * T, H, z * T), 0.035, DARK, 6);
        else metal.box(x * T, (y + H) / 2, z * T, 0.1, H - y, 0.6, DARK, 0.01);
      }

    U.uBake.value = bakeLight([...this.lamps.map((l) => ({ ...l, i: l.flicker ? l.i * 0.35 : l.i })), ...extraEm]);

    /* ---------- meshes ---------- */
    const add = (g: Geo, m: THREE.Material, cast = true, receive = true) => {
      const mesh = new THREE.Mesh(g.build(), m);
      mesh.castShadow = cast;
      mesh.receiveShadow = receive;
      mesh.matrixAutoUpdate = false;
      this.scene.add(mesh);
      return mesh;
    };
    this.floor = add(floor, mats.floor, false);
    for (const c of chunks.values()) {
      if (c.wall.i.length) add(c.wall, mats.wall);
      if (c.metal.i.length) add(c.metal, mats.metal);
    }
    add(ceil, mats.ceil, false, false);
    add(glow, new THREE.MeshBasicMaterial({ vertexColors: true }), false, false);
    const liq = new THREE.MeshStandardMaterial({ color: 0x021a14, emissive: 0x1ad09a, emissiveIntensity: 0.55, roughness: 0.2, transparent: true, opacity: 0.72 });
    add(liquid, liq, false, false);
    const glassM = new THREE.MeshStandardMaterial({
      color: 0x9fd8d0, roughness: 0.03, metalness: 0.1, transparent: true, opacity: 0.07, envMapIntensity: 4, depthWrite: false, side: THREE.DoubleSide,
    });
    add(glassG, glassM, false, false);

    this.glass = new THREE.Mesh(new THREE.CylinderGeometry(1.65, 1.65, 4.35, 48, 1, true), glassM);
    this.glass.position.set(kx, 2.22, kz);
    this.scene.add(this.glass);
    const shard = new THREE.BufferGeometry();
    shard.setAttribute("position", new THREE.Float32BufferAttribute([0, 0.5, 0, -0.4, -0.3, 0, 0.35, -0.45, 0.03], 3));
    shard.computeVertexNormals();
    this.shards = new THREE.InstancedMesh(shard, new THREE.MeshStandardMaterial({ color: 0xcfeee8, roughness: 0.05, metalness: 0.3, transparent: true, opacity: 0.45, side: THREE.DoubleSide, envMapIntensity: 5 }), 220);
    this.shards.frustumCulled = false;
    this.shards.visible = false;
    this.scene.add(this.shards);

    // lamp tubes + light shafts
    const tube = new Geo();
    tube.box(0, 0, 0, 1, 0.05, 1, [1, 1, 1], 0.01);
    this.lampGlow = new THREE.MeshBasicMaterial({ color: 0xffffff });
    this.lampMesh = new THREE.InstancedMesh(tube.build(), this.lampGlow, this.lamps.length);
    this.cones = new THREE.InstancedMesh(
      new THREE.CylinderGeometry(0.25, 1, 1, 24, 1, true).translate(0, -0.5, 0),
      new THREE.ShaderMaterial({
        uniforms: { uEm: U.uEm, uGain: U.uGain, uTime: U.uTime },
        transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
        vertexShader: `varying float vY; varying vec3 vN,vV,vC,vW; void main(){ vY=-position.y; vC=instanceColor;
          mat3 im=mat3(instanceMatrix); vec4 w=instanceMatrix*vec4(position,1.); vW=w.xyz; vec4 mv=viewMatrix*w;
          vN=normalize(mat3(viewMatrix)*(normal/vec3(dot(im[0],im[0]),dot(im[1],im[1]),dot(im[2],im[2]))*vec3(length(im[0]),length(im[1]),length(im[2])))); vV=-mv.xyz; gl_Position=projectionMatrix*mv; }`,
        fragmentShader: `uniform float uEm,uGain,uTime; varying float vY; varying vec3 vN,vV,vC,vW;
          void main(){ float f=pow(abs(dot(normalize(vN),normalize(vV))),2.2); float d=length(vV);
          float a=f*pow(1.-vY,1.7)*.06*smoothstep(1.5,7.,d)*exp(-d*.035);
          a*=.8+.2*sin(vW.x*2.+vW.y*3.+uTime*.6)*sin(vW.z*2.3-uTime*.4);
          vec3 c=mix(vC,vec3(1.,.06,.03),uEm)*uGain; gl_FragColor=vec4(c*a,1.); }`,
      }),
      this.lamps.length,
    );
    const q = new THREE.Quaternion();
    this.lamps.forEach((l, i) => {
      const big = l.y > 6;
      this.lampMesh.setMatrixAt(i, this.M.compose(v3(l.x, l.y + 0.01, l.z), q, v3(big ? 0.95 : 0.3, 1, big ? 0.95 : 1.65)));
      this.lampMesh.setColorAt(i, new THREE.Color(...mul(l.c, 7)));
      const s = big ? 3.6 : 2;
      this.cones.setMatrixAt(i, this.M.compose(v3(l.x, l.y - 0.02, l.z), q, v3(s, l.y, big ? s : s * 1.25)));
      this.cones.setColorAt(i, new THREE.Color(...l.c));
    });
    this.lampMesh.frustumCulled = this.cones.frustumCulled = false;
    this.scene.add(this.lampMesh, this.cones);

    /* ---------- gates ---------- */
    const slab = new Geo();
    slab.box(0, GATE_H / 2, 0, GATE_W, GATE_H, 0.26, [0.19, 0.2, 0.215], 0.03);
    for (const s of [-1, 1]) {
      for (let k = 0; k < 3; k++) slab.box(0, 1 + k * 1.05, s * 0.16, GATE_W - 0.1, 0.16, 0.12, [0.12, 0.13, 0.145], 0.03);
      for (const x of [-1.35, 1.35]) slab.box(x, GATE_H / 2, s * 0.16, 0.22, GATE_H, 0.12, [0.12, 0.13, 0.145], 0.03);
      for (let k = 0; k < 11; k++) slab.box(-1.5 + k * 0.3, 0.16, s * 0.15, 0.3, 0.32, 0.08, k % 2 ? BLACK : HAZ, 0.01);
      slab.box(0, 1.98, s * 0.16, 1.5, 1.1, 0.06, BLACK, 0.03);
      for (const x of [-1.05, 1.05]) for (const y of [0.55, 1.5, 2.55]) slab.cyl(v3(x, y, s * 0.12), v3(x, y, s * 0.2), 0.06, STEEL, 8, 0.05, true);
    }
    this.slabs = new THREE.InstancedMesh(slab.build(), mats.metal, nG);
    this.slabs.castShadow = this.slabs.receiveShadow = true;
    this.slabs.frustumCulled = false;

    const digitTex = canvasTex(1024, 1024, (g) => {
      g.textAlign = "center";
      g.textBaseline = "middle";
      for (let k = 0; k < 14; k++) {
        g.font = `210px ${STENCIL}`;
        g.fillStyle = "#fff";
        g.shadowColor = "#fff";
        g.shadowBlur = 14;
        g.fillText(String(k).padStart(2, "0"), (k % 4) * 256 + 128, ((k / 4) | 0) * 256 + 138);
      }
    });
    const dg = new THREE.PlaneGeometry(1.15, 1.15);
    dg.setAttribute("cell", new THREE.InstancedBufferAttribute(new Float32Array(nG * 2), 1));
    const dm = atlasMaterial(digitTex, 4, 4);
    dm.color.setRGB(2.6, 0.34, 0.12);
    dm.blending = THREE.AdditiveBlending;
    this.digits = new THREE.InstancedMesh(dg, dm, nG * 2);
    this.digits.frustumCulled = false;

    const sg = new Geo();
    sg.box(0, 0, 0, 1, 1, 1, [1, 1, 1], 0);
    this.strips = new THREE.InstancedMesh(sg.build(), new THREE.MeshBasicMaterial({ color: 0xffffff }), nG * 6);
    this.strips.frustumCulled = false;
    this.scene.add(this.slabs, this.digits, this.strips);

    // painted signs
    const sectors: Record<string, string> = { ring: "OUTER RING", n: "CONTROL", s: "TURBINES", w: "SERVERS", e: "STORAGE", nw: "SPECIMENS", ne: "FREIGHT", sw: "GENERATORS", se: "CELLS", c: "CHAMBER 13" };
    const names = Object.values(sectors);
    const signTex = canvasTex(2048, 1024, (g) => {
      g.textAlign = "center";
      g.textBaseline = "middle";
      names.forEach((n, k) => {
        const x = (k % 4) * 512, y = ((k / 4) | 0) * 256;
        g.fillStyle = "#e9e4d6";
        g.font = `${n.length > 9 ? 78 : 90}px ${STENCIL}`;
        g.fillText(n, x + 256, y + 132);
      });
      g.globalCompositeOperation = "destination-out";
      const rr = rng(5);
      for (let k = 0; k < 2600; k++) {
        g.globalAlpha = rr() * 0.6;
        g.fillRect(rr() * 2048, rr() * 1024, 1 + rr() * 5, 1 + rr() * 3);
      }
    });
    const zoneOf = (x: number, z: number) => {
      if (x === 1 || x === COLS - 2 || z === 1 || z === ROWS - 2) return "ring";
      const a = z < 8 ? "n" : z > 14 ? "s" : "", b = x < 9 ? "w" : x > 17 ? "e" : "";
      return a + b || "c";
    };
    const pg = new THREE.PlaneGeometry(2.1, 1.05);
    pg.setAttribute("cell", new THREE.InstancedBufferAttribute(new Float32Array(nG * 2), 1));
    const sm = atlasMaterial(signTex, 4, 4);
    sm.color.setRGB(1.25, 1.2, 1.05);
    const signs = new THREE.InstancedMesh(pg, sm, nG * 2);
    signs.frustumCulled = false;
    level.gates.forEach((g, k) => {
      [-1, 1].forEach((s, e) => {
        const dx = g.alongZ ? 0 : s, dz = g.alongZ ? s : 0;
        // a sign seen from one side names the area behind the gate
        (pg.attributes.cell as THREE.InstancedBufferAttribute).setX(k * 2 + e, names.indexOf(sectors[zoneOf(g.tx - dx, g.tz - dz)]));
        q.setFromEuler(new THREE.Euler(0, Math.atan2(dx, dz), 0));
        signs.setMatrixAt(k * 2 + e, this.M.compose(v3(g.x + dx * 2.12, GATE_TILE_H + 0.42, g.z + dz * 2.12), q, v3(1, 0.95, 1)));
      });
    });
    this.scene.add(signs);

    // rotating alarm beacons over the chamber
    for (const a of [0, Math.PI]) {
      const b = new THREE.Mesh(
        new THREE.ConeGeometry(2.6, 14, 24, 1, true).translate(0, -7, 0).rotateX(Math.PI / 2),
        new THREE.ShaderMaterial({
          transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide, uniforms: { k: { value: 0 } },
          vertexShader: `varying float d; varying vec3 n,v; void main(){ d=length(position)/14.; vec4 m=modelViewMatrix*vec4(position,1.); n=normalMatrix*normal; v=-m.xyz; gl_Position=projectionMatrix*m; }`,
          fragmentShader: `uniform float k; varying float d; varying vec3 n,v; void main(){ float f=pow(abs(dot(normalize(n),normalize(v))),2.); gl_FragColor=vec4(vec3(1.,.09,.03)*f*pow(max(0.,1.-d),2.)*.55*k,1.); }`,
        }),
      );
      b.position.set(kx, 6.2, kz);
      b.userData.a = a;
      this.beacons.push(b);
      this.scene.add(b);
    }
    this.scene.fog = new THREE.FogExp2(0x05080b, 0.019);
    this.scene.background = new THREE.Color(0x020304);
    this.reset();
    this.update(0, 0);
  }

  reset() {
    this.glass.visible = true;
    this.shards.visible = this.shardsLive = false;
    this.level.chamber.off = false;
  }

  shatter() {
    this.glass.visible = false;
    this.level.chamber.off = true;
    this.shards.visible = this.shardsLive = true;
    this.shardV = Array.from({ length: this.shards.count }, () => {
      const a = Math.random() * 6.283, sp = 3 + Math.random() * 9;
      return {
        p: v3(52 + Math.cos(a) * 1.6, 0.3 + Math.random() * 4, 44 + Math.sin(a) * 1.6),
        v: v3(Math.cos(a) * sp, Math.random() * 5, Math.sin(a) * sp),
        r: new THREE.Euler(Math.random() * 6, Math.random() * 6, 0),
        w: v3((Math.random() - 0.5) * 18, (Math.random() - 0.5) * 18, 0),
        s: 0.15 + Math.random() * 0.45,
      };
    });
  }

  update(dt: number, time: number) {
    U.uTime.value = time;
    const em = U.uEm.value, q = new THREE.Quaternion(), e = new THREE.Euler();
    this.lampGlow.color.setRGB(1, 1 - 0.95 * em, 1 - 0.97 * em).multiplyScalar(U.uGain.value);

    const cell = this.digits.geometry.attributes.cell as THREE.InstancedBufferAttribute;
    const col = new THREE.Color();
    this.level.gates.forEach((g, k) => {
      const sh = g.shake * 0.05;
      const jx = (Math.random() - 0.5) * sh, jz = (Math.random() - 0.5) * sh * 2;
      q.setFromEuler(e.set(0, g.alongZ ? 0 : Math.PI / 2, 0));
      const y = g.gap;
      this.slabs.setMatrixAt(k, this.M.compose(v3(g.x + jx, y, g.z + jz), q, v3(1, 1, 1)));
      const show = g.sealed ? 1 : 0;
      [-1, 1].forEach((s, i) => {
        const dx = g.alongZ ? 0 : s, dz = g.alongZ ? s : 0;
        cell.setX(k * 2 + i, Math.min(13, Math.ceil(g.state === "closing" ? 13 : g.timer)));
        q.setFromEuler(e.set(0, Math.atan2(dx, dz), 0));
        this.digits.setMatrixAt(k * 2 + i, this.M.compose(v3(g.x + dx * 0.21 + jx, y + 1.98, g.z + dz * 0.21 + jz), q, v3(show, show, show)));
        // status strips: two on the jambs, one over the header
        if (g.sealed) col.setRGB(7, 0.35, 0.12);
        else if (g.state === "open") col.setRGB(0.9, 5, 2.2);
        else col.setRGB(5, 2.4, 0.2).multiplyScalar(0.55 + 0.45 * Math.sin(time * 9));
        const o = k * 6 + i * 3;
        for (let j = 0; j < 3; j++) {
          const lat = j === 0 ? -1.83 : j === 1 ? 1.83 : 0;
          const px = g.x + (g.alongZ ? lat : s * (j < 2 ? 0.57 : 0.57)), pz = g.z + (g.alongZ ? s * 0.57 : lat);
          q.setFromEuler(e.set(0, g.alongZ ? 0 : Math.PI / 2, 0));
          this.strips.setMatrixAt(o + j, this.M.compose(v3(px, j < 2 ? 2.65 : GATE_TILE_H - 0.1, pz), q, j < 2 ? v3(0.07, 1.1, 0.03) : v3(2.6, 0.06, 0.03)));
          this.strips.setColorAt(o + j, col);
        }
      });
    });
    cell.needsUpdate = true;
    this.slabs.instanceMatrix.needsUpdate = this.digits.instanceMatrix.needsUpdate = this.strips.instanceMatrix.needsUpdate = true;
    if (this.strips.instanceColor) this.strips.instanceColor.needsUpdate = true;

    for (const b of this.beacons) {
      b.rotation.y = b.userData.a + time * 2.6;
      b.rotation.x = 0.22;
      (b.material as THREE.ShaderMaterial).uniforms.k.value = this.alarm;
      b.visible = this.alarm > 0.01;
    }

    if (this.shardsLive) {
      let moving = false;
      this.shardV.forEach((s, i) => {
        if (s.p.y > 0.03) {
          moving = true;
          s.v.y -= 16 * dt;
          s.p.addScaledVector(s.v, dt);
          s.r.x += s.w.x * dt;
          s.r.y += s.w.y * dt;
          if (s.p.y <= 0.03) {
            s.p.y = 0.03;
            s.r.x = Math.PI / 2;
          }
        }
        this.shards.setMatrixAt(i, this.M.compose(s.p, q.setFromEuler(s.r), v3(s.s, s.s, s.s)));
      });
      this.shards.instanceMatrix.needsUpdate = true;
      if (!moving) this.shardsLive = false;
    }
  }
  alarm = 0;
}

/** Everything that mirrors in the wet floor except the floor itself. */
export class PlanarReflection {
  rt: THREE.WebGLRenderTarget;
  private cam = new THREE.PerspectiveCamera();
  private plane = new THREE.Plane();
  constructor(w: number, h: number) {
    this.rt = new THREE.WebGLRenderTarget(w, h, {
      type: THREE.HalfFloatType, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter,
    });
    U.uRefl.value = this.rt.texture;
    U.uReflOn.value = 1;
  }
  setSize(w: number, h: number) {
    this.rt.setSize(Math.max(2, w | 0), Math.max(2, h | 0));
  }
  render(r: THREE.WebGLRenderer, scene: THREE.Scene, cam: THREE.PerspectiveCamera, hide: THREE.Object3D[]) {
    const c = this.cam;
    const p = cam.getWorldPosition(new THREE.Vector3()), d = cam.getWorldDirection(new THREE.Vector3());
    const up = new THREE.Vector3(0, 1, 0).applyQuaternion(cam.quaternion);
    c.position.set(p.x, -p.y, p.z);
    c.up.set(up.x, -up.y, up.z);
    c.lookAt(p.x + d.x, -p.y - d.y, p.z + d.z);
    c.near = cam.near;
    c.far = cam.far;
    c.updateMatrixWorld();
    c.projectionMatrix.copy(cam.projectionMatrix);
    U.uReflM.value.set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1).multiply(c.projectionMatrix).multiply(c.matrixWorldInverse);
    // oblique near plane at y = 0
    this.plane.set(new THREE.Vector3(0, 1, 0), 0).applyMatrix4(c.matrixWorldInverse);
    const cl = new THREE.Vector4(this.plane.normal.x, this.plane.normal.y, this.plane.normal.z, this.plane.constant);
    const m = c.projectionMatrix.elements, q = new THREE.Vector4();
    q.x = (Math.sign(cl.x) + m[8]) / m[0];
    q.y = (Math.sign(cl.y) + m[9]) / m[5];
    q.z = -1;
    q.w = (1 + m[10]) / m[14];
    cl.multiplyScalar(2 / cl.dot(q));
    m[2] = cl.x;
    m[6] = cl.y;
    m[10] = cl.z + 1;
    m[14] = cl.w;
    c.projectionMatrixInverse.copy(c.projectionMatrix).invert();

    const vis = hide.map((o) => o.visible);
    hide.forEach((o) => (o.visible = false));
    const auto = r.shadowMap.autoUpdate;
    r.shadowMap.autoUpdate = false;
    r.setRenderTarget(this.rt);
    r.clear();
    r.render(scene, c);
    r.setRenderTarget(null);
    r.shadowMap.autoUpdate = auto;
    hide.forEach((o, i) => (o.visible = vis[i]));
  }
}
