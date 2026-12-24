/**
 * Auto Defeat (Foundry v13 and v14, dnd5e 5 and 6)
 * When a creature no player owns drops to 0 HP, its combatant is marked defeated (dead overlay on the
 * token, skipped in turn order when the tracker's "Skip Defeated" option is on), or removed from the
 * combat, depending on the setting. It also loses its temporary effects (conditions and timed effects on its
 * sheet) and any Sequencer/JB2A animations attached to its token. Healing it above 0 HP undoes "defeated"
 * (cleared effects are not restored). Player characters are never touched.
 * Runs only on the active GM's client.
 */
const MOD = "auto-defeat";
/** Longest wait, in milliseconds, for dnd5e 6 to add or remove its own Dead or Unconscious (see systemWillMark). */
export const SYSTEM_WAIT = 1500;

Hooks.once("init", () => {
  game.settings.register(MOD, "mode", {
    name: "When a non-player creature drops to 0 HP",
    hint: "Mark defeated keeps it in the tracker (skull icon, skipped if Skip Defeated is on in the combat tracker settings) and is undone if it's healed. Remove deletes it from the combat.",
    scope: "world", config: true, type: String, default: "defeat",
    choices: { defeat: "Mark defeated", remove: "Remove from the combat", off: "Do nothing" },
  });
});

const isActiveGM = () => game.user === game.users.activeGM;
const isNPC = (actor) => actor && actor.type !== "character" && !actor.hasPlayerOwner;
const defeatedId = () => CONFIG.specialStatusEffects.DEFEATED;

/** Combatants (in any combat) that belong to this actor; for unlinked tokens, only that token's combatant. */
function combatantsOf(actor) {
  const out = [];
  for (const combat of game.combats) {
    for (const c of combat.combatants) {
      if (actor.isToken ? c.tokenId === actor.token?.id && c.sceneId === actor.token?.parent?.id : c.actorId === actor.id && c.token?.actorLink !== false)
        out.push(c);
    }
  }
  return out;
}

/**
 * A timed effect or a condition. Foundry 14 only counts effects with a duration as temporary, so conditions are
 * looked at separately. dnd5e counts the effects it conceals as not temporary.
 */
const isTemporary = (e) => e.isTemporary || (e.statuses.size > 0 && !e.isConcealed);

/** Remove the creature's own temporary effects (statuses, timed effects) and end animations on its token. */
async function clearTemporary(actor) {
  const ids = actor.effects.filter((e) => isTemporary(e) && !e.statuses.has(defeatedId())).map((e) => e.id);
  if (ids.length) await actor.deleteEmbeddedDocuments("ActiveEffect", ids);
  if (game.modules.get("sequencer")?.active) {
    for (const token of actor.getActiveTokens(true)) {
      try { await Sequencer.EffectManager.endEffects({ object: token }); } catch (err) { console.warn(`${MOD} | could not end animations`, err); }
    }
  }
}

/**
 * Give the creature the Dead condition exactly as right-clicking it in the token HUD does: a large skull
 * overlay covering the whole token. If Dead is already on it as a small icon, enlarge it to the overlay.
 */
async function markDead(actor) {
  const id = defeatedId();
  const existing = actor.effects.filter((e) => e.statuses.has(id));
  if (!existing.length) return actor.toggleStatusEffect(id, { active: true, overlay: true });
  for (const e of existing) if (!e.getFlag("core", "overlay")) await e.update({ "flags.core.overlay": true });
}

/** dnd5e 6's own "Auto-Apply Downed" combat setting: none, deadOnly, npcs or all. dnd5e 5 doesn't have it. */
const autoApplyDowned = () => (game.settings.settings.has("dnd5e.autoApplyDowned") ? game.settings.get("dnd5e", "autoApplyDowned") : "none");
const systemEffects = (actor) => actor.effects.filter((e) => e.getFlag("dnd5e", "autoDowned"));

/**
 * Is dnd5e about to put its own Dead or Unconscious on this creature, which just dropped to 0 HP? It does so from the
 * same hit point change, under the same effect id a Dead of ours would have, so whichever came second would fail.
 * These are the conditions in dnd5e's Actor5e#updateDowned.
 */
function systemWillMark(actor) {
  const setting = autoApplyDowned();
  if (setting === "none" || actor.type !== "npc" || !actor.inCombat || actor.statuses.has(defeatedId())) return false;
  return !actor.system.traits?.important || (setting !== "deadOnly" && !actor.statuses.has("unconscious"));
}

/** Wait until test() is true, for SYSTEM_WAIT at most. */
async function until(test) {
  const end = Date.now() + SYSTEM_WAIT;
  while (!test() && Date.now() < end) await new Promise((r) => setTimeout(r, 25));
}

/** Bring the creature's combatants and Dead condition in line with the hit points it has now. */
async function settle(actor) {
  const mode = game.settings.get(MOD, "mode");
  if (mode === "off") return;
  const combatants = combatantsOf(actor);
  if (!combatants.length) return;
  const down = () => actor.system.attributes.hp.value <= 0;
  if (down()) {
    const wait = systemWillMark(actor);
    if (mode === "defeat") for (const c of combatants) if (!c.defeated) await c.update({ defeated: true });
    // dnd5e only marks creatures that are in combat, so this also has to come before removing it.
    if (wait) await until(() => systemEffects(actor).length || !down());
    if (!down()) return; // healed meanwhile: that change is next in the queue
    await clearTemporary(actor);
    if (mode === "remove") for (const c of combatants) await c.combat.deleteEmbeddedDocuments("Combatant", [c.id]);
    await markDead(actor);
  } else if (mode === "defeat") {
    for (const c of combatants) if (c.defeated) await c.update({ defeated: false });
    if (autoApplyDowned() !== "none") await until(() => !systemEffects(actor).length || down());
    if (!down() && actor.statuses.has(defeatedId())) await actor.toggleStatusEffect(defeatedId(), { active: false });
  }
}

/** One creature's changes are handled one at a time, so a quick heal can't overtake the drop to 0 HP before it. */
const queue = new Map();

Hooks.on("updateActor", (actor, changed) => {
  if (!isActiveGM() || !isNPC(actor)) return;
  if (foundry.utils.getProperty(changed, "system.attributes.hp.value") === undefined) return;
  const run = (queue.get(actor.uuid) ?? Promise.resolve())
    .then(() => settle(actor))
    .catch((err) => console.error(`${MOD} | failed`, err))
    .finally(() => { if (queue.get(actor.uuid) === run) queue.delete(actor.uuid); });
  queue.set(actor.uuid, run);
});
