import * as THREE from "three";
import type { RGB } from "./map";

/** Accumulates tinted, bevelled primitives into one draw call. */
export class Geo {
  p: number[] = [];
  n: number[] = [];
  u: number[] = [];
  c: number[] = [];
  i: number[] = [];

  private vert(p: THREE.Vector3, n: THREE.Vector3, u: number, v: number, c: RGB) {
    this.p.push(p.x, p.y, p.z);
    this.n.push(n.x, n.y, n.z);
    this.u.push(u, v);
    this.c.push(...c);
    return this.p.length / 3 - 1;
  }

  /** Polygon fan, wound to face its normal, with world-scale planar UVs. */
  poly(pts: THREE.Vector3[], n: THREE.Vector3, c: RGB = [1, 1, 1], uvScale = 0.25, uvs?: [number, number][]) {
    const e1 = pts[1].clone().sub(pts[0]), e2 = pts[2].clone().sub(pts[0]);
    const flip = e1.cross(e2).dot(n) < 0;
    const ax = Math.abs(n.x), ay = Math.abs(n.y), az = Math.abs(n.z);
    const ids = pts.map((p, k) => {
      let u: number, v: number;
      if (uvs) [u, v] = uvs[k];
      else if (ay > ax && ay > az) (u = p.x * uvScale), (v = -p.z * Math.sign(n.y) * uvScale);
      else if (ax > az) (u = -p.z * Math.sign(n.x) * uvScale), (v = p.y * uvScale);
      else (u = p.x * Math.sign(n.z) * uvScale), (v = p.y * uvScale);
      return this.vert(p, n, u, v, c);
    });
    for (let k = 1; k < ids.length - 1; k++)
      flip ? this.i.push(ids[0], ids[k + 1], ids[k]) : this.i.push(ids[0], ids[k], ids[k + 1]);
  }

  box(x: number, y: number, z: number, sx: number, sy: number, sz: number, c: RGB = [1, 1, 1], bevel = 0.03, m?: THREE.Matrix4) {
    const h = [sx / 2, sy / 2, sz / 2];
    const b = Math.min(bevel, h[0] * 0.8, h[1] * 0.8, h[2] * 0.8);
    const nm = m ? new THREE.Matrix3().getNormalMatrix(m) : null;
    // vertex on the face perpendicular to `axis` at a given corner
    const V = (s: number[], axis: number) => {
      const q = [0, 1, 2].map((a) => s[a] * (a === axis ? h[a] : h[a] - b));
      const v = new THREE.Vector3(q[0] + x, q[1] + y, q[2] + z);
      return m ? v.applyMatrix4(m) : v;
    };
    const N = (v: number[]) => {
      const q = new THREE.Vector3(v[0], v[1], v[2]).normalize();
      return nm ? q.applyMatrix3(nm).normalize() : q;
    };
    const cor = (a: number, sa: number, bb: number, sb: number, cc: number, sc: number) => {
      const s = [0, 0, 0];
      s[a] = sa; s[bb] = sb; s[cc] = sc;
      return s;
    };
    const edge = c.map((k) => Math.min(1, k * 1.35 + 0.02)) as RGB;
    for (let a = 0; a < 3; a++) {
      const u = (a + 1) % 3, w = (a + 2) % 3;
      for (const s of [-1, 1]) {
        const n = [0, 0, 0];
        n[a] = s;
        this.poly([[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([i, j]) => V(cor(a, s, u, i, w, j), a)), N(n), c, 0.5);
        if (b <= 0) continue;
        for (const t of [-1, 1]) {
          const e = [0, 0, 0];
          e[a] = s; e[u] = t;
          this.poly(
            [V(cor(a, s, u, t, w, -1), a), V(cor(a, s, u, t, w, 1), a), V(cor(a, s, u, t, w, 1), u), V(cor(a, s, u, t, w, -1), u)],
            N(e), edge, 0.5,
          );
        }
      }
    }
    if (b > 0)
      for (const i of [-1, 1]) for (const j of [-1, 1]) for (const k of [-1, 1]) {
        const s = [i, j, k];
        this.poly([V(s, 0), V(s, 1), V(s, 2)], N(s), edge, 0.5);
      }
  }

  cyl(a: THREE.Vector3, b: THREE.Vector3, r: number, c: RGB = [1, 1, 1], seg = 12, r2 = r, caps = false) {
    const d = b.clone().sub(a), len = d.length();
    d.normalize();
    const t = Math.abs(d.y) > 0.9 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 1, 0);
    const e1 = t.cross(d).normalize(), e2 = d.clone().cross(e1);
    const base = this.p.length / 3;
    for (let k = 0; k <= seg; k++) {
      const an = (k / seg) * Math.PI * 2;
      const n = e1.clone().multiplyScalar(Math.cos(an)).addScaledVector(e2, Math.sin(an));
      const u = (k / seg) * r * 3;
      this.vert(a.clone().addScaledVector(n, r), n, u, 0, c);
      this.vert(b.clone().addScaledVector(n, r2), n, u, len * 0.5, c);
    }
    for (let k = 0; k < seg; k++) {
      const o = base + k * 2;
      this.i.push(o, o + 2, o + 1, o + 1, o + 2, o + 3);
    }
    if (caps)
      for (const [o, rr, s] of [[a, r, -1], [b, r2, 1]] as const) {
        const pts: THREE.Vector3[] = [];
        for (let k = 0; k < seg; k++) {
          const an = (k / seg) * Math.PI * 2;
          pts.push(o.clone().addScaledVector(e1, Math.cos(an) * rr).addScaledVector(e2, Math.sin(an) * rr));
        }
        this.poly(pts, d.clone().multiplyScalar(s), c, 0.5);
      }
  }

  build() {
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(this.p, 3));
    g.setAttribute("normal", new THREE.Float32BufferAttribute(this.n, 3));
    g.setAttribute("uv", new THREE.Float32BufferAttribute(this.u, 2));
    g.setAttribute("color", new THREE.Float32BufferAttribute(this.c, 3));
    g.setIndex(this.i);
    return g;
  }
}

export const v3 = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);

/** Deterministic random so the facility looks identical every run. */
export function rng(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
