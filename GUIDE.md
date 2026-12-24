---
category: Running combat
audience: GM
---

# Auto Defeat

When a monster or NPC drops to 0 hit points, Auto Defeat marks it as defeated in the combat tracker for you, so dead enemies stop taking turns.

## What it's for

In a busy fight, it's easy to forget to mark a fallen enemy as defeated, and then its turn comes up in the tracker anyway. This module does it the moment the creature hits 0 HP.

## How it plays at the table

Just run combat as normal. When a creature that isn't a player character reaches 0 HP:

- it's marked **defeated** in the combat tracker and its token gets the large skull,
- its conditions and timed effects are cleared, and any spell animations on its token stop.

If you've turned on **Skip Defeated** in the combat tracker's settings, its turns are skipped. Heal it above 0 HP and it's no longer marked defeated (the cleared effects don't come back).

Player characters, and anything a player owns, are never touched, so a dying PC still gets their death saves.

## Settings

Under **Configure Settings → [Grainserver] Auto Defeat**, **When a non-player creature drops to 0 HP**:

- **Mark defeated** (default): as described above.
- **Remove from the combat**: the creature is taken out of the combat tracker entirely.
- **Do nothing**: switches the module off without uninstalling it.

## Good to know

- It only acts while a GM is logged in.
- It needs the D&D 5e system, and works on Foundry 13 and 14.
- On Foundry 14, the D&D 5e system has a similar combat setting, **Auto-Apply Downed**. You can leave it off: Auto Defeat does the job by itself. If you turn it on, the two work together, and any creature that isn't a player's still ends up defeated with the large skull, important NPCs included. Turn it on if you'd like player characters marked Unconscious automatically too.
