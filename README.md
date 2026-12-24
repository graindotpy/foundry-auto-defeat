# [Grainserver] Auto Defeat

When a non-player creature drops to 0 HP, Auto Defeat marks it defeated in the combat tracker (or removes it from the combat).

- Foundry VTT v13 with dnd5e 5.x (tested on 13.351 and 5.3.3), or v14 with dnd5e 6.x (tested on 14.371 and 6.1.2).
  One release covers both.

## Use

**Configure Settings → Auto Defeat → When a non-player creature drops to 0 HP**:

- **Mark defeated** (default): the combatant is marked defeated and the token gets the large Dead skull overlay. It is skipped in turn order if *Skip Defeated* is on in the combat tracker settings. Healing it above 0 HP undoes this.
- **Remove from the combat**: the combatant is deleted from the combat.
- **Do nothing**: the module is idle.

At 0 HP it also clears the creature's temporary effects (conditions and timed effects) and ends any Sequencer/JB2A animations on its token. Cleared effects are not restored on healing. Player characters and anything a player owns are never touched. It runs only on the active GM's client.

dnd5e 6 has a combat setting of its own, **Auto-Apply Downed** (off by default), which puts Dead or Unconscious on
creatures at 0 HP from the same hit point change. When it's on, Auto Defeat waits for dnd5e's condition (1.5 seconds at
most) and builds on it, because both would otherwise create the same effect id and one of them would fail. Changes to
one creature are handled one at a time, so a quick heal can't overtake the drop to 0 HP before it.

## Install

In Foundry's **Add-on Modules → Install Module**, paste this manifest URL:

```
https://github.com/graindotpy/foundry-auto-defeat/releases/latest/download/module.json
```

If the module is already installed by hand (as `auto-defeat`), installing from the manifest replaces it and keeps
your world's settings, because the module id is the same.

## Releases

Every merge to `main` publishes a GitHub release (`.github/workflows/release.yml`), so Foundry's
**Check for updates** picks it up. The version is MAJOR.MINOR from `module.json` plus the workflow run
number, so it always goes up. Bump MAJOR.MINOR in `module.json` by hand when you want to.

## Develop

```
npm test                                  # unit tests, no Foundry needed
node tests/live/run-live.mjs [instance]   # live test on a private Foundry (Adam-PC, FoundryKeeper's fk-live tool)
```

The live test runs on whichever Foundry the instance has. Run it on both v13 and v14 before a release: the checks for
Auto-Apply Downed only run on dnd5e 6.
