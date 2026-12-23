import * as THREE from "three";
import { Sound } from "./audio";
import { B, MonsterModel, PlayerModel, type MonsterPose, type PlayerPose } from "./characters";
import {
  COLS, GATE_LOCK_SECONDS, GATE_RECHARGE_SECONDS, Level, ROWS, T, ceilingAt, isWall, tileAt, toTile, type Gate,
} from "./map";
import { U, makeEnv } from "./materials";
import { Post } from "./post";
import { PlanarReflection, World } from "./world";
import { Geo } from "./geo";

export type Quality = "ultra" | "high" | "medium" | "low";
export type Phase = "loading" | "menu" | "playing" | "paused" | "dead" | "won";

export interface Hud {
  phase: Phase;
  progress: number;
  /** seconds until the monster is loose, 0 once it is */
  breach: number;
  time: number;
  survived: number;
  throws: number;
  gate: null | { kind: "ready" | "locked" | "recharge"; id: number; seconds: number };
  sealed: number;
  taser: number;
  dive: number;
  dist: number;
  message: { text: string; tone: "info" | "danger" | "good"; key: number } | null;
  blackout: boolean;
  held: boolean;
  target: boolean;
  touch: boolean;
  best: number;
}

export interface Settings { quality: Quality; sens: number; volume: number }

const ROUND = 180;
const BREACH = 7;
const BLACKOUT_AT = 60;
const Q: Record<Quality, { pr: number; spots: number; ao: boolean; refl: number; msaa: number; shadow: number }> = {
  ultra: { pr: 2, spots: 4, ao: true, refl: 0.5, msaa: 4, shadow: 1024 },
  high: { pr: 1.5, spots: 3, ao: true, refl: 0.4, msaa: 4, shadow: 1024 },
  medium: { pr: 1, spots: 2, ao: false, refl: 0.3, msaa: 2, shadow: 512 },
  low: { pr: 0.8, spots: 1, ao: false, refl: 0, msaa: 0, shadow: 512 },
};

const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));
const damp = (a: number, b: number, k: number, dt: number) => a + (b - a) * (1 - Math.exp(-k * dt));
const angDiff = (a: number, b: number) => Math.atan2(Math.sin(b - a), Math.cos(b - a));
const smooth = (a: number, b: number, v: number) => {
  const t = clamp((v - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};
const V = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);

const TASER_SPOTS: [number, number][] = [[3, 5], [23, 5], [3, 17], [23, 17], [13, 5], [13, 19], [5, 11], [21, 11], [1, 11], [25, 11]];

type PState = "free" | "dive" | "slide" | "held" | "thrown" | "down" | "rise" | "dead";
type MState = "contained" | "hunt" | "lunge" | "hold" | "throw" | "scream" | "stun" | "idle";

interface LightSlot { l: THREE.SpotLight; lamp: number; k: number }

export class Game {
  hud: Hud = {
    phase: "loading", progress: 0, breach: BREACH, time: ROUND, survived: 0, throws: 0, gate: null, sealed: 0, taser: 0,
    dive: 1, dist: 99, message: null, blackout: false, held: false, target: false,
    touch: matchMedia("(pointer: coarse)").matches, best: Number(safeGet("best") ?? 0),
  };
  settings: Settings;
  private listeners = new Set<() => void>();
  readonly canvas = document.createElement("canvas");
  minimap: HTMLCanvasElement | null = null;
  adapt = true;

  private r!: THREE.WebGLRenderer;
  private cam = new THREE.PerspectiveCamera(72, 1, 0.08, 130);
  private level = new Level();
  private world!: World;
  private post!: Post;
  private refl: PlanarReflection | null = null;
  private sound = new Sound();
  private slots: LightSlot[] = [];
  private torch!: THREE.SpotLight;
  private menace!: THREE.PointLight;
  private torchOn = true;
  private pm!: PlayerModel;
  private mm!: MonsterModel;
  private dust!: THREE.Points;
  private sparks!: THREE.Points;
  private sp: { p: THREE.Vector3; v: THREE.Vector3; life: number; c: number[] }[] = [];
  private bolt!: THREE.LineSegments;
  private boltT = 0;
  private boltFrom = V();
  private pickup!: THREE.Group;
  private held!: THREE.Group;
  private pickupAt: [number, number] | null = null;
  private pickupTimer = 0;

  private keys = new Set<string>();
  stick = { x: 0, y: 0 };
  private yaw = Math.PI;
  private pitch = 0.12;
  private camDist = 4;
  private shake = 0;
  private time = 0;
  private last = 0;
  private hudT = 0;
  private msgKey = 0;
  private scale = 1;
  private frames: number[] = [];
  private lockWanted = false;
  private mapBase: HTMLCanvasElement | null = null;
  private ping = { x: 0, z: 0, t: -9 };

  private p = {
    pos: V(), vel: V(), yaw: Math.PI, ground: true, state: "free" as PState, t: 0, jumped: false, diveCd: 0,
    safe: 0, stepT: 0, lean: 0, throws: 0, y0: 0,
  };
  private m = {
    pos: V(), vel: V(), yaw: 0, state: "contained" as MState, t: 0, speed: 0, lungeCd: 0, pathT: 0, pound: false,
    poundT: 0, stepT: 0, stuck: 0, lx: 0, lz: 0, strict: 0, gate: null as Gate | null, throwDir: V(), roarT: 6,
  };
  private roundT = ROUND;
  private breachT = BREACH;
  private endT = 0;
  private threat = 0;

  constructor() {
    const saved = safeGet("settings");
    this.settings = { quality: this.hud.touch ? "medium" : "ultra", sens: 1, volume: 0.8, ...(saved ? JSON.parse(saved) : {}) };
    this.canvas.className = "block h-full w-full touch-none";
  }

  subscribe = (f: () => void) => {
    this.listeners.add(f);
    return () => void this.listeners.delete(f);
  };
  snapshot = () => this.hud;
  private emit(h: Partial<Hud>) {
    this.hud = { ...this.hud, ...h };
    this.listeners.forEach((f) => f());
  }
  private say(text: string, tone: "info" | "danger" | "good" = "info") {
    this.emit({ message: { text, tone, key: ++this.msgKey } });
  }

  /* ---------------------------------------------------------------- */
  /* Boot                                                              */
  /* ---------------------------------------------------------------- */

  async init() {
    const tick = async (p: number) => {
      this.emit({ progress: p });
      await new Promise((r) => setTimeout(r, 30));
    };
    await tick(0.05);
    await document.fonts.load('80px "Saira Stencil One"', "GATE 13").catch(() => undefined);
    const r = (this.r = new THREE.WebGLRenderer({ canvas: this.canvas, antialias: false, powerPreference: "high-performance", stencil: false }));
    r.shadowMap.enabled = true;
    r.shadowMap.type = THREE.PCFShadowMap;
    r.toneMapping = THREE.NoToneMapping;
    await tick(0.15);
    this.world = new World(r, this.level, this.settings.quality === "low" ? 512 : 1024);
    const sc = this.world.scene;
    sc.environment = makeEnv(r);
    sc.environmentIntensity = 0.5;
    await tick(0.45);
    this.pm = new PlayerModel();
    sc.add(this.pm.root);
    await tick(0.6);
    this.mm = new MonsterModel();
    sc.add(this.mm.root);
    await tick(0.8);
    this.buildFx();
    this.torch = new THREE.SpotLight(0xfff1d8, 0, 24, 0.5, 0.65, 1.5);
    this.torch.castShadow = true;
    this.torch.shadow.mapSize.set(1024, 1024);
    this.torch.shadow.camera.near = 0.2;
    this.torch.shadow.bias = -0.0006;
    this.torch.shadow.normalBias = 0.03;
    this.menace = new THREE.PointLight(0xff2a14, 0, 8, 1.6);
    sc.add(this.torch, this.torch.target, this.menace);
    this.applyQuality();
    this.resetRound();
    this.bind();
    await tick(0.9);
    this.frame(performance.now());
    await tick(1);
    this.emit({ phase: "menu" });
    r.setAnimationLoop((t) => this.frame(t));
  }

  applyQuality() {
    const q = Q[this.settings.quality], sc = this.world.scene;
    for (const s of this.slots) {
      sc.remove(s.l, s.l.target);
      s.l.shadow.dispose();
      s.l.dispose();
    }
    this.slots = Array.from({ length: q.spots }, () => {
      const l = new THREE.SpotLight(0xffffff, 0, 17, 0.98, 0.85, 1.55);
      l.castShadow = true;
      l.shadow.mapSize.set(q.shadow, q.shadow);
      l.shadow.camera.near = 0.25;
      l.shadow.bias = -0.0008;
      l.shadow.normalBias = 0.035;
      l.shadow.radius = 2.4;
      sc.add(l, l.target);
      return { l, lamp: -1, k: 0 };
    });
    this.post?.dispose();
    this.post = new Post(this.r, q.msaa);
    this.post.useAO = q.ao;
    this.refl?.rt.dispose();
    this.refl = q.refl ? new PlanarReflection(4, 4) : null;
    if (!q.refl) U.uReflOn.value = 0;
    this.scale = 1;
    this.resize();
  }

  setSettings(s: Partial<Settings>) {
    const old = this.settings.quality;
    this.settings = { ...this.settings, ...s };
    safeSet("settings", JSON.stringify(this.settings));
    this.sound.setVolume(this.settings.volume);
    if (this.settings.quality !== old) this.applyQuality();
    this.emit({});
  }

  resize = () => {
    const w = this.canvas.parentElement?.clientWidth || innerWidth, h = this.canvas.parentElement?.clientHeight || innerHeight;
    const q = Q[this.settings.quality];
    const pr = Math.min(devicePixelRatio || 1, q.pr) * (q.pr < 1 ? q.pr : 1) * this.scale;
    this.r.setPixelRatio(pr);
    this.r.setSize(w, h, false);
    this.cam.aspect = w / h;
    this.cam.updateProjectionMatrix();
    this.post.setSize(w * pr, h * pr);
    this.refl?.setSize(w * pr * q.refl, h * pr * q.refl);
  };

  private buildFx() {
    const sc = this.world.scene;
    const n = 700, a = new Float32Array(n * 3);
    for (let i = 0; i < n * 3; i++) a[i] = Math.random() * 18;
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(a, 3));
    this.dust = new THREE.Points(g, new THREE.ShaderMaterial({
      uniforms: { c: { value: V() }, uTime: U.uTime, uBake: U.uBake, uEm: U.uEm },
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
      vertexShader: `uniform vec3 c; uniform float uTime; varying float a; varying vec2 b; void main(){
        vec3 p=position+vec3(sin(uTime*.21+position.y*3.),-uTime*.09+sin(position.x*4.),cos(uTime*.17+position.x*3.))*vec3(.6,1.,.6);
        p=mod(p-c+9.,18.)-9.+c; vec4 m=viewMatrix*vec4(p,1.); float d=-m.z;
        a=smoothstep(.5,2.,d)*smoothstep(9.,4.,d)*step(.05,p.y); b=(p.xz/${T}.+.5)/vec2(${COLS}.,${ROWS}.);
        gl_PointSize=clamp(17./d,1.,7.); gl_Position=projectionMatrix*m; }`,
      fragmentShader: `uniform sampler2D uBake; uniform float uEm; varying float a; varying vec2 b; void main(){ float r=length(gl_PointCoord-.5);
        vec3 l=texture2D(uBake,b).rgb; l=mix(l,vec3(1.,.08,.04)*l.g,uEm); gl_FragColor=vec4(l*smoothstep(.5,0.,r)*a*.24,1.); }`,
    }));
    this.dust.frustumCulled = false;
    sc.add(this.dust);

    const sg = new THREE.BufferGeometry();
    sg.setAttribute("position", new THREE.BufferAttribute(new Float32Array(400 * 3).fill(-99), 3));
    sg.setAttribute("color", new THREE.BufferAttribute(new Float32Array(400 * 3), 3));
    this.sparks = new THREE.Points(sg, new THREE.PointsMaterial({ size: 0.055, vertexColors: true, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true }));
    this.sparks.frustumCulled = false;
    sc.add(this.sparks);

    const bg = new THREE.BufferGeometry();
    bg.setAttribute("position", new THREE.BufferAttribute(new Float32Array(6 * 16 * 6), 3));
    this.bolt = new THREE.LineSegments(bg, new THREE.LineBasicMaterial({ color: new THREE.Color(5, 11, 22), transparent: true, blending: THREE.AdditiveBlending, depthWrite: false }));
    this.bolt.frustumCulled = false;
    this.bolt.visible = false;
    sc.add(this.bolt);

    const gun = new Geo();
    gun.box(0, 0.02, 0.04, 0.045, 0.06, 0.2, [0.85, 0.55, 0.03], 0.01);
    gun.box(0, -0.055, -0.03, 0.04, 0.12, 0.05, [0.04, 0.04, 0.045], 0.01);
    gun.box(0, 0.02, 0.15, 0.05, 0.065, 0.04, [0.05, 0.05, 0.055], 0.008);
    const gm = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.4, metalness: 0.2, emissive: 0x332000 });
    const mk = () => {
      const q = new THREE.Group();
      const mesh = new THREE.Mesh(gun.build(), gm);
      mesh.castShadow = true;
      const tip = new THREE.Mesh(new THREE.SphereGeometry(0.012, 8, 8), new THREE.MeshBasicMaterial({ color: new THREE.Color(2, 6, 14) }));
      tip.position.set(0, 0.02, 0.18);
      q.add(mesh, tip);
      return q;
    };
    this.held = mk();
    this.held.position.set(-0.04, -0.09, 0.05);
    this.held.rotation.x = 1.2;
    this.pm.bones[B.haR].add(this.held);
    this.pickup = new THREE.Group();
    const pg = mk();
    pg.scale.setScalar(2.6);
    const ring = new THREE.Mesh(new THREE.TorusGeometry(0.62, 0.014, 8, 56), new THREE.MeshBasicMaterial({ color: new THREE.Color(1.2, 3.4, 8) }));
    ring.rotation.x = Math.PI / 2;
    ring.position.y = -1;
    const beam = new THREE.Mesh(
      new THREE.CylinderGeometry(0.6, 0.6, 2.6, 28, 1, true).translate(0, 0.3, 0),
      new THREE.ShaderMaterial({
        transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending,
        vertexShader: `varying float y; void main(){ y=uv.y; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.); }`,
        fragmentShader: `varying float y; void main(){ gl_FragColor=vec4(vec3(.12,.42,1.)*pow(1.-y,2.4)*.55,1.); }`,
      }),
    );
    this.pickup.add(pg, ring, beam);
    this.pickup.userData.gun = pg;
    sc.add(this.pickup);
  }

  /* ---------------------------------------------------------------- */
  /* Input                                                             */
  /* ---------------------------------------------------------------- */

  private bind() {
    addEventListener("resize", this.resize);
    addEventListener("keydown", (e) => {
      if (this.hud.phase === "playing" && ["Space", "ArrowUp", "ArrowDown", "Tab"].includes(e.code)) e.preventDefault();
      if (e.repeat) return;
      this.keys.add(e.code);
      if (this.hud.phase === "playing") {
        if (e.code === "Space") this.jump();
        if (e.code === "KeyE") this.interact();
        if (e.code === "KeyF") this.toggleTorch();
        if (e.code === "KeyQ") this.fire();
        if (e.code === "KeyP" || e.code === "Escape") this.pause();
      } else if (this.hud.phase === "paused" && e.code === "KeyP") this.resume();
    });
    addEventListener("keyup", (e) => this.keys.delete(e.code));
    addEventListener("blur", () => {
      this.keys.clear();
      if (this.hud.phase === "playing" && !this.hud.touch) this.pause();
    });
    addEventListener("mousemove", (e) => {
      if (this.hud.phase !== "playing" || this.hud.touch) return;
      if (Math.abs(e.movementX) > 350 || Math.abs(e.movementY) > 350) return;
      this.look(e.movementX, e.movementY);
    });
    this.canvas.addEventListener("mousedown", (e) => {
      if (this.hud.phase !== "playing" || this.hud.touch) return;
      if (document.pointerLockElement !== this.canvas) this.lock();
      else if (e.button === 0) this.fire();
    });
    document.addEventListener("pointerlockchange", () => {
      if (document.pointerLockElement === this.canvas) this.lockWanted = true;
      else if (this.lockWanted && this.hud.phase === "playing") {
        this.lockWanted = false;
        this.pause();
      }
    });
    // touch look: drag anywhere on the canvas
    let id = -1, lx = 0, ly = 0;
    this.canvas.addEventListener("pointerdown", (e) => {
      if (e.pointerType !== "touch") return;
      if (!this.hud.touch) this.emit({ touch: true });
      id = e.pointerId; lx = e.clientX; ly = e.clientY;
    });
    this.canvas.addEventListener("pointermove", (e) => {
      if (e.pointerId !== id || this.hud.phase !== "playing") return;
      this.look((e.clientX - lx) * 2.4, (e.clientY - ly) * 2);
      lx = e.clientX; ly = e.clientY;
    });
  }

  private lock() {
    if (this.hud.touch) return;
    try {
      const q = this.canvas.requestPointerLock() as unknown as Promise<void> | undefined;
      q?.catch?.(() => undefined);
    } catch {
      /* free-mouse look still works */
    }
  }
  look(dx: number, dy: number) {
    if (this.p.state === "held") return;
    const s = 0.0023 * this.settings.sens;
    this.yaw -= dx * s;
    this.pitch = clamp(this.pitch + dy * s, -0.75, 1.05);
  }

  start() {
    this.sound.start();
    this.sound.setVolume(this.settings.volume);
    this.resetRound();
    this.keys.clear();
    this.emit({ phase: "playing" });
    this.lock();
    this.say("The glass will not hold. Pick an exit.", "info");
  }
  pause() {
    if (this.hud.phase !== "playing") return;
    this.emit({ phase: "paused" });
    this.lockWanted = false;
    document.exitPointerLock?.();
    this.sound.suspend(true);
  }
  resume() {
    if (this.hud.phase !== "paused") return;
    this.sound.suspend(false);
    this.keys.clear();
    this.emit({ phase: "playing" });
    this.lock();
  }
  toMenu() {
    this.sound.suspend(false);
    this.lockWanted = false;
    document.exitPointerLock?.();
    this.resetRound();
    this.emit({ phase: "menu" });
  }
  toggleTorch() {
    this.torchOn = !this.torchOn;
    this.sound.play("beep", undefined, 0.35);
  }

  private resetRound() {
    const p = this.p, m = this.m;
    p.pos.set(13 * T, 0, 13.2 * T);
    p.vel.set(0, 0, 0);
    p.yaw = Math.PI;
    p.state = "free";
    p.ground = true;
    p.throws = p.t = p.diveCd = p.safe = 0;
    this.yaw = Math.PI;
    this.pitch = 0.08;
    m.pos.set(13 * T, 0.06, 11 * T);
    m.vel.set(0, 0, 0);
    m.yaw = 0;
    m.state = "contained";
    m.t = m.speed = m.lungeCd = 0;
    m.gate = null;
    m.pound = false;
    this.roundT = ROUND;
    this.breachT = BREACH;
    this.endT = 0;
    this.threat = 0;
    this.shake = 0;
    for (const g of this.level.gates) {
      g.state = "open";
      g.open = 1;
      g.timer = g.shake = 0;
      g.box.y0 = g.gap;
    }
    this.world.reset();
    this.world.alarm = 0;
    U.uEm.value = 0;
    U.uGain.value = 1;
    this.pickupAt = null;
    this.pickupTimer = 0;
    this.post.hurt = this.post.desat = this.post.threat = 0;
    this.ping.t = -9;
    this.emit({ breach: BREACH, time: ROUND, throws: 0, taser: 0, message: null, blackout: false, gate: null, held: false, dive: 1, survived: 0 });
  }

  /* ---------------------------------------------------------------- */
  /* Player actions                                                    */
  /* ---------------------------------------------------------------- */

  private wish() {
    const k = this.keys;
    let x = (k.has("KeyD") || k.has("ArrowRight") ? 1 : 0) - (k.has("KeyA") || k.has("ArrowLeft") ? 1 : 0) + this.stick.x;
    let y = (k.has("KeyW") || k.has("ArrowUp") ? 1 : 0) - (k.has("KeyS") || k.has("ArrowDown") ? 1 : 0) + this.stick.y;
    const l = Math.hypot(x, y);
    if (l > 1) (x /= l), (y /= l);
    const s = Math.sin(this.yaw), c = Math.cos(this.yaw);
    return { x: s * y - c * x, z: c * y + s * x, l: Math.min(1, l) };
  }

  /** First press jumps, second press in mid-air dives. */
  jump() {
    const p = this.p;
    if (this.hud.phase !== "playing") return;
    if (p.ground && (p.state === "free" || p.state === "slide")) {
      if (this.level.headroom(p.pos.x, p.pos.z, p.pos.y, 0.3) - p.pos.y < 1.9) return;
      p.vel.y = 7.6;
      p.ground = false;
      p.state = "free";
      this.sound.play("jump");
    } else if (!p.ground && p.state === "free") {
      if (p.diveCd > 0) return;
      const w = this.wish(), a = w.l > 0.1 ? Math.atan2(w.x, w.z) : this.yaw;
      const sp = clamp(Math.hypot(p.vel.x, p.vel.z) + 4.5, 11.5, 13.5);
      p.yaw = a;
      p.vel.set(Math.sin(a) * sp, Math.min(p.vel.y, 1) + 1.6, Math.cos(a) * sp);
      p.state = "dive";
      p.t = 0;
      p.diveCd = 1.5;
      this.sound.play("dive");
    }
  }

  private nearGate() {
    let best: Gate | null = null, bd = 4.6;
    for (const g of this.level.gates) {
      const d = Math.hypot(g.x - this.p.pos.x, g.z - this.p.pos.z);
      if (d < bd) {
        bd = d;
        best = g;
      }
    }
    return best;
  }

  interact() {
    if (this.hud.phase !== "playing" || !["free", "dive", "slide"].includes(this.p.state)) return;
    const g = this.nearGate();
    if (!g) return;
    if (g.state !== "open") {
      this.sound.play("deny");
      return;
    }
    g.state = "closing";
    this.sound.play("gate", g);
  }

  private aim() {
    const p = this.p, m = this.m;
    if (m.state === "contained") return false;
    const dx = m.pos.x - p.pos.x, dz = m.pos.z - p.pos.z, d = Math.hypot(dx, dz);
    if (d > 17 || d < 0.1) return false;
    if (Math.abs(angDiff(this.yaw, Math.atan2(dx, dz))) > 0.36 + 0.8 / d) return false;
    return this.level.ray(p.pos.x, p.pos.y + 1.3, p.pos.z, dx / d, 0, dz / d, d) > d - 1;
  }

  fire() {
    if (this.hud.phase !== "playing" || !["free", "dive", "slide"].includes(this.p.state)) return;
    if (!this.hud.taser || !this.aim()) {
      this.sound.play("deny");
      return;
    }
    this.emit({ taser: 0 });
    this.boltT = 0.75;
    this.sound.play("taser");
    this.p.yaw = this.yaw;
    this.setM("stun", 4);
    this.say("Stunned. Move.", "good");
  }

  /* ---------------------------------------------------------------- */
  /* Simulation                                                        */
  /* ---------------------------------------------------------------- */

  private setM(s: MState, t = 0) {
    this.m.state = s;
    this.m.t = t;
    this.m.pound = false;
  }

  private stepPlayer(dt: number) {
    const p = this.p, L = this.level;
    p.t += dt;
    p.diveCd = Math.max(0, p.diveCd - dt);
    p.safe = Math.max(0, p.safe - dt);
    if (p.state === "held") return;
    const w = p.state === "free" ? this.wish() : { x: 0, z: 0, l: 0 };
    const low = p.state === "dive" || p.state === "slide" || p.state === "down" || p.state === "thrown" || p.state === "dead";
    let h = low ? 0.7 : 1.75;

    if (p.state === "free") {
      const max = 8.1, acc = p.ground ? 62 : 17;
      const sp = Math.hypot(p.vel.x, p.vel.z);
      if (w.l > 0.05) {
        const cap = Math.max(max * w.l, p.ground ? 0 : sp);
        p.vel.x += w.x * acc * dt;
        p.vel.z += w.z * acc * dt;
        const n = Math.hypot(p.vel.x, p.vel.z);
        const lim = n > cap ? Math.max(cap, sp - (p.ground ? 13 : 2) * dt) : n;
        if (n > lim) {
          p.vel.x *= lim / n;
          p.vel.z *= lim / n;
        }
        if (p.ground) {
          // redirect momentum quickly so corners feel sharp
          const n2 = Math.hypot(p.vel.x, p.vel.z), k = 1 - Math.exp(-11 * dt);
          p.vel.x += (w.x / w.l * n2 - p.vel.x) * k;
          p.vel.z += (w.z / w.l * n2 - p.vel.z) * k;
        }
        const target = Math.atan2(p.vel.x, p.vel.z), d = angDiff(p.yaw, target);
        p.lean = damp(p.lean, clamp(-d * 0.7, -0.35, 0.35), 9, dt);
        p.yaw += d * (1 - Math.exp(-14 * dt));
      } else {
        const f = Math.exp(-(p.ground ? 11 : 0.6) * dt);
        p.vel.x *= f;
        p.vel.z *= f;
        p.lean = damp(p.lean, 0, 9, dt);
      }
    } else if (p.state === "slide" || p.state === "down" || p.state === "dead") {
      const f = Math.exp(-(p.state === "slide" ? 1.7 : 4) * dt);
      p.vel.x *= f;
      p.vel.z *= f;
      if (p.state === "slide" && p.t > 0.42) {
        if (L.headroom(p.pos.x, p.pos.z, p.pos.y, 0.36) - p.pos.y > 1.76) p.state = "free";
        else {
          // still under a gate: keep crawling the way we were going
          p.vel.x = Math.sin(p.yaw) * 5;
          p.vel.z = Math.cos(p.yaw) * 5;
        }
      }
      if (p.state === "down" && p.t > 1) {
        p.state = "rise";
        p.t = 0;
      }
    } else if (p.state === "rise") {
      p.vel.x *= Math.exp(-9 * dt);
      p.vel.z *= Math.exp(-9 * dt);
      if (p.t > 0.45) p.state = "free";
    }

    // gates come down on you: a diver is carried through, anyone else is shoved out
    for (const g of L.gates) {
      const b = g.box;
      if (!g.sealed && g.open > 0.95) continue;
      const over = p.pos.x > b.x0 - 0.3 && p.pos.x < b.x1 + 0.3 && p.pos.z > b.z0 - 0.3 && p.pos.z < b.z1 + 0.3;
      if (over && p.pos.y + h > b.y0 && low && Math.hypot(p.vel.x, p.vel.z) > 3) {
        if (g.alongZ) p.pos.z = p.vel.z > 0 ? b.z1 + 0.4 : b.z0 - 0.4;
        else p.pos.x = p.vel.x > 0 ? b.x1 + 0.4 : b.x0 - 0.4;
      }
    }

    const px = p.pos.x, pz = p.pos.z;
    p.pos.x += p.vel.x * dt;
    p.pos.z += p.vel.z * dt;
    if (L.resolve(p.pos, p.pos.y, h, 0.38)) {
      const vx = (p.pos.x - px) / dt, vz = (p.pos.z - pz) / dt;
      if (p.state === "thrown") {
        p.vel.x = p.vel.x * 0.4 + vx * 0.2;
        p.vel.z = p.vel.z * 0.4 + vz * 0.2;
      } else if (Math.hypot(vx, vz) < Math.hypot(p.vel.x, p.vel.z)) {
        p.vel.x = vx;
        p.vel.z = vz;
      }
    }

    p.vel.y -= (p.state === "dive" ? 17 : 22) * dt;
    p.pos.y += p.vel.y * dt;
    const gr = L.ground(p.pos.x, p.pos.z, p.pos.y, 0.26);
    h = p.state === "free" ? 1.75 : 0.7;
    const top = L.headroom(p.pos.x, p.pos.z, p.pos.y, 0.3);
    if (p.vel.y > 0 && p.pos.y + h > top) {
      p.pos.y = Math.max(gr, top - h);
      p.vel.y = 0;
    }
    if (p.pos.y <= gr && p.vel.y <= 0) {
      const fall = -p.vel.y;
      const was = p.ground;
      p.pos.y = gr;
      p.vel.y = 0;
      p.ground = true;
      if (!was) {
        if (p.state === "dive") {
          p.state = "slide";
          p.t = 0;
          this.sound.play("land");
          this.shake = Math.max(this.shake, 0.12);
        } else if (p.state === "thrown") {
          this.sound.play("thud");
          this.shake = 1;
          this.post.hurt = 1;
          p.state = p.throws >= 2 ? "dead" : "down";
          p.t = 0;
          if (p.throws >= 2) this.die();
        } else if (fall > 4) this.sound.play("land", undefined, 0.6);
      }
    } else if (p.pos.y > gr + 0.05) p.ground = false;

    if (p.ground && p.state === "free") {
      const sp = Math.hypot(p.vel.x, p.vel.z);
      p.stepT -= dt * sp;
      if (sp > 1.5 && p.stepT <= 0) {
        p.stepT = 2.35;
        this.sound.play("step");
      }
    }
  }

  private stepGates(dt: number) {
    for (const g of this.level.gates) {
      g.shake = Math.max(0, g.shake - dt * 4);
      if (g.state === "closing") {
        g.open = Math.max(0, g.open - dt / 0.72);
        if (g.open === 0) {
          g.state = "closed";
          g.timer = GATE_LOCK_SECONDS;
          g.shake = 1;
          this.sound.play("slam", g);
          const d = Math.hypot(g.x - this.p.pos.x, g.z - this.p.pos.z);
          this.shake = Math.max(this.shake, clamp(0.55 - d * 0.03, 0, 0.55));
          for (let i = 0; i < 26; i++) {
            const o = (Math.random() - 0.5) * 3;
            this.spark(V(g.x + (g.alongZ ? o : 0), 0.05, g.z + (g.alongZ ? 0 : o)), 3.4, [4, 2, 0.6]);
          }
        }
      } else if (g.state === "closed") {
        g.timer -= dt;
        if (g.timer <= 0) {
          g.state = "opening";
          this.sound.play("gateopen", g);
        }
      } else if (g.state === "opening") {
        g.open = Math.min(1, g.open + dt / 0.95);
        if (g.open === 1) {
          g.state = "recharge";
          g.timer = GATE_RECHARGE_SECONDS;
        }
      } else if (g.state === "recharge") {
        g.timer -= dt;
        if (g.timer <= 0) g.state = "open";
      }
      g.box.y0 = g.gap;
    }
  }

  private stepMonster(dt: number) {
    const m = this.m, p = this.p, L = this.level;
    m.t -= dt;
    m.lungeCd -= dt;
    const dx = p.pos.x - m.pos.x, dz = p.pos.z - m.pos.z, d = Math.hypot(dx, dz);

    if (m.state === "contained" || m.state === "idle") {
      m.speed = 0;
      return;
    }
    if (m.state === "stun") {
      m.speed = 0;
      if (Math.random() < dt * 25) this.spark(V(m.pos.x, m.pos.y + 1.3 + Math.random(), m.pos.z), 2.6, [1.5, 4, 9]);
      if (m.t <= 0) {
        this.setM("scream", 0.7);
        this.sound.play("scream", m.pos, 0.8);
      }
      return;
    }
    if (m.state === "scream") {
      m.speed = 0;
      m.yaw += angDiff(m.yaw, Math.atan2(dx, dz)) * (1 - Math.exp(-5 * dt));
      if (m.t <= 0) this.setM("hunt");
      return;
    }
    if (m.state === "hold") {
      m.speed = 0;
      this.shake = Math.max(this.shake, 0.22);
      if (m.t <= 0) {
        this.setM("throw", 0.62);
        this.sound.play("lunge", m.pos);
      }
      return;
    }
    if (m.state === "throw") {
      if (p.state === "held") m.yaw += angDiff(m.yaw, Math.atan2(m.throwDir.x, m.throwDir.z)) * (1 - Math.exp(-22 * dt));
      if (m.t <= 0.42 && p.state === "held") {
        p.state = "thrown";
        p.t = 0;
        p.ground = false;
        p.pos.set(m.pos.x + m.throwDir.x * 0.9, m.pos.y + 1.5, m.pos.z + m.throwDir.z * 0.9);
        L.resolve(p.pos, p.pos.y, 0.7, 0.38);
        p.vel.copy(m.throwDir).multiplyScalar(17).setY(5.2);
        p.yaw = Math.atan2(-m.throwDir.x, -m.throwDir.z);
        this.yaw = Math.atan2(m.throwDir.x, m.throwDir.z);
        this.pitch = 0.15;
        p.throws++;
        p.safe = 4.2;
        this.sound.play("dive");
        this.emit({ throws: p.throws, held: false });
        if (p.throws === 1) this.say("One more throw and you are dead.", "danger");
      }
      if (m.t <= 0) {
        this.setM("scream", p.throws >= 2 ? 99 : 2.1);
        this.sound.play("scream", m.pos);
      }
      return;
    }

    // --- hunting ---
    const late = 1 - this.roundT / ROUND;
    let top = 7.75 + late * 1.15 + (this.roundT < BLACKOUT_AT ? 0.35 : 0);
    const tx = toTile(m.pos.x), tz = toTile(m.pos.z);
    let gx = p.pos.x, gz = p.pos.z;
    m.pound = false;
    m.gate = null;
    const alive = p.state !== "dead";
    if (!alive) {
      m.speed = 0;
      return;
    }

    m.pathT -= dt;
    if (m.pathT <= 0) {
      m.pathT = 0.2;
      L.flow(toTile(p.pos.x), toTile(p.pos.z), top);
    }
    m.strict -= dt;
    const direct = m.strict <= 0 && L.walkable(m.pos.x, m.pos.z, p.pos.x, p.pos.z, 0.5);
    if (!direct) {
      // follow the cost field, cutting corners as far as a clear line allows
      let cx = tx, cz = tz;
      let [wx, wz] = L.next(cx, cz);
      const first = L.gateAt(wx, wz) ?? L.gateAt(tx, tz);
      if (first && (first.sealed || first.gap < 2.3)) m.gate = first;
      if (m.strict <= 0)
        for (let i = 0; i < 9; i++) {
          const [nx, nz] = L.next(wx, wz);
          if (nx === wx && nz === wz) break;
          if (!L.walkable(m.pos.x, m.pos.z, nx * T, nz * T, 0.72)) break;
          cx = wx; cz = wz;
          wx = nx; wz = nz;
        }
      if (!m.gate && !L.walkable(m.pos.x, m.pos.z, wx * T, wz * T, 0.55)) [wx, wz] = L.escape(m.pos.x, m.pos.z);
      gx = wx * T;
      gz = wz * T;
      if (m.gate) {
        const g = m.gate, side = g.alongZ ? Math.sign(m.pos.z - g.z) || 1 : Math.sign(m.pos.x - g.x) || 1;
        gx = g.x + (g.alongZ ? 0 : side * 1.25);
        gz = g.z + (g.alongZ ? side * 1.25 : 0);
        if (Math.hypot(gx - m.pos.x, gz - m.pos.z) < 0.55) {
          m.pound = true;
          m.speed = 0;
          m.yaw += angDiff(m.yaw, Math.atan2(g.x - m.pos.x, g.z - m.pos.z)) * (1 - Math.exp(-10 * dt));
          m.poundT -= dt;
          if (m.poundT <= 0 && g.state === "closed") {
            m.poundT = 1 / 1.8;
            g.shake = 1;
            this.sound.play("pound", g);
            this.shake = Math.max(this.shake, clamp(0.4 - d * 0.03, 0, 0.4));
            for (let i = 0; i < 9; i++) this.spark(V(m.pos.x * 0.25 + g.x * 0.75, 1.6 + Math.random(), m.pos.z * 0.25 + g.z * 0.75), 2.6, [5, 2.2, 0.5]);
          }
          return;
        }
      }
    }

    if (m.state === "lunge") {
      top = 13.4;
      gx = m.pos.x + Math.sin(m.yaw) * 4;
      gz = m.pos.z + Math.cos(m.yaw) * 4;
      if (m.t <= 0) {
        this.setM("hunt");
        m.speed = 4;
      }
    } else if (direct && d < 5.6 && d > 2.2 && m.lungeCd <= 0 && p.safe <= 0 && Math.abs(angDiff(m.yaw, Math.atan2(dx, dz))) < 0.35) {
      this.setM("lunge", 0.52);
      m.lungeCd = 4.4;
      this.sound.play("lunge", m.pos);
    }

    const want = Math.atan2(gx - m.pos.x, gz - m.pos.z), dy = angDiff(m.yaw, want);
    if (m.state !== "lunge") m.yaw += clamp(dy, -6.4 * dt, 6.4 * dt);
    const climbing = L.ground(m.pos.x, m.pos.z, 9, 0.35, true) > 0;
    let sp = top * (Math.abs(dy) > 0.9 ? 0.42 : 1) * (climbing ? 0.52 : 1);
    if (p.safe > 0) sp = Math.min(sp, 7.2);
    m.speed = damp(m.speed, sp, m.state === "lunge" ? 14 : 3.4, dt);
    const mv = m.state === "lunge" ? m.yaw : Math.abs(dy) < 1.2 ? want : m.yaw;
    m.pos.x += Math.sin(mv) * m.speed * dt;
    m.pos.z += Math.cos(mv) * m.speed * dt;

    // caught under a falling gate
    for (const g of L.gates)
      if (g.state === "closing" && g.gap < 2.3 && Math.abs(m.pos.x - g.x) < (g.alongZ ? 1.7 : 0.75) && Math.abs(m.pos.z - g.z) < (g.alongZ ? 0.75 : 1.7)) {
        this.setM("stun", 1.1);
        this.sound.play("pound", g);
      }
    L.resolve(m.pos, m.pos.y, 2.3, 0.6, true);
    const gr = L.ground(m.pos.x, m.pos.z, 9, 0.35, true);
    m.pos.y = damp(m.pos.y, gr, 11, dt);

    // stuck recovery: walk tile centres for a moment
    m.stuck += dt;
    if (m.stuck > 0.7) {
      if (Math.hypot(m.pos.x - m.lx, m.pos.z - m.lz) < 0.6) m.strict = 1;
      m.stuck = 0;
      m.lx = m.pos.x;
      m.lz = m.pos.z;
    }

    m.stepT -= dt * m.speed;
    if (m.stepT <= 0) {
      m.stepT = 2.9;
      this.sound.play("mstep", m.pos);
      if (d < 9) this.shake = Math.max(this.shake, 0.17 * (1 - d / 9));
    }
    m.roarT -= dt;
    if (m.roarT <= 0) {
      m.roarT = 9 + Math.random() * 9;
      this.sound.play("scream", m.pos, 0.55);
    }

    // --- grab ---
    if (d < 1.45 && Math.abs(p.pos.y - m.pos.y) < 2.5 && p.safe <= 0 && ["free", "dive", "slide"].includes(p.state)) {
      if (L.ray(m.pos.x, 1, m.pos.z, dx / (d || 1), 0, dz / (d || 1), d, 0, true) >= d - 0.02) this.grab(dx, dz);
    }
  }

  private grab(dx: number, dz: number) {
    const m = this.m, p = this.p;
    this.setM("hold", 1.25);
    m.yaw = Math.atan2(dx, dz);
    p.state = "held";
    p.t = 0;
    p.vel.set(0, 0, 0);
    // throw toward the longest clear lane
    let best = -1;
    for (let i = 0; i < 24; i++) {
      const a = (i / 24) * Math.PI * 2, x = Math.sin(a), z = Math.cos(a);
      const s = Math.min(19, this.level.ray(m.pos.x, 1.4, m.pos.z, x, 0, z, 20, 0.45)) + Math.random();
      if (s > best) {
        best = s;
        m.throwDir.set(x, 0, z);
      }
    }
    this.sound.play("grab");
    this.sound.play("scream", m.pos, 1.2);
    this.post.hurt = 0.6;
    this.emit({ held: true });
  }

  private record() {
    const s = ROUND - this.roundT;
    const best = Math.max(this.hud.best, s);
    safeSet("best", String(best));
    this.emit({ survived: s, best });
  }

  private die() {
    this.record();
    this.endT = 0.001;
  }

  private win() {
    this.record();
    this.setM("idle");
    this.sound.play("win");
    U.uEm.value = 0;
    this.world.alarm = 0;
    this.lockWanted = false;
    document.exitPointerLock?.();
    this.emit({ phase: "won", time: 0, blackout: false });
  }

  private stepRound(dt: number) {
    if (this.breachT > 0) {
      const b = Math.ceil(this.breachT);
      this.breachT -= dt;
      if (Math.ceil(this.breachT) !== b && this.breachT > 0) this.sound.play("beep");
      if (this.breachT < 2.2 && Math.random() < dt * 9) {
        this.shake = Math.max(this.shake, 0.3);
        this.sound.play("pound", this.m.pos, 0.5);
      }
      if (this.breachT <= 0) {
        this.breachT = 0;
        this.world.shatter();
        this.sound.play("glass", this.m.pos);
        this.sound.play("scream", this.m.pos, 1.3);
        this.shake = 0.9;
        this.setM("scream", 1.1);
        this.level.flow(toTile(this.p.pos.x), toTile(this.p.pos.z), 9);
        this.say("It is out. Seal gates behind you.", "danger");
      }
      return;
    }
    if (this.p.state === "dead") return;
    const before = this.roundT;
    this.roundT = Math.max(0, this.roundT - dt);
    if (before > BLACKOUT_AT && this.roundT <= BLACKOUT_AT) {
      this.sound.play("power");
      this.shake = 0.5;
      this.say("Main power lost. It is getting faster.", "danger");
      this.emit({ blackout: true });
    }
    if (this.roundT < 10 && Math.ceil(before) !== Math.ceil(this.roundT)) this.sound.play("beep");
    if (this.roundT <= 0) this.win();

    // taser drop
    if (!this.pickupAt) {
      this.pickupTimer -= dt;
      if (this.pickupTimer <= 0 && !this.hud.taser) {
        const far = TASER_SPOTS.filter(([x, z]) => Math.hypot(x * T - this.p.pos.x, z * T - this.p.pos.z) > 14);
        this.pickupAt = far[(Math.random() * far.length) | 0];
      }
    } else if (Math.hypot(this.pickupAt[0] * T - this.p.pos.x, this.pickupAt[1] * T - this.p.pos.z) < 1.5 && this.p.state !== "held") {
      this.pickupAt = null;
      this.pickupTimer = 22;
      this.sound.play("pickup");
      this.emit({ taser: 1 });
      this.say(this.hud.touch ? "Taser ready. Face it and tap FIRE." : "Taser ready. Face it and click.", "good");
    }
  }

  /* ---------------------------------------------------------------- */
  /* Presentation                                                      */
  /* ---------------------------------------------------------------- */

  private spark(at: THREE.Vector3, power: number, c: number[]) {
    if (this.sp.length >= 400) this.sp.shift();
    this.sp.push({
      p: at, life: 0.35 + Math.random() * 0.5, c,
      v: V((Math.random() - 0.5) * power * 2, Math.random() * power, (Math.random() - 0.5) * power * 2),
    });
  }

  private lights(dt: number, focus: THREE.Vector3) {
    const L = this.world.lamps, em = U.uEm.value, gain = U.uGain.value;
    const near = L.map((l, i) => ({ i, d: Math.hypot(l.x - focus.x, l.z - focus.z) * (this.sameRoom(l.x, l.z, focus) ? 1 : 1.7) }))
      .filter((q) => q.d < 17).sort((a, b) => a.d - b.d).slice(0, this.slots.length);
    const want = new Set(near.map((q) => q.i));
    for (const s of this.slots) {
      if (s.lamp >= 0 && want.has(s.lamp)) {
        want.delete(s.lamp);
        s.k = Math.min(1, s.k + dt * 3.2);
      } else {
        s.k = Math.max(0, s.k - dt * 5);
        if (s.k === 0) s.lamp = -1;
      }
    }
    for (const s of this.slots) {
      if (s.lamp < 0) {
        const n = [...want][0];
        if (n === undefined) {
          s.l.intensity = 0;
          continue;
        }
        want.delete(n);
        s.lamp = n;
        s.l.position.set(L[n].x, L[n].y - 0.08, L[n].z);
        s.l.target.position.set(L[n].x, 0, L[n].z + 0.01);
        s.l.distance = L[n].y > 6 ? 20 : 13;
        s.l.angle = L[n].y > 6 ? 0.72 : 1.05;
      }
      const l = L[s.lamp];
      let fl = 1;
      if (l.flicker) fl = Math.sin(this.time * 31 + l.x) + Math.sin(this.time * 17.3 + l.z) > -0.7 ? 1 : 0.12;
      s.l.color.setRGB(l.c[0] * (1 - em) + em, l.c[1] * (1 - em) + 0.05 * em, l.c[2] * (1 - em) + 0.02 * em);
      s.l.intensity = s.k * fl * gain * (l.y > 6 ? 170 : 42) * (1 - em * 0.35);
    }
  }
  private sameRoom(x: number, z: number, f: THREE.Vector3) {
    const dx = x - f.x, dz = z - f.z, d = Math.hypot(dx, dz);
    return d < 1 || this.level.ray(f.x, 3.2, f.z, dx / d, 0, dz / d, d, 0, true) >= d - 0.5;
  }

  private camera(dt: number) {
    const p = this.p, m = this.m, c = this.cam, ph = this.hud.phase;
    let fov = 74;
    if (ph === "menu" || ph === "loading") {
      const a = Math.sin(this.time * 0.11) * 0.55 + 0.25;
      c.position.set(13 * T + Math.sin(a) * 5.4, 1.55 + Math.sin(this.time * 0.17) * 0.25, 11 * T + Math.cos(a) * 5.4);
      // subject sits right of centre so the menu has room
      const off = c.aspect > 1 ? 1.35 : 0;
      c.lookAt(13 * T - Math.cos(a) * off, c.aspect > 1 ? 2.0 : 1.4, 11 * T + Math.sin(a) * off);
      c.fov = c.aspect > 1 ? 52 : 68;
      c.updateProjectionMatrix();
      return;
    }
    const jx = (Math.random() - 0.5) * this.shake * 0.16, jy = (Math.random() - 0.5) * this.shake * 0.16;
    if (p.state === "held") {
      // face to face
      const head = this.mm.bones[B.head].getWorldPosition(V());
      const f = V(Math.sin(m.yaw), 0, Math.cos(m.yaw));
      const near = clamp(1.25 - p.t * 0.32, 0.74, 1.25);
      const at = head.clone().addScaledVector(f, near).add(V(jx * 0.5, -0.12 + jy * 0.5, 0));
      const reach = this.level.ray(m.pos.x, 2, m.pos.z, f.x, 0, f.z, 1.7);
      if (reach < near + 0.5) at.addScaledVector(f, reach - near - 0.5);
      c.position.lerp(at, 1 - Math.exp(-20 * dt));
      c.lookAt(head.x + jx, head.y + 0.05 + jy, head.z);
      c.fov = damp(c.fov, 66, 8, dt);
      c.updateProjectionMatrix();
      this.camDist = 1;
      return;
    }
    const low = p.state !== "free" && p.state !== "rise";
    p.y0 = damp(p.y0, p.pos.y + (low ? 1.0 : 1.52), 13, dt);
    const s = Math.sin(this.yaw), k = Math.cos(this.yaw), cp = Math.cos(this.pitch), sp = Math.sin(this.pitch);
    const dead = p.state === "dead";
    const side = 0.5;
    const ox = p.pos.x, oz = p.pos.z;
    // shoulder offset, kept out of walls
    const sr = this.level.ray(ox, p.y0, oz, -k, 0, s, side + 0.25, 0) - 0.25;
    const shx = -k * clamp(sr, 0, side), shz = s * clamp(sr, 0, side);
    const tx = ox + shx, tz = oz + shz, ty = p.y0 + 0.12;
    const dir = V(-s * cp, sp, -k * cp);
    const wantD = dead ? 5 : 3.9;
    let d = Math.max(0.35, this.level.ray(tx, ty, tz, dir.x, dir.y, dir.z, wantD + 0.2, 0.14) - 0.1);
    for (let i = 1; i <= 8; i++) {
      const q = (d * i) / 8, cy = ceilingAt(toTile(tx + dir.x * q), toTile(tz + dir.z * q)) || 99;
      if (ty + dir.y * q > cy - 0.22) {
        d = Math.max(0.35, (d * (i - 1)) / 8);
        break;
      }
      if (ty + dir.y * q < 0.18) {
        d = Math.max(0.35, (ty - 0.18) / -dir.y);
        break;
      }
    }
    this.camDist = d < this.camDist ? damp(this.camDist, d, 40, dt) : damp(this.camDist, d, 5, dt);
    this.camDist = Math.min(this.camDist, d + 0.05);
    c.position.set(tx + dir.x * this.camDist + jx, ty + dir.y * this.camDist + jy, tz + dir.z * this.camDist);
    c.lookAt(tx - dir.x * 6 + jx * 2, ty - dir.y * 6 + jy * 2, tz - dir.z * 6);
    if (this.shake > 0.01) c.rotateZ((Math.random() - 0.5) * this.shake * 0.03);
    const v = Math.hypot(p.vel.x, p.vel.z);
    fov += clamp((v - 7) * 1.7, 0, 12);
    c.fov = damp(c.fov, fov, 7, dt);
    c.updateProjectionMatrix();
    this.pm.root.visible = this.camDist > 0.8;
  }

  private animate(dt: number) {
    const p = this.p, m = this.m, t = this.time;
    const v = Math.hypot(p.vel.x, p.vel.z);
    let pose: PlayerPose = "idle";
    if (p.state === "free") pose = !p.ground && p.pos.y > 0.12 ? "air" : v > 0.8 ? "run" : "idle";
    else pose = p.state;
    this.pm.pose(pose, dt, v, p.vel.y, t, p.lean);

    let mp: MonsterPose = "walk";
    if (m.state === "contained" || m.state === "idle") mp = "contained";
    else if (m.state === "hunt") mp = m.pound ? "pound" : m.speed > 4 ? "run" : "walk";
    else mp = m.state;
    this.mm.pose(mp, dt, m.speed, t, m.state === "throw" ? 0.62 - m.t : 0);
    this.mm.root.position.copy(m.pos);
    this.mm.root.rotation.y = m.yaw;
    // stoop through gateways
    const near = tileAt(toTile(m.pos.x), toTile(m.pos.z)) === "G";
    const sc = damp(this.mm.root.scale.y, near ? 0.93 : 1.04, 8, dt);
    this.mm.root.scale.setScalar(sc);
    this.mm.root.updateMatrixWorld(true);
    if (p.state === "held") {
      const h = this.mm.hand.getWorldPosition(V());
      p.pos.set(h.x, Math.max(0.2, h.y - 1.35), h.z);
      p.yaw = m.yaw + Math.PI;
    }
    this.pm.root.position.copy(p.pos);
    this.pm.root.rotation.y = p.yaw;
    this.pm.root.updateMatrixWorld(true);
    this.held.visible = this.hud.taser > 0 || this.boltT > 0.3;
  }

  private effects(dt: number) {
    const p = this.p, m = this.m, ph = this.hud.phase;
    const menu = ph === "menu" || ph === "loading";
    const d = Math.hypot(p.pos.x - m.pos.x, p.pos.z - m.pos.z);
    const active = !["contained", "idle"].includes(m.state);
    const near = active ? 1 - smooth(4, 26, d) : 0;
    this.threat = damp(this.threat, p.state === "held" ? 1 : p.state === "dead" ? 0 : near, 3, dt);
    this.post.threat = menu ? 0 : this.threat;
    this.post.hurt = damp(this.post.hurt, p.state === "held" ? 0.45 : 0, p.state === "held" ? 5 : 1.5, dt);
    this.post.desat = damp(this.post.desat, p.state === "dead" ? 0.85 : p.throws * 0.22, 2, dt);

    const black = this.roundT <= BLACKOUT_AT && ph !== "won" && !menu;
    U.uEm.value = damp(U.uEm.value, black ? 1 : 0, 2.2, dt);
    this.world.alarm = damp(this.world.alarm, black ? 1 : 0, 2, dt);
    // lights stutter when it is close
    let g = 1;
    if (active && d < 15 && Math.sin(this.time * 23) + Math.sin(this.time * 37.7) + Math.sin(this.time * 5.1) > 1.55) g = 0.35;
    if (black) g *= 0.72 + 0.28 * Math.sin(this.time * 2.6);
    if (p.state === "held") g = 0.16;
    U.uGain.value = damp(U.uGain.value, menu ? 0.55 : g, 28, dt);

    this.lights(dt, menu ? V(13 * T, 0, 11.6 * T) : p.pos);

    // shoulder torch
    const chest = this.pm.bones[B.chest].getWorldPosition(V());
    const f = V(Math.sin(this.yaw) * Math.cos(this.pitch), -Math.sin(this.pitch), Math.cos(this.yaw) * Math.cos(this.pitch));
    this.torch.position.copy(chest).addScaledVector(f, 0.42).add(V(0, 0.16, 0));
    this.torch.target.position.copy(this.torch.position).addScaledVector(f, 8);
    // ease the beam off nearby surfaces so nothing blows out
    const reach = Math.min(this.level.ray(this.torch.position.x, this.torch.position.y, this.torch.position.z, f.x, f.y, f.z, 9), active ? d : 9);
    const beam = this.torchOn && p.state !== "held" && p.state !== "dead" ? 62 * clamp(reach / 8, 0.1, 1) ** 1.3 : 0;
    this.torch.intensity = damp(this.torch.intensity, beam, 9, dt);
    this.world.cones.visible = !menu;
    if (menu) {
      // low key light from the camera's right for the title shot
      const r = V(1, 0, 0).applyQuaternion(this.cam.quaternion);
      this.torch.position.copy(this.cam.position).addScaledVector(r, 2.2).add(V(0, -1, 0));
      this.torch.target.position.set(13 * T, 2.1, 11 * T);
      this.torch.intensity = 48;
    }
    if (p.state === "held") {
      // light its face from below
      this.torch.position.copy(this.cam.position).add(V(0, -0.55, 0));
      this.mm.bones[B.head].getWorldPosition(this.torch.target.position);
      this.torch.intensity = 2.2 + Math.random() * 0.8;
    }
    this.menace.position.set(m.pos.x + Math.sin(m.yaw) * 0.9, m.pos.y + 1.9, m.pos.z + Math.cos(m.yaw) * 0.9);
    this.menace.intensity = active && p.state !== "held" ? 4 : 0;

    // sparks
    const pa = this.sparks.geometry.attributes.position as THREE.BufferAttribute, ca = this.sparks.geometry.attributes.color as THREE.BufferAttribute;
    this.sp = this.sp.filter((s) => (s.life -= dt) > 0);
    for (let i = 0; i < 400; i++) {
      const s = this.sp[i];
      if (!s) {
        pa.setXYZ(i, 0, -99, 0);
        continue;
      }
      s.v.y -= 13 * dt;
      s.p.addScaledVector(s.v, dt);
      if (s.p.y < 0.03) {
        s.p.y = 0.03;
        s.v.y *= -0.4;
      }
      pa.setXYZ(i, s.p.x, s.p.y, s.p.z);
      const k = Math.min(1, s.life * 4);
      ca.setXYZ(i, s.c[0] * k, s.c[1] * k, s.c[2] * k);
    }
    pa.needsUpdate = ca.needsUpdate = true;

    // taser arc
    this.boltT = Math.max(0, this.boltT - dt);
    this.bolt.visible = this.boltT > 0;
    if (this.bolt.visible) {
      this.held.getWorldPosition(this.boltFrom);
      const to = V(m.pos.x, m.pos.y + 1.6, m.pos.z), a = this.bolt.geometry.attributes.position as THREE.BufferAttribute;
      let o = 0;
      for (let s = 0; s < 6; s++) {
        let prev = this.boltFrom.clone();
        for (let i = 1; i <= 16; i++) {
          const q = this.boltFrom.clone().lerp(to, i / 16), j = i < 16 ? 0.28 : 0.5;
          q.add(V((Math.random() - 0.5) * j, (Math.random() - 0.5) * j, (Math.random() - 0.5) * j));
          a.setXYZ(o++, prev.x, prev.y, prev.z);
          a.setXYZ(o++, q.x, q.y, q.z);
          prev = q;
        }
      }
      a.needsUpdate = true;
    }

    this.pickup.visible = !!this.pickupAt && !menu;
    if (this.pickupAt) {
      this.pickup.position.set(this.pickupAt[0] * T, 1.05 + Math.sin(this.time * 2) * 0.07, this.pickupAt[1] * T);
      (this.pickup.userData.gun as THREE.Group).rotation.y = this.time * 1.6;
    }
    (this.dust.material as THREE.ShaderMaterial).uniforms.c.value.copy(this.cam.position);
    this.shake = Math.max(0, this.shake - dt * (0.6 + this.shake * 2.4));
    this.sound.ear = { x: this.cam.position.x, z: this.cam.position.z, yaw: this.yaw };
    this.sound.update(ph === "playing" ? this.threat : 0, black && ph === "playing" ? 1 : 0);
  }

  private frame = (now: number) => {
    const raw = (now - this.last) / 1000;
    this.last = now;
    const dt = clamp(raw, 0, 0.05), ph = this.hud.phase;
    if (ph === "paused") return;
    this.adaptScale(raw);
    this.time += dt;
    this.sim(dt);
    this.present(dt);
  };

  /** Advance gameplay. Split from rendering so it can be tested headlessly. */
  sim(dt: number) {
    const ph = this.hud.phase;
    if (ph !== "playing" && ph !== "dead") return;
    const n = Math.max(1, Math.ceil(dt / (1 / 120)));
    for (let i = 0; i < n; i++) {
      this.stepGates(dt / n);
      this.stepPlayer(dt / n);
      if (ph === "playing") {
        this.stepMonster(dt / n);
        if (this.hud.phase !== "playing") break;
      }
    }
    if (ph === "playing" && this.hud.phase === "playing") this.stepRound(dt);
    if (this.endT > 0 && ph === "playing") {
      this.endT += dt;
      if (this.endT > 1.7) {
        this.endT = 0;
        this.lockWanted = false;
        document.exitPointerLock?.();
        this.emit({ phase: "dead" });
      }
    }
  }

  private present(dt: number) {
    this.animate(dt);
    this.camera(dt);
    this.effects(dt);
    this.world.update(dt, this.time);
    this.cam.updateMatrixWorld();
    const sc = this.world.scene;
    this.refl?.render(this.r, sc, this.cam, [this.world.floor, this.dust]);
    this.post.render(sc, this.cam, this.time);
    this.hudT -= dt;
    if (this.hudT <= 0 && this.hud.phase === "playing") {
      this.hudT = 0.08;
      this.pushHud();
    }
  }

  private pushHud() {
    const p = this.p, g = ["free", "dive", "slide"].includes(p.state) ? this.nearGate() : null;
    const kind = g ? (g.state === "open" ? "ready" : g.sealed ? "locked" : "recharge") : "ready";
    this.emit({
      breach: this.breachT, time: this.roundT,
      gate: g ? { kind, id: g.id + 1, seconds: g.state === "closing" ? 13 : Math.max(0, Math.ceil(g.timer)) } : null,
      sealed: this.level.gates.filter((q) => q.sealed).length,
      dive: 1 - p.diveCd / 1.5,
      dist: Math.hypot(p.pos.x - this.m.pos.x, p.pos.z - this.m.pos.z),
      target: this.hud.taser > 0 && this.aim(),
    });
    this.drawMap();
  }

  /** Sweeps resolution to hold frame rate on weaker GPUs. */
  private adaptScale(raw: number) {
    if (!this.adapt || raw > 1 || raw <= 0) return;
    this.frames.push(raw);
    if (this.frames.length < 80) return;
    const s = this.frames.sort((a, b) => a - b)[40];
    this.frames = [];
    const old = this.scale;
    if (s > 1 / 38 && this.scale <= 0.5 && this.settings.quality !== "low") {
      const order: Quality[] = ["low", "medium", "high", "ultra"];
      this.settings = { ...this.settings, quality: order[order.indexOf(this.settings.quality) - 1] };
      this.applyQuality();
      this.emit({});
      return;
    }
    if (s > 1 / 44) this.scale = Math.max(0.5, this.scale * 0.86);
    else if (s < 1 / 85 && this.scale < 1) this.scale = Math.min(1, this.scale * 1.08);
    if (old !== this.scale) this.resize();
  }

  /** Tactical map: gates live, monster as a periodic motion ping. */
  private drawMap() {
    const c = this.minimap;
    if (!c) return;
    const k = 8, g = c.getContext("2d")!;
    if (!this.mapBase) {
      const b = (this.mapBase = document.createElement("canvas"));
      b.width = COLS * k;
      b.height = ROWS * k;
      const q = b.getContext("2d")!;
      for (let z = 0; z < ROWS; z++)
        for (let x = 0; x < COLS; x++)
          if (!isWall(x, z)) {
            q.fillStyle = "SPTE".includes(tileAt(x, z)) ? "rgba(233,228,214,.12)" : "rgba(233,228,214,.27)";
            q.fillRect(x * k, z * k, k, k);
          }
    }
    if (c.width !== COLS * k) {
      c.width = COLS * k;
      c.height = ROWS * k;
    }
    g.clearRect(0, 0, c.width, c.height);
    g.drawImage(this.mapBase, 0, 0);
    const at = (v: number) => (v / T + 0.5) * k;
    for (const q of this.level.gates) {
      g.fillStyle = q.sealed ? "#ff3b1f" : q.state === "open" ? "#5fe08f" : "#ffb020";
      if (q.alongZ) g.fillRect(q.tx * k, q.tz * k + 2, k, k - 4);
      else g.fillRect(q.tx * k + 2, q.tz * k, k - 4, k);
    }
    if (this.pickupAt) {
      g.fillStyle = "#6fb7ff";
      g.fillRect(at(this.pickupAt[0] * T) - 3, at(this.pickupAt[1] * T) - 3, 6, 6);
    }
    if (this.time - this.ping.t > 1.1) this.ping = { x: this.m.pos.x, z: this.m.pos.z, t: this.time };
    const a = (this.time - this.ping.t) / 1.1;
    g.globalAlpha = 1 - a * 0.65;
    g.fillStyle = "#ff3b1f";
    g.beginPath();
    g.arc(at(this.ping.x), at(this.ping.z), 4.5, 0, 7);
    g.fill();
    g.globalAlpha = 1 - a;
    g.strokeStyle = "#ff3b1f";
    g.lineWidth = 1.5;
    g.beginPath();
    g.arc(at(this.ping.x), at(this.ping.z), 5 + a * 15, 0, 7);
    g.stroke();
    g.globalAlpha = 1;
    g.save();
    g.translate(at(this.p.pos.x), at(this.p.pos.z));
    g.rotate(Math.PI - this.yaw);
    g.fillStyle = "#ffffff";
    g.beginPath();
    g.moveTo(0, -7);
    g.lineTo(5, 5);
    g.lineTo(0, 2.5);
    g.lineTo(-5, 5);
    g.fill();
    g.restore();
  }
}

function safeGet(k: string) {
  try {
    return localStorage.getItem("thirteen-" + k);
  } catch {
    return null;
  }
}
function safeSet(k: string, v: string) {
  try {
    localStorage.setItem("thirteen-" + k, v);
  } catch {
    /* storage unavailable */
  }
}

let game: Game | null = null;
/** One engine per page, shared across React remounts. */
export function getGame() {
  if (!game) {
    game = new Game();
    (window as unknown as { __game: Game }).__game = game;
  }
  return game;
}
