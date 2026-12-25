/* AutoFoley synth engine: explosions, impacts, wind and ambience from numbers alone.
 * Runs unchanged in Node (require) and in a browser (window.AutoFoley).
 * render(recipe) -> { sampleRate, channels: [Float32Array, ...], loop }
 * The same recipe always gives the same sound. Change the seed for a variation. */
(function (root) {
'use strict';
const ENGINE = '1.1.0';   // raise this whenever a change alters how any recipe sounds
const SR = 48000, TAU = Math.PI * 2;

/* ---------- recipe schema: the one list the UI, the CLI and the AI all read ---------- */
const p = (label, def, hint, min = 0, max = 1) => ({ label, def, hint, min, max });
const KINDS = {
  explosion: {
    label: 'Explosion', loop: false,
    params: {
      size: p('Size', .6, '0 grenade or firecracker, 1 huge detonation: longer, deeper'),
      distance: p('Distance', .1, '0 in your face, 1 far away: duller, softer attack, more echo'),
      punch: p('Punch', .6, 'strength of the initial crack and sub-bass thump'),
      brightness: p('Brightness', .5, 'how much high frequency the fireball has'),
      debris: p('Debris', .4, 'rubble and shrapnel falling afterwards'),
      fire: p('Fire', .25, 'burning crackle in the tail'),
      echo: p('Echo', .3, 'reflections from the surroundings')
    }
  },
  impact: {
    label: 'Bullet hit', loop: false,
    choices: { material: ['metal', 'stone', 'wood', 'dirt', 'glass', 'flesh', 'water', 'shield'] },
    params: {
      calibre: p('Calibre', .45, '0 pellet, 1 autocannon round: heavier and lower'),
      hardness: p('Sharpness', .6, 'how sharp the initial snap is'),
      ring: p('Ring', .5, 'how long the material resonates'),
      debris: p('Debris', .4, 'chips, shards, spray or splinters'),
      ricochet: p('Ricochet', 0, 'whining bullet flying off; 0 means none'),
      distance: p('Distance', .05, 'duller and softer when far'),
      echo: p('Echo', .15, 'room or canyon reflections')
    }
  },
  wind: {
    label: 'Wind', loop: true,
    params: {
      duration: p('Loop length (s)', 12, 'seconds before the loop repeats', 4, 30),
      strength: p('Strength', .5, '0 light breeze, 1 storm'),
      gusts: p('Gusts', .5, 'how much the wind rises and falls'),
      howl: p('Howl', .25, 'tonal whistling around buildings, cliffs or hulls'),
      rumble: p('Rumble', .4, 'low-frequency buffeting'),
      leaves: p('Leaves', .2, 'rustling foliage, grass or blown grit')
    }
  },
  ambience: {
    label: 'Ambience', loop: true,
    params: {
      duration: p('Loop length (s)', 16, 'seconds before the loop repeats', 4, 30),
      wind: p('Wind', .2, 'background air movement'),
      rain: p('Rain', 0, 'light drizzle to downpour'),
      stream: p('Stream', 0, 'running, bubbling water'),
      insects: p('Insects', 0, 'crickets at night'),
      birds: p('Birds', 0, 'occasional bird calls'),
      drips: p('Drips', 0, 'sparse water drops, as in a cave'),
      fire: p('Fire', 0, 'campfire crackle'),
      machinery: p('Machinery', 0, 'electrical hum, engines and vents'),
      drone: p('Drone', 0, 'dark evolving tone for space, dungeons or horror'),
      echo: p('Echo', .2, '0 open air, 1 cavern')
    }
  }
};

const PRESETS = [
  { name: 'Grenade', kind: 'explosion', seed: 11, params: { size: .3, distance: .05, punch: .85, brightness: .7, debris: .45, fire: .05, echo: .25 } },
  { name: 'Fuel tank', kind: 'explosion', seed: 5, params: { size: .65, distance: .1, punch: .5, brightness: .55, debris: .35, fire: .75, echo: .25 } },
  { name: 'Building collapse', kind: 'explosion', seed: 23, params: { size: .95, distance: .2, punch: .7, brightness: .35, debris: 1, fire: .15, echo: .4 } },
  { name: 'Distant artillery', kind: 'explosion', seed: 8, params: { size: .8, distance: .85, punch: .4, brightness: .3, debris: 0, fire: 0, echo: .75 } },
  { name: 'Metal plate', kind: 'impact', seed: 3, material: 'metal', params: { calibre: .45, hardness: .75, ring: .6, debris: .2, ricochet: 0, distance: 0, echo: .15 } },
  { name: 'Metal ricochet', kind: 'impact', seed: 14, material: 'metal', params: { calibre: .4, hardness: .8, ring: .35, debris: .15, ricochet: .8, distance: 0, echo: .25 } },
  { name: 'Concrete', kind: 'impact', seed: 7, material: 'stone', params: { calibre: .5, hardness: .7, ring: .3, debris: .75, ricochet: 0, distance: 0, echo: .15 } },
  { name: 'Wood', kind: 'impact', seed: 4, material: 'wood', params: { calibre: .45, hardness: .55, ring: .45, debris: .45, ricochet: 0, distance: 0, echo: .1 } },
  { name: 'Dirt', kind: 'impact', seed: 9, material: 'dirt', params: { calibre: .5, hardness: .3, ring: .2, debris: .7, ricochet: 0, distance: 0, echo: .05 } },
  { name: 'Glass', kind: 'impact', seed: 6, material: 'glass', params: { calibre: .35, hardness: .8, ring: .5, debris: .95, ricochet: 0, distance: 0, echo: .15 } },
  { name: 'Body', kind: 'impact', seed: 2, material: 'flesh', params: { calibre: .5, hardness: .35, ring: .2, debris: .4, ricochet: 0, distance: 0, echo: .05 } },
  { name: 'Water', kind: 'impact', seed: 12, material: 'water', params: { calibre: .5, hardness: .4, ring: .4, debris: .7, ricochet: 0, distance: 0, echo: .05 } },
  { name: 'Energy shield', kind: 'impact', seed: 21, material: 'shield', params: { calibre: .6, hardness: .5, ring: .7, debris: .4, ricochet: 0, distance: 0, echo: .3 } },
  { name: 'Light breeze', kind: 'wind', seed: 31, params: { duration: 12, strength: .2, gusts: .4, howl: 0, rumble: .15, leaves: .45 } },
  { name: 'Mountain wind', kind: 'wind', seed: 32, params: { duration: 14, strength: .6, gusts: .7, howl: .5, rumble: .5, leaves: 0 } },
  { name: 'Storm', kind: 'wind', seed: 33, params: { duration: 16, strength: 1, gusts: .8, howl: .35, rumble: .9, leaves: .35 } },
  { name: 'Forest day', kind: 'ambience', seed: 41, params: { duration: 18, wind: .3, birds: .65, stream: .2, echo: .15 } },
  { name: 'Summer night', kind: 'ambience', seed: 42, params: { duration: 16, wind: .15, insects: .7, echo: .1 } },
  { name: 'Rain', kind: 'ambience', seed: 43, params: { duration: 14, wind: .15, rain: .65, echo: .1 } },
  { name: 'Cave', kind: 'ambience', seed: 44, params: { duration: 20, wind: .2, drips: .6, drone: .25, echo: .9 } },
  { name: 'Campfire', kind: 'ambience', seed: 45, params: { duration: 14, wind: .1, fire: .75, insects: .2, echo: .05 } },
  { name: 'Engine room', kind: 'ambience', seed: 46, params: { duration: 12, wind: 0, machinery: .8, echo: .45 } },
  { name: 'Deep space', kind: 'ambience', seed: 47, params: { duration: 24, wind: 0, machinery: .12, drone: .85, echo: .7 } }
];

/* ---------- helpers ---------- */
const clamp = (v, a, b) => v < a ? a : v > b ? b : v;
const lerp = (a, b, t) => a + (b - a) * t;
const xlerp = (a, b, t) => a * Math.pow(b / a, t);           // musical / exponential blend
function rng(seed) {
  let a = seed >>> 0;
  const r = () => {
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  r.range = (lo, hi) => lo + (hi - lo) * r();
  r.pick = a => a[Math.floor(r() * a.length)];
  return r;
}
const buf = n => new Float32Array(n);
function white(n, r) { const x = buf(n); for (let i = 0; i < n; i++) x[i] = r() * 2 - 1; return x; }

/* Two-pole state-variable filter whose cutoff may move. fc: number or (i)=>Hz.
 * With wrap > 0 the input is treated as circular and the filter is run in on its end,
 * which makes the output join up with itself exactly. */
function svf(x, mode, fc, q, wrap = 0) {
  const n = x.length, y = buf(n), dyn = typeof fc === 'function', k = 1 / q;
  let s1 = 0, s2 = 0, a1 = 0, a2 = 0, a3 = 0;
  const set = f => { const g = Math.tan(Math.PI * clamp(f, 8, SR * .45) / SR); a1 = 1 / (1 + g * (g + k)); a2 = g * a1; a3 = g * a2; };
  if (!dyn) set(fc);
  for (let i = -wrap; i < n; i++) {
    const j = i < 0 ? i + n : i;
    if (dyn && (i & 15) === 0) set(fc(j));
    if (dyn && i === -wrap) set(fc(j));
    const v3 = x[j] - s2, v1 = a1 * s1 + a2 * v3, v2 = s2 + a2 * s1 + a3 * v3;
    s1 = 2 * v1 - s1; s2 = 2 * v2 - s2;
    if (i >= 0) y[i] = mode === 'lp' ? v2 : mode === 'bp' ? v1 * k : x[j] - k * v1 - v2;
  }
  return y;
}
function pink(n, r, wrap = 0) {
  const w = white(n, r), y = buf(n); let a = 0, b = 0, c = 0;
  for (let i = -wrap; i < n; i++) {
    const v = w[i < 0 ? i + n : i];
    a = .99765 * a + v * .0990460; b = .963 * b + v * .2965164; c = .57 * c + v * 1.0526913;
    if (i >= 0) y[i] = (a + b + c + v * .1848) * .25;
  }
  return y;
}
function brown(n, r, wrap = 0) {
  const w = white(n, r), y = buf(n); let a = 0;
  for (let i = -wrap; i < n; i++) { a = a * .996 + w[i < 0 ? i + n : i] * .06; if (i >= 0) y[i] = a; }
  return y;
}
/* Smooth random curve in 0..1, about `rate` turns a second, periodic over n samples. */
function drift(n, rate, r) {
  const k = Math.max(3, Math.round(n / SR * rate)), pts = Array.from({ length: k }, () => r());
  return i => {
    const u = (((i % n) + n) % n) / n * k, a = Math.floor(u), f = u - a, s = f * f * (3 - 2 * f);
    return lerp(pts[a % k], pts[(a + 1) % k], s);
  };
}
class Mix {
  constructor(n, channels, loop) { this.n = n; this.loop = loop; this.ch = Array.from({ length: channels }, () => buf(n)); }
  /* add a signal to every channel, panned -1..1 with constant power */
  add(x, gain = 1, at = 0, pan = 0) {
    const C = this.ch.length, n = this.n;
    for (let c = 0; c < C; c++) {
      const g = gain * (C === 1 ? 1 : Math.SQRT2 * Math.cos((pan * (c ? -1 : 1) + 1) * Math.PI / 4)), o = this.ch[c];
      for (let i = 0; i < x.length; i++) {
        let j = at + i;
        if (j >= n) { if (!this.loop) break; j %= n; }
        o[j] += x[i] * g;
      }
    }
  }
  /* add a separately generated signal per channel, for wide noise beds */
  wide(make, gain = 1) { this.ch.forEach((o, c) => { const x = make(c); for (let i = 0; i < this.n; i++) o[i] += x[i] * gain; }); }
  each(fn) { this.ch = this.ch.map(fn); }
}
function env(x, attack, decay, curve = 1) {
  const a = Math.max(1, attack * SR);
  for (let i = 0; i < x.length; i++) {
    const t = i / SR;
    x[i] *= Math.min(1, i / a) * Math.exp(-Math.pow(t / decay, curve));
  }
  return x;
}
function declick(x, tail = .004) {
  const m = Math.min(x.length, Math.round(tail * SR));
  for (let i = 0; i < m; i++) x[x.length - 1 - i] *= i / m;
  return x;
}
function modes(dur, list) {                       // list: [freq, decay seconds, gain, phase]
  const n = Math.round(dur * SR), y = buf(n);
  for (const [f, d, g, ph = 0] of list) {
    if (f > SR * .45) continue;
    const w = TAU * f / SR, k = Math.exp(-1 / (d * SR)); let e = g;
    const m = Math.min(n, Math.ceil(d * SR * 9));
    for (let i = 0; i < m; i++) { y[i] += Math.sin(w * i + ph) * e; e *= k; }
  }
  return declick(y);
}
function sweep(dur, f0, f1, tau, decay, attack = .001) { // sine whose pitch falls (or rises) from f0 to f1
  const n = Math.round(dur * SR), y = buf(n); let ph = 0;
  for (let i = 0; i < n; i++) {
    const t = i / SR; ph += TAU * (f1 + (f0 - f1) * Math.exp(-t / tau)) / SR;
    y[i] = Math.sin(ph) * Math.min(1, t / attack) * Math.exp(-t / decay);
  }
  return declick(y);
}
function burst(dur, r, mode, fc, q, attack, decay) { return declick(env(svf(white(Math.round(dur * SR), r), mode, fc, q), attack, decay)); }
function drive(x, amt) { const g = 1 + amt, k = 1 / Math.tanh(g); for (let i = 0; i < x.length; i++) x[i] = Math.tanh(x[i] * g) * k; return x; }
function peak(chs) { let m = 0; for (const c of chs) for (let i = 0; i < c.length; i++) { const v = Math.abs(c[i]); if (v > m) m = v; } return m; }
function rms(chs) { let s = 0, n = 0; for (const c of chs) { for (let i = 0; i < c.length; i++) s += c[i] * c[i]; n += c.length; } return Math.sqrt(s / n); }

/* Feedback-delay reverb. size 0..1. Circular when the mix loops. */
function reverb(mix, wet, size, damp = .35) {
  if (wet <= .001) return;
  const base = [1423, 1777, 2137, 2503, 2843, 3181, 3547, 3911], N = 8, C = mix.ch.length, n = mix.n;
  const len = base.map(b => Math.round(b * lerp(.35, 1.75, size))), rt = lerp(.25, 4.5, size * size * .7 + size * .3);
  const g = len.map(l => Math.pow(10, -3 * l / SR / rt));
  const line = len.map(l => buf(l)), pos = new Int32Array(N), lp = new Float64Array(N), v = new Float64Array(N);
  const out = mix.ch.map(() => buf(n)), pre = Math.round(lerp(.004, .035, size) * SR);
  const run = mix.loop ? Math.min(n, Math.round(rt * 1.2 * SR)) : 0;
  let hp = 0;
  for (let i = -run; i < n; i++) {
    let j = i - pre, x = 0;
    if (mix.loop) j = ((j % n) + n) % n;
    if (j >= 0) for (let c = 0; c < C; c++) x += mix.ch[c][j];
    x /= C; hp += .012 * (x - hp); x -= hp;                      // keep sub-bass out of the tail
    let sum = 0;
    for (let k = 0; k < N; k++) { const s = line[k][pos[k]]; lp[k] += (1 - damp) * (s - lp[k]); v[k] = lp[k]; sum += v[k]; }
    sum *= 2 / N;
    for (let k = 0; k < N; k++) {
      line[k][pos[k]] = (v[k] - sum) * g[k] + (k & 1 ? -x : x);
      if (++pos[k] >= len[k]) pos[k] = 0;
    }
    if (i >= 0) for (let c = 0; c < C; c++) {
      out[c][i] = C === 1 ? (v[0] + v[1] + v[2] + v[3]) * .3 : c ? (v[1] + v[3] - v[5] + v[7]) * .3 : (v[0] + v[2] - v[4] + v[6]) * .3;
    }
  }
  for (let c = 0; c < C; c++) for (let i = 0; i < n; i++) mix.ch[c][i] = mix.ch[c][i] * (1 - wet * .35) + out[c][i] * wet;
}

/* ---------- explosion ---------- */
function explosion(P, r, C) {
  const { size, distance: far, punch, brightness, debris, fire, echo } = P;
  const tail = lerp(.5, 2.6, size), dur = lerp(1.2, 5, size) + echo * 1.6 + debris * .8 + fire * 1.2;
  const n = Math.round(dur * SR), m = new Mix(n, C, false), near = 1 - far;

  // Supersonic crack: a few milliseconds, only when close
  const crack = burst(.09, r, 'hp', 900, .7, .0002, lerp(.006, .016, size));
  m.add(drive(crack, 3), .75 * punch * near * near * 1.3);

  // Fireball: noise whose cutoff collapses as the gas cools
  const top = xlerp(900, 11000, brightness) * lerp(1, .25, far), low = lerp(420, 260, size) * lerp(1, .5, far), tc = lerp(.06, .3, size);
  const flutter = drift(n, 14, r);
  m.wide(() => {
    const src = pink(n, r), rough = white(n, r);
    for (let i = 0; i < n; i++) src[i] = src[i] * 1.6 + rough[i] * .25;
    const y = svf(src, 'lp', i => low + (top - low) * Math.exp(-i / SR / tc), .8);
    const atk = lerp(.0015, .03, far) * SR;
    for (let i = 0; i < n; i++) {
      const t = i / SR;
      const e = .72 * Math.exp(-t / (tail * .11)) + .28 * Math.exp(-t / (tail * .42));
      y[i] *= Math.min(1, i / atk) * e * lerp(.65, 1.2, flutter(i));
    }
    return drive(svf(y, 'hp', 70, .6), 3.2 * (.4 + punch));
  }, 1);

  // Sub-bass pressure wave
  const f1 = lerp(64, 37, size);
  m.add(drive(sweep(Math.min(dur, tail * 1.6), f1 * 3.6, f1, .05 + size * .05, tail * .24, .002 + far * .02), 1.2), (.22 + .4 * punch) * lerp(1, .8, far));

  // Rolling rumble: lumpy low noise that outlasts the blast
  const lump = drift(n, 5, r), roll = drift(n, 1.6, r);
  m.wide(() => {
    const y = svf(brown(n, r), 'bp', lerp(260, 150, size), .5);
    for (let i = 0; i < n; i++) { const t = i / SR; y[i] *= (1 - Math.exp(-t / .07)) * Math.exp(-t / (tail * .75)) * (.25 + lump(i) * lump(i) + .5 * roll(i)); }
    return y;
  }, lerp(1.6, 3.2, size));

  // Falling debris: many small resonant knocks, thick at first, thinning out
  const pieces = Math.round(debris * lerp(35, 170, size)), span = lerp(.5, 2.2, size);
  for (let k = 0; k < pieces; k++) {
    const at = .09 + -Math.log(1 - r() * .98) * span * .38, big = Math.pow(r(), 2.2), f = xlerp(2600, 210, big) * r.range(.8, 1.25);
    const d = lerp(.006, .035, big), g = lerp(.05, .3, big) * r.range(.4, 1) * Math.exp(-at / (span * 1.3));
    const x = modes(d * 8, [[f, d, 1], [f * r.range(1.5, 1.9), d * .6, .6], [f * r.range(2.3, 3.1), d * .4, .35]]);
    m.add(x, g * near, Math.round(at * SR), r.range(-.8, .8));
    m.add(burst(d * 5, r, 'bp', f * 1.8, .8, .0004, d), g * 1.5 * near, Math.round(at * SR), r.range(-.8, .8));
  }
  if (fire > .01) crackle(m, r, fire, t => (1 - Math.exp(-t / .25)) * Math.exp(-t / (dur * .38)), .55 * near);

  if (far > .02) m.each(x => svf(svf(x, 'lp', xlerp(18000, 420, far), .7), 'lp', xlerp(20000, 900, far), .7));
  // Outdoor slap-back, then diffuse tail
  if (echo > .05) {
    const dry = m.ch.map(x => svf(x, 'lp', 1400, .7));
    for (const [t, g] of [[.13, .3], [.29, .22], [.47, .15]]) {
      const o = Math.round(t * lerp(.7, 1.6, size) * r.range(.9, 1.1) * SR);
      m.ch.forEach((x, c) => { for (let i = n - 1; i >= o; i--) x[i] += dry[c][i - o] * g * echo; });
    }
  }
  m.each(x => svf(x, 'hp', 32, .7));                               // nothing below this is audible, it only eats headroom
  reverb(m, .75 * echo, lerp(.35, .95, echo), .5);
  return m;
}
function crackle(m, r, amt, shape, gain) {
  const secs = m.n / SR, count = Math.round(secs * lerp(6, 60, amt));
  for (let k = 0; k < count; k++) {
    const at = r() * secs, e = shape(at); if (r() > e * 1.3) continue;
    const big = Math.pow(r(), 5), d = lerp(.0012, .009, big), f = xlerp(6500, 900, big) * r.range(.7, 1.3), pan = r.range(-.7, .7);
    m.add(burst(d * 8, r, 'bp', f, 1.4, .0001, d), gain * lerp(.12, 1, big) * r.range(.4, 1), Math.round(at * SR), pan);
    if (r() < .25) for (let j = 0, t = at; j < 5; j++) {        // little run of snaps
      t += r.range(.004, .03);
      m.add(burst(.012, r, 'bp', f * r.range(.8, 1.4), 1.6, .0001, .0014), gain * .14 * r(), Math.round(t * SR), pan);
    }
  }
}

/* ---------- impacts ---------- */
const MATERIAL = {
  //        base Hz, mode ratios, decay s, ring gain, noise [mode, Hz, q, decay], noise gain, thud gain
  metal:  { f: 620, ratio: [1, 1.59, 2.14, 2.83, 3.46, 4.27, 5.4, 6.9], d: .34, tilt: .8, ring: .42, noise: ['hp', 2400, .7, .010], ng: .7, thud: .45 },
  stone:  { f: 950, ratio: [1, 1.37, 1.93, 2.71], d: .016, tilt: .7, ring: .4, noise: ['bp', 2300, .5, .028], ng: 1.3, thud: .7 },
  wood:   { f: 260, ratio: [1, 1.71, 2.46, 3.61, 5.2], d: .045, tilt: .62, ring: .75, noise: ['bp', 1500, .6, .014], ng: .85, thud: .75 },
  dirt:   { f: 120, ratio: [1, 1.6], d: .03, tilt: .5, ring: .3, noise: ['lp', 1300, .6, .045], ng: 1.5, thud: 1 },
  glass:  { f: 2300, ratio: [1, 1.32, 1.83, 2.41, 3.02, 3.9], d: .075, tilt: .85, ring: .35, noise: ['hp', 3800, .7, .018], ng: .9, thud: .2 },
  flesh:  { f: 105, ratio: [1, 1.45], d: .035, tilt: .5, ring: .35, noise: ['lp', 850, .8, .030], ng: 1.3, thud: 1.1 },
  water:  { f: 330, ratio: [1], d: .05, tilt: .5, ring: .15, noise: ['bp', 1500, .5, .070], ng: 1.1, thud: .55 },
  shield: { f: 340, ratio: [1, 1.5, 2.02, 2.98, 4.1], d: .3, tilt: .7, ring: .4, noise: ['bp', 3200, .8, .05], ng: .5, thud: .7 }
};
function impact(P, r, C, material) {
  const M = MATERIAL[material] || MATERIAL.metal, { calibre: cal, hardness, ring, debris, ricochet, distance: far, echo } = P;
  const scale = xlerp(1.6, .5, cal) * r.range(.9, 1.12), decay = M.d * xlerp(.35, 2.6, ring) * lerp(.7, 1.5, cal);
  const dur = clamp(.35 + decay * 6 + debris * .7 + (ricochet > .02 ? .9 : 0) + echo * 1.5, .4, 5);
  const m = new Mix(Math.round(dur * SR), C, false);

  // Contact snap
  m.add(drive(burst(.03, r, 'hp', lerp(900, 3200, hardness), .7, .0001, lerp(.0045, .0014, hardness)), 2), hardness * .8);
  // Surface breaking up
  const [nm, nf, nq, nd] = M.noise;
  m.add(drive(burst(nd * 9, r, nm, clamp(nf * lerp(1.25, .75, cal) * r.range(.88, 1.14), 60, 12000), nq, .0004, nd * lerp(.7, 1.6, cal)), 1.5), M.ng * .7);
  // Body thump
  m.add(sweep(.4, 210 * scale, 62 * scale, .014, lerp(.022, .075, cal), .0008), M.thud * lerp(.45, 1.15, cal));
  // Material resonance: each hit strikes a slightly different spot
  const list = [];
  M.ratio.forEach((q, i) => {
    const f = M.f * scale * q * r.range(.97, 1.03), g = Math.pow(M.tilt, i) * r.range(.35, 1), d = decay / (1 + i * .45);
    list.push([f, d, g, r() * TAU]);
    if (material === 'metal' || material === 'glass') list.push([f * r.range(1.003, 1.012), d * .9, g * .6, r() * TAU]);
  });
  const body = env(modes(Math.min(dur, decay * 8 + .02), list), .0004, 1e9);
  if (material === 'shield') {                                     // electric shimmer over a falling tone
    const w = drift(body.length, 30, r);
    for (let i = 0; i < body.length; i++) body[i] *= .6 + .4 * Math.sin(TAU * 47 * i / SR) * w(i);
    m.add(sweep(Math.min(dur, .7), 1500 * scale, 180 * scale, .09, .16 * (.6 + ring), .002), .35);
    const z = burst(.5, r, 'bp', i => 5200 * Math.exp(-i / SR / .25) + 700, 3, .004, .13 * (.5 + ring));
    for (let i = 0; i < z.length; i++) z[i] *= Math.sin(TAU * 90 * i / SR) > 0 ? 1 : .25;
    m.add(z, .7);
  }
  m.add(body, M.ring * lerp(.6, 1.35, ring));
  scatter(m, r, material, debris, cal);
  if (ricochet > .02) whine(m, r, ricochet);
  if (far > .02) m.each(x => svf(x, 'lp', xlerp(19000, 700, far), .7));
  reverb(m, .7 * echo, lerp(.12, .8, echo), .35);
  return m;
}
function scatter(m, r, material, amt, cal) {
  if (amt < .02) return;
  const put = (x, g, t, w = .7) => m.add(x, g, Math.round(t * SR), r.range(-w, w));
  const late = s => .012 - Math.log(1 - r() * .97) * s;
  if (material === 'dirt' || material === 'flesh') {
    const wet = material === 'flesh', n = Math.round(amt * (wet ? 16 : 90));
    put(burst(.4, r, 'bp', wet ? 620 : 1900, .5, .012, wet ? .035 : .085), amt * (wet ? .55 : .5), .008, .1);
    for (let k = 0; k < n; k++) {
      const t = late(wet ? .03 : .12);
      put(wet ? sweep(.03, r.range(260, 520), r.range(500, 1100), .012, .007) : burst(.012, r, 'bp', r.range(1200, 5200), 1.2, .0002, .0018), r.range(.05, .2) * (wet ? .9 : 1.2), t);
    }
  } else if (material === 'water') {
    put(burst(.6, r, 'hp', 1700, .6, .02, .11), amt * .4, .01, .2);
    for (let k = 0, n = Math.round(10 + amt * 45); k < n; k++) bubble(m, r, late(.16), r.range(420, 2100), r.range(.06, .24));
  } else if (material !== 'shield') {
    const spec = { metal: [14, 2600, 7800, .018, .1], stone: [60, 1400, 5200, .0035, .13], wood: [22, 700, 2600, .006, .06], glass: [110, 3000, 10500, .032, .17] }[material];
    const n = Math.round(spec[0] * amt * lerp(.7, 1.4, cal));
    for (let k = 0; k < n; k++) {
      const t = late(spec[4]), f = xlerp(spec[1], spec[2], r()), d = spec[3] * r.range(.5, 1.5), g = r.range(.06, .26) * Math.exp(-t * 2.4);
      put(modes(d * 8, [[f, d, 1], [f * r.range(1.35, 1.7), d * .7, .6], [f * r.range(2, 2.6), d * .5, .3]]), g, t);
      if (material !== 'glass') put(burst(.01, r, 'bp', f, 1, .0001, .0016), g * 1.6, t);
    }
  }
}
function whine(m, r, amt) {                                         // tumbling bullet: falling, fluttering tone
  const len = r.range(.55, .9), n = Math.round(len * SR), y = buf(n), nz = svf(white(n, r), 'bp', i => 5200 * Math.exp(-i / SR * 1.7), 5);
  const f0 = r.range(2900, 4600), f1 = r.range(900, 1500), spin = r.range(34, 70); let ph = 0;
  for (let i = 0; i < n; i++) {
    const t = i / SR, u = t / len, s = Math.sin(TAU * spin * t * (1 - u * .35));
    ph += TAU * (f1 + (f0 - f1) * Math.pow(1 - u, 1.7)) * (1 + .035 * s) / SR;
    const e = Math.min(1, t / .015) * Math.pow(1 - u, 1.8) * (.55 + .45 * s);
    y[i] = (Math.sin(ph) * .5 + Math.sin(ph * 2.01) * .14 + nz[i] * 1.3) * e;
  }
  const dir = r() < .5 ? -1 : 1;                                    // fly off to one side
  const L = y.slice(), R = y.slice();
  if (m.ch.length === 2) for (let i = 0; i < n; i++) { const a = (dir * i / n * .8 + 1) * Math.PI / 4; L[i] *= 1.4 * Math.cos(a); R[i] *= 1.4 * Math.sin(a); }
  const at = Math.round(.012 * SR);
  [L, R].slice(0, m.ch.length).forEach((x, c) => { for (let i = 0; i < n && at + i < m.n; i++) m.ch[c][at + i] += x[i] * amt * .75; });
}
function bubble(m, r, t, f, g, pan = r.range(-.8, .8)) {            // a drop: sine that rises as the bubble closes
  const d = clamp(14 / f, .004, .05);
  m.add(sweep(d * 7, f, f * r.range(1.15, 1.9), d * 3, d, .0008), g, Math.round(t * SR), pan);
}

/* ---------- wind ---------- */
function windInto(m, r, P, gain = 1) {
  const { strength, gusts, howl, rumble, leaves } = P, n = m.n, W = Math.min(n, SR);
  const slow = drift(n, .22, r), mid = drift(n, .75, r), quick = drift(n, 3.2, r);
  const force = i => clamp(strength * lerp(1, .25 + 1.35 * (.62 * slow(i) + .38 * mid(i)) + .1 * (quick(i) - .5), gusts), 0, 1.25);
  const grid = buf(Math.ceil(n / 64) + 2); for (let i = 0; i < grid.length; i++) grid[i] = force(Math.min(i * 64, n));
  const F = i => { const u = i / 64, a = u | 0; return grid[a] + (grid[a + 1] - grid[a]) * (u - a); };
  const tones = howl > .01 ? [0, 1, 2].map(k => ({ f: r.range(1, 1.18) * [310, 520, 860][k], g: [1, .7, .4][k], wob: drift(n, .9, r), on: drift(n, .35, r) })) : [];
  m.wide(c => {
    const src = pink(n, r, W), y = buf(n);
    const air = svf(src, 'bp', i => 180 + 620 * F(i), .45, W), hiss = svf(src, 'bp', i => 900 + 2600 * F(i), .5, W);
    for (let i = 0; i < n; i++) { const f = F(i); y[i] = air[i] * (.12 + f) * 1.5 + hiss[i] * f * f * .55; }
    if (rumble > .01) {
      const lo = svf(brown(n, r, W), 'lp', 95, .8, W), buffet = drift(n, 7, r);
      for (let i = 0; i < n; i++) { const f = F(i); y[i] += lo[i] * rumble * f * (.4 + 1.4 * buffet(i) * buffet(i)) * 2.4; }
    }
    for (const t of tones) {
      const x = svf(svf(src, 'bp', i => t.f * (.72 + .55 * F(i) + .1 * t.wob(i)), 16, W), 'bp', i => t.f * (.72 + .55 * F(i) + .1 * t.wob(i)), 9, W);
      for (let i = 0; i < n; i++) { const f = F(i); y[i] += x[i] * howl * t.g * f * (.2 + t.on(i)) * 6.5; }
    }
    if (leaves > .01) {
      const hp = svf(white(n, r), 'bp', 4300, .45, W), fl = drift(n, 19, r), fl2 = drift(n, 43, r);
      for (let i = 0; i < n; i++) { const f = F(i); y[i] += hp[i] * leaves * f * (.12 + 1.5 * fl(i) * fl2(i)) * .75; }
    }
    return y;
  }, gain);
}

/* ---------- ambience ---------- */
function ambience(P, r, C) {
  const n = Math.round(P.duration * SR), secs = P.duration, W = Math.min(n, SR), m = new Mix(n, C, true);
  const fit = f => Math.max(1, Math.round(f * secs)) / secs;        // whole number of cycles, so tones loop
  if (P.wind > .01) windInto(m, r, { strength: .25 + .5 * P.wind, gusts: .55, howl: 0, rumble: .3, leaves: P.birds > .1 ? .25 : 0 }, .9 * P.wind);
  if (P.rain > .01) {
    const swell = drift(n, .3, r);
    m.wide(() => {
      const a = svf(white(n, r), 'bp', lerp(5200, 3000, P.rain), .35, W), b = svf(pink(n, r, W), 'bp', 700, .5, W);
      for (let i = 0; i < n; i++) a[i] = (a[i] * .2 + b[i] * .22 * P.rain) * lerp(.85, 1.1, swell(i));
      return a;
    }, .25 + P.rain * .8);
    const drops = Math.round(secs * lerp(25, 190, P.rain));
    for (let k = 0; k < drops; k++) {
      const t = r() * secs, g = Math.pow(r(), 3);
      if (r() < .22) bubble(m, r, t, r.range(900, 3400), .02 + .11 * g);
      else m.add(burst(.014, r, 'bp', r.range(1800, 7500), 1.1, .0002, r.range(.0008, .003)), .05 + .3 * g, Math.round(t * SR), r.range(-1, 1));
    }
  }
  if (P.stream > .01) {
    const w = drift(n, 2.2, r);
    m.wide(() => { const x = svf(pink(n, r, W), 'bp', i => 650 + 500 * w(i), .6, W); return x; }, .3 * P.stream);
    for (let k = 0, c = Math.round(secs * lerp(60, 170, P.stream)); k < c; k++) bubble(m, r, r() * secs, xlerp(330, 1900, r()), (.02 + .12 * Math.pow(r(), 2)) * P.stream);
  }
  if (P.insects > .01) for (let k = 0, c = 2 + Math.round(P.insects * 5); k < c; k++) {
    const f = r.range(3900, 5100), pulses = r.pick([3, 3, 4]), gap = r.range(.026, .034), count = Math.round(secs / r.range(.5, .95)), every = secs / count, off = r() * every;
    const pan = r.range(-.95, .95), g = P.insects * xlerp(.02, .17, r()), hush = drift(n, .25, r);
    const pl = Math.round(gap * .62 * SR), one = buf(pl);
    for (let i = 0; i < pl; i++) one[i] = (Math.sin(TAU * f * i / SR) + .12 * Math.sin(TAU * 2 * f * i / SR)) * Math.pow(Math.sin(Math.PI * i / pl), 1.3);
    for (let j = 0; j < count; j++) {
      const at = (off + j * every + r.range(0, .02)) % secs, lv = clamp(hush(Math.round(at * SR)) * 2 - .3, 0, 1);
      for (let q = 0; q < pulses; q++) m.add(one, g * lv * (.6 + .4 * q / pulses), Math.round((at + q * gap) * SR) % n, pan);
    }
  }
  if (P.birds > .01) for (let k = 0, c = 2 + Math.round(P.birds * 3); k < c; k++) {
    const base = r.range(2300, 4600), pan = r.range(-.95, .95), g = xlerp(.04, .26, r()) * (.5 + P.birds * .5);
    const notes = Array.from({ length: 2 + Math.floor(r() * 4) }, () => ({ f: base * r.range(.8, 1.3), to: r.range(.72, 1.35), d: r.range(.05, .17), rest: r.range(.03, .11), trill: r() < .3 ? r.range(24, 42) : 0 }));
    for (let s = 0, S = Math.max(1, Math.round(secs * P.birds * r.range(.1, .24))); s < S; s++) {
      let t = r() * secs;
      for (const q of notes) {
        const L = Math.round(q.d * SR), x = buf(L); let ph = 0; const wob = r.range(.98, 1.02);
        for (let i = 0; i < L; i++) {
          const u = i / L; ph += TAU * q.f * wob * lerp(1, q.to, u * u * (3 - 2 * u)) * (1 + (q.trill ? .07 * Math.sin(TAU * q.trill * i / SR) : 0)) / SR;
          x[i] = (Math.sin(ph) + .1 * Math.sin(2 * ph)) * Math.pow(Math.sin(Math.PI * u), .8);
        }
        m.add(x, g, Math.round(t * SR) % n, pan); t += q.d + q.rest;
      }
    }
  }
  if (P.drips > .01) for (let k = 0, c = Math.max(2, Math.round(secs * lerp(.4, 2.6, P.drips))); k < c; k++) {
    const t = r() * secs, f = xlerp(520, 1900, r()), g = r.range(.12, .5) * (.4 + .6 * P.drips), pan = r.range(-.9, .9);
    m.add(burst(.012, r, 'bp', 3600, 1, .0002, .0012), g * .35, Math.round(t * SR), pan);
    m.add(sweep(.16, f, f * r.range(1.25, 1.7), .04, .022, .001), g, Math.round((t + .012) * SR) % n, pan);
  }
  if (P.fire > .01) {
    const lick = drift(n, 5, r);
    m.wide(() => { const x = svf(brown(n, r, W), 'bp', 280, .5, W), h = svf(pink(n, r, W), 'bp', 1100, .5, W); for (let i = 0; i < n; i++) x[i] = (x[i] * 1.5 + h[i] * .3) * (.35 + lick(i)); return x; }, .3 * P.fire);
    crackle(m, r, P.fire, () => 1, .75 * P.fire);
  }
  if (P.machinery > .01) {
    const f0 = r.range(46, 62), wob = [0, 1, 2].map(() => drift(n, .8, r));
    m.wide(c => {
      const y = buf(n), H = [1, 2, 3, 4, 5, 6, 8, 10, 12].map((h, i) => ({ w: TAU * fit(f0 * h + (c ? .25 : 0) + (i % 3) * .12), g: [.7, 1, .5, .55, .25, .3, .16, .1, .07][i] * r.range(.7, 1.2), ph: r() * TAU, v: wob[i % 3] }));
      for (const h of H) for (let i = 0; i < n; i++) y[i] += Math.sin(h.w * i / SR + h.ph) * h.g * (.75 + .5 * h.v(i));
      const vent = svf(pink(n, r, W), 'bp', 480, .5, W), throb = TAU * fit(7.3);
      for (let i = 0; i < n; i++) y[i] = y[i] * .16 * (1 + .22 * Math.sin(throb * i / SR)) + vent[i] * .75;
      return y;
    }, .7 * P.machinery);
  }
  if (P.drone > .01) {
    const root = r.range(41, 58), set = r.pick([[1, 1.5, 2, 2.997, 4.02, 5.04], [1, 1.498, 2.378, 3, 4.757, 6.02], [1, 1.335, 2, 2.67, 4.01, 5.61]]);
    const vs = set.map((q, i) => ({ q, g: Math.pow(.66, i), a: drift(n, .16 + i * .05, r) }));
    m.wide(c => {
      const y = buf(n);
      for (const v of vs) for (const det of [-.22, .27]) {
        const w = TAU * fit(root * v.q + det * (c ? 1.3 : 1)), ph = r() * TAU;
        for (let i = 0; i < n; i++) { const a = v.a(i); y[i] += Math.sin(w * i / SR + ph) * v.g * a * a; }
      }
      const sweepC = drift(n, .2, r), air = svf(brown(n, r, W), 'bp', i => xlerp(90, 900, sweepC(i)), 1.6, W);
      for (let i = 0; i < n; i++) y[i] = y[i] * .33 + air[i] * .55;
      return y;
    }, .8 * P.drone);
  }
  reverb(m, .8 * P.echo, P.echo, .3);
  return m;
}

/* ---------- public API ---------- */
/* Loops go to -21 dB average with a soft ceiling, one-shots to -1 dB peak; db shifts that. */
function level(ch, loop, db) {
  const k = Math.pow(10, db / 20), g = loop ? Math.pow(10, -21 / 20) / (rms(ch) || 1) * k : .89 / (peak(ch) || 1) * k;
  for (const x of ch) for (let i = 0; i < x.length; i++) {
    const v = x[i] * g, a = Math.abs(v); x[i] = a < .6 || !loop ? v : Math.sign(v) * (.6 + .29 * Math.tanh((a - .6) / .29));
  }
  return ch;
}
function normalise(recipe) {                                        // fill gaps, clamp, drop anything unknown
  const src = recipe && typeof recipe === 'object' ? recipe : {}, kind = Object.hasOwn(KINDS, src.kind) ? src.kind : 'explosion', K = KINDS[kind], out = { kind };
  out.name = String(src.name || K.label).slice(0, 60);
  out.seed = (Number.isFinite(+src.seed) ? Math.abs(Math.floor(+src.seed)) : 1) >>> 0;
  out.channels = +src.channels === 1 || +src.channels === 2 ? +src.channels : K.loop ? 2 : 1; // mono one-shots position properly in 3D
  for (const c in K.choices) out[c] = K.choices[c].includes(src[c]) ? src[c] : K.choices[c][0];
  out.params = {};
  for (const k in K.params) {
    const d = K.params[k], raw = src.params ? src.params[k] : undefined, v = raw == null || raw === '' ? NaN : +raw;
    // a layer left out of an ambience is silent, not at its default
    const missing = kind === 'ambience' && src.params && k !== 'duration' ? 0 : d.def;
    out.params[k] = Number.isFinite(v) ? clamp(v, d.min, d.max) : missing;
  }
  return out;
}
function render(recipe) {
  const R = normalise(recipe), r = rng(Math.imul(R.seed + 1, 0x9E3779B1)), P = R.params;
  for (let i = 0; i < 8; i++) r();
  let m;
  if (R.kind === 'explosion') m = explosion(P, r, R.channels);
  else if (R.kind === 'impact') m = impact(P, r, R.channels, R.material);
  else if (R.kind === 'wind') { m = new Mix(Math.round(P.duration * SR), R.channels, true); windInto(m, r, P); }
  else m = ambience(P, r, R.channels);

  if (m.loop) m.each(x => svf(x, 'hp', 32, .7, Math.min(m.n, SR)));
  const pk = peak(m.ch) || 1;
  if (m.loop) level(m.ch, true, 0);                                 // beds: even loudness, soft ceiling
  else {                                                                // one-shots: glue, trim silence, peak at -1 dB
    m.each(x => drive(x.map(v => v / pk), .7));
    const q = .89 / (peak(m.ch) || 1); let end = 0;
    m.each(x => { for (let i = 0; i < x.length; i++) { x[i] *= q; if (Math.abs(x[i]) > .0008 && i > end) end = i; } return x; });
    end = Math.min(m.n, end + Math.round(.02 * SR));
    m.each(x => { const y = x.slice(0, end), f = Math.min(end, Math.round(.06 * SR)); for (let i = 0; i < f; i++) y[end - 1 - i] *= i / f; return y; });
  }
  return { sampleRate: SR, channels: m.ch, loop: m.loop, recipe: R };
}
/* A close relative of a recipe: new seed, slightly different settings. */
function vary(recipe, k, spread = .08) {
  const V = normalise(recipe), r = rng(V.seed * 131 + k * 7919); V.seed = (V.seed + k * 1009) >>> 0;
  for (const id in V.params) if (id !== 'duration' && V.params[id] > .02) V.params[id] = +clamp(V.params[id] + r.range(-spread, spread), KINDS[V.kind].params[id].min, KINDS[V.kind].params[id].max).toFixed(3);
  return V;
}
/* 16-bit WAV. Loops carry a 'smpl' chunk, so engines that read loop points pick them up. */
function wav(sound) {
  const { channels: ch, sampleRate: sr, loop } = sound, C = ch.length, n = ch[0].length, data = n * C * 2, sm = loop ? 68 : 0;
  const out = new Uint8Array(44 + data + sm), v = new DataView(out.buffer), str = (o, s) => { for (let i = 0; i < s.length; i++) out[o + i] = s.charCodeAt(i); };
  str(0, 'RIFF'); v.setUint32(4, 36 + data + sm, true); str(8, 'WAVEfmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, C, true);
  v.setUint32(24, sr, true); v.setUint32(28, sr * C * 2, true); v.setUint16(32, C * 2, true); v.setUint16(34, 16, true); str(36, 'data'); v.setUint32(40, data, true);
  const d = rng(1); let o = 44;
  for (let i = 0; i < n; i++) for (let c = 0; c < C; c++, o += 2) v.setInt16(o, clamp(Math.round(ch[c][i] * 32767 + (d() - d()) * .5), -32768, 32767), true);
  if (loop) { str(o, 'smpl'); v.setUint32(o + 4, 60, true); v.setUint32(o + 16, Math.round(1e9 / sr), true); v.setUint32(o + 20, 60, true); v.setUint32(o + 36, 1, true); v.setUint32(o + 52, 0, true); v.setUint32(o + 56, n - 1, true); }
  return out;
}
const slug = s => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '') || 'sound';
/* What a language model needs to turn words into a recipe */
function describe() {
  return Object.entries(KINDS).map(([k, K]) => `kind "${k}" (${K.label}${K.loop ? ', seamless loop' : ', one-shot'})\n` +
    Object.entries(K.choices || {}).map(([c, a]) => `  ${c}: one of ${a.join(', ')}\n`).join('') +
    Object.entries(K.params).map(([q, d]) => `  params.${q}: ${d.min}..${d.max} (typical ${d.def}): ${d.hint}`).join('\n')).join('\n');
}
const API = { SR, KINDS, PRESETS, ENGINE, normalise, render, vary, wav, slug, describe, dsp: { Mix, svf, reverb, drive, level, peak, rms, rng, clamp } };
if (typeof module !== 'undefined' && module.exports) module.exports = API; else root.AutoFoley = API;
})(typeof self !== 'undefined' ? self : this);
