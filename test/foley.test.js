'use strict';
const test = require('node:test'), assert = require('node:assert'), fs = require('fs'), os = require('os'), path = require('path'), http = require('http'), { execFile, spawnSync } = require('child_process');
const A = require('../autofoley.js'), S = require('../sound.js');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'foley-test-'));
const run = (dir, args, env = {}) => new Promise(res => execFile(process.execPath, [path.join(__dirname, '..', 'foley.js'), ...args], { env: { ...process.env, FOLEY_DIR: dir, ...env }, maxBuffer: 1e8 }, (e, out, err) => res({ code: e ? e.code : 0, json: JSON.parse(e && err.trim() ? err : out) })));
const ok = async (...a) => { const r = await run(...a); assert.equal(r.code, 0, JSON.stringify(r.json)); return r.json; };
const doc = (d, n) => JSON.parse(fs.readFileSync(path.join(d, n + '.json')));
/* a loop is seamless if the step across the join is no bigger than steps elsewhere */
const seam = x => { let m = 0; for (let i = 1; i < x.length; i++) m = Math.max(m, Math.abs(x[i] - x[i - 1])); return Math.abs(x[0] - x[x.length - 1]) <= m; };

test('make, deepen, layer, verify, undo', { concurrency: true }, async () => {
  const d = tmp();
  const a = await ok(d, ['make', 'boom', '--kind', 'explosion', '--set', 'size=0.9']);
  const first = fs.readFileSync(path.join(d, 'boom.wav'));
  const b = await ok(d, ['edit', 'boom', '--fx', 'pitch=-4', '--note', 'deeper']);
  assert.ok(b.measured.seconds > a.measured.seconds * 1.15, 'pitching down lengthens it');
  const c = await ok(d, ['add', 'boom', '--preset', 'Glass', '--fx', 'at=0.2', 'gain_db=-6']);
  assert.deepEqual(c.layers.map(l => l.id), ['explosion', 'glass']);
  assert.ok((await ok(d, ['verify', 'boom']))[0].rebuilds_exactly);
  const s = await ok(d, ['show', 'boom']); assert.deepEqual(s.changes[0], 'deeper');
  await ok(d, ['undo', 'boom']); await ok(d, ['undo', 'boom']);
  assert.ok(first.equals(fs.readFileSync(path.join(d, 'boom.wav'))), 'undo returns the identical file');
  assert.equal((await run(d, ['undo', 'boom'])).code, 1);
  const f = path.join(d, 'boom.wav'), w = fs.readFileSync(f); fs.writeFileSync(f, Buffer.concat([w, Buffer.from('LIST\x04\0\0\0test', 'latin1')]));
  assert.ok((await ok(d, ['verify', 'boom']))[0].wav_matches, 'a tag added by another program is not a change');
});
test('metadata alone rebuilds the file', async () => {
  const d = tmp(); await ok(d, ['make', 'hit', '--preset', 'Metal ricochet']);
  const before = fs.readFileSync(path.join(d, 'hit.wav')); fs.unlinkSync(path.join(d, 'hit.wav'));
  assert.equal((await run(d, ['verify', 'hit'])).code, 1);
  assert.equal((await ok(d, ['rebuild', 'hit'])).identical, true); assert.ok(before.equals(fs.readFileSync(path.join(d, 'hit.wav'))));
});
test('--as leaves the original alone', async () => {
  const d = tmp(); await ok(d, ['make', 'a', '--preset', 'Wood']); const h = doc(d, 'a').output.audio_sha256;
  await ok(d, ['edit', 'a', '--set', 'calibre=1', '--as', 'b']); assert.equal(doc(d, 'a').output.audio_sha256, h); assert.notEqual(doc(d, 'b').output.audio_sha256, h);
  assert.equal((await run(d, ['edit', 'a', '--fx', 'pitch=1', '--as', 'b'])).code, 1); assert.equal((await run(d, ['make', 'a', '--preset', 'Wood'])).code, 1);
});
test('layered, pitched and nested loops keep their length and join up', async () => {
  const d = tmp(); await ok(d, ['make', 'w', '--preset', 'Light breeze', '--set', 'duration=6']); await ok(d, ['make', 'c', '--preset', 'Campfire', '--set', 'duration=5']);
  await ok(d, ['add', 'w', '--sound', 'c', '--fx', 'pitch=-5', 'gain_db=-3']); await ok(d, ['add', 'w', '--preset', 'Wood', '--fx', 'at=5.95', 'echo=0.4']);
  let r = await ok(d, ['edit', 'w', '--fx', 'low_cut=80', 'echo=0.2']); assert.equal(r.measured.seconds, 6); assert.equal(r.measured.loop, true);
  r = await ok(d, ['edit', 'w', '--fx', 'pitch=-3']);
  const w = S.readWav(fs.readFileSync(path.join(d, 'w.wav'))); assert.ok(w.channels.every(seam)); assert.equal(doc(d, 'w').channels, 2);
  assert.ok(fs.readFileSync(path.join(d, 'w.wav')).includes('smpl')); assert.ok((await ok(d, ['verify', 'w']))[0].rebuilds_exactly);
});
test('a wind layer under a one-shot ends with it', async () => {
  const d = tmp(); const a = await ok(d, ['make', 'x', '--preset', 'Grenade']); const b = await ok(d, ['add', 'x', '--preset', 'Storm', '--fx', 'gain_db=-12']);
  assert.equal(b.measured.loop, false); assert.ok(Math.abs(a.measured.seconds - b.measured.seconds) < .3);
});
test('variations differ, stay close and verify', async () => {
  const d = tmp(); await ok(d, ['make', 'hit', '--preset', 'Concrete']); const v = await ok(d, ['variations', 'hit', '--count', '4']);
  assert.equal(v.made.length, 4); assert.equal(new Set(v.made.map(m => doc(d, m.name).output.audio_sha256)).size, 4); assert.ok((await ok(d, ['verify'])).every(r => r.rebuilds_exactly && r.wav_matches));
  assert.equal((await run(d, ['variations', 'hit', '--count', '4'])).code, 1);
});
test('bad input is refused with a reason and changes nothing', async () => {
  const d = tmp(); await ok(d, ['make', 'a', '--preset', 'Dirt']); const h = fs.readFileSync(path.join(d, 'a.json'));
  for (const args of [['edit', 'a', '--set', 'size=1'], ['edit', 'a', '--fx', 'pitch=99'], ['edit', 'a', '--fx', 'pan=1'], ['edit', 'a', '--fx', 'pitch='], ['edit', 'a'], ['edit', 'nope', '--fx', 'pitch=1'], ['make', '../x', '--preset', 'Dirt'], ['make', 'q'], ['make', 'q', '--kind', 'toString'], ['make', 'q', '--kind', 'ambience'], ['edit', 'a', '--layer', 'z', '--fx', 'pan=1'], ['make', 'q', '--wat'], ['remove', 'a', '--layer', 'dirt']]) {
    const r = await run(d, args); assert.equal(r.code, 1, args.join(' ')); assert.ok(r.json.error.length > 10);
  }
  assert.ok(h.equals(fs.readFileSync(path.join(d, 'a.json'))));
});
test('every preset renders clean audio', () => {
  for (const p of A.PRESETS) { const s = A.render({ ...p, params: { ...p.params, ...(p.params.duration ? { duration: 4 } : {}) } }); for (const x of s.channels) { assert.ok(x.every(Number.isFinite), p.name); assert.ok(A.dsp.peak([x]) > .05 && A.dsp.peak([x]) <= .9, p.name); if (s.loop) assert.ok(seam(x), p.name); } }
});
const ffmpeg = !spawnSync('ffmpeg', ['-version']).error;
test('recordings: imported once, tamper-checked', { skip: !ffmpeg }, async () => {
  const d = tmp(), f = path.join(d, 'in.ogg'); spawnSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=440:d=1:r=22050', f]);
  const r = await ok(d, ['make', 'rec', '--file', f]); assert.ok(Math.abs(r.measured.seconds - 1) < .05);
  assert.ok((await ok(d, ['verify', 'rec']))[0].rebuilds_exactly);
  const src = path.join(d, doc(d, 'rec').layers[0].source.audio.path), b = fs.readFileSync(src); b[b.length - 9] ^= 1; fs.writeFileSync(src, b);
  assert.match((await run(d, ['verify', 'rec'])).json[0]?.error || '', /changed/);
});
test('ComfyUI: job, download, new seed, missing model', { skip: !ffmpeg }, async () => {
  const d = tmp(), flac = path.join(d, 'x.flac'); spawnSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'anoisesrc=d=2:r=44100:seed=3', '-ac', '2', flac]);
  const jobs = []; let have = true, polls = 0;
  const srv = http.createServer((q, s) => {
    const u = new URL(q.url, 'http://x'), j = v => s.end(JSON.stringify(v));
    if (u.pathname === '/system_stats') return j({ system: { comfyui_version: 'test' }, devices: [] });
    if (u.pathname.startsWith('/object_info/')) { const c = u.pathname.split('/').pop(), req = {}; if (c === 'CheckpointLoaderSimple') req.ckpt_name = [have ? ['stable_audio_3_small_sfx.safetensors'] : []]; return j({ [c]: { input: { required: req } } }); }
    if (u.pathname === '/prompt') { let b = ''; q.on('data', c => b += c); q.on('end', () => { jobs.push(JSON.parse(b).prompt); polls = 0; j({ prompt_id: 'p' + jobs.length }); }); return; }
    if (u.pathname.startsWith('/history/')) { const id = u.pathname.split('/').pop(); return j(polls++ < 1 ? {} : { [id]: { status: { status_str: 'success', completed: true }, outputs: { save: { audio: [{ filename: 'x.flac', subfolder: 'audio', type: 'output' }] } } } }); }
    if (u.pathname === '/view') { assert.equal(u.searchParams.get('subfolder'), 'audio'); return s.end(fs.readFileSync(flac)); }
    s.statusCode = 404; s.end();
  }); await new Promise(r => srv.listen(0, r)); const env = { COMFYUI_URL: `http://127.0.0.1:${srv.address().port}` };
  try {
    await ok(d, ['make', 'door', '--prompt', 'heavy steel door slams', '--seconds', '2', '--seed', '5'], env);
    assert.equal(jobs[0].positive.inputs.text, 'heavy steel door slams. Length: 2 seconds'); assert.strictEqual(jobs[0].latent.inputs.seconds, 2); assert.strictEqual(jobs[0].sampler.inputs.seed, 5);
    await ok(d, ['edit', 'door', '--fx', 'pitch=-2'], { COMFYUI_URL: 'http://127.0.0.1:9' });       // editing needs no model
    await ok(d, ['edit', 'door', '--seed', '6'], env); assert.strictEqual(jobs[1].sampler.inputs.seed, 6);
    fs.rmSync(path.join(d, 'sources'), { recursive: true }); assert.equal((await ok(d, ['rebuild', 'door'], env)).identical, true);
    have = false; assert.match((await run(d, ['make', 'z', '--prompt', 'x'], env)).json.error, /huggingface\.co.*small_sfx/s); assert.equal((await ok(d, ['comfy'], env)).ready, false);
    assert.match((await run(d, ['make', 'z', '--prompt', 'x'], { COMFYUI_URL: 'http://127.0.0.1:9' })).json.error, /did not answer/);
  } finally { srv.close(); }
});

test('a category ends up equally loud, and new sounds join at that level', async () => {
  const d = tmp(); for (const [n, p] of [['a', 'Concrete'], ['b', 'Dirt'], ['c', 'Metal plate'], ['e', 'Energy shield']]) await ok(d, ['make', n, '--preset', p, '--category', 'impacts']);
  await ok(d, ['make', 'other', '--preset', 'Wood']); const other = doc(d, 'other').output.audio_sha256, a0 = fs.readFileSync(path.join(d, 'a.wav'));
  const r = await ok(d, ['level', 'impacts']); assert.equal(r.sounds.length, 4);
  for (const s of r.sounds) { assert.ok(Math.abs(s.loudness_now - r.target_lufs) <= .15, JSON.stringify(s)); assert.deepEqual(s.warnings, []); }
  const v = await ok(d, ['make', 'f', '--preset', 'Glass', '--category', 'impacts']); assert.ok(Math.abs(v.measured.loudness_lufs - r.target_lufs) <= .15);
  const q = await ok(d, ['edit', 'f', '--fx', 'gain_db=-4']); assert.ok(Math.abs(q.measured.loudness_lufs - r.target_lufs + 4) <= .15, 'gain_db is an offset from the target');
  const vs = await ok(d, ['variations', 'a', '--count', '2']); assert.equal(doc(d, vs.made[1].name).category, 'impacts');
  assert.ok((await ok(d, ['verify'])).every(x => x.rebuilds_exactly && x.wav_matches)); assert.equal(doc(d, 'other').output.audio_sha256, other);
  await ok(d, ['undo', 'a']); assert.ok(a0.equals(fs.readFileSync(path.join(d, 'a.wav'))));
  assert.equal((await ok(d, ['categories'])).impacts.target_lufs, r.target_lufs);
});
test('an unreachable target is reported, peaks stay under the ceiling', async () => {
  const d = tmp(); await ok(d, ['make', 'a', '--preset', 'Metal plate', '--category', 'x']); const r = await ok(d, ['level', 'x', '--target', '-6']);
  assert.match(r.sounds[0].warnings[0], /too tall/); const w = S.readWav(fs.readFileSync(path.join(d, 'a.wav'))); assert.ok(A.dsp.peak(w.channels) <= .8901);
  assert.equal((await run(d, ['level', 'empty'])).code, 1); assert.equal((await run(d, ['make', 'categories', '--preset', 'Wood'])).code, 1);
});
test('loops: loud target stays seamless', async () => {
  const d = tmp(); await ok(d, ['make', 'w', '--preset', 'Storm', '--set', 'duration=5', '--category', 'beds']); const r = await ok(d, ['level', 'beds', '--target', '-14']);
  assert.ok(Math.abs(r.sounds[0].loudness_now + 14) <= .15); const w = S.readWav(fs.readFileSync(path.join(d, 'w.wav'))); assert.ok(w.channels.every(seam) && A.dsp.peak(w.channels) <= .8901); assert.equal(w.channels[0].length, 240000);
});
test('loudness agrees with ffmpeg', { skip: !ffmpeg }, async () => {
  const d = tmp(), meter = (f, k) => { const t = spawnSync('ffmpeg', ['-nostats', '-i', f, '-af', 'apad=pad_dur=0.5,ebur128', '-f', 'null', '-'], { encoding: 'utf8' }).stderr; return k === 'I' ? +/I:\s+(-?[\d.]+) LUFS/.exec(t.slice(t.lastIndexOf('Summary')))[1] : Math.max(...[...t.matchAll(/M:\s*(-?[\d.]+)/g)].map(m => +m[1])); };
  const a = await ok(d, ['make', 'w', '--preset', 'Rain', '--set', 'duration=6']), b = await ok(d, ['make', 'g', '--preset', 'Grenade']);
  assert.ok(Math.abs(meter(path.join(d, 'w.wav'), 'I') - a.measured.loudness_lufs) < .4); assert.ok(Math.abs(meter(path.join(d, 'g.wav'), 'M') - b.measured.loudness_lufs) < .6);
});

test('patches: loops join, a hard stop is abrupt, true peak holds, bad ones are refused', async () => {
  const d = tmp(), f = path.join(d, 'p.txt'), put = P => fs.writeFileSync(f, JSON.stringify(P));
  put({ seconds: 1.5, loop: true, parts: [{ wave: 'saw', freq: 66.6, voices: [3, 12], filter: { type: 'lp', freq: 500 } }, { wave: 'white', gain: .5, am: { rate: 66.6, shape: 'strike' } }] });
  const a = await ok(d, ['make', 'buzz', '--patch', f, '--fx', 'loudness=-12']); assert.equal(a.measured.seconds, 1.5); assert.ok(a.measured.true_peak_db <= -.99, String(a.measured.true_peak_db));
  assert.ok(S.readWav(fs.readFileSync(path.join(d, 'buzz.wav'))).channels.every(seam));
  put({ seconds: .5, parts: [{ wave: 'sine', freq: [[0, 200], [.5, 900]], gain: [[0, .2], [.5, 1]] }] });
  const b = await ok(d, ['make', 'up', '--patch', f, '--fx', 'hard_stop=1']); assert.ok(Math.abs(b.measured.seconds - .5) < .002); assert.ok(b.measured.loudest_at > .48);
  put({ seconds: 1, parts: [{ wave: 'saw' }] }); assert.match((await run(d, ['make', 'x', '--patch', f])).json.error, /needs freq/);
  assert.ok((await ok(d, ['verify'])).every(x => x.rebuilds_exactly));
});
