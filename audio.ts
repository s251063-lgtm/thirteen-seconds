/** Every sound is synthesised, so there is nothing to download. */
export class Sound {
  private c: AudioContext | null = null;
  private master!: GainNode;
  private wet!: GainNode;
  private noise!: AudioBuffer;
  private drone!: GainNode;
  private siren!: GainNode;
  private nextBeat = 0;
  private beat = 0;
  private nextHeart = 0;
  volume = 0.8;
  ear = { x: 0, z: 0, yaw: 0 };

  start() {
    if (this.c) {
      void this.c.resume();
      return;
    }
    const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AC) return;
    const c = (this.c = new AC());
    this.master = c.createGain();
    this.master.gain.value = this.volume;
    const comp = c.createDynamicsCompressor();
    comp.threshold.value = -14;
    comp.ratio.value = 6;
    this.master.connect(comp).connect(c.destination);

    this.noise = c.createBuffer(1, c.sampleRate * 2, c.sampleRate);
    const d = this.noise.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;

    const ir = c.createBuffer(2, c.sampleRate * 2.4, c.sampleRate);
    for (let ch = 0; ch < 2; ch++) {
      const q = ir.getChannelData(ch);
      for (let i = 0; i < q.length; i++) q[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / q.length, 3.2);
    }
    const conv = c.createConvolver();
    conv.buffer = ir;
    this.wet = c.createGain();
    this.wet.gain.value = 0.32;
    this.wet.connect(conv).connect(this.master);

    // facility hum
    this.drone = c.createGain();
    this.drone.gain.value = 0.16;
    const lp = c.createBiquadFilter();
    lp.type = "lowpass";
    lp.frequency.value = 150;
    for (const f of [41, 41.6, 61.8, 82.9]) {
      const o = c.createOscillator();
      o.type = "sawtooth";
      o.frequency.value = f;
      o.connect(lp);
      o.start();
    }
    const n = c.createBufferSource();
    n.buffer = this.noise;
    n.loop = true;
    const bp = c.createBiquadFilter();
    bp.type = "bandpass";
    bp.frequency.value = 320;
    bp.Q.value = 0.6;
    const ng = c.createGain();
    ng.gain.value = 0.2;
    n.connect(bp).connect(ng).connect(this.drone);
    n.start();
    lp.connect(this.drone).connect(this.master);

    // siren loop, gated by gain
    this.siren = c.createGain();
    this.siren.gain.value = 0;
    const so = c.createOscillator(), lfo = c.createOscillator(), lg = c.createGain(), sf = c.createBiquadFilter();
    so.type = "square";
    so.frequency.value = 470;
    lfo.type = "triangle";
    lfo.frequency.value = 0.42;
    lg.gain.value = 130;
    sf.type = "bandpass";
    sf.frequency.value = 700;
    lfo.connect(lg).connect(so.frequency);
    so.connect(sf).connect(this.siren);
    this.siren.connect(this.master);
    this.siren.connect(this.wet);
    so.start();
    lfo.start();
  }

  setVolume(v: number) {
    this.volume = v;
    if (this.c) this.master.gain.setTargetAtTime(v, this.c.currentTime, 0.05);
  }
  suspend(on: boolean) {
    if (!this.c) return;
    void (on ? this.c.suspend() : this.c.resume());
  }

  /** Output bus placed in the world; omit the position for UI sounds. */
  private bus(gain: number, at?: { x: number; z: number }, range = 34) {
    const c = this.c!;
    const g = c.createGain();
    if (at) {
      const dx = at.x - this.ear.x, dz = at.z - this.ear.z, d = Math.hypot(dx, dz);
      gain *= Math.pow(Math.max(0, 1 - d / range), 1.7);
      const right = -Math.cos(this.ear.yaw) * dx + Math.sin(this.ear.yaw) * dz;
      const p = c.createStereoPanner();
      p.pan.value = Math.max(-0.85, Math.min(0.85, right / (d + 1.5)));
      g.connect(p);
      p.connect(this.master);
      p.connect(this.wet);
    } else {
      g.connect(this.master);
      g.connect(this.wet);
    }
    g.gain.value = gain;
    return g;
  }

  private hiss(out: AudioNode, t: number, dur: number, vol: number, type: BiquadFilterType, f0: number, f1: number, q = 1, attack = 0.004) {
    const c = this.c!, s = c.createBufferSource(), f = c.createBiquadFilter(), g = c.createGain();
    s.buffer = this.noise;
    s.loop = true;
    f.type = type;
    f.Q.value = q;
    f.frequency.setValueAtTime(f0, t);
    f.frequency.exponentialRampToValueAtTime(Math.max(20, f1), t + dur);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(vol, t + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    s.connect(f).connect(g).connect(out);
    s.start(t, Math.random());
    s.stop(t + dur + 0.05);
  }
  private tone(out: AudioNode, t: number, dur: number, vol: number, type: OscillatorType, f0: number, f1: number, attack = 0.004) {
    const c = this.c!, o = c.createOscillator(), g = c.createGain();
    o.type = type;
    o.frequency.setValueAtTime(f0, t);
    o.frequency.exponentialRampToValueAtTime(Math.max(12, f1), t + dur);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(vol, t + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g).connect(out);
    o.start(t);
    o.stop(t + dur + 0.05);
    return o;
  }

  play(
    name: "step" | "mstep" | "jump" | "dive" | "land" | "thud" | "gate" | "slam" | "gateopen" | "pound" | "scream" | "taser" | "pickup" | "glass" | "deny" | "beep" | "grab" | "power" | "win" | "lunge",
    at?: { x: number; z: number },
    k = 1,
  ) {
    if (!this.c || this.c.state !== "running") return;
    const t = this.c.currentTime + 0.002;
    switch (name) {
      case "step": {
        const b = this.bus(0.3 * k);
        this.hiss(b, t, 0.07, 0.5, "bandpass", 900 + Math.random() * 500, 300, 1.2);
        this.tone(b, t, 0.07, 0.5, "sine", 120, 55);
        break;
      }
      case "mstep": {
        const b = this.bus(0.9 * k, at, 30);
        this.tone(b, t, 0.16, 0.9, "sine", 78, 34);
        this.hiss(b, t, 0.1, 0.35, "lowpass", 1400, 200);
        break;
      }
      case "jump": this.hiss(this.bus(0.18), t, 0.16, 0.6, "bandpass", 500, 1100, 1.4); break;
      case "dive": {
        const b = this.bus(0.42);
        this.hiss(b, t, 0.38, 0.8, "bandpass", 420, 1900, 1.1, 0.08);
        break;
      }
      case "land": {
        const b = this.bus(0.42 * k);
        this.tone(b, t, 0.14, 0.8, "sine", 110, 42);
        this.hiss(b, t, 0.32, 0.4, "bandpass", 1300, 500, 0.8);
        break;
      }
      case "thud": {
        const b = this.bus(0.95);
        this.tone(b, t, 0.42, 1, "sine", 96, 28);
        this.hiss(b, t, 0.3, 0.8, "lowpass", 900, 120);
        break;
      }
      case "gate": {
        const b = this.bus(0.6, at, 40);
        this.tone(b, t, 0.75, 0.35, "sawtooth", 130, 72, 0.03);
        this.hiss(b, t, 0.75, 0.6, "bandpass", 2600, 900, 3, 0.03);
        break;
      }
      case "slam": {
        const b = this.bus(1.15, at, 62);
        this.tone(b, t, 0.75, 1, "sine", 88, 25);
        this.hiss(b, t, 0.32, 1, "lowpass", 3600, 160);
        for (const f of [213, 341, 527, 811]) this.tone(b, t, 1.1, 0.1, "triangle", f, f * 0.985);
        break;
      }
      case "gateopen": {
        const b = this.bus(0.7, at, 48);
        for (let i = 0; i < 3; i++) this.tone(b, t + i * 0.13, 0.09, 0.22, "square", 640, 640);
        this.tone(b, t + 0.3, 1, 0.35, "sawtooth", 62, 128, 0.08);
        this.hiss(b, t + 0.3, 1, 0.5, "bandpass", 900, 2400, 3, 0.1);
        break;
      }
      case "pound": {
        const b = this.bus(1, at, 52);
        this.tone(b, t, 0.36, 1, "sine", 120, 36);
        this.hiss(b, t, 0.18, 0.8, "lowpass", 2600, 200);
        for (const f of [187, 293, 463]) this.tone(b, t, 0.6, 0.13, "triangle", f, f * 0.97);
        break;
      }
      case "scream": {
        const b = this.bus(0.62 * k, at, 85), c = this.c;
        const sh = c.createWaveShaper(), cv = new Float32Array(512);
        for (let i = 0; i < 512; i++) cv[i] = Math.tanh((i / 256 - 1) * 5);
        sh.curve = cv;
        const f = c.createBiquadFilter();
        f.type = "bandpass";
        f.frequency.setValueAtTime(900, t);
        f.frequency.linearRampToValueAtTime(2100, t + 0.35);
        f.frequency.linearRampToValueAtTime(1100, t + 1.7);
        f.Q.value = 0.8;
        sh.connect(f).connect(b);
        for (const [f0, f1] of [[310, 720], [327, 805], [463, 1010]]) {
          const o = c.createOscillator(), g = c.createGain(), l = c.createOscillator(), lg = c.createGain();
          o.type = "sawtooth";
          o.frequency.setValueAtTime(f0, t);
          o.frequency.exponentialRampToValueAtTime(f1, t + 0.3);
          o.frequency.exponentialRampToValueAtTime(f0 * 0.75, t + 1.75);
          l.frequency.value = 27 + Math.random() * 16;
          lg.gain.value = 75;
          l.connect(lg).connect(o.frequency);
          g.gain.setValueAtTime(0.0001, t);
          g.gain.linearRampToValueAtTime(0.32, t + 0.09);
          g.gain.setValueAtTime(0.32, t + 1);
          g.gain.exponentialRampToValueAtTime(0.0001, t + 1.8);
          o.connect(g).connect(sh);
          o.start(t); l.start(t); o.stop(t + 1.85); l.stop(t + 1.85);
        }
        this.hiss(b, t, 1.6, 0.55, "bandpass", 2200, 1300, 0.9, 0.12);
        break;
      }
      case "lunge": {
        const b = this.bus(0.7, at, 40);
        this.tone(b, t, 0.5, 0.5, "sawtooth", 190, 520, 0.05);
        this.hiss(b, t, 0.5, 0.7, "bandpass", 700, 2500, 1, 0.05);
        break;
      }
      case "grab": {
        const b = this.bus(0.9);
        for (const f of [55, 58.4, 220, 233, 311, 329]) this.tone(b, t, 1.3, 0.16, "sawtooth", f, f * 1.05);
        this.hiss(b, t, 0.3, 0.9, "lowpass", 5200, 260);
        break;
      }
      case "taser": {
        const b = this.bus(0.5);
        for (let i = 0; i < 22; i++) this.hiss(b, t + i * 0.034, 0.028, 0.9, "highpass", 2300, 4200);
        this.tone(b, t, 0.75, 0.22, "square", 92, 88);
        break;
      }
      case "pickup": {
        const b = this.bus(0.28);
        this.tone(b, t, 0.12, 0.5, "triangle", 520, 520);
        this.tone(b, t + 0.09, 0.22, 0.5, "triangle", 780, 780);
        break;
      }
      case "glass": {
        const b = this.bus(1, at, 70);
        this.hiss(b, t, 0.7, 1, "highpass", 1800, 5200);
        this.tone(b, t, 0.5, 0.9, "sine", 110, 30);
        for (let i = 0; i < 26; i++) this.tone(b, t + Math.random() * 0.9, 0.12, 0.12, "triangle", 2200 + Math.random() * 4600, 2000 + Math.random() * 3000);
        break;
      }
      case "deny": this.tone(this.bus(0.2), t, 0.14, 0.5, "square", 150, 120); break;
      case "beep": this.tone(this.bus(0.22 * k), t, 0.11, 0.6, "square", 880, 880); break;
      case "power": {
        const b = this.bus(0.9);
        this.tone(b, t, 1.7, 0.7, "sawtooth", 170, 22);
        this.tone(b, t, 0.3, 0.9, "sine", 70, 30);
        break;
      }
      case "win": {
        const b = this.bus(0.4);
        [262, 330, 392, 523].forEach((f, i) => this.tone(b, t + i * 0.13, 2.2, 0.22, "triangle", f, f, 0.05));
        break;
      }
    }
  }

  /** threat 0..1 drives the pulse, heartbeat and hum. */
  update(threat: number, siren: number) {
    if (!this.c || this.c.state !== "running") return;
    const now = this.c.currentTime;
    this.drone.gain.setTargetAtTime(0.13 + threat * 0.13, now, 0.4);
    this.siren.gain.setTargetAtTime(siren * 0.032, now, 0.3);
    if (this.nextBeat < now) this.nextBeat = now;
    while (this.nextBeat < now + 0.1) {
      const t = this.nextBeat, i = this.beat++ % 16;
      if (threat > 0.12) {
        const b = this.bus(0.5 * Math.min(1, threat * 1.3));
        if (i % 4 === 0) this.tone(b, t, 0.2, 1, "sine", 118, 38);
        if (i % 2 === 0) this.tone(b, t, 0.13, 0.25, "sawtooth", [55, 55, 58.3, 51.9][(this.beat >> 4) % 4], 50);
        if (threat > 0.55) this.hiss(b, t, 0.05, i % 4 === 2 ? 0.42 : 0.16, "highpass", 6200, 8000);
        if (threat > 0.7 && i === 0) for (const f of [622, 659, 698]) this.tone(b, t, 1.5, 0.05, "sawtooth", f, f * 1.02, 0.5);
      }
      this.nextBeat += 60 / 152 / 4;
    }
    if (threat > 0.2 && now > this.nextHeart) {
      const b = this.bus(0.6 * threat);
      this.tone(b, now, 0.13, 1, "sine", 62, 36);
      this.tone(b, now + 0.17, 0.15, 0.75, "sine", 54, 32);
      this.nextHeart = now + 1 - threat * 0.52;
    }
  }
}
