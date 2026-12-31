# Fishes — Brief (AI notes)

**Updated:** 2026-12-31 (consolidated)

Current state only. History is in `CHANGELOG.md`, surprises in `lessons.md`, questions and answers in `convo/`.

## Current state

- Plain HTML/CSS/JS canvas game at the repo root. No build step. No full game timed on a device yet.
- **Version:** `CFG.VERSION` is 0.11; 0.12 is unreleased on `main` (last merge #33). Some code comments say v0.13; those changes are listed under 0.12 in the changelog.
- **Levels:** 20 levels, five depth zones. Each level has its first species plus five forms (biter, swift, tough, striker, guard, cruiser); the next form is random, weighted by how you played. After level 20 the goal keeps rising (endless). Easy and Calm end at 5:00; Medium and Hard at 15:00.
- **Eating:** plankton and chum are food to level 4 only. Edible fish are at most 0.87x your size; the floor is none on levels 1-4, half your size on 5-10, 80% above 10. You never eat or fight your own species.
- **Fighting:** any two fish that touch can fight; each bites for its attack value.
- **Followers:** school, bought allies and friends are at most 5 together. Ally price = living allies + 1. Allies get half a meal's EXP (`ALLY_SHARE`), stay within 300 px (`LEASH`), and have an Attack button.
- **World:** wraps left to right, fixed height, width grows by level. Mini map, anemone safe spots, kelp, currents, tide, creatures, optional trash and background items.
- **Looks:** Settings → Look: realistic (default), pastel, ink, dark.
- **Family database:** `fish_notes` (Family project) holds player notes with a status (start, testing, done). Notes are arriving from devices, so sign-in and saving work.

## Where things are

- `js/species.js`: `FishData`, levels, `TUNING` (balance knobs), `CONFIG` (version, build, Family URL and publishable key).
- `js/game.js`: simulation, NPC and pod AI, input, panel. Test hook `window.FishGame`.
- `js/fishart.js`: fish drawing only. `js/family.js`, `js/notes.js`, `js/sound.js`.
- `tools/playtest.js` (rules and smoke), `tools/balance.js` (bot games), `tools/gallery.html`.
- Skills: `.claude/skills/`.

## Balance (measured 2026-11-21, bots, 4 games per cell)

- Medium: 10 of 12 reach level 20 in 11-15 minutes, about 1 life lost.
- Hard: usually ends at the time cap around level 15-16.
- Easy: ends at 5:00 around level 10-11.

## Open

See `todo.md` for device checks. From family notes (read 2026-12-31), not built:

- Bait fish swimming in bigger defensive balls on later levels.
- Scuba divers and shipwrecks.
- Allies still eat tiny fish, plankton and chum, and pass you the EXP.
- Larger chum on later levels.

Waiting on a decision:

- EXP needed doubling each level, or a 1-5 EXP cap per fish. Either would replace the current meal clamp.
- Whether you may eat your own species (a friend was lost to other fish).
- Level 9 feels too crowded (note of 2026-11-16): thin that level, or leave it to the Denser sea setting.
- Whether Hard should be finishable.
- The milestone art questions: frame budget on older iPads, what to build next.
