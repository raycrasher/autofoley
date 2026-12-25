# Making sounds with AutoFoley

Use `node foley.js` for every sound request. Never edit a `.wav` or its `.json` by hand. Output is JSON. Errors say what to do.

## Making one

1. Pick a source. Explosions, hits, wind, weather and drones: the synth (`--preset` or `--kind` with `--set`). Something recognisable that the synth has no kind for (door, creature, vehicle, voice-like): `--prompt`, which needs ComfyUI (`node foley.js comfy` says if it is ready).
   Lasers, alarms, hums, creaks, motors and interface sounds: a patch, a small JSON file of simple parts, passed with `--patch`. `schema` lists the parts. Copy one from `patches/` and change it.
2. Name it for what it is in the game: `big_explosion`, `hit_metal`.
3. Read `measured` in the result. You cannot hear the sound, so use it: `warnings`, `seconds`, `starts_at` (how late it is first heard), and `energy_percent`. Fix warnings unless the person asked for that effect.
4. Give the person the WAV and say what you made in one line. Do not claim that it sounds good; ask what to change.

Run `node foley.js schema` before you use a setting for the first time.

## Changing one

Work on the existing sound with `edit` and `add`; do not make a new one from scratch. Use `show` first. Pass `--note` with the person's words. Use `--as new_name` when they want to keep both.

| They say | Do |
|---|---|
| deeper, heavier, bigger | `--fx pitch=-3 low_db=3`; for an explosion also raise `size` |
| punchier, more impact | `--set punch=` or `hardness=` up, `--fx drive=0.2`, shorter `fade_out` |
| muffled, behind a wall | `--fx high_cut=900` |
| further away | `--set distance=0.7` (synth), or `--fx high_cut=1500 echo=0.4` |
| louder or quieter than the others in its category | `--fx gain_db=3` or `gain_db=-3`; it is an offset from the category's target |
| louder, and it has no category | `--fx drive=0.3 mid_db=3`; peak level is already at the maximum |
| shorter, snappier | `--fx length=1.2 fade_out=0.4` |
| late, laggy | `--fx start=` a little less than `starts_at` |
| in a cave, hall, canyon | `--fx echo=0.6` |
| combine with X | `add <name>` with X as the source, `--fx at= gain_db=` |
| too much X | `edit --layer X --fx gain_db=-6`, or lower that synth setting |
| same but different | `edit --seed 2`, or `variations` for a set |
| change a patch | edit its JSON file, then `edit <name> --patch file.json` |
| go back | `undo` |

Settings are absolute, not relative: to go deeper again after `pitch=-3`, set `pitch=-6`.

## Levels that match

Put related sounds in a category (`--category impacts` in `make` or `edit`), then run `level impacts`. Every sound in it gets the same perceived loudness, and later ones join at that level by themselves.

- With `--target -18` you choose the level in LUFS. Without it, the tool uses the category's saved target, or else the loudest level that all of its sounds reach cleanly.
- One-shots are measured by their loudest 0.4 seconds, loops by their average. Keep the two in separate categories, and do not mix mono and stereo in one.
- Act on warnings: a target that a sound cannot reach, or heavy limiting, means the target is too high.
- Differences between categories (explosions over footsteps) come from their targets or from the game's mixer.

## Good to know

- 0 dB for a layer means as loud as a normal single sound. Start added layers around -6 to -10.
- Sounds that repeat a lot (gunfire hits, footsteps) need 4 or more variations.
- In a loop, the first looping layer sets the length and the others fit to it.
- An ambience contains only the layers you name in `--set`.
- For AI prompts, name the source, material, space and how it develops: "Heavy steel blast door slams shut in a concrete corridor, metallic clang, short echo." Set `--seconds`. Try two or three seeds.
