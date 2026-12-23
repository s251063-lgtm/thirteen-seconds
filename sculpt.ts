import * as THREE from "three";
import type { RGB } from "./map";

type V = [number, number, number];

/** A tapered capsule attached to a bone. `sq` flattens it around its midpoint. */
export interface Prim {
  bone: number;
  a: V;
  b: V;
  r1: number;
  r2: number;
  /** blend radius */
  k: number;
  c: RGB;
  sq?: V;
  /** carve instead of add */
  cut?: boolean;
}

function dist(p: Prim, x: number, y: number, z: number) {
  let sc = 1;
  if (p.sq) {
    const mx = (p.a[0] + p.b[0]) / 2, my = (p.a[1] + p.b[1]) / 2, mz = (p.a[2] + p.b[2]) / 2;
    x = mx + (x - mx) / p.sq[0];
    y = my + (y - my) / p.sq[1];
    z = mz + (z - mz) / p.sq[2];
    sc = Math.min(p.sq[0], p.sq[1], p.sq[2]);
  }
  const bx = p.b[0] - p.a[0], by = p.b[1] - p.a[1], bz = p.b[2] - p.a[2];
  const px = x - p.a[0], py = y - p.a[1], pz = z - p.a[2];
  const l = bx * bx + by * by + bz * bz;
  const h = l > 1e-9 ? Math.max(0, Math.min(1, (px * bx + py * by + pz * bz) / l)) : 0;
  const dx = px - bx * h, dy = py - by * h, dz = pz - bz * h;
  return (Math.sqrt(dx * dx + dy * dy + dz * dz) - (p.r1 + (p.r2 - p.r1) * h)) * sc;
}

const join = (d: number, e: number, p: Prim) => {
  if (p.cut) {
    const h = Math.max(p.k - Math.abs(d + e), 0) / p.k;
    return Math.max(d, -e) + h * h * p.k * 0.25;
  }
  const h = Math.max(p.k - Math.abs(d - e), 0) / p.k;
  return Math.min(d, e) - h * h * p.k * 0.25;
};

/** Naive surface nets over the blended field, then snapped to the true surface and skinned. */
export function sculpt(prims: Prim[], cell: number, skin: boolean, softness = 0.035) {
  const pad = cell * 3;
  const lo = [1e9, 1e9, 1e9], hi = [-1e9, -1e9, -1e9];
  const boxes = prims.map((p) => {
    const l: number[] = [], h: number[] = [];
    for (let i = 0; i < 3; i++) {
      const q = p.sq ? p.sq[i] : 1, m = (p.a[i] + p.b[i]) / 2, r = Math.max(p.r1, p.r2);
      l[i] = m + (Math.min(p.a[i], p.b[i]) - m - r) * q;
      h[i] = m + (Math.max(p.a[i], p.b[i]) - m + r) * q;
      if (!p.cut) {
        lo[i] = Math.min(lo[i], l[i] - pad);
        hi[i] = Math.max(hi[i], h[i] + pad);
      }
      l[i] -= p.k + pad;
      h[i] += p.k + pad;
    }
    return { l, h };
  });
  const n = [0, 1, 2].map((i) => Math.ceil((hi[i] - lo[i]) / cell) + 1);
  const [nx, ny, nz] = n;
  const F = new Float32Array(nx * ny * nz).fill(1);
  prims.forEach((p, q) => {
    const { l, h } = boxes[q];
    const r = [0, 1, 2].map((i) => [Math.max(0, Math.floor((l[i] - lo[i]) / cell)), Math.min(n[i] - 1, Math.ceil((h[i] - lo[i]) / cell))]);
    for (let k = r[2][0]; k <= r[2][1]; k++)
      for (let j = r[1][0]; j <= r[1][1]; j++)
        for (let i = r[0][0]; i <= r[0][1]; i++) {
          const o = (k * ny + j) * nx + i;
          F[o] = join(F[o], dist(p, lo[0] + i * cell, lo[1] + j * cell, lo[2] + k * cell), p);
        }
  });
  const f = (x: number, y: number, z: number) => {
    let d = 1;
    for (let q = 0; q < prims.length; q++) {
      const { l, h } = boxes[q];
      if (x < l[0] || y < l[1] || z < l[2] || x > h[0] || y > h[1] || z > h[2]) continue;
      d = join(d, dist(prims[q], x, y, z), prims[q]);
    }
    return d;
  };

  const id = new Int32Array(nx * ny * nz).fill(-1);
  const P: number[] = [], I: number[] = [];
  const at = (i: number, j: number, k: number) => F[(k * ny + j) * nx + i];
  const E = [[0, 1], [2, 3], [4, 5], [6, 7], [0, 2], [1, 3], [4, 6], [5, 7], [0, 4], [1, 5], [2, 6], [3, 7]];
  for (let k = 0; k < nz - 1; k++)
    for (let j = 0; j < ny - 1; j++)
      for (let i = 0; i < nx - 1; i++) {
        const v: number[] = [];
        let mask = 0;
        for (let c = 0; c < 8; c++) {
          v[c] = at(i + (c & 1), j + ((c >> 1) & 1), k + (c >> 2));
          if (v[c] < 0) mask |= 1 << c;
        }
        if (mask === 0 || mask === 255) continue;
        let x = 0, y = 0, z = 0, m = 0;
        for (const [a, b] of E) {
          if (v[a] < 0 === v[b] < 0) continue;
          const t = v[a] / (v[a] - v[b]);
          x += (a & 1) + ((b & 1) - (a & 1)) * t;
          y += ((a >> 1) & 1) + (((b >> 1) & 1) - ((a >> 1) & 1)) * t;
          z += (a >> 2) + ((b >> 2) - (a >> 2)) * t;
          m++;
        }
        id[(k * ny + j) * nx + i] = P.length / 3;
        P.push(lo[0] + (i + x / m) * cell, lo[1] + (j + y / m) * cell, lo[2] + (k + z / m) * cell);
      }
  const step = [1, nx, nx * ny];
  for (let k = 1; k < nz - 1; k++)
    for (let j = 1; j < ny - 1; j++)
      for (let i = 1; i < nx - 1; i++) {
        const o = (k * ny + j) * nx + i, s = F[o] < 0;
        for (let a = 0; a < 3; a++) {
          if (s === F[o + step[a]] < 0) continue;
          const u = step[(a + 1) % 3], w = step[(a + 2) % 3];
          const A = id[o - u - w], B = id[o - w], C = id[o], D = id[o - u];
          if (A < 0 || B < 0 || C < 0 || D < 0) continue;
          s ? I.push(A, B, C, A, C, D) : I.push(A, C, B, A, D, C);
        }
      }

  const N: number[] = [], Cc: number[] = [], SI: number[] = [], SW: number[] = [];
  const e = cell * 0.35;
  for (let q = 0; q < P.length; q += 3) {
    let [x, y, z] = [P[q], P[q + 1], P[q + 2]];
    let gx = 0, gy = 1, gz = 0;
    for (let it = 0; it < 2; it++) {
      const d = f(x, y, z);
      gx = f(x + e, y, z) - f(x - e, y, z);
      gy = f(x, y + e, z) - f(x, y - e, z);
      gz = f(x, y, z + e) - f(x, y, z - e);
      const l = Math.hypot(gx, gy, gz) || 1;
      gx /= l; gy /= l; gz /= l;
      if (it === 0) {
        const s = Math.max(-cell * 0.5, Math.min(cell * 0.5, d * Math.min(1, (2 * e) / l)));
        x -= gx * s; y -= gy * s; z -= gz * s;
      }
    }
    P[q] = x; P[q + 1] = y; P[q + 2] = z;
    N.push(gx, gy, gz);
    const bd = new Map<number, number>();
    let cr = 0, cg = 0, cb = 0, cw = 0;
    for (const p of prims) {
      const d = dist(p, x, y, z), ad = p.cut ? Math.abs(d) * 0.6 : Math.max(0, d);
      const w = Math.exp(-ad / (cell * 0.55)) + 1e-9;
      cr += p.c[0] * w; cg += p.c[1] * w; cb += p.c[2] * w; cw += w;
      if (!p.cut) bd.set(p.bone, Math.min(bd.get(p.bone) ?? 9, d));
    }
    Cc.push(cr / cw, cg / cw, cb / cw);
    if (skin) {
      const s = [...bd].sort((a, b) => a[1] - b[1]).slice(0, 4);
      const w = s.map((t) => Math.exp(-(t[1] - s[0][1]) / softness));
      const sum = w.reduce((a, b) => a + b, 0);
      for (let t = 0; t < 4; t++) {
        SI.push(s[t]?.[0] ?? 0);
        SW.push((w[t] ?? 0) / sum);
      }
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(P, 3));
  g.setAttribute("normal", new THREE.Float32BufferAttribute(N, 3));
  g.setAttribute("color", new THREE.Float32BufferAttribute(Cc, 3));
  if (skin) {
    g.setAttribute("skinIndex", new THREE.Uint16BufferAttribute(SI, 4));
    g.setAttribute("skinWeight", new THREE.Float32BufferAttribute(SW, 4));
  }
  g.setIndex(I);
  return g;
}
