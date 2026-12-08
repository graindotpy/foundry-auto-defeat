/**
 * Auto Defeat (Foundry v13, dnd5e)
 * When a creature no player owns drops to 0 HP, its combatant is marked defeated (dead overlay on the
 * token, skipped in turn order when the tracker's "Skip Defeated" option is on), or removed from the
 * combat, depending on the setting. It also loses its temporary effects (conditions and timed effects on its
 * sheet) and any Sequencer/JB2A animations attached to its token. Healing it above 0 HP undoes "defeated"
 * (cleared effects are not restored). Player characters are never touched.
 * Runs only on the active GM's client.
 */
const MOD = "auto-defeat";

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

/** Remove the creature's own temporary effects (statuses, timed effects) and end animations on its token. */
async function clearTemporary(actor) {
  const ids = actor.effects.filter((e) => e.isTemporary && !e.statuses.has(defeatedId())).map((e) => e.id);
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

Hooks.on("updateActor", async (actor, changed) => {
  if (!isActiveGM() || !isNPC(actor)) return;
  const hp = foundry.utils.getProperty(changed, "system.attributes.hp.value");
  if (hp === undefined) return;
  const mode = game.settings.get(MOD, "mode");
  if (mode === "off") return;
  const combatants = combatantsOf(actor);
  if (!combatants.length) return;
  try {
    if (hp <= 0) {
      await clearTemporary(actor);
      if (mode === "remove") {
        for (const c of combatants) await c.combat.deleteEmbeddedDocuments("Combatant", [c.id]);
      } else {
        for (const c of combatants) if (!c.defeated) await c.update({ defeated: true });
      }
      await markDead(actor);
    } else if (mode === "defeat") {
      for (const c of combatants) if (c.defeated) await c.update({ defeated: false });
      if (actor.statuses.has(defeatedId())) await actor.toggleStatusEffect(defeatedId(), { active: false });
    }
  } catch (err) { console.error(`${MOD} | failed`, err); }
});
