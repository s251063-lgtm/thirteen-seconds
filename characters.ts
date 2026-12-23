import * as THREE from "three";
import { Geo, v3 } from "./geo";
import type { RGB } from "./map";
import { patch } from "./materials";
import { sculpt, type Prim } from "./sculpt";

type V = [number, number, number];

// Bone order shared by both rigs
export const B = {
  hips: 0, spine: 1, chest: 2, neck: 3, head: 4,
  uaL: 5, faL: 6, haL: 7, uaR: 8, faR: 9, haR: 10,
  thL: 11, shL: 12, foL: 13, thR: 14, shR: 15, foR: 16,
} as const;
const PARENT = [-1, 0, 1, 2, 3, 2, 5, 6, 2, 8, 9, 0, 11, 12, 0, 14, 15];

const flip = (v: V): V => [-v[0], v[1], v[2]];
const mirrorBone = (b: number) => ([5, 6, 7, 11, 12, 13].includes(b) ? b + 3 : b);

/** Rig with damped procedural posing: set targets, bones ease toward them. */
export class Rig {
  root = new THREE.Group();
  bones: THREE.Bone[] = [];
  target: V[] = PARENT.map(() => [0, 0, 0]);
  hip: V;
  hipRest: V;
  phase = 0;
  constructor(joints: V[], prims: Prim[], cell: number, soft: number, mat: THREE.Material) {
    joints.forEach((_, i) => {
      const b = new THREE.Bone();
      const p = PARENT[i];
      const o = p < 0 ? [0, 0, 0] : joints[p];
      b.position.set(joints[i][0] - o[0], joints[i][1] - o[1], joints[i][2] - o[2]);
      this.bones.push(b);
      if (p >= 0) this.bones[p].add(b);
    });
    this.hipRest = [...joints[0]];
    this.hip = [...joints[0]];
    const mesh = new THREE.SkinnedMesh(sculpt(prims, cell, true, soft), mat);
    mesh.add(this.bones[0]);
    mesh.updateMatrixWorld(true);
    mesh.bind(new THREE.Skeleton(this.bones));
    mesh.castShadow = mesh.receiveShadow = true;
    mesh.frustumCulled = false;
    this.root.add(mesh);
  }
  set(b: number, x: number, y = 0, z = 0) {
    this.target[b] = [x, y, z];
  }
  apply(dt: number, rate = 20) {
    const k = 1 - Math.exp(-rate * dt);
    this.bones.forEach((b, i) => {
      const t = this.target[i];
      b.rotation.x += (t[0] - b.rotation.x) * k;
      b.rotation.y += (t[1] - b.rotation.y) * k;
      b.rotation.z += (t[2] - b.rotation.z) * k;
    });
    const h = this.bones[0].position;
    h.x += (this.hip[0] - h.x) * k;
    h.y += (this.hip[1] - h.y) * k;
    h.z += (this.hip[2] - h.z) * k;
  }
  rest() {
    this.target.forEach((t) => (t[0] = t[1] = t[2] = 0));
    this.hip = [...this.hipRest];
  }
}

/** Mirrors every left-side primitive to the right. */
function both(list: Prim[]): Prim[] {
  return list.flatMap((p) => [p, { ...p, bone: mirrorBone(p.bone), a: flip(p.a), b: flip(p.b) }]);
}

const P = (bone: number, a: V, b: V, r1: number, r2: number, k: number, c: RGB, sq?: V, cut?: boolean): Prim => ({ bone, a, b, r1, r2, k, c, sq, cut });

const { sin, cos, PI, max, min, abs } = Math;

/* ------------------------------------------------------------------ */
/* Player: containment subject in an orange jumpsuit                   */
/* ------------------------------------------------------------------ */

const SUIT: RGB = [0.78, 0.2, 0.025], SUIT2: RGB = [0.6, 0.15, 0.02], BOOT: RGB = [0.03, 0.03, 0.034], GLOVE: RGB = [0.05, 0.05, 0.055], SKIN: RGB = [0.55, 0.32, 0.22], HAIR: RGB = [0.045, 0.028, 0.02], BELT: RGB = [0.04, 0.04, 0.045];

export type PlayerPose = "idle" | "run" | "air" | "dive" | "slide" | "held" | "thrown" | "down" | "rise" | "dead";

export class PlayerModel extends Rig {
  spin = 0;
  constructor() {
    const j: V[] = [
      [0, 0.96, 0], [0, 1.08, 0], [0, 1.25, 0], [0, 1.47, -0.01], [0, 1.56, 0],
      [0.19, 1.41, 0], [0.356, 1.172, 0], [0.505, 0.96, 0], [-0.19, 1.41, 0], [-0.356, 1.172, 0], [-0.505, 0.96, 0],
      [0.1, 0.93, 0], [0.115, 0.51, 0.01], [0.12, 0.09, -0.01], [-0.1, 0.93, 0], [-0.115, 0.51, 0.01], [-0.12, 0.09, -0.01],
    ];
    const prims: Prim[] = [
      P(B.hips, [-0.06, 0.94, 0], [0.06, 0.94, 0], 0.135, 0.135, 0.06, SUIT, [1, 1, 0.92]),
      P(B.spine, [0, 1.03, 0], [0, 1.16, 0], 0.145, 0.15, 0.06, SUIT, [1, 1, 0.82]),
      P(B.chest, [-0.07, 1.32, 0], [0.07, 1.32, 0], 0.155, 0.155, 0.08, SUIT, [1, 1, 0.82]),
      P(B.chest, [-0.13, 1.42, -0.005], [0.13, 1.42, -0.005], 0.075, 0.075, 0.06, SUIT),
      P(B.hips, [-0.075, 1.0, 0], [0.075, 1.0, 0], 0.105, 0.105, 0.012, BELT, [1.02, 0.32, 1.32]),
      P(B.neck, [0, 1.45, -0.01], [0, 1.56, 0.005], 0.056, 0.052, 0.03, SKIN),
      P(B.chest, [-0.03, 1.475, -0.01], [0.03, 1.475, -0.01], 0.075, 0.075, 0.015, SUIT2, [1, 0.45, 1]),
      ...both([
        P(B.uaL, [0.19, 1.41, 0], [0.345, 1.19, 0], 0.075, 0.056, 0.05, SUIT),
        P(B.faL, [0.356, 1.172, 0], [0.475, 1.003, 0.01], 0.056, 0.05, 0.03, SUIT),
        P(B.faL, [0.47, 1.012, 0.01], [0.485, 0.99, 0.01], 0.054, 0.054, 0.008, SUIT2),
        P(B.haL, [0.51, 0.95, 0.012], [0.555, 0.885, 0.015], 0.042, 0.036, 0.02, GLOVE, [0.85, 1, 1.15]),
        P(B.haL, [0.51, 0.93, 0.045], [0.53, 0.89, 0.075], 0.017, 0.015, 0.015, GLOVE),
        P(B.thL, [0.1, 0.9, 0], [0.113, 0.54, 0.01], 0.1, 0.073, 0.05, SUIT),
        P(B.shL, [0.115, 0.52, 0.01], [0.12, 0.2, -0.005], 0.073, 0.064, 0.04, SUIT),
        P(B.shL, [0.12, 0.27, -0.005], [0.12, 0.13, -0.008], 0.066, 0.06, 0.012, BOOT),
        P(B.shL, [0.116, 0.52, 0.055], [0.117, 0.47, 0.055], 0.045, 0.045, 0.015, BELT),
        P(B.foL, [0.12, 0.07, -0.03], [0.125, 0.055, 0.12], 0.06, 0.05, 0.03, BOOT),
        P(B.foL, [0.12, 0.018, -0.04], [0.127, 0.018, 0.13], 0.055, 0.05, 0.008, [0.012, 0.012, 0.013], [1, 0.4, 1]),
        // thigh cargo pocket
        P(B.thL, [0.185, 0.76, 0], [0.185, 0.67, 0], 0.045, 0.045, 0.02, SUIT2, [0.6, 1, 1.1]),
      ]),
    ];
    const cloth = patch(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.78, metalness: 0, envMapIntensity: 0.7 }), "cloth");
    super(j, prims, 0.0155, 0.022, cloth);

    const hp = (a: V, b: V, r1: number, r2: number, k: number, c: RGB, sq?: V, cut?: boolean) => P(0, a, b, r1, r2, k, c, sq, cut);
    const head = sculpt([
      hp([0, 0.11, -0.01], [0, 0.13, -0.01], 0.1, 0.1, 0.04, SKIN, [0.86, 1.08, 1.02]),
      hp([0, 0.03, 0.035], [0, 0.05, 0.03], 0.06, 0.07, 0.04, SKIN, [0.95, 1, 0.9]),
      hp([0, 0.085, 0.1], [0, 0.06, 0.112], 0.011, 0.016, 0.015, SKIN),
      hp([-0.035, 0.1, 0.1], [-0.035, 0.1, 0.1], 0.017, 0.017, 0.012, [0.3, 0.16, 0.11], undefined, true),
      hp([0.035, 0.1, 0.1], [0.035, 0.1, 0.1], 0.017, 0.017, 0.012, [0.3, 0.16, 0.11], undefined, true),
      hp([-0.03, 0.017, 0.092], [0.03, 0.017, 0.092], 0.006, 0.006, 0.01, [0.4, 0.15, 0.12]),
      hp([-0.088, 0.075, -0.01], [-0.09, 0.105, -0.015], 0.015, 0.02, 0.01, SKIN, [0.6, 1, 1]),
      hp([0.088, 0.075, -0.01], [0.09, 0.105, -0.015], 0.015, 0.02, 0.01, SKIN, [0.6, 1, 1]),
      hp([0, 0.155, -0.03], [0, 0.17, -0.02], 0.105, 0.098, 0.012, HAIR, [0.92, 0.85, 1.05]),
      hp([-0.05, 0.215, 0.05], [0.055, 0.2, 0.07], 0.03, 0.024, 0.02, HAIR),
      hp([0, 0.07, -0.075], [0, 0.03, -0.06], 0.065, 0.045, 0.02, HAIR),
    ], 0.0085, false);
    const hm = new THREE.Mesh(head, cloth);
    hm.castShadow = true;
    this.bones[B.head].add(hm);
    const eg = new THREE.SphereGeometry(0.013, 12, 10);
    for (const s of [-1, 1]) {
      const e = new THREE.Mesh(eg, new THREE.MeshStandardMaterial({ color: 0xe8e4dc, roughness: 0.15 }));
      e.position.set(s * 0.035, 0.1, 0.086);
      const p = new THREE.Mesh(new THREE.SphereGeometry(0.0075, 8, 8), new THREE.MeshStandardMaterial({ color: 0x0a0705, roughness: 0.1 }));
      p.position.z = 0.0075;
      e.add(p);
      this.bones[B.head].add(e);
    }

    // harness, back number and shoulder lamp
    const c = j[B.chest], g = new Geo();
    const w = (x: number, y: number, z: number): V => [x - c[0], y - c[1], z - c[2]];
    g.box(...w(0, 1.29, -0.145), 0.2, 0.09, 0.05, [0.05, 0.055, 0.06], 0.012);
    for (const s of [-1, 1]) g.box(...w(s * 0.1, 1.33, 0.132), 0.032, 0.26, 0.016, [0.04, 0.04, 0.045], 0.004);
    g.box(...w(0.115, 1.42, 0.105), 0.05, 0.05, 0.07, [0.09, 0.095, 0.1], 0.01);
    const gear = new THREE.Mesh(g.build(), patch(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.45, metalness: 0.5 })));
    gear.castShadow = true;
    this.bones[B.chest].add(gear);
    const lens = new THREE.Mesh(new THREE.CircleGeometry(0.018, 14), new THREE.MeshBasicMaterial({ color: new THREE.Color(9, 9, 8) }));
    lens.position.set(...w(0.115, 1.42, 0.142));
    this.bones[B.chest].add(lens);
    const cv = document.createElement("canvas");
    cv.width = 256;
    cv.height = 160;
    const q = cv.getContext("2d")!;
    q.font = '150px "Saira Stencil One"';
    q.textAlign = "center";
    q.textBaseline = "middle";
    q.fillStyle = "#14100c";
    q.fillText("13", 128, 90);
    const nt = new THREE.CanvasTexture(cv);
    nt.colorSpace = THREE.SRGBColorSpace;
    const num = new THREE.Mesh(new THREE.PlaneGeometry(0.2, 0.125), new THREE.MeshStandardMaterial({ map: nt, transparent: true, roughness: 0.8, polygonOffset: true, polygonOffsetFactor: -2 }));
    num.position.set(...w(0, 1.4, -0.147));
    num.rotation.set(0.12, PI, 0);
    this.bones[B.chest].add(num);
  }

  /** speed: horizontal m/s, vy: vertical m/s */
  pose(p: PlayerPose, dt: number, speed: number, vy: number, time: number, lean = 0) {
    this.rest();
    const S = (l: number, r: number, x: number, y = 0, z = 0) => {
      this.set(l, x, y, z);
      this.set(r, x, -y, -z);
    };
    let rate = 20;
    if (p === "idle") {
      const b = sin(time * 2.4);
      S(B.uaL, B.uaR, 0.05 + b * 0.02, 0, -0.42);
      S(B.faL, B.faR, -0.35);
      S(B.thL, B.thR, -0.08, 0, 0.04);
      S(B.shL, B.shR, 0.14);
      this.set(B.spine, 0.06 + b * 0.015);
      this.set(B.head, -0.04, sin(time * 0.7) * 0.3);
      this.hip[1] = 0.95 + b * 0.004;
      rate = 9;
    } else if (p === "run") {
      const k = min(1.25, speed / 8);
      this.phase += dt * (5.5 + speed * 0.72);
      const a = this.phase, s = sin(a), c = cos(a);
      this.set(B.thL, -0.32 * k - s * 0.95 * k);
      this.set(B.thR, -0.32 * k + s * 0.95 * k);
      this.set(B.shL, 0.25 + max(0, -cos(a - 0.3)) * -0.1 + max(0, c) * 1.5 * k);
      this.set(B.shR, 0.25 + max(0, -c) * 1.5 * k);
      this.set(B.foL, s * 0.3);
      this.set(B.foR, -s * 0.3);
      this.set(B.uaL, 0.1 + s * 0.95 * k, 0, -0.42);
      this.set(B.uaR, 0.1 - s * 0.95 * k, 0, 0.42);
      S(B.faL, B.faR, -1.45);
      this.set(B.hips, 0.12 * k, s * 0.14, lean * 0.5);
      this.set(B.spine, 0.12 * k, -s * 0.12);
      this.set(B.chest, 0.08 * k, -s * 0.16, lean * 0.4);
      this.set(B.head, -0.24 * k, s * 0.12);
      this.hip[1] = 0.93 + abs(c) * 0.06;
      rate = 26;
    } else if (p === "air") {
      this.set(B.thL, -1.0);
      this.set(B.shL, 1.2);
      this.set(B.thR, 0.1);
      this.set(B.shR, 0.75);
      this.set(B.uaL, -0.6 + vy * 0.03, 0, 0.35);
      this.set(B.uaR, 0.5, 0, -0.55);
      S(B.faL, B.faR, -0.7);
      this.set(B.spine, 0.14);
      rate = 15;
    } else if (p === "dive" || p === "slide") {
      const sl = p === "slide";
      this.set(B.hips, sl ? 1.52 : 1.38 - vy * 0.05);
      this.hip = [0, sl ? 0.2 : 0.42, -0.25];
      S(B.uaL, B.uaR, -2.75, 0, -0.35);
      S(B.faL, B.faR, sl ? -0.35 : -0.12);
      this.set(B.head, -0.65);
      this.set(B.thL, 0.1);
      this.set(B.thR, 0.2);
      this.set(B.shL, 0.25);
      this.set(B.shR, sl ? 0.7 : 0.4);
      S(B.foL, B.foR, 1);
      rate = 24;
    } else if (p === "held") {
      const w = sin(time * 17), u = cos(time * 14);
      this.set(B.hips, -0.15);
      this.set(B.thL, -0.6 + w * 0.6);
      this.set(B.thR, -0.6 - w * 0.6);
      this.set(B.shL, 0.9 + u * 0.4);
      this.set(B.shR, 0.9 - u * 0.4);
      this.set(B.uaL, -1.5 + u * 0.3, 0, -0.5);
      this.set(B.uaR, -1.5 - u * 0.3, 0, 0.5);
      S(B.faL, B.faR, -1.1);
      this.set(B.head, -0.4);
    } else if (p === "thrown") {
      this.set(B.thL, -0.7);
      this.set(B.thR, 0.3);
      this.set(B.shL, 0.9);
      this.set(B.shR, 0.6);
      S(B.uaL, B.uaR, -0.6 + sin(time * 13) * 0.6, 0, 0.8);
      this.set(B.hips, 0);
      this.hip = [0, 0.8, 0];
    } else if (p === "down" || p === "dead") {
      this.set(B.hips, 1.54, 0, 0.05);
      this.hip = [0, 0.14, 0];
      this.set(B.uaL, -2.2, 0, 0.5);
      this.set(B.uaR, 0.2, 0, 0.3);
      this.set(B.faL, -0.9);
      this.set(B.head, -0.05, 1.1);
      this.set(B.thL, -0.25, 0, 0.3);
      this.set(B.shL, 0.6);
      S(B.foL, B.foR, 0.9);
      rate = 14;
    } else if (p === "rise") {
      this.set(B.hips, 0.75);
      this.hip = [0, 0.52, 0];
      this.set(B.thL, -1.7);
      this.set(B.shL, 1.6);
      this.set(B.thR, -0.5);
      this.set(B.shR, 1.6);
      S(B.uaL, B.uaR, -1.0, 0, -0.3);
      this.set(B.head, -0.5);
      rate = 9;
    }
    this.apply(dt, rate);
    if (p === "thrown") {
      this.spin += dt * 9;
      this.bones[0].rotation.x = -this.spin;
    } else if (this.spin) {
      this.bones[0].rotation.x = ((this.bones[0].rotation.x % (2 * PI)) + 2 * PI) % (2 * PI);
      this.spin = 0;
    }
  }
}

/* ------------------------------------------------------------------ */
/* The monster: three metres of pale, starved anatomy                  */
/* ------------------------------------------------------------------ */

export type MonsterPose = "contained" | "walk" | "run" | "lunge" | "pound" | "hold" | "throw" | "scream" | "stun";

const PALE: RGB = [0.33, 0.295, 0.27], BONE: RGB = [0.43, 0.385, 0.335], DEEP: RGB = [0.2, 0.13, 0.13], GORE: RGB = [0.075, 0.006, 0.006], RAW: RGB = [0.27, 0.085, 0.075];

export class MonsterModel extends Rig {
  eyes: THREE.Mesh[] = [];
  jaw = new THREE.Group();
  hand = new THREE.Object3D();
  constructor() {
    const j: V[] = [
      [0, 1.56, 0], [0, 1.72, 0], [0, 2.06, -0.02], [0, 2.44, -0.02], [0, 2.62, 0.06],
      [0.27, 2.34, 0], [0.62, 1.72, 0], [1.06, 0.98, 0], [-0.27, 2.34, 0], [-0.62, 1.72, 0], [-1.06, 0.98, 0],
      [0.13, 1.5, 0], [0.17, 0.82, 0.03], [0.18, 0.1, -0.03], [-0.13, 1.5, 0], [-0.17, 0.82, 0.03], [-0.18, 0.1, -0.03],
    ];
    const prims: Prim[] = [
      P(B.hips, [-0.08, 1.55, 0], [0.08, 1.55, 0], 0.115, 0.115, 0.05, PALE, [1, 0.9, 0.85]),
      P(B.spine, [0, 1.62, 0], [0, 1.86, 0.0], 0.085, 0.095, 0.07, PALE, [1.05, 1, 0.8]),
      P(B.chest, [0, 2.0, -0.01], [0, 2.24, -0.02], 0.155, 0.165, 0.08, PALE, [1.08, 1, 0.8]),
      P(B.chest, [-0.2, 2.35, -0.01], [0.2, 2.35, -0.01], 0.062, 0.062, 0.07, PALE),
      P(B.neck, [0, 2.38, -0.03], [0, 2.585, -0.012], 0.062, 0.046, 0.05, PALE),
      P(B.neck, [0.035, 2.4, 0.02], [0.03, 2.55, 0.03], 0.014, 0.012, 0.025, BONE),
      P(B.neck, [-0.035, 2.4, 0.02], [-0.03, 2.55, 0.03], 0.014, 0.012, 0.025, BONE),
      P(B.chest, [0, 1.98, 0.125], [0, 2.28, 0.12], 0.016, 0.022, 0.03, BONE),
      // sunken belly
      P(B.spine, [0, 1.76, 0.15], [0, 1.88, 0.16], 0.07, 0.08, 0.07, DEEP, undefined, true),
    ];
    for (let i = 0; i < 9; i++) prims.push(P(i < 3 ? B.spine : B.chest, [0, 1.66 + i * 0.085, -0.085 - (i > 2 ? 0.045 : 0.0)], [0, 1.68 + i * 0.085, -0.095 - (i > 2 ? 0.05 : 0.0)], 0.019, 0.013, 0.022, BONE));
    const side: Prim[] = [];
    for (let i = 0; i < 6; i++) {
      const y = 2.27 - i * 0.062, w = 0.172 - i * 0.008;
      side.push(P(B.chest, [0.02, y - 0.045, 0.125], [w * 0.72, y - 0.035, 0.108], 0.0115, 0.0125, 0.013, BONE));
      side.push(P(B.chest, [w * 0.72, y - 0.035, 0.108], [w * 1.06, y + 0.02, 0.0], 0.0125, 0.0125, 0.013, BONE));
      side.push(P(B.chest, [w * 1.06, y + 0.02, 0.0], [w * 0.6, y + 0.07, -0.115], 0.0125, 0.0115, 0.013, BONE));
    }
    side.push(
      P(B.chest, [0.03, 2.335, 0.09], [0.25, 2.385, 0.02], 0.017, 0.02, 0.025, BONE),
      P(B.chest, [0.07, 2.28, -0.14], [0.15, 2.1, -0.13], 0.035, 0.02, 0.035, BONE, [1, 1, 0.6]),
      P(B.hips, [0.09, 1.61, 0.075], [0.15, 1.65, 0.0], 0.024, 0.028, 0.03, BONE),
      P(B.uaL, [0.27, 2.34, 0], [0.27, 2.34, 0], 0.075, 0.075, 0.04, PALE),
      P(B.uaL, [0.29, 2.3, 0], [0.61, 1.74, 0], 0.055, 0.036, 0.04, PALE),
      P(B.uaL, [0.36, 2.19, 0.02], [0.47, 1.99, 0.022], 0.044, 0.036, 0.04, PALE),
      P(B.faL, [0.62, 1.72, -0.015], [0.62, 1.72, -0.015], 0.05, 0.05, 0.025, BONE),
      P(B.faL, [0.63, 1.7, 0], [1.04, 1.01, 0.01], 0.043, 0.026, 0.03, PALE),
      P(B.faL, [0.655, 1.65, 0.028], [0.93, 1.19, 0.03], 0.022, 0.012, 0.02, PALE),
      P(B.haL, [1.06, 0.98, 0], [1.12, 0.875, 0], 0.036, 0.04, 0.025, PALE, [0.7, 1, 1.25]),
      P(B.thL, [0.13, 1.5, 0], [0.165, 0.86, 0.03], 0.085, 0.045, 0.06, PALE),
      P(B.thL, [0.15, 1.32, 0.03], [0.16, 1.05, 0.045], 0.05, 0.032, 0.04, PALE),
      P(B.shL, [0.17, 0.82, 0.055], [0.17, 0.8, 0.055], 0.05, 0.045, 0.025, BONE),
      P(B.shL, [0.17, 0.79, 0.02], [0.18, 0.14, -0.03], 0.048, 0.029, 0.03, PALE),
      P(B.shL, [0.172, 0.66, -0.025], [0.176, 0.46, -0.03], 0.038, 0.024, 0.04, PALE),
      P(B.foL, [0.18, 0.08, -0.07], [0.18, 0.075, -0.05], 0.036, 0.036, 0.03, BONE),
      P(B.foL, [0.18, 0.08, -0.03], [0.19, 0.04, 0.16], 0.035, 0.034, 0.04, PALE, [1.2, 1, 1]),
    );
    for (let t = 0; t < 4; t++) side.push(P(B.foL, [0.155 + t * 0.026, 0.035, 0.17], [0.145 + t * 0.034, 0.02, 0.29 - t * 0.012], 0.017, 0.011, 0.014, BONE));
    // four long fingers and a thumb, three segments each
    for (let t = 0; t < 4; t++) {
      const z = -0.045 + t * 0.03, sp = (t - 1.5) * 0.03, L = t === 0 || t === 3 ? 0.88 : 1;
      const p0: V = [1.12, 0.865, z], p1: V = [1.165, 0.865 - 0.12 * L, z + sp], p2: V = [1.185, 0.865 - 0.25 * L, z + sp * 1.7], p3: V = [1.17, 0.865 - 0.38 * L, z + sp * 2];
      side.push(P(B.haL, p0, p1, 0.0155, 0.0145, 0.012, PALE), P(B.haL, p1, p2, 0.0165, 0.012, 0.01, BONE), P(B.haL, p2, p3, 0.0135, 0.004, 0.008, DEEP));
    }
    side.push(P(B.haL, [1.08, 0.93, 0.035], [1.09, 0.83, 0.1], 0.017, 0.014, 0.015, PALE), P(B.haL, [1.09, 0.83, 0.1], [1.1, 0.72, 0.12], 0.014, 0.004, 0.01, DEEP));
    prims.push(...both(side));

    const flesh = patch(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.62, metalness: 0, envMapIntensity: 0.9 }), "flesh");
    super(j, prims, 0.0215, 0.035, flesh);

    // skull
    const h = (a: V, b: V, r1: number, r2: number, k: number, c: RGB, sq?: V, cut?: boolean) => P(0, a, b, r1, r2, k, c, sq, cut);
    const mir = (p: Prim): Prim[] => [p, { ...p, a: flip(p.a), b: flip(p.b) }];
    const skull = sculpt([
      h([0, 0.2, -0.02], [0, 0.24, -0.03], 0.135, 0.125, 0.05, PALE, [0.86, 1.15, 1.08]),
      h([0, 0.1, 0.05], [0, 0.14, 0.05], 0.085, 0.09, 0.05, PALE, [0.95, 1, 0.95]),
      ...mir(h([0.03, 0.2, 0.125], [0.075, 0.205, 0.095], 0.02, 0.019, 0.025, BONE)),
      ...mir(h([0.05, 0.105, 0.115], [0.098, 0.13, 0.05], 0.019, 0.017, 0.022, BONE)),
      ...mir(h([0.045, 0.158, 0.135], [0.047, 0.158, 0.11], 0.031, 0.031, 0.016, [0.02, 0.008, 0.008], [1.15, 0.85, 1], true)),
      ...mir(h([0.011, 0.1, 0.143], [0.012, 0.112, 0.13], 0.0075, 0.0075, 0.007, GORE, undefined, true)),
      // pharynx closes the back of the mouth
      h([0, 0.05, -0.02], [0, -0.13, -0.03], 0.066, 0.05, 0.03, GORE),
      // open throat
      h([0, 0.02, 0.13], [0, 0.0, 0.02], 0.062, 0.05, 0.018, GORE, [1.05, 1.1, 1], true),
      ...mir(h([0.085, 0.09, 0.03], [0.09, -0.02, 0.03], 0.012, 0.016, 0.02, RAW)),
    ], 0.0088, false);
    const sm = new THREE.Mesh(skull, flesh);
    sm.castShadow = true;
    this.bones[B.head].add(sm);

    // unhinged jaw
    const jaw = sculpt([
      ...mir(h([0.085, 0.0, 0], [0.066, -0.13, 0.055], 0.019, 0.022, 0.025, PALE)),
      ...mir(h([0.066, -0.13, 0.055], [0.0, -0.17, 0.115], 0.022, 0.026, 0.025, PALE)),
      h([0, -0.12, 0.04], [0, -0.145, 0.08], 0.05, 0.045, 0.03, RAW, [1, 0.45, 1]),
      ...mir(h([0.078, 0.03, 0.03], [0.063, -0.11, 0.075], 0.0055, 0.006, 0.012, RAW)),
    ], 0.0088, false);
    const jm = new THREE.Mesh(jaw, flesh);
    jm.castShadow = true;
    this.jaw.add(jm);
    this.jaw.position.set(0, 0.06, 0.02);
    this.bones[B.head].add(this.jaw);

    const teeth = new Geo(), low = new Geo();
    for (let t = 0; t < 12; t++) {
      const a = -1.15 + (t / 11) * 2.3, l = 0.026 + 0.018 * abs(sin(t * 2.7));
      const x = sin(a) * 0.063, z = cos(a) * 0.055 + 0.076;
      teeth.cyl(v3(x, 0.074, z), v3(x * 0.96, 0.074 - l, z + 0.002), 0.0068, [0.62, 0.52, 0.34], 6, 0.0012);
      const x2 = sin(a) * 0.057, z2 = cos(a) * 0.06 + 0.05;
      low.cyl(v3(x2, -0.14, z2), v3(x2 * 0.98, -0.14 + l * 1.15, z2 + 0.002), 0.0068, [0.58, 0.48, 0.3], 6, 0.0012);
    }
    const tm = patch(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.32 }));
    this.bones[B.head].add(new THREE.Mesh(teeth.build(), tm));
    this.jaw.add(new THREE.Mesh(low.build(), tm));

    for (const s of [-1, 1]) {
      const e = new THREE.Mesh(new THREE.SphereGeometry(0.0115, 12, 10), new THREE.MeshBasicMaterial({ color: new THREE.Color(9, 8.2, 6.6) }));
      e.position.set(s * 0.046, 0.157, 0.112);
      this.eyes.push(e);
      this.bones[B.head].add(e);
    }
    this.hand.position.set(-0.12, -0.25, 0.06);
    this.bones[B.haR].add(this.hand);
  }

  pose(p: MonsterPose, dt: number, speed: number, time: number, t: number) {
    this.rest();
    const S = (l: number, r: number, x: number, y = 0, z = 0) => {
      this.set(l, x, y, z);
      this.set(r, x, -y, -z);
    };
    let rate = 18, jaw = 0.15;
    if (p === "contained") {
      const b = sin(time * 1.7);
      S(B.uaL, B.uaR, -0.45 + b * 0.04, 0, -0.4);
      S(B.faL, B.faR, -0.3);
      S(B.haL, B.haR, 0.2);
      this.set(B.spine, 0.26 + b * 0.04);
      this.set(B.chest, 0.28);
      this.set(B.neck, -0.2);
      this.set(B.head, -0.12 + b * 0.05, sin(time * 23) * 0.05 * (sin(time * 1.3) > 0.4 ? 1 : 0));
      S(B.thL, B.thR, -0.35);
      S(B.shL, B.shR, 0.6);
      this.hip[1] = 1.47;
      rate = 8;
    } else if (p === "walk" || p === "run") {
      const run = p === "run", k = run ? 1 : 0.6;
      this.phase += dt * (run ? 4.6 + speed * 0.62 : 2 + speed * 0.9);
      const a = this.phase, s = sin(a), c = cos(a);
      this.set(B.thL, -0.42 - s * 1.0 * k);
      this.set(B.thR, -0.42 + s * 1.0 * k);
      this.set(B.shL, 0.4 + max(0, c) * 1.35 * k);
      this.set(B.shR, 0.4 + max(0, -c) * 1.35 * k);
      this.set(B.foL, s * 0.35);
      this.set(B.foR, -s * 0.35);
      this.set(B.hips, run ? 0.38 : 0.2, s * 0.2, c * 0.05);
      this.set(B.spine, 0.2, -s * 0.16);
      this.set(B.chest, 0.24, -s * 0.24, -c * 0.07);
      this.set(B.neck, -0.3);
      this.set(B.head, -0.5 + sin(time * 31) * 0.03, sin(time * 5.3) * 0.12, sin(time * 27) * 0.05);
      if (run) {
        // one arm rakes forward while the other whips back
        this.set(B.uaL, -1.15 + s * 0.85, 0, -0.1);
        this.set(B.uaR, -1.15 - s * 0.85, 0, 0.1);
        this.set(B.faL, -0.65 - c * 0.35);
        this.set(B.faR, -0.65 + c * 0.35);
        S(B.haL, B.haR, 0.45);
        jaw = 0.62 + sin(time * 19) * 0.08;
      } else {
        this.set(B.uaL, -0.2 + s * 0.4, 0, -0.42);
        this.set(B.uaR, -0.2 - s * 0.4, 0, 0.42);
        S(B.faL, B.faR, -0.45);
      }
      this.hip[1] = 1.44 + abs(c) * 0.09;
      rate = 24;
    } else if (p === "lunge") {
      this.set(B.hips, 0.95);
      this.hip = [0, 1.25, 0];
      S(B.uaL, B.uaR, -2.35, 0, -0.25);
      S(B.faL, B.faR, -0.25);
      S(B.haL, B.haR, 0.7);
      this.set(B.thL, -0.9);
      this.set(B.thR, 0.5);
      this.set(B.shL, 1.2);
      this.set(B.shR, 0.5);
      this.set(B.neck, -0.5);
      this.set(B.head, -0.6);
      jaw = 0.95;
      rate = 26;
    } else if (p === "pound") {
      const w = (time * 1.8) % 1, u = w < 0.55 ? w / 0.55 : 1 - (w - 0.55) / 0.45, L = Math.floor(time * 1.8) % 2;
      this.set(L ? B.uaL : B.uaR, -1.0 - u * 1.7, 0, L ? -0.2 : 0.2);
      this.set(L ? B.uaR : B.uaL, -1.5, 0, L ? 0.2 : -0.2);
      S(B.faL, B.faR, -0.9 + u * 0.3);
      S(B.haL, B.haR, 0.3);
      this.set(B.hips, 0.25);
      this.set(B.spine, 0.2 - u * 0.3, L ? -0.25 : 0.25);
      this.set(B.head, -0.3, sin(time * 25) * 0.1);
      this.set(B.thL, -0.6);
      this.set(B.thR, 0.15);
      this.set(B.shL, 0.6);
      this.set(B.shR, 0.4);
      this.hip[1] = 1.46;
      jaw = 0.7;
      rate = 26;
    } else if (p === "hold" || p === "throw") {
      const th = p === "throw";
      const u = th ? min(1, t / 0.22) : 0;
      this.set(B.uaR, th ? -2.5 + u * 2.0 : -1.75, th ? 0.7 * u : -0.25, 0.32);
      this.set(B.faR, th ? -0.5 : -0.72);
      this.set(B.haR, 0.3);
      this.set(B.uaL, th ? 0.5 : -0.55, 0, 0.15);
      this.set(B.faL, -0.7);
      this.set(B.hips, 0.12 + u * 0.35, th ? 0.5 * u : -0.12);
      this.set(B.spine, 0.12 + u * 0.3);
      this.set(B.head, 0.05 + sin(time * 33) * 0.05, 0, sin(time * 29) * 0.07);
      this.set(B.thL, -0.5);
      this.set(B.thR, 0.2);
      this.set(B.shL, 0.5);
      this.set(B.shR, 0.4);
      this.hip[1] = 1.48;
      jaw = th ? 0.5 : 0.85 + sin(time * 26) * 0.08;
      rate = th ? 30 : 14;
    } else if (p === "scream") {
      S(B.uaL, B.uaR, 0.35, 0, 0.35);
      S(B.faL, B.faR, -0.8);
      S(B.haL, B.haR, -0.4);
      this.set(B.hips, 0.15);
      this.set(B.chest, -0.3);
      this.set(B.neck, -0.35);
      this.set(B.head, -0.3 + sin(time * 41) * 0.07, 0, sin(time * 37) * 0.09);
      S(B.thL, B.thR, -0.5, 0, 0.12);
      S(B.shL, B.shR, 0.85);
      this.hip[1] = 1.4;
      jaw = 1;
      rate = 12;
    } else if (p === "stun") {
      const z = () => (Math.random() - 0.5) * 0.3;
      this.set(B.hips, 0.5 + z());
      this.set(B.spine, 0.4 + z());
      this.set(B.head, 0.3 + z(), z(), z());
      S(B.uaL, B.uaR, -0.7 + z(), 0, -0.2 + z());
      S(B.faL, B.faR, -1.6 + z());
      S(B.thL, B.thR, -1.35, 0, 0.1);
      S(B.shL, B.shR, 2.05);
      this.hip[1] = 1.02;
      jaw = 0.75;
    }
    this.jaw.rotation.x += (jaw * 0.55 - this.jaw.rotation.x) * (1 - Math.exp(-16 * dt));
    this.apply(dt, rate);
  }
}
