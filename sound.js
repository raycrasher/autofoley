/* A sound = layers + effects + a master, described entirely by its metadata file.
 * renderState(state) turns that description into audio; the same description gives the same bytes. */
'use strict';
const fs = require('fs'), path = require('path'), os = require('os'), crypto = require('crypto'), { spawnSync } = require('child_process');
const patch = require('./patch.js'), A = require('./autofoley.js'), { Mix, svf, reverb, drive, level, peak, rms, rng, clamp } = A.dsp, SR = A.SR;

/* Effects, in the order they are applied. "both" work on a layer or on the whole sound. */
const FX = {
  reverse:  { on: 'both', def: 0, min: 0, max: 1, hint: '1 plays it backwards' },
  start:    { on: 'both', def: 0, min: 0, max: 600, hint: 'seconds to cut off the beginning (one-shots)' },
  pitch:    { on: 'both', def: 0, min: -36, max: 36, hint: 'semitones; negative is deeper, slower and bigger' },
  length:   { on: 'both', def: 0, min: 0, max: 600, hint: 'cut a one-shot to this many seconds, or set the length of a loop; 0 leaves it' },
  low_cut:  { on: 'both', def: 0, min: 0, max: 20000, hint: 'Hz; removes everything below; 0 is off' },
  high_cut: { on: 'both', def: 0, min: 0, max: 20000, hint: 'Hz; removes everything above, for muffled or distant; 0 is off' },
  low_db:   { on: 'both', def: 0, min: -24, max: 24, hint: 'dB of bass below about 150 Hz' },
  mid_db:   { on: 'both', def: 0, min: -24, max: 24, hint: 'dB around 900 Hz, where small speakers are strongest' },
  high_db:  { on: 'both', def: 0, min: -24, max: 24, hint: 'dB of treble above about 4 kHz' },
  drive:    { on: 'both', def: 0, min: 0, max: 1, hint: 'saturation: denser, louder, dirtier' },
  echo:     { on: 'both', def: 0, min: 0, max: 1, hint: 'reverb; small values are a room, large a canyon' },
  fade_in:  { on: 'both', def: 0, min: 0, max: 60, hint: 'seconds (one-shots)' },
  fade_out: { on: 'both', def: 0, min: 0, max: 60, hint: 'seconds (one-shots)' },
  hard_stop: { on: 'whole', def: 0, min: 0, max: 1, hint: '1 lets a one-shot end abruptly instead of fading its last 30 ms' },
  gain_db:  { on: 'both', def: 0, min: -60, max: 24, hint: 'dB; on the whole sound it is relative to its loudness target if it has one, otherwise to full level (then at most 0 for one-shots)' },
  loudness: { on: 'whole', def: 0, min: -60, max: 0, hint: 'LUFS to bring the finished sound to; 0 is off. Normally set for a whole category with "level"' },
  at:       { on: 'layer', def: 0, min: 0, max: 600, hint: 'seconds from the start of the sound' },
  pan:      { on: 'layer', def: 0, min: -1, max: 1, hint: '-1 left, 1 right; needs a stereo sound' }
};
/* Checksum of the sound itself: format, samples and loop points. Other programs may add tags to a WAV
 * (provenance, titles); those do not change what you hear, so they do not count. */
function sha(b) {
  const h = crypto.createHash('sha256');
  if (b.toString('latin1', 0, 4) !== 'RIFF') return h.update(b).digest('hex');
  for (let o = 12; o + 8 <= b.length;) { const id = b.toString('latin1', o, o + 4), n = b.readUInt32LE(o + 4); if (['fmt ', 'data', 'smpl'].includes(id)) h.update(id).update(b.subarray(o + 8, o + 8 + n)); o += 8 + n + (n & 1); }
  return h.digest('hex');
}
const db = v => Math.pow(10, v / 20);

/* ---------- audio files ---------- */
function readWav(b) {
  const v = new DataView(b.buffer, b.byteOffset, b.length); let o = 12, f, d;
  if (b.toString('latin1', 0, 4) !== 'RIFF' || b.toString('latin1', 8, 12) !== 'WAVE') throw new Error('not a WAV file');
  while (o + 8 <= b.length) {
    const id = b.toString('latin1', o, o + 4), n = v.getUint32(o + 4, true);
    if (id === 'fmt ') { f = { tag: v.getUint16(o + 8, true), C: v.getUint16(o + 10, true), sr: v.getUint32(o + 12, true), bits: v.getUint16(o + 22, true) }; if (f.tag === 0xFFFE) f.tag = v.getUint16(o + 32, true); }
    if (id === 'data') { d = [o + 8, Math.min(n, b.length - o - 8)]; break; }
    o += 8 + n + (n & 1);
  }
  if (!f || !d) throw new Error('incomplete WAV file');
  const S = f.bits / 8, n = Math.floor(d[1] / S / f.C), ch = Array.from({ length: f.C }, () => new Float32Array(n));
  const read = f.tag === 3 && f.bits === 32 ? p => v.getFloat32(p, true) : f.tag === 1 && f.bits === 16 ? p => v.getInt16(p, true) / 32768
    : f.tag === 1 && f.bits === 24 ? p => (v.getUint8(p) | v.getUint8(p + 1) << 8 | v.getInt8(p + 2) << 16) / 8388608 : f.tag === 1 && f.bits === 32 ? p => v.getInt32(p, true) / 2147483648 : null;
  if (!read) throw new Error(`unsupported WAV encoding (${f.bits} bit, type ${f.tag})`);
  for (let i = 0, p = d[0]; i < n; i++) for (let c = 0; c < f.C; c++, p += S) ch[c][i] = read(p);
  return { sampleRate: f.sr, channels: ch };
}
/* Any audio in, 48 kHz WAV bytes out. WAV already at 48 kHz passes through untouched; the rest needs ffmpeg. */
function toSource(bytes, ext) {
  try { const w = readWav(bytes); if (w.sampleRate === SR && w.channels.length <= 2) return bytes; } catch {}
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'foley-')), a = path.join(dir, 'in' + (/^\.\w+$/.test(ext) ? ext : '')), b = path.join(dir, 'out.wav');
  try {
    fs.writeFileSync(a, bytes);
    const r = spawnSync('ffmpeg', ['-v', 'error', '-y', '-i', a, '-vn', '-ac', '2', '-ar', String(SR), '-c:a', 'pcm_f32le', '-map_metadata', '-1', '-fflags', '+bitexact', b], { encoding: 'utf8' });
    if (r.error) throw new Error('ffmpeg is needed to read this file. Install it and try again.');
    if (r.status) throw new Error('ffmpeg could not read the audio: ' + r.stderr.trim().slice(0, 300));
    return fs.readFileSync(b);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

/* ---------- processing ---------- */
const sinc = x => x === 0 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x);
/* Change speed and pitch together, like tape. In a loop the ends stay joined. */
function resample(x, outN, loop) {
  const n = x.length, step = loop ? n / outN : (n - 1) / Math.max(1, outN - 1), cut = Math.min(1, 1 / step) * .97, H = Math.ceil(24 / cut), y = new Float32Array(outN);
  const T = 512, tab = new Float64Array(H * T + 2); for (let i = 0; i < tab.length; i++) { const u = i / T / H; tab[i] = u >= 1 ? 0 : cut * sinc(cut * i / T) * (.42 + .5 * Math.cos(Math.PI * u) + .08 * Math.cos(2 * Math.PI * u)); }
  for (let i = 0; i < outN; i++) {
    const p = i * step, a = Math.floor(p); let s = 0;
    for (let k = a - H + 1; k <= a + H; k++) {
      let j = k; if (loop) j = ((j % n) + n) % n; else if (j < 0 || j >= n) continue;
      const q = Math.abs(p - k) * T, w = q | 0; if (w >= H * T) continue;
      s += x[j] * (tab[w] + (tab[w + 1] - tab[w]) * (q - w));
    }
    y[i] = s;
  }
  return y;
}
/* Exactly n samples that repeat without a seam. circular: the input already joins up with itself. */
function fitLoop(ch, n, circular) {
  if (circular && ch[0].length === n) return ch;
  let len = ch[0].length, xf = Math.min(SR, Math.floor((circular ? n : Math.min(n, len)) / 3));
  const fold = (x, m) => { const y = x.slice(0, m); for (let i = 0; i < xf; i++) { const t = (i + .5) / xf * Math.PI / 2; y[i] = x[i] * Math.sin(t) + x[m + i] * Math.cos(t); } return y; };
  if (!circular && len < n + xf) { ch = ch.map(x => fold(x, len - xf)); len -= xf; circular = true; if (len === n) return ch; }
  return ch.map(x => { const y = new Float32Array(n + xf); for (let i = 0; i < y.length; i++) y[i] = x[i % len]; return fold(y, n); });
}
const asChannels = (ch, C) => ch.length === C ? ch : C === 2 ? [ch[0], ch[0].slice()] : [ch[0].map((v, i) => (v + ch[1][i]) / 2)];
const pad = (ch, extra) => ch.map(x => { const y = new Float32Array(x.length + extra); y.set(x); return y; });
function trimTail(ch, hard) {
  const lim = peak(ch) * .0008; let end = 0;
  for (const x of ch) for (let i = x.length - 1; i > end; i--) if (Math.abs(x[i]) > lim) { end = i; break; }
  if (!hard) end = Math.min(ch[0].length, end + 960); else end++;
  return ch.map(x => { const y = x.slice(0, end), f = Math.min(end, hard ? 144 : 1440); for (let i = 0; i < f; i++) y[end - 1 - i] *= i / f; return y; });
}
function effects(ch, fx, loop) {
  const f = k => fx[k] ?? FX[k].def;
  if (f('reverse') >= .5) ch = ch.map(x => x.slice().reverse());
  if (!loop && f('start') > 0) { const s = Math.min(ch[0].length - 1, Math.round(f('start') * SR)); ch = ch.map(x => { const y = x.slice(s); for (let i = 0; i < 48 && i < y.length; i++) y[i] *= i / 48; return y; }); }
  if (f('pitch')) { const n = Math.max(1, Math.round(ch[0].length / Math.pow(2, f('pitch') / 12))); ch = ch.map(x => resample(x, n, loop)); }
  if (!loop && f('length') > 0 && f('length') * SR < ch[0].length) {
    const n = Math.max(1, Math.round(f('length') * SR)); ch = ch.map(x => { const y = x.slice(0, n), k = Math.min(n, 480); for (let i = 0; i < k; i++) y[n - 1 - i] *= i / k; return y; });
  }
  const W = loop ? Math.min(ch[0].length, SR) : 0;
  if (f('low_cut') > 0) ch = ch.map(x => svf(svf(x, 'hp', f('low_cut'), .7, W), 'hp', f('low_cut'), .7, W));
  if (f('high_cut') > 0) ch = ch.map(x => svf(svf(x, 'lp', f('high_cut'), .7, W), 'lp', f('high_cut'), .7, W));
  for (const [k, mode, hz, q] of [['low_db', 'lp', 150, .6], ['mid_db', 'bp', 900, .5], ['high_db', 'hp', 4000, .6]]) if (f(k)) {
    const g = db(f(k)) - 1; ch = ch.map(x => { const b = svf(x, mode, hz, q, W); return x.map((v, i) => v + b[i] * g); });
  }
  if (f('drive') > 0) { const p = peak(ch) || 1, r0 = rms(ch); ch = ch.map(x => drive(x.map(v => v / p), f('drive') * 9)); if (loop) { const g = r0 / (rms(ch) || 1); ch.forEach(x => { for (let i = 0; i < x.length; i++) x[i] *= g; }); } else ch.forEach(x => { for (let i = 0; i < x.length; i++) x[i] *= p; }); }
  if (f('echo') > 0) {
    if (!loop) ch = pad(ch, Math.round((.3 + 4 * f('echo')) * SR));
    const m = new Mix(ch[0].length, ch.length, loop); m.ch = ch.map(x => x.slice()); reverb(m, .85 * f('echo'), f('echo'), .35); ch = m.ch;
  }
  if (!loop) {
    const n = ch[0].length, a = Math.min(n, Math.round(f('fade_in') * SR)), b = Math.min(n, Math.round(f('fade_out') * SR));
    if (a || b) ch = ch.map(x => { const y = x.slice(); for (let i = 0; i < a; i++) y[i] *= i / a; for (let i = 0; i < b; i++) y[n - 1 - i] *= i / b; return y; });
  }
  return ch;
}

/* ---------- loudness ---------- */
/* Loudness as people hear it (ITU-R BS.1770, in LUFS). A loop gets its gated average.
 * A one-shot gets its loudest 0.4 s, because an average would mostly measure the length of its tail. */
const momentary = ch => loudness(ch, true, true);                       // [quietest, loudest] 0.4 s in a loop
function loudness(ch, loop, range) {
  const n = ch[0].length, B = 19200, H = 4800, len = loop ? n : n + B, sum = new Float64Array(Math.ceil(len / H));
  for (const x of ch) {
    let a1 = 0, a2 = 0, b1 = 0, b2 = 0;
    for (let i = loop ? -Math.min(n, SR) : 0; i < n; i++) {
      const v = x[i < 0 ? i + n : i], w = v + 1.69065929318241 * a1 - .73248077421585 * a2, y = 1.53512485958697 * w - 2.69169618940638 * a1 + 1.19839281085285 * a2; a2 = a1; a1 = w;
      const u = y + 1.99004745483398 * b1 - .99007225036621 * b2, z = u - 2 * b1 + b2; b2 = b1; b1 = u;
      if (i >= 0) sum[i / H | 0] += z * z;
    }
  }
  const blocks = [], hops = loop ? Math.floor(n / H) : sum.length;
  for (let k = 0; k < (loop ? hops : hops - 3); k++) blocks.push((sum[k] + sum[(k + 1) % hops] + sum[(k + 2) % hops] + sum[(k + 3) % hops]) / B);
  const L = v => -.691 + 10 * Math.log10(v + 1e-12), mean = a => a.reduce((p, q) => p + q, 0) / (a.length || 1);
  if (range) return [L(Math.min(...blocks)), L(Math.max(...blocks))];
  if (!loop) return L(Math.max(...blocks));
  const g = blocks.filter(v => L(v) > -70), lim = L(mean(g)) - 10; return L(mean(g.filter(v => L(v) > lim)));
}
/* Hold peaks at the ceiling. Looks 5 ms ahead, so it never overshoots, and recovers over about 60 ms. */
function limit(ch, ceil, loop) {
  const n = ch[0].length, A5 = 240, need = new Float64Array(n), low = new Float64Array(n), out = ch.map(x => x.slice()), at = i => loop ? ((i % n) + n) % n : i;
  for (let i = 0; i < n; i++) { let p = 0; for (const x of ch) p = Math.max(p, Math.abs(x[i])); need[i] = p > ceil ? ceil / p : 1; }
  const q = []; let h = 0;                                             // sliding minimum over the next 5 ms
  for (let i = 0; i < n + A5; i++) { const v = i < n ? need[i] : loop ? need[at(i)] : 1; while (q.length > h && q[q.length - 1][1] >= v) q.pop(); q.push([i, v]); while (q[h][0] < i - A5) h++; if (i >= A5) low[i - A5] = q[h][1]; }
  const k = 1 - Math.exp(-1 / (.06 * SR)); let g = 1;
  for (let i = loop ? -Math.min(n, SR) : 0; i < n; i++) { const j = at(i); g = Math.min(low[j], g + (1 - g) * k); if (i >= 0 || loop) low[j] = g; }
  let acc = 0; const L = A5 + 1, val = i => i < 0 ? (loop ? low[at(i)] : low[0]) : low[i];
  for (let i = -A5; i < 0; i++) acc += val(i);
  let most = 1;
  for (let i = 0; i < n; i++) { acc += val(i); const m = Math.min(acc / L, need[i]); if (m < most) most = m; out.forEach(x => { x[i] *= m; }); acc -= val(i - A5); }
  return { ch: out, reduced_db: -20 * Math.log10(most) };
}
/* Peak of the wave between the samples too (4x), which is what a converter or codec will hit */
const TP = [1, 2, 3].map(p => Array.from({ length: 24 }, (_, k) => { const d = k - 11 - p / 4; return sinc(d) * (.42 + .5 * Math.cos(Math.PI * d / 12.5) + .08 * Math.cos(2 * Math.PI * d / 12.5)); }));
function truePeak(ch, loop) {
  let top = peak(ch); const near = top * .6;
  for (const x of ch) { const n = x.length; for (let i = 0; i < n; i++) { if (Math.abs(x[i]) < near) continue; for (let a = i - 1; a <= i; a++) for (const f of TP) { let s = 0; for (let k = 0; k < 24; k++) { let j = a + k - 11; if (loop) j = ((j % n) + n) % n; else if (j < 0 || j >= n) continue; s += x[j] * f[k]; } if (Math.abs(s) > top) top = Math.abs(s); } } }
  return top;
}
const CEIL = .89, MOST = 9;                                             // -1 dB peak; more limiting than MOST dB would flatten the sound
function toLoudness(ch, loop, target) {
  let g = target - loudness(ch, loop), best = null, ceil = CEIL; const pk = 20 * Math.log10((peak(ch) || 1e-9) / CEIL);
  for (let t = 0; t < 12; t++) {
    const u = Math.min(g, MOST - pk), y = ch.map(x => x.map(v => v * db(u))), r = peak(y) > ceil ? limit(y, ceil, loop) : { ch: y, reduced_db: 0 }, tp = truePeak(r.ch, loop), off = target - loudness(r.ch, loop);
    best = r; if (tp > CEIL * .985 && t < 11) { ceil = Math.min(ceil, peak(r.ch)) * CEIL * .98 / tp; continue; }
    if (Math.abs(off) < .05 || u < g) break; g += off;
  }
  return best;
}
/* The loudest whole-number target this sound reaches with no more than light (3 dB) limiting of its peaks */
function cleanLevel(s) {
  const f = loudness(s.channels, s.loop), pk = 20 * Math.log10((peak(s.channels) || 1e-9) / CEIL);
  for (let t = Math.floor(f - pk + 3); ; t--) { const r = toLoudness(s.channels, s.loop, t); if (r.reduced_db <= 3 && Math.abs(loudness(r.ch, s.loop) - t) < .5 || t < f - pk - 1) return t; }
}

/* ---------- rendering ---------- */
const layerLoops = s => s.type === 'synth' ? A.KINDS[s.recipe.kind].loop : !!s.loop;
/* Raw audio of one layer. want: samples needed if it has to loop at an exact length */
function sourceAudio(s, C, want, ctx) {
  if (s.type === 'synth') {
    const R = { ...s.recipe, channels: C, params: { ...s.recipe.params } };
    if (want && want / SR >= 4 && want / SR <= 30) R.params.duration = want / SR;
    return A.render(R).channels;
  }
  if (s.type === 'patch') return level(patch.render(s.patch, s.seed, C), !!s.loop, 0);
  if (s.type === 'sound') return renderState({ ...s.state, channels: C, master: { ...s.state.master, loudness: 0 } }, ctx, s.loop && want ? want : 0).channels;
  const p = path.resolve(ctx.dir, s.audio.path);
  if (!fs.existsSync(p)) throw new Error(`Source audio is missing: ${p}` + (s.type === 'comfy' ? '. Run "rebuild" to generate it again.' : ''));
  const b = fs.readFileSync(p); if (sha(b) !== s.audio.audio_sha256) throw new Error(`Source audio has changed since this sound was made: ${p}`);
  const w = readWav(b); if (w.sampleRate !== SR) throw new Error(`${p} is not at ${SR} Hz`);
  let ch = asChannels(w.channels.slice(0, 2), C);
  if (s.loop) { const n = ch[0].length - Math.min(SR, Math.floor(ch[0].length / 3)); ch = fitLoop(ch, n, false); }
  return level(ch, !!s.loop, 0);
}
function renderState(S, ctx, force = 0) {
  if (!S.layers.length) throw new Error('The sound has no layers.');
  const C = S.channels, loop = !!S.loop, M = S.master || {}, ratio = p => Math.pow(2, (p || 0) / 12), audible = S.layers.filter(l => !l.mute);
  if (!audible.length) throw new Error('Every layer is muted.');
  const natural = l => l.source.type === 'synth' ? l.source.recipe.params.duration * SR : l.source.type === 'patch' ? Math.round(l.source.patch.seconds * SR) : l.source.type === 'sound' ? renderState({ ...l.source.state, channels: 1 }, ctx).channels[0].length : sourceAudio(l.source, 1, 0, ctx)[0].length;
  let N = 0, parts;
  if (loop) {
    const mr = ratio(M.pitch), beds = audible.filter(l => layerLoops(l.source));
    N = force ? Math.round(force * mr) : M.length > 0 ? Math.round(M.length * SR * mr) : beds.length ? Math.round(beds[0].fx.length > 0 ? beds[0].fx.length * SR : natural(beds[0]) / ratio(beds[0].fx.pitch)) : 0;  // the first bed sets the length, later ones fit it
    if (!N) throw new Error('A looping sound needs a looping layer or a length.');
    parts = audible.map(l => {
      if (!layerLoops(l.source)) return effects(sourceAudio(l.source, C, 0, ctx), l.fx, false);
      const want = Math.round(N * ratio(l.fx.pitch));                 // pitch changes the length, so ask for the length that lands on N
      let ch = fitLoop(sourceAudio(l.source, C, want, ctx), want, true);
      if (l.fx.pitch) ch = ch.map(x => resample(x, N, true));
      return effects(ch, { ...l.fx, pitch: 0 }, true);
    });
  } else {
    const isBed = audible.map(l => layerLoops(l.source));
    parts = audible.map((l, i) => effects(sourceAudio(l.source, C, 0, ctx), l.fx, isBed[i] && !(l.fx.length > 0 || l.fx.start > 0)));
    const at = l => Math.round((l.fx.at || 0) * SR), ends = (all) => Math.max(0, ...audible.map((l, i) => isBed[i] && !(l.fx.length > 0) && !all ? 0 : at(l) + parts[i][0].length));
    N = ends(false) || ends(true);
    // a wind or ambience layer under a one-shot lasts as long as the one-shot and fades away with it
    parts = parts.map((ch, i) => { if (!isBed[i] || audible[i].fx.length > 0) return ch; const n = Math.max(1, N - at(audible[i])), f = Math.min(n, Math.round(Math.max(.05, n * .4))); return ch.map(x => { const y = new Float32Array(n); for (let j = 0; j < n; j++) y[j] = x[j % x.length]; for (let j = 0; j < f; j++) y[n - 1 - j] *= j / f; return y; }); });
  }
  const m = new Mix(N, C, loop);
  parts.forEach((ch, i) => {
    const fx = audible[i].fx, g = db(fx.gain_db || 0), at = Math.round((fx.at || 0) * SR) % (loop ? N : Infinity), p = clamp(fx.pan || 0, -1, 1);
    ch.forEach((x, c) => { const k = g * (C === 1 ? 1 : Math.SQRT2 * Math.cos((p * (c ? -1 : 1) + 1) * Math.PI / 4)), o = m.ch[c]; for (let j = 0; j < x.length; j++) { let q = at + j; if (q >= N) { if (!loop) break; q %= N; } o[q] += x[j] * k; } });
  });
  let out = effects(m.ch, loop ? { ...M, length: 0 } : M, loop);
  if (force && out[0].length !== force) out = fitLoop(out, force, true);
  if (!loop) out = trimTail(out, M.hard_stop >= .5);
  if (M.loudness < 0) {
    const target = Math.min(0, M.loudness + (M.gain_db || 0)), r = toLoudness(level(out, loop, 0), loop, target);
    return { sampleRate: SR, channels: r.ch, loop, target, limited: r.reduced_db };
  }
  return { sampleRate: SR, channels: level(out, loop, loop ? M.gain_db || 0 : Math.min(0, M.gain_db || 0)), loop };
}

/* ---------- numbers an AI (or a person) can check without listening ---------- */
function analyse(s) {
  const mono = s.channels.length === 1 ? s.channels[0] : s.channels[0].map((v, i) => (v + s.channels[1][i]) / 2), n = mono.length, E = x => { let t = 0; for (const v of x) t += v * v; return t; };
  const cuts = [60, 250, 2000, 6000], names = ['sub_below_60', 'bass_60_250', 'mid_250_2k', 'presence_2k_6k', 'air_above_6k'];
  let rest = mono; const bands = [];
  for (const c of cuts) { bands.push(E(svf(svf(rest, 'lp', c, .7), 'lp', c, .7))); rest = svf(svf(rest, 'hp', c, .7), 'hp', c, .7); }
  bands.push(E(rest)); const tot = bands.reduce((a, b) => a + b, 0) || 1, pct = bands.map(b => Math.round(b / tot * 100));
  let at = 0, hi = 0; for (let i = 0; i < n; i++) { const a = Math.abs(mono[i]); if (a > hi) { hi = a; at = i; } }
  const win = 960; let after = n; for (let i = at; i + win < n; i += win) { let t = 0; for (let j = 0; j < win; j++) t += mono[i + j] ** 2; if (Math.sqrt(t / win) < hi * .1 / Math.SQRT2) { after = i; break; } }
  let on = 0; while (on < n && Math.abs(mono[on]) < hi * .3) on++;     // when it is first clearly heard
  const warnings = [];
  if (hi < .001) warnings.push('This is silent.');
  if (pct[0] + pct[1] > 88) warnings.push('Nearly all of the energy is bass, so it will sound weak on laptop or phone speakers. Raise mid_db or drive, or add a brighter layer.');
  if (!s.loop && on / SR > .06) warnings.push(`It takes ${(on / SR).toFixed(2)} s to get going. If it should react instantly, cut the beginning with start.`);
  const lufs = loudness(s.channels, s.loop), loudest = s.loop ? momentary(s.channels) : null;
  if (s.target < 0 && Math.abs(lufs - s.target) > .5) warnings.push(`It reaches ${lufs.toFixed(1)} LUFS, not its target of ${s.target}: its peaks are too tall to go louder cleanly. Lower the target of the category, or raise drive on this sound.`);
  else if (s.limited > 6) warnings.push(`Reaching its loudness took ${s.limited.toFixed(1)} dB of peak limiting, which can dull the attack. A lower target keeps more punch.`);
  return { loudness_lufs: +lufs.toFixed(1), ...(loudest ? { loudest_400ms_lufs: +loudest[1].toFixed(1), quietest_400ms_lufs: +loudest[0].toFixed(1) } : {}), true_peak_db: +(20 * Math.log10(truePeak(s.channels, s.loop) || 1e-9)).toFixed(2), ...(s.target < 0 ? { target_lufs: s.target, peaks_limited_by_db: +s.limited.toFixed(1) } : {}), seconds: +(n / SR).toFixed(3), channels: s.channels.length, loop: s.loop, peak_db: +(20 * Math.log10(peak(s.channels) || 1e-9)).toFixed(1), average_db: +(20 * Math.log10(rms(s.channels) || 1e-9)).toFixed(1), starts_at: +(on / SR).toFixed(3), loudest_at: +(at / SR).toFixed(3), ...(s.loop ? {} : { mostly_over_by: +(after / SR).toFixed(2) }), energy_percent: Object.fromEntries(names.map((k, i) => [k, pct[i]])), warnings };
}
module.exports = { patch, FX, sha, readWav, toSource, renderState, analyse, loudness, cleanLevel, layerLoops };
