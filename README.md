# AutoFoley

Makes game sound effects from the command line. It is built so that an AI can drive it: ask for "a big explosion", then "deeper", then "put breaking glass on top".

Every sound is two files:

- `big_explosion.wav`: 48 kHz, 16 bit, ready for the engine. One-shots are mono so they position properly in 3D. Ambience is stereo and loops without a seam, with loop points in the file.
- `big_explosion.json`: everything needed to rebuild that sound exactly, sample for sample, plus every earlier version, so changes can be undone.

It needs Node 18 or later and nothing else. `ffmpeg` is needed only to import recordings that are not 48 kHz WAV, and for AI sounds.

```
node foley.js make big_explosion --kind explosion --set size=0.95 punch=0.8
node foley.js edit big_explosion --fx pitch=-3 low_db=3 --note "deeper"
node foley.js add  big_explosion --preset Glass --fx at=0.12 gain_db=-8
node foley.js undo big_explosion
node foley.js variations big_explosion --count 5
```

To give related sounds the same loudness, put them in a category and level it:

```
node foley.js make hit_wood --preset Wood --category impacts
node foley.js level impacts --target -18
```

Targets are in LUFS, the standard measure of perceived loudness, and are kept in `categories.json`. Without `--target` the tool picks the loudest level that every sound in the category reaches cleanly.

Run `node foley.js` for all commands and `node foley.js schema` for every setting. `npm link` installs it as `foley`.

## Where sounds come from

| Source | Good for | Notes |
|---|---|---|
| Synth (`--kind`, `--preset`) | explosions, bullet hits, wind, rain, fire, engine hum, drones | Instant, endless variations, no licence attached |
| Patches (`--patch`) | lasers, alarms, hums, creaks, rotary guns, interface sounds | A small JSON file of tones, noise, clicks and struck material; examples in `patches/` |
| ComfyUI (`--prompt`) | anything recognisable: doors, creatures, vehicles, crowds | Uses Stable Audio 3 Small SFX by default |
| Your recordings (`--file`) | anything you have the rights to | Copied into `sources/` |

A sound can mix all of them.

## ComfyUI

Start ComfyUI, then run `node foley.js comfy`. It lists any missing model file, where to download it and which folder it goes in. Versions from 0.28 are known to work. Set `COMFYUI_URL` if ComfyUI is not at `http://127.0.0.1:8188`.

To use another model, export its workflow with "Export (API)", put `{{prompt}}`, `{{seconds}}` and `{{seed}}` where those values go, and pass it with `--workflow my.json`.

Stable Audio 3 Small SFX is under the Stability AI Community License: free for commercial use below 1 million USD of yearly revenue, and you own what you generate. Check https://stability.ai/license before you ship.

## Exactness

- Synth sounds and edits rebuild exactly. `node foley.js verify` checks every sample. Tags that other programs add to a WAV are ignored. A change to the synth raises the engine version stored in the metadata.
- AI output can differ between graphics cards, so the generated audio is kept in `sources/` and the metadata points to it by checksum. Keep `sources/` with the sounds. If it is lost, `rebuild` generates it again and tells you if it came out different.

## Files

`foley.js` commands, `sound.js` layers and effects, `autofoley.js` synth, `patch.js` patches, `comfy.js` ComfyUI, `AGENTS.md` instructions for an AI. Tests: `npm test`.

## License

[MIT](LICENSE). It covers this tool, not the AI models you run with it, which have their own licenses.
