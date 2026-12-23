/** Facility layout, collision and navigation. One tile = 4 metres. */

export const T = 4;

// # wall   . floor   G gate   S server rack   C crates (climbable)   D desk (climbable)
// E generator   P pillar   T specimen tank   M containment chamber (monster start)
export const LAYOUT = [
  "###########################",
  "#.....G.............G.....#",
  "#.###G#####G###G#####G###.#",
  "#.#.....##.......##.....#.#",
  "#.#..T..G..D.D.D..G..C..#.#",
  "#.G.....##.......##.....G.#",
  "#.#.T.T.##.D...D.##.C.C.#.#",
  "#.###G#######G#######G###.#",
  "#G#.....#.........#.....#G#",
  "#.#.S.S.#.......C.#.C.C.#.#",
  "#.#.S.S.#..P...P..#.C.C.#.#",
  "#.G.....G....M....G.....G.#",
  "#.#.S.S.#..P...P..#.C.C.#.#",
  "#.#.S.S.#.C.......#.C.C.#.#",
  "#G#.....#.........#.....#G#",
  "#.###G#######G#######G###.#",
  "#.#.E.E.##.E...E.##.....#.#",
  "#.G.....##.......##..T..G.#",
  "#.#.....G..C.E.C..G.....#.#",
  "#.#.E.E.##.......##.T.T.#.#",
  "#.###G#####G###G#####G###.#",
  "#.....G.............G.....#",
  "###########################",
];

export const COLS = LAYOUT[0].length;
export const ROWS = LAYOUT.length;
export const GATE_W = 3.3;
export const GATE_H = 3.4;
export const GATE_TILE_H = 3.6;
export const GATE_LOCK_SECONDS = 13;
export const GATE_RECHARGE_SECONDS = 5;

export const tileAt = (x: number, z: number) =>
  x < 0 || z < 0 || x >= COLS || z >= ROWS ? "#" : LAYOUT[z][x];
export const isWall = (x: number, z: number) => tileAt(x, z) === "#";
export const toTile = (v: number) => Math.round(v / T);

export function ceilingAt(x: number, z: number) {
  const c = tileAt(x, z);
  if (c === "#") return 0;
  if (c === "G") return GATE_TILE_H;
  if (x >= 9 && x <= 17 && z >= 8 && z <= 14) return 10;
  if (x === 1 || x === COLS - 2 || z === 1 || z === ROWS - 2) return 4.4;
  if (x === 9 || x === 17) return 4.2;
  return 5.2;
}

export type RGB = [number, number, number];

/** Every wing has its own light colour, so players can navigate by it. */
export function zoneColor(x: number, z: number): RGB {
  if (x === 1 || x === COLS - 2 || z === 1 || z === ROWS - 2) return [0.72, 0.86, 1];
  if (z >= 8 && z <= 14) {
    if (x < 8) return [0.22, 0.5, 1];
    if (x > 18) return [1, 0.66, 0.32];
    return [0.86, 0.95, 1];
  }
  if (z < 8) {
    if (x < 9) return [0.4, 1, 0.76];
    if (x > 17) return [1, 0.72, 0.4];
    return [0.45, 0.72, 1];
  }
  if (x < 9) return [1, 0.42, 0.16];
  if (x > 17) return [0.75, 1, 0.86];
  return [1, 0.6, 0.28];
}

export interface Box {
  x0: number; x1: number; z0: number; z1: number; y0: number; y1: number;
  /** climbable by the monster */
  low?: boolean;
  /** toggled off when the chamber breaks */
  off?: boolean;
}

export class Gate {
  x: number;
  z: number;
  /** true when the passage runs along the z axis */
  alongZ: boolean;
  open = 1;
  state: "open" | "closing" | "closed" | "opening" | "recharge" = "open";
  timer = 0;
  shake = 0;
  box: Box;
  constructor(public id: number, public tx: number, public tz: number) {
    this.x = tx * T;
    this.z = tz * T;
    this.alongZ = isWall(tx - 1, tz) && isWall(tx + 1, tz);
    const hw = GATE_W / 2, ht = 0.28;
    this.box = {
      x0: this.x - (this.alongZ ? hw : ht), x1: this.x + (this.alongZ ? hw : ht),
      z0: this.z - (this.alongZ ? ht : hw), z1: this.z + (this.alongZ ? ht : hw),
      y0: GATE_H, y1: 5,
    };
  }
  get sealed() {
    return this.state === "closing" || this.state === "closed";
  }
  get gap() {
    return this.open * GATE_H;
  }
}

export class Level {
  gates: Gate[] = [];
  private buckets: Box[][] = Array.from({ length: COLS * ROWS }, () => []);
  chamber: Box;

  constructor() {
    for (let z = 0; z < ROWS; z++)
      for (let x = 0; x < COLS; x++) {
        const c = tileAt(x, z), wx = x * T, wz = z * T;
        if (c === "#") this.add({ x0: wx - 2, x1: wx + 2, z0: wz - 2, z1: wz + 2, y0: -1, y1: 30 });
        if (c === "G") {
          const g = new Gate(this.gates.length, x, z);
          this.gates.push(g);
          const j = GATE_W / 2;
          for (const s of [-1, 1]) {
            const a = s < 0 ? -2 : j, b = s < 0 ? -j : 2;
            this.add(g.alongZ
              ? { x0: wx + a, x1: wx + b, z0: wz - 0.5, z1: wz + 0.5, y0: -1, y1: 30 }
              : { z0: wz + a, z1: wz + b, x0: wx - 0.5, x1: wx + 0.5, y0: -1, y1: 30 });
          }
          this.add(g.box);
        }
        const solid = (hx: number, hz: number, h: number, low = false, y0 = 0) =>
          this.add({ x0: wx - hx, x1: wx + hx, z0: wz - hz, z1: wz + hz, y0, y1: h, low });
        if (c === "S") solid(0.75, 2, 3);
        if (c === "P") solid(0.8, 0.8, 12);
        if (c === "T") solid(1.15, 1.15, 4.2);
        if (c === "E") solid(1.3, 1.5, 2.7);
        if (c === "D") solid(1.5, 0.6, 1.1, true);
        if (c === "C") solid(1.25, 1.25, 1.3, true);
      }
    this.chamber = { x0: 13 * T - 1.7, x1: 13 * T + 1.7, z0: 11 * T - 1.7, z1: 11 * T + 1.7, y0: 0, y1: 5 };
    this.add(this.chamber);
  }

  private add(b: Box) {
    this.buckets[toTile((b.z0 + b.z1) / 2) * COLS + toTile((b.x0 + b.x1) / 2)].push(b);
  }

  near(x: number, z: number, out: Box[]) {
    out.length = 0;
    const tx = toTile(x), tz = toTile(z);
    for (let j = tz - 1; j <= tz + 1; j++)
      for (let i = tx - 1; i <= tx + 1; i++) {
        if (i < 0 || j < 0 || i >= COLS || j >= ROWS) continue;
        for (const b of this.buckets[j * COLS + i]) if (!b.off) out.push(b);
      }
    return out;
  }

  private tmp: Box[] = [];

  /** Push a vertical cylinder out of solids. Returns true when something was hit. */
  resolve(p: { x: number; z: number }, y: number, h: number, r: number, climber = false) {
    let hit = false;
    for (const b of this.near(p.x, p.z, this.tmp)) {
      if (climber && b.low) continue;
      if (y + h <= b.y0 || y + (climber ? 0 : 0.35) >= b.y1) continue;
      const cx = Math.max(b.x0, Math.min(p.x, b.x1));
      const cz = Math.max(b.z0, Math.min(p.z, b.z1));
      const dx = p.x - cx, dz = p.z - cz, d2 = dx * dx + dz * dz;
      if (d2 >= r * r) continue;
      hit = true;
      if (d2 > 1e-8) {
        const d = Math.sqrt(d2);
        p.x = cx + (dx / d) * r;
        p.z = cz + (dz / d) * r;
      } else {
        const l = p.x - b.x0, ri = b.x1 - p.x, n = p.z - b.z0, s = b.z1 - p.z;
        const m = Math.min(l, ri, n, s);
        if (m === l) p.x = b.x0 - r;
        else if (m === ri) p.x = b.x1 + r;
        else if (m === n) p.z = b.z0 - r;
        else p.z = b.z1 + r;
      }
    }
    return hit;
  }

  /** Highest walkable surface below a point. */
  ground(x: number, z: number, y: number, r: number, lowOnly = false) {
    let g = 0;
    for (const b of this.near(x, z, this.tmp)) {
      if (lowOnly ? !b.low : b.y1 > y + 0.35) continue;
      if (x + r > b.x0 && x - r < b.x1 && z + r > b.z0 && z - r < b.z1) g = Math.max(g, b.y1);
    }
    return g;
  }

  /** Lowest thing overhead. */
  headroom(x: number, z: number, y: number, r: number) {
    let c = ceilingAt(toTile(x), toTile(z)) || 10;
    for (const b of this.near(x, z, this.tmp)) {
      if (b.y0 < y + 0.3) continue;
      if (x + r > b.x0 && x - r < b.x1 && z + r > b.z0 && z - r < b.z1) c = Math.min(c, b.y0);
    }
    return c;
  }

  /** Distance along a ray until a solid is met (dir must be normalised). */
  ray(ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, max: number, pad = 0, skipLow = false) {
    let best = max;
    const steps = Math.ceil(max / T) + 1;
    const seen = new Set<number>();
    for (let s = 0; s <= steps; s++) {
      const d = Math.min(max, s * T);
      const tx = toTile(ox + dx * d), tz = toTile(oz + dz * d);
      for (let j = tz - 1; j <= tz + 1; j++)
        for (let i = tx - 1; i <= tx + 1; i++) {
          if (i < 0 || j < 0 || i >= COLS || j >= ROWS) continue;
          const k = j * COLS + i;
          if (seen.has(k)) continue;
          seen.add(k);
          for (const b of this.buckets[k]) {
            if (b.off || (skipLow && b.low)) continue;
            let t0 = 0, t1 = best;
            const slab = (o: number, dd: number, lo: number, hi: number) => {
              if (Math.abs(dd) < 1e-7) {
                if (o < lo || o > hi) t1 = -1;
                return;
              }
              const a = (lo - o) / dd, c = (hi - o) / dd;
              t0 = Math.max(t0, Math.min(a, c));
              t1 = Math.min(t1, Math.max(a, c));
            };
            slab(ox, dx, b.x0 - pad, b.x1 + pad);
            slab(oy, dy, b.y0 - pad, b.y1 + pad);
            slab(oz, dz, b.z0 - pad, b.z1 + pad);
            if (t0 <= t1 && t0 < best) best = t0;
          }
        }
      if (best < d - T * 2) break;
    }
    return best;
  }

  /** Can something of radius r walk straight from a to b? */
  walkable(ax: number, az: number, bx: number, bz: number, r: number) {
    const dx = bx - ax, dz = bz - az, d = Math.hypot(dx, dz);
    if (d < 0.01) return true;
    return this.ray(ax, 1.5, az, dx / d, 0, dz / d, d, r, true) >= d - 0.01;
  }

  dist = new Float32Array(COLS * ROWS);

  /**
   * Cost field radiating from the target. A sealed gate costs as much as the time
   * left on its lock, so the monster weighs waiting against finding a detour.
   */
  flow(tx: number, tz: number, speed: number) {
    const D = this.dist.fill(1e9);
    const start = tz * COLS + tx;
    D[start] = 0;
    const q = [start];
    const extra = new Float32Array(COLS * ROWS);
    for (const g of this.gates)
      if (g.sealed) extra[g.tz * COLS + g.tx] = 2 + ((g.state === "closing" ? 13 : g.timer) * speed * 0.6) / T;
    while (q.length) {
      const c = q.shift()!;
      const cx = c % COLS, cz = (c / COLS) | 0;
      for (const [i, j] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const nx = cx + i, nz = cz + j, t = tileAt(nx, nz);
        if (t === "#") continue;
        const n = nz * COLS + nx;
        const cost = D[c] + 1 + extra[n] + ("SPTE".includes(t) ? 12 : "CD".includes(t) ? 1.5 : 0);
        if (cost < D[n] - 1e-4) {
          D[n] = cost;
          q.push(n);
        }
      }
    }
  }

  next(tx: number, tz: number): [number, number] {
    let best = this.dist[tz * COLS + tx] ?? 1e9, r: [number, number] = [tx, tz];
    for (const [i, j] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const nx = tx + i, nz = tz + j;
      if (isWall(nx, nz)) continue;
      const d = this.dist[nz * COLS + nx];
      if (d < best) {
        best = d;
        r = [nx, nz];
      }
    }
    return r;
  }

  /** Best tile reachable in a straight line; frees anything wedged against a prop. */
  escape(x: number, z: number): [number, number] {
    const tx = toTile(x), tz = toTile(z);
    let best = 1e8, r: [number, number] = [tx, tz];
    for (let j = tz - 1; j <= tz + 1; j++)
      for (let i = tx - 1; i <= tx + 1; i++) {
        if ("#SPTE".includes(tileAt(i, j))) continue;
        const d = this.dist[j * COLS + i] + Math.hypot(i * T - x, j * T - z) / T;
        if (d < best && this.walkable(x, z, i * T, j * T, 0.55)) {
          best = d;
          r = [i, j];
        }
      }
    return r;
  }

  gateAt(tx: number, tz: number) {
    return tileAt(tx, tz) === "G" ? this.gates.find((g) => g.tx === tx && g.tz === tz) : undefined;
  }
}
