#!/usr/bin/env node
/* AutoFoley: the one command. Every sound is <name>.wav plus <name>.json, which rebuilds it exactly. */
'use strict';
const fs = require('fs'), path = require('path');
const A = require('./autofoley.js'), S = require('./sound.js'), comfy = require('./comfy.js');
const HELP = `foley: make and edit game sounds. Each sound is <name>.wav plus <name>.json (the recipe that rebuilds it).

  foley make <name> SOURCE [options]      create a sound
  foley add <name> SOURCE [options]       put another layer on it
  foley edit <name> [options]             change it: --set, --fx, --seed, --layer
  foley remove <name> --layer <id>        take a layer off
  foley undo <name>                       step back one change
  foley show <name>                       layers, settings, change list, measurements
  foley list                              sounds in the folder
  foley variations <name> --count 5       <name>_01, _02 ... close relatives, so repeats do not sound identical
  foley level <category> [--target -18]   bring every sound in a category to the same loudness (LUFS)
  foley categories                        categories, their targets and their sounds
  foley verify [name]                     rebuild from the .json and check it is the same, sample for sample
  foley rebuild <name>                    write the .wav again from the .json
  foley presets | schema | comfy          built-in sounds | every setting | is ComfyUI ready?

SOURCE, one of
  --preset "Fuel tank"                    a built-in sound
  --kind explosion|impact|wind|ambience   the synth, shaped with --set
  --prompt "words" [--seconds 4]          an AI model through ComfyUI
  --patch laser.json                      your own design from simple parts (see schema)
  --file door.ogg                         an existing recording
  --sound other_sound                     a copy of another sound in the folder

Options
  --set size=0.9 debris=0.2               synth settings
  --fx pitch=-3 low_db=4                  effects, on the whole sound; with --layer or in "add", on that layer
  --layer <id>   --id <id>                which layer to change; what to call a new one
  --seed <n>                              another take of the same idea
  --category <name>                       group it, for example impacts; it takes on the loudness of that category
                                          ("none" takes it out again)
  --as <new name>                         leave the original alone and save the result under a new name
  --note "why"                            goes in the change list
  --stereo, --mono, --loop, --no-loop, --mute, --unmute, --replace
  --dir <folder>                          default ./sounds, or FOLEY_DIR
  --comfy <url>, --workflow <file>        ComfyUI address; your own API-format workflow with {{prompt}}, {{seconds}}, {{seed}}
`;
class Oops extends Error {}
const die = m => { throw new Oops(m); };

/* ---------- arguments ---------- */
const VALUE = ['patch', 'preset', 'kind', 'prompt', 'file', 'sound', 'seconds', 'layer', 'id', 'seed', 'as', 'note', 'dir', 'comfy', 'workflow', 'count', 'category', 'target'], LIST = ['set', 'fx'], FLAG = ['stereo', 'mono', 'loop', 'no-loop', 'mute', 'unmute', 'replace', 'help'];
function parse(argv) {
  const o = { _: [], set: {}, fx: {} };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]; if (!a.startsWith('--')) { o._.push(a); continue; }
    const k = a.slice(2);
    if (FLAG.includes(k)) o[k] = true;
    else if (VALUE.includes(k)) { if (argv[i + 1] == null) die(`--${k} needs a value`); o[k] = argv[++i]; }
    else if (LIST.includes(k)) {
      const n = i; while (argv[i + 1] && !argv[i + 1].startsWith('--')) { const m = /^([a-z_]+)=(.*)$/.exec(argv[++i]); if (!m) die(`--${k} takes name=value, not "${argv[i]}"`); o[k][m[1]] = m[2]; }
      if (i === n) die(`--${k} needs name=value`);
    } else die(`Unknown option --${k}. Run "foley" for help.`);
  }
  return o;
}
const num = (v, label, min, max) => { const x = v === '' ? NaN : +v; if (!Number.isFinite(x) || x < min || x > max) die(`${label} must be a number from ${min} to ${max}, not "${v}"`); return x; };
function readFx(raw, where) {
  const out = {};
  for (const k in raw) {
    if (!Object.hasOwn(S.FX, k)) die(`No effect called "${k}". Effects: ${Object.keys(S.FX).join(', ')}`);
    if (where === 'master' && S.FX[k].on === 'layer') die(`"${k}" works on a layer: add --layer <id>`);
    if (where === 'layer' && S.FX[k].on === 'whole') die(`"${k}" works on the whole sound: leave out --layer, and use "edit"`);
    out[k] = num(raw[k], k, S.FX[k].min, S.FX[k].max);
  }
  return out;
}
function applySet(recipe, raw) {
  const K = A.KINDS[recipe.kind], R = JSON.parse(JSON.stringify(recipe));
  for (const k in raw) {
    if (K.choices && Object.hasOwn(K.choices, k)) { if (!K.choices[k].includes(raw[k])) die(`${k} must be one of ${K.choices[k].join(', ')}`); R[k] = raw[k]; }
    else if (Object.hasOwn(K.params, k)) R.params[k] = num(raw[k], k, K.params[k].min, K.params[k].max);
    else die(`${recipe.kind} has no setting "${k}". Settings: ${[...Object.keys(K.choices || {}), ...Object.keys(K.params)].join(', ')}`);
  }
  return R;
}
const seedOf = v => num(v, 'seed', 0, 4294967295) >>> 0;

/* ---------- files ---------- */
let o, dir;
const jsonPath = n => path.join(dir, n + '.json'), wavPath = n => path.join(dir, n + '.wav');
const cleanName = n => { if (!n) die('Which sound? Give a name.'); if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/.test(n)) die(`"${n}" is not a usable name. Use letters, digits, - and _.`); if (n.toLowerCase() === 'categories') die('"categories" is reserved for the list of categories.'); return n; };
function writeSafe(file, data) { const t = `${file}.${process.pid}.tmp`; fs.writeFileSync(t, data); fs.renameSync(t, file); }
function load(n) {
  cleanName(n); let d; if (!fs.existsSync(jsonPath(n))) die(`There is no sound called "${n}" in ${dir}. Sounds: ${names().join(', ') || 'none yet'}`);
  try { d = JSON.parse(fs.readFileSync(jsonPath(n), 'utf8')); } catch (e) { die(`${jsonPath(n)} is not valid JSON: ${e.message}`); }
  if (d.format !== 'autofoley-sound') die(`${jsonPath(n)} is not an AutoFoley sound.`); return d;
}
const names = () => !fs.existsSync(dir) ? [] : fs.readdirSync(dir).filter(f => f.endsWith('.json')).map(f => f.slice(0, -5)).filter(n => { try { return JSON.parse(fs.readFileSync(jsonPath(n), 'utf8')).format === 'autofoley-sound'; } catch { return false; } }).sort();
const stateOf = d => ({ ...(d.category ? { category: d.category } : {}), loop: d.loop, channels: d.channels, master: d.master, layers: d.layers });
/* categories.json holds one loudness target per category. Each sound also stores its own, so it still rebuilds alone. */
const catPath = () => path.join(dir, 'categories.json');
function cats() { if (!fs.existsSync(catPath())) return {}; try { return JSON.parse(fs.readFileSync(catPath(), 'utf8')); } catch (e) { die(`${catPath()} is not valid JSON: ${e.message}`); } }
const catName = c => /^[a-z0-9][a-z0-9_-]{0,39}$/.test(c) ? c : die(`"${c}" is not a usable category. Use small letters, digits, - and _.`);
function setCategory(d) {
  if (o.category == null) return false;
  if (o.category === 'none') { delete d.category; delete d.master.loudness; return true; }
  d.category = catName(o.category); const c = cats(), t = Object.hasOwn(c, d.category) ? c[d.category].target_lufs : 0;
  if (o.fx.loudness == null) { if (t < 0) d.master.loudness = t; else delete d.master.loudness; } return true;
}
const copy = x => JSON.parse(JSON.stringify(x));
const render = d => { const s = S.renderState(stateOf(d), { dir }); return { s, bytes: Buffer.from(A.wav(s)) }; };
function save(d, name) {
  fs.mkdirSync(dir, { recursive: true });
  const { s, bytes } = render(d), measured = S.analyse(s);
  d.name = name; d.engine = A.ENGINE;
  d.output = { file: name + '.wav', audio_sha256: S.sha(bytes), sample_rate: A.SR, bits: 16, seconds: measured.seconds };
  const doc = { format: d.format, version: d.version, name, engine: d.engine, output: d.output, ...(d.category ? { category: d.category } : {}), loop: d.loop, channels: d.channels, master: d.master, layers: d.layers, changes: d.changes };
  writeSafe(wavPath(name), bytes); writeSafe(jsonPath(name), JSON.stringify(doc, null, 2) + '\n');
  return { ok: true, name, ...(d.category ? { category: d.category } : {}), wav: path.resolve(wavPath(name)), metadata: path.resolve(jsonPath(name)), layers: d.layers.map(brief), measured };
}
const brief = l => ({ id: l.id, ...(l.mute ? { muted: true } : {}), source: l.source.type === 'synth' ? `synth ${l.source.recipe.kind}${l.source.recipe.material ? ' ' + l.source.recipe.material : ''}` : l.source.type === 'patch' ? `patch, ${l.source.patch.parts.length} parts, seed ${l.source.seed}` : l.source.type === 'comfy' ? `AI: ${l.source.prompt}` : l.source.type === 'sound' ? `sound ${l.source.name}` : `file ${l.source.original}`, ...(l.source.type === 'synth' ? { settings: l.source.recipe.params, seed: l.source.recipe.seed } : {}), ...(Object.keys(l.fx).length ? { fx: l.fx } : {}) });
/* record the state before a change, so undo can go back */
function change(d, note) { d.changes = [...(d.changes || []), { note, before: stateOf(copy(d)) }]; }
const auto = () => process.argv.slice(2).filter((a, i, all) => !['--dir', '--comfy', '--note'].includes(a) && !['--dir', '--comfy', '--note'].includes(all[i - 1])).join(' ');

/* ---------- sources ---------- */
function keep(bytes) {                                              // source audio is stored once, named by its content
  const h = S.sha(bytes), rel = `sources/${h.slice(0, 16)}.wav`, f = path.join(dir, rel);
  fs.mkdirSync(path.dirname(f), { recursive: true }); if (!fs.existsSync(f)) writeSafe(f, bytes);
  return { path: rel, audio_sha256: h };
}
async function generate(graph) { const r = await comfy.run(graph, o.comfy); return S.toSource(r.bytes, r.ext); }
function readPatch(f) { let P; try { P = JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { die(`Could not read ${f}: ${e.message}`); } return S.patch.check(P); }
async function makeLayer(taken) {
  const kinds = ['preset', 'kind', 'patch', 'prompt', 'file', 'sound'].filter(k => o[k] != null);
  if (kinds.length !== 1) die('Give exactly one source: --preset, --kind, --patch, --prompt, --file or --sound.');
  let source, id;
  if (o.preset || o.kind) {
    let r;
    if (o.preset) { const p = A.PRESETS.find(q => A.slug(q.name) === A.slug(o.preset)); if (!p) die(`No preset "${o.preset}". Presets: ${A.PRESETS.map(q => q.name).join(', ')}`); r = A.normalise(p); id = A.slug(p.name); }
    else { if (!Object.hasOwn(A.KINDS, o.kind)) die(`No kind "${o.kind}". Kinds: ${Object.keys(A.KINDS).join(', ')}`); r = A.normalise({ kind: o.kind, ...(o.kind === 'ambience' ? { params: {} } : {}) }); id = o.kind; }
    if (o.kind === 'ambience' && !Object.keys(o.set).some(k => !['duration', 'echo'].includes(k))) die('An ambience starts silent. Say what is in it, for example --set rain=0.6 wind=0.2');
    r = applySet(r, o.set); if (o.seed != null) r.seed = seedOf(o.seed); delete r.name; delete r.channels;
    source = { type: 'synth', recipe: r };
  } else if (o.patch) { const P = readPatch(o.patch); source = { type: 'patch', loop: !!P.loop, seed: o.seed != null ? seedOf(o.seed) : 1, patch: P }; id = A.slug(path.parse(o.patch).name); if (Object.keys(o.set).length) die('--set does not apply to a patch. Change the patch file.'); }
  else if (Object.keys(o.set).length) die('--set shapes the synth. For this source use --fx.');
  else if (o.prompt != null) {
    if (!o.prompt.trim()) die('The prompt is empty.');
    const seconds = num(o.seconds ?? 4, 'seconds', 1, 120), seed = o.seed != null ? seedOf(o.seed) : 1, graph = comfy.buildGraph({ prompt: o.prompt, seconds, seed, workflow: o.workflow });
    source = { type: 'comfy', prompt: o.prompt, seconds, seed, loop: !!o.loop, graph, audio: keep(await generate(graph)) }; id = 'ai';
  } else if (o.file) {
    if (!fs.existsSync(o.file)) die(`No such file: ${o.file}`);
    source = { type: 'file', original: path.basename(o.file), loop: !!o.loop, audio: keep(S.toSource(fs.readFileSync(o.file), path.extname(o.file))) }; id = A.slug(path.parse(o.file).name);
  } else { const d = load(o.sound); source = { type: 'sound', name: o.sound, loop: !!d.loop, state: copy(stateOf(d)) }; id = A.slug(o.sound); }
  if (o.id) { if (!/^[a-z0-9_-]{1,60}$/i.test(o.id)) die('--id takes letters, digits, - and _'); if (taken.includes(o.id)) die(`There is already a layer "${o.id}"`); id = o.id; }
  let u = id, k = 2; while (taken.includes(u)) u = `${id}_${k++}`;
  return { id: u, source, fx: {} };
}
const shape = d => { if (o.stereo && o.mono) die('Choose --stereo or --mono.'); if (o.stereo) d.channels = 2; if (o.mono) d.channels = 1; };
const target = d => { if (o.as) { cleanName(o.as); if (fs.existsSync(jsonPath(o.as)) && !o.replace) die(`"${o.as}" already exists. Add --replace to overwrite it.`); return o.as; } return d.name; };
const pickLayer = d => { const l = d.layers.find(x => x.id === o.layer); if (!l) die(`No layer "${o.layer}". Layers: ${d.layers.map(x => x.id).join(', ')}`); return l; };

/* ---------- commands ---------- */
const CMD = {
  async make([n]) {
    cleanName(n); if ((fs.existsSync(jsonPath(n)) || fs.existsSync(wavPath(n))) && !o.replace) die(`"${n}" already exists. Use "edit" to change it, or --replace to start over.`);
    if (o['no-loop'] && o.loop) die('Choose --loop or --no-loop.');
    const l = await makeLayer([]), loop = o['no-loop'] ? false : S.layerLoops(l.source);
    const d = { format: 'autofoley-sound', version: 1, loop, channels: l.source.type === 'sound' ? l.source.state.channels : loop ? 2 : 1, master: readFx(o.fx, 'master'), layers: [l], changes: [] };
    shape(d); setCategory(d); return save(d, n);
  },
  async add([n]) {
    const d = load(n), to = target(d), l = await makeLayer(d.layers.map(x => x.id)); l.fx = readFx(o.fx, 'layer');
    change(d, o.note || auto()); d.layers.push(l); shape(d); return save(d, to);
  },
  async edit([n]) {
    const d = load(n), to = target(d); let did = false; change(d, o.note || auto());
    if (Object.keys(o.set).length || o.seed != null) {
      if (!o.layer && d.layers.length > 1) die(`Which layer? Add --layer. Layers: ${d.layers.map(x => x.id).join(', ')}`);
      const l = o.layer ? pickLayer(d) : d.layers[0], s = l.source;
      if (s.type === 'synth') { s.recipe = applySet(s.recipe, o.set); if (o.seed != null) s.recipe.seed = seedOf(o.seed); }
      else if (s.type === 'patch' && !Object.keys(o.set).length) s.seed = seedOf(o.seed);
      else if (s.type === 'comfy' && !Object.keys(o.set).length) {
        const old = s.seed; s.seed = seedOf(o.seed);
        for (const node of Object.values(s.graph)) for (const k of ['seed', 'noise_seed']) if (node.inputs && node.inputs[k] === old) node.inputs[k] = s.seed;
        s.audio = keep(await generate(s.graph));
      } else die(`Layer "${l.id}" is not made by the synth, so --set does not apply. Use --fx, or replace the layer.`);
      did = true;
    }
    if (o.patch) { const l = o.layer ? pickLayer(d) : d.layers.length === 1 ? d.layers[0] : die('Which layer? Add --layer.'); if (l.source.type !== 'patch') die(`Layer "${l.id}" is not a patch.`); l.source.patch = readPatch(o.patch); l.source.loop = !!l.source.patch.loop; did = true; }
    if (setCategory(d)) did = true;
    if (Object.keys(o.fx).length) { const box = o.layer ? (pickLayer(d).fx) : d.master; for (const [k, v] of Object.entries(readFx(o.fx, o.layer ? 'layer' : 'master'))) if (v === S.FX[k].def) delete box[k]; else box[k] = v; did = true; }
    if (o.mute || o.unmute) { if (!o.layer) die('--mute needs --layer'); const l = pickLayer(d); if (o.mute) l.mute = true; else delete l.mute; did = true; }
    if (o.loop || o['no-loop']) { d.loop = !!o.loop; did = true; }
    if (o.stereo || o.mono) { shape(d); did = true; }
    if (!did) { if (!o.as) die('Nothing to change. Use --set, --fx, --seed, --category, --mute, --loop, --stereo or --as.'); d.changes.pop(); }
    return save(d, to);
  },
  remove([n]) { const d = load(n), to = target(d); if (!o.layer) die('Which layer? Add --layer.'); pickLayer(d); if (d.layers.length === 1) die('That is the only layer.'); change(d, o.note || auto()); d.layers = d.layers.filter(l => l.id !== o.layer); return save(d, to); },
  undo([n]) { const d = load(n), c = (d.changes || []).pop(); if (!c) die('Nothing to undo.'); delete d.category; Object.assign(d, c.before); return { ...save(d, d.name), undone: c.note }; },
  show([n]) { const d = load(n), r = render(d); return { name: d.name, ...(d.category ? { category: d.category } : {}), wav: path.resolve(wavPath(n)), loop: d.loop, channels: d.channels, effects: d.master, layers: d.layers.map(brief), changes: d.changes.map(c => c.note), measured: S.analyse(r.s) }; },
  list() { return names().map(n => { const d = load(n); return { name: n, ...(d.category ? { category: d.category } : {}), seconds: d.output.seconds, loop: d.loop, layers: d.layers.map(l => l.id) }; }); },
  variations([n]) {
    const d = load(n), count = num(o.count ?? 5, 'count', 1, 50), out = [];
    if (count % 1) die('count must be a whole number');
    const targets = Array.from({ length: count }, (_, i) => `${cleanName(n)}_${String(i + 1).padStart(2, '0')}`), clash = targets.filter(t => fs.existsSync(jsonPath(t)) || fs.existsSync(wavPath(t)));
    if (clash.length && !o.replace) die(`Already there: ${clash.join(', ')}. Add --replace to overwrite.`);
    targets.forEach((t, i) => {
      const v = copy(d), r = A.dsp.rng(i * 977 + 13), k = i + 1;
      const twist = layers => layers.forEach(l => {
        if (l.source.type === 'synth') { const q = A.vary(l.source.recipe, k); delete q.name; delete q.channels; l.source.recipe = q; }
        else if (l.source.type === 'patch') { l.source.seed = (l.source.seed + k * 1009) >>> 0; l.fx.pitch = +A.dsp.clamp((l.fx.pitch || 0) + r.range(-.8, .8), -36, 36).toFixed(2); }
        else if (l.source.type === 'sound') twist(l.source.state.layers);
        else l.fx.pitch = +A.dsp.clamp((l.fx.pitch || 0) + r.range(-1.2, 1.2), -36, 36).toFixed(2);  // recordings: small pitch shifts
        if (!S.layerLoops(l.source)) l.fx.gain_db = +A.dsp.clamp((l.fx.gain_db || 0) + r.range(-1, 1), -60, 24).toFixed(2);
      });
      twist(v.layers); v.changes = []; const s = save(v, t); out.push({ name: t, wav: s.wav, seconds: s.measured.seconds, warnings: s.measured.warnings });
    });
    return { ok: true, from: n, made: out };
  },
  level([c]) {
    if (!c) die('Which category? For example: foley level impacts --target -18'); catName(c);
    const all = cats(), known = Object.hasOwn(all, c) ? all[c].target_lufs : null, docs = names().map(load).filter(d => d.category === c), info = [];
    if (!docs.length && o.target == null) die(`No sounds in "${c}". Put them in with: foley edit <name> --category ${c}`);
    let target = o.target != null ? num(o.target, 'target', -60, -5) : known, chosen;
    if (target == null) {                                             // the loudest level that every sound reaches with light limiting
      for (const d of docs) info.push([S.cleanLevel(S.renderState({ ...stateOf(d), master: { ...d.master, loudness: 0, gain_db: 0 } }, { dir })) - (d.master.gain_db || 0), d.name]);
      info.sort((a, b) => a[0] - b[0]); target = Math.max(-60, Math.min(-5, Math.floor(info[0][0]))); chosen = `${target} LUFS is as loud as "${info[0][1]}" goes with light limiting; it is the quietest one here`;
    }
    const sounds = docs.map(d => {
      const before = S.analyse(render(d).s).loudness_lufs;
      if (d.master.loudness !== target) { change(d, o.note || `level ${c} to ${target} LUFS`); d.master.loudness = target; }
      const m = save(d, d.name).measured; return { name: d.name, loudness_before: before, loudness_now: m.loudness_lufs, peaks_limited_by_db: m.peaks_limited_by_db, ...(d.master.gain_db ? { offset_db: d.master.gain_db } : {}), warnings: m.warnings.filter(w => /LUFS|limiting/.test(w)) };
    });
    fs.mkdirSync(dir, { recursive: true }); all[c] = { target_lufs: target }; writeSafe(catPath(), JSON.stringify(all, null, 2) + '\n');
    return { ok: true, category: c, target_lufs: target, ...(chosen ? { chosen } : {}), sounds };
  },
  categories() { const all = cats(), by = {}; for (const c in all) by[c] = { target_lufs: all[c].target_lufs, sounds: [] }; for (const n of names()) { const c = load(n).category; if (c) (by[c] ||= { target_lufs: null, sounds: [] }).sounds.push(n); } return by; },
  verify([n]) {
    const res = (n ? [n] : names()).map(x => { const d = load(x); try { const h = S.sha(render(d).bytes), disk = fs.existsSync(wavPath(x)) ? S.sha(fs.readFileSync(wavPath(x))) : null; return { name: x, rebuilds_exactly: h === d.output.audio_sha256, wav_matches: disk === d.output.audio_sha256, ...(d.engine !== A.ENGINE ? { note: `made with engine ${d.engine}, this is ${A.ENGINE}` } : {}) }; } catch (e) { return { name: x, rebuilds_exactly: false, error: e.message }; } });
    if (res.some(r => !r.rebuilds_exactly || !r.wav_matches)) process.exitCode = 1; return res;
  },
  async rebuild([n]) {
    const d = load(n), notes = [];
    const refill = async layers => { for (const l of layers) { const s = l.source; if (s.type === 'sound') await refill(s.state.layers); if (s.type === 'comfy' && !fs.existsSync(path.join(dir, s.audio.path))) { const was = s.audio.audio_sha256; s.audio = keep(await generate(s.graph)); if (s.audio.audio_sha256 !== was) notes.push(`Layer "${l.id}" was generated again and is not bit-identical to the first time. That can happen on another GPU or ComfyUI version.`); } } };
    await refill(d.layers); const was = d.output.audio_sha256, r = save(d, d.name); return { ...r, identical: load(n).output.audio_sha256 === was, notes };
  },
  presets() { return A.PRESETS.map(p => ({ name: p.name, kind: p.kind, ...(p.material ? { material: p.material } : {}) })); },
  schema() { return { patch: S.patch.GUIDE, settings: Object.fromEntries(Object.entries(A.KINDS).map(([k, K]) => [k, { loop: K.loop, ...K.choices, ...Object.fromEntries(Object.entries(K.params).map(([q, d]) => [q, `${d.min} to ${d.max}, usually ${d.def}. ${d.hint}`])) }])), effects: Object.fromEntries(Object.entries(S.FX).map(([k, f]) => [k, `${f.min} to ${f.max}. ${f.hint}${f.on === 'layer' ? ' (layers only)' : f.on === 'whole' ? ' (whole sound only)' : ''}`])) }; },
  comfy() { return comfy.status(o.comfy); }
};
(async () => {
  try {
    o = parse(process.argv.slice(2)); const [cmd, ...rest] = o._; dir = o.dir || process.env.FOLEY_DIR || 'sounds';
    if (!cmd || o.help) return void console.log(HELP);
    if (!Object.hasOwn(CMD, cmd)) die(`No command "${cmd}". Run "foley" for help.`);
    if (rest.length > 1) die(`Unexpected "${rest[1]}". Put quotes around text with spaces.`);
    console.log(JSON.stringify(await CMD[cmd](rest), null, 2));
  } catch (e) { console.error(JSON.stringify({ ok: false, error: e.message }, null, 2)); process.exitCode = 1; if (process.env.FOLEY_DEBUG) console.error(e.stack); }
})();
