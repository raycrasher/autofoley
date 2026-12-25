/* Patches: sounds built from simple parts, for what the ready-made kinds do not cover (lasers, alarms, hums,
 * creaks, relays). A patch is { seconds, loop, parts: [...] }; the same patch and seed give the same sound.
 * Every part is brought to a peak of 1 before its gain, so gains are easy to balance. */
'use strict';
const A = require('./autofoley.js'), { Mix, svf, rng, clamp } = A.dsp, SR = A.SR, TAU = Math.PI * 2;
const WAVES = ['sine', 'triangle', 'saw', 'square', 'white', 'pink', 'brown', 'pulse', 'dust', 'modes'];
const GUIDE = {
  'patch.seconds': 'length', 'patch.loop': 'true makes it seamless; steady pitches and rates are nudged to fit the loop',
  wave: `${WAVES.join(', ')}. pulse is a train of clicks (creaks, motors), dust is random clicks (crackle), modes is struck material`,
  curves: 'freq, gain, density and the filter and am rates take a number or points [[seconds, value], ...]. gain also takes {"attack": s, "decay": s}',
  freq: 'Hz for tones and pulse', density: 'clicks per second for dust', jitter: '0 to 1, unevenness of pulse',
  voices: '[count, cents] stacks detuned copies', partials: '[[ratio, gain], ...] for sine', vibrato: '{"rate": Hz, "depth": 0 to 1}',
  modes: '[[Hz, decay seconds, gain], ...]', am: '{"rate": Hz, "depth": 0 to 1, "shape": "sine", "square" or "strike"}; strike is a hit that dies away each cycle ("sharp", default 6)',
  drive: '0 to 10', filter: '{"type": "lp", "hp" or "bp", "freq": Hz, "q": 0.7}, or a list of them', resonators: '[[Hz, q, gain], ...] make it ring like a body; dry adds the unfiltered sound',
  place: 'at (seconds), length (seconds), pan (-1 to 1)'
};
function check(P) {
  const bad = m => { throw new Error('Patch: ' + m); }, num = v => typeof v === 'number' && Number.isFinite(v);
  if (!P || typeof P !== 'object' || !num(P.seconds) || P.seconds < .01 || P.seconds > 60) bad('seconds must be 0.01 to 60');
  if (!Array.isArray(P.parts) || !P.parts.length || P.parts.length > 60) bad('parts must be a list of 1 to 60');
  const curve = (c, k, i, pos) => { const ok = v => num(v) && (!pos || v > 0); if (c != null && !(ok(c) || Array.isArray(c) && c.length && c.every((q, j) => Array.isArray(q) && num(q[0]) && ok(q[1]) && (!j || q[0] >= c[j - 1][0])))) bad(`part ${i + 1}: ${k} must be ${pos ? 'above 0: ' : ''}a number or points in time order`); };
  P.parts.forEach((p, i) => {
    if (!WAVES.includes(p.wave)) bad(`part ${i + 1}: wave must be one of ${WAVES.join(', ')}`);
    if (['sine', 'triangle', 'saw', 'square', 'pulse'].includes(p.wave) && p.freq == null) bad(`part ${i + 1}: needs freq`);
    if (p.wave === 'modes' && !(Array.isArray(p.modes) && p.modes.every(m => Array.isArray(m) && m.length === 3 && m.every(num) && m[0] > 0 && m[1] > 0))) bad(`part ${i + 1}: modes must be [[Hz, decay, gain], ...]`);
    if (p.wave === 'dust' && p.density == null) bad(`part ${i + 1}: needs density`);
    curve(p.freq, 'freq', i, true); curve(p.density, 'density', i);
    if (p.gain && typeof p.gain === 'object' && !Array.isArray(p.gain)) { if (!(p.gain.decay > 0)) bad(`part ${i + 1}: gain needs a decay above 0`); } else curve(p.gain, 'gain', i);
    for (const f of [].concat(p.filter || [])) { if (!['lp', 'hp', 'bp'].includes(f.type)) bad(`part ${i + 1}: filter type must be lp, hp or bp`); if (f.freq == null) bad(`part ${i + 1}: filter needs freq`); curve(f.freq, 'filter freq', i, true); }
    if (p.am) { if (p.am.rate == null) bad(`part ${i + 1}: am needs a rate`); curve(p.am.rate, 'am rate', i, true); }
  });
  return P;
}
/* t in seconds -> value. log: glide evenly in pitch */
function curve(c, log) {
  if (!Array.isArray(c)) return () => c;
  let k = 0; return t => {
    if (t <= c[0][0]) return c[0][1]; if (t >= c[c.length - 1][0]) return c[c.length - 1][1];
    if (t < c[k][0]) k = 0; while (c[k + 1][0] < t) k++;
    const [a, u] = c[k], [b, v] = c[k + 1], f = b > a ? (t - a) / (b - a) : 1; return log && u > 0 && v > 0 ? u * Math.pow(v / u, f) : u + (v - u) * f;
  };
}
const blep = (p, d) => p < d ? (p /= d, p + p - p * p - 1) : p > 1 - d ? (p = (p - 1) / d, p * p + p + p + 1) : 0;
function source(p, n, loop, r, secs) {
  const x = new Float32Array(n), W = loop ? Math.min(n, SR) : 0, fit = f => loop && typeof f === 'number' ? Math.max(1, Math.round(f * secs)) / secs : f;
  if (['white', 'pink', 'brown'].includes(p.wave)) {
    for (let i = 0; i < n; i++) x[i] = r() * 2 - 1; if (p.wave === 'white') return x;
    const w = x.slice(); let a = 0, b = 0, c = 0;
    for (let i = -W; i < n; i++) { const v = w[i < 0 ? i + n : i]; if (p.wave === 'brown') a = a * .996 + v * .06; else { a = .99765 * a + v * .099046; b = .963 * b + v * .2965164; c = .57 * c + v * 1.0526913; } if (i >= 0) x[i] = p.wave === 'brown' ? a : a + b + c + v * .1848; }
    return x;
  }
  if (p.wave === 'modes') {
    for (const [f, d, g] of p.modes) { if (f > SR * .45) continue; const w = TAU * f * r.range(.99, 1.01) / SR, ph = r() * TAU, k = Math.exp(-1 / (d * SR)); let e = g * r.range(.75, 1); for (let i = 0; i < n && e > 1e-6; i++, e *= k) x[i] += Math.sin(w * i + ph) * e; }
    for (let i = 0; i < 24 && i < n; i++) x[i] *= i / 24; return x;
  }
  if (p.wave === 'dust') { const d = curve(p.density); for (let i = 0; i < n; i++) if (r() < d(i / SR) / SR) x[i] = (r() < .5 ? -1 : 1) * Math.pow(r(), 2.5); return x; }
  const F = curve(fit(p.freq), true), v = p.vibrato, vr = v && fit(v.rate);
  if (p.wave === 'pulse') { const j = p.jitter || 0; let ph = r(), next = 1; for (let i = 0; i < n; i++) { ph += F(i / SR) / SR; if (ph >= next) { x[i] = 1 - j * .7 * r(); ph -= next; next = 1 + j * r.range(-.6, .6); } } return x; }
  const [count, cents] = p.voices || [1, 0];
  for (let k = 0; k < count; k++) {
    const mult = Math.pow(2, (count > 1 ? (k / (count - 1) - .5) * cents : 0) / 1200), Fk = loop && typeof p.freq === 'number' ? curve(fit(p.freq * mult)) : t => F(t) * mult; let ph = r();
    for (let i = 0; i < n; i++) {
      const t = i / SR, d = clamp(Fk(t) * (v ? 1 + v.depth * Math.sin(TAU * vr * t) : 1) / SR, 0, .45);
      if (p.wave === 'sine') { if (p.partials) { let s = 0; for (const [q, g] of p.partials) if (d * q < .45) s += Math.sin(TAU * ph * q) * g; x[i] += s; } else x[i] += Math.sin(TAU * ph); }
      else if (p.wave === 'triangle') x[i] += 1 - 4 * Math.abs((ph % 1) - .5);
      else { const q = ph % 1; x[i] += p.wave === 'saw' ? 2 * q - 1 - blep(q, d) : (q < .5 ? 1 : -1) + blep(q, d) - blep((q + .5) % 1, d); }
      ph += d;
    }
  }
  return x;
}
function render(P, seed, C) {
  check(P); const N = Math.max(1, Math.round(P.seconds * SR)), loop = !!P.loop, m = new Mix(N, C, loop);
  P.parts.forEach((p, i) => {
    const at = Math.round((p.at || 0) * SR), n = loop ? N : Math.min(N - at, p.length ? Math.round(p.length * SR) : N), secs = n / SR, W = loop ? Math.min(n, SR) : 0; if (n <= 0) return;
    const noisy = ['white', 'pink', 'brown', 'dust'].includes(p.wave), made = [];
    for (let c = 0; c < (noisy ? C : 1); c++) {                         // noise differs left and right, tones do not
      const r = rng(Math.imul(seed + 1, 0x9E3779B1) ^ Math.imul(i + 1, 0x85EBCA6B) ^ Math.imul(c, 0xC2B2AE35)); for (let q = 0; q < 8; q++) r();
      let x = source(p, n, loop, r, secs);
      if (p.am) {
        const rate = curve(loop && typeof p.am.rate === 'number' ? Math.max(1, Math.round(p.am.rate * secs)) / secs : p.am.rate, true), dp = p.am.depth ?? 1, sharp = p.am.sharp ?? 6; let ph = 0;
        for (let j = 0; j < n; j++) { const q = ph % 1, s = p.am.shape === 'strike' ? Math.min(1, q * 24) * Math.exp(-q * sharp) : p.am.shape === 'square' ? (q < .5 ? 1 : 0) : .5 - .5 * Math.cos(TAU * q); x[j] *= 1 - dp + dp * s; ph += rate(j / SR) / SR; }
      }
      const unit = () => { const k = A.dsp.peak([x]) || 1; for (let j = 0; j < n; j++) x[j] /= k; };
      if (p.drive) { unit(); for (let j = 0; j < n; j++) x[j] = Math.tanh(x[j] * (1 + p.drive)); }
      for (const f of [].concat(p.filter || [])) { const F = curve(f.freq, true); x = svf(x, f.type, Array.isArray(f.freq) ? j => F(j / SR) : f.freq, f.q || .7, W); }
      if (p.resonators) { const y = new Float32Array(n); for (const [f, q, g] of p.resonators) { const b = svf(x, 'bp', f, q, W); for (let j = 0; j < n; j++) y[j] += b[j] * g * Math.sqrt(q); } if (p.dry) for (let j = 0; j < n; j++) y[j] += x[j] * p.dry; x = y; }
      unit(); made.push(x);
    }
    const g = p.gain ?? 1, G = g && typeof g === 'object' && !Array.isArray(g) ? t => Math.min(1, t / Math.max(g.attack || .0003, 1e-5)) * Math.exp(-t / g.decay) * (g.level ?? 1) : curve(g), pan = clamp(p.pan || 0, -1, 1);
    for (let c = 0; c < C; c++) { const x = made[c % made.length], o = m.ch[c], k = C === 1 ? 1 : Math.SQRT2 * Math.cos((pan * (c ? -1 : 1) + 1) * Math.PI / 4); for (let j = 0; j < n; j++) o[loop ? (at + j) % N : at + j] += x[j] * G(j / SR) * k; }
  });
  return m.ch;
}
module.exports = { check, render, GUIDE };
