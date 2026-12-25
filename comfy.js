/* Talks to a running ComfyUI over its HTTP API. */
'use strict';
const fs = require('fs'), path = require('path');
const DEFAULT = path.join(__dirname, 'workflows', 'stable_audio_3_sfx.json');
const REPO = 'https://huggingface.co/Comfy-Org/stable-audio-3/resolve/main';
const base = url => (url || process.env.COMFYUI_URL || 'http://127.0.0.1:8188').replace(/\/+$/, '');

async function get(url, init) {
  let r;
  try { r = await fetch(url, { signal: AbortSignal.timeout(60000), ...init }); }
  catch (e) { throw new Error(`ComfyUI did not answer at ${new URL(url).origin}. Start it, or set COMFYUI_URL. (${e.cause && e.cause.code || e.message})`); }
  if (!r.ok && !(init && init.raw)) throw new Error(`ComfyUI returned ${r.status} for ${new URL(url).pathname}: ${(await r.text()).slice(0, 800)}`);
  return r;
}
/* Fill {{prompt}}, {{seconds}}, {{whole_seconds}} and {{seed}}. A value that is only a placeholder keeps its type. */
function fill(graph, v) {
  const walk = x => Array.isArray(x) ? x.map(walk) : x && typeof x === 'object' ? Object.fromEntries(Object.entries(x).map(([k, y]) => [k, walk(y)]))
    : typeof x !== 'string' ? x : (m => m && Object.hasOwn(v, m[1]) ? v[m[1]] : x.replace(/\{\{(\w+)\}\}/g, (a, k) => Object.hasOwn(v, k) ? String(v[k]) : a))(/^\{\{(\w+)\}\}$/.exec(x));
  return walk(graph);
}
function buildGraph({ prompt, seconds, seed, workflow }) {
  const graph = JSON.parse(fs.readFileSync(workflow || DEFAULT, 'utf8'));
  if (Array.isArray(graph.nodes)) throw new Error('That workflow is in the editor format. In ComfyUI use "Export (API)" and pass that file.');
  if (!JSON.stringify(graph).includes('{{prompt}}')) throw new Error('The workflow has no {{prompt}} placeholder, so the description would be ignored.');
  const text = prompt.trim().replace(/([^.!?])$/, '$1.');
  return fill(graph, { prompt: text, seconds, whole_seconds: Math.max(1, Math.round(seconds)), seed });
}
/* Which of the files that a graph names are missing from this ComfyUI */
async function missing(graph, url) {
  const out = [];
  for (const node of Object.values(graph)) {
    const info = await (await get(`${base(url)}/object_info/${encodeURIComponent(node.class_type)}`)).json(), def = info[node.class_type];
    if (!def) { out.push({ node: node.class_type, problem: 'ComfyUI has no such node; update ComfyUI or install the custom node' }); continue; }
    for (const [k, v] of Object.entries(node.inputs)) {
      const spec = { ...def.input.required, ...def.input.optional }[k]; if (!spec || typeof v !== 'string') continue;
      const list = Array.isArray(spec[0]) ? spec[0] : spec[0] === 'COMBO' && spec[1] ? spec[1].options : null;
      if (!list || list.includes(v)) continue;
      const m = { node: node.class_type, input: k, problem: `"${v}" is not installed` };
      if (/^stable_audio_3/.test(v)) Object.assign(m, { download: `${REPO}/checkpoints/${v}`, folder: 'ComfyUI/models/checkpoints' });
      if (/^t5gemma_b_b/.test(v)) Object.assign(m, { download: `${REPO}/text_encoders/${v}`, folder: 'ComfyUI/models/text_encoders' });
      out.push(m);
    }
  }
  return out;
}
/* Run a graph and return the bytes of the first audio file it saves */
async function run(graph, url, timeout = 600000) {
  const U = base(url), gaps = await missing(graph, url);
  if (gaps.length) throw new Error('ComfyUI is missing something this sound needs:\n' + JSON.stringify(gaps, null, 2));
  const q = await (await get(U + '/prompt', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ prompt: graph }) })).json();
  if (!q.prompt_id) throw new Error('ComfyUI refused the job: ' + JSON.stringify(q).slice(0, 800));
  for (const end = Date.now() + timeout; Date.now() < end; await new Promise(r => setTimeout(r, 500))) {
    const h = (await (await get(`${U}/history/${q.prompt_id}`)).json())[q.prompt_id]; if (!h) continue;
    if (h.status && h.status.status_str === 'error') throw new Error('ComfyUI failed: ' + (h.status.messages || []).filter(m => m[0] === 'execution_error').map(m => `${m[1].node_type}: ${m[1].exception_message}`).join('; '));
    const f = Object.values(h.outputs || {}).flatMap(o => o.audio || [])[0];
    if (!f) { if (h.status && h.status.completed) throw new Error('The workflow finished without saving any audio.'); continue; }
    const r = await get(`${U}/view?` + new URLSearchParams({ filename: f.filename, subfolder: f.subfolder || '', type: f.type || 'output' }));
    return { bytes: Buffer.from(await r.arrayBuffer()), ext: path.extname(f.filename) || '.flac' };
  }
  throw new Error('ComfyUI did not finish in time.');
}
async function status(url) {
  const s = await (await get(base(url) + '/system_stats')).json(), gaps = await missing(buildGraph({ prompt: 'x', seconds: 1, seed: 1 }), url);
  return { url: base(url), version: s.system && s.system.comfyui_version, devices: (s.devices || []).map(d => ({ name: d.name, vram_gb: +(d.vram_total / 2 ** 30).toFixed(1), free_gb: +(d.vram_free / 2 ** 30).toFixed(1) })), ready: !gaps.length, missing: gaps };
}
module.exports = { buildGraph, run, status };
