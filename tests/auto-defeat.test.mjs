import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";

// A small stand-in for the parts of Foundry and dnd5e the module touches. Document changes land after a short delay,
// as they do through the server, and refuse the same things the server refuses (a second effect with the same id,
// deleting an effect that's gone).
const DELAY = 15;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const handlers = {};
let settings, log, nextId = 1;

globalThis.Hooks = { once: (n, f) => (handlers[n] = f), on: (n, f) => (handlers[n] = f) };
globalThis.CONFIG = { specialStatusEffects: { DEFEATED: "dead" } };
globalThis.foundry = { utils: { getProperty: (o, path) => path.split(".").reduce((v, k) => v?.[k], o) } };
const gm = { id: "gm" };
globalThis.game = {
  user: gm,
  users: { activeGM: gm },
  combats: [],
  modules: new Map(),
  settings: {
    settings: { has: (key) => key in settings },
    register: () => {},
    get: (ns, key) => settings[`${ns}.${key}`],
  },
};
const { SYSTEM_WAIT } = await import("../scripts/auto-defeat.mjs");

class Actor {
  constructor({ type = "npc", owned = false, important = false, hp = 10 } = {}) {
    const id = `a${nextId++}`;
    Object.assign(this, { id, uuid: `Actor.${id}`, type, hasPlayerOwner: owned, isToken: false });
    this.system = { attributes: { hp: { value: hp } }, traits: { important } };
    this.effects = [];
  }
  get statuses() { return new Set(this.effects.flatMap((e) => [...e.statuses])); }
  get inCombat() { return combat.combatants.some((c) => c.actorId === this.id); }
  getActiveTokens() { return []; }
  /** A condition, or with `statuses` empty some other effect. Foundry 14 no longer counts a condition without a duration as temporary. */
  effect(id, { flags = {}, statuses = [id], timed = false } = {}) {
    const v14 = "dnd5e.autoApplyDowned" in settings;
    const e = { id: `dnd5e${id}`, statuses: new Set(statuses), flags, isTemporary: timed || (!v14 && statuses.length > 0) };
    e.getFlag = (scope, key) => e.flags[scope]?.[key];
    e.update = async (d) => { await wait(DELAY); (e.flags.core ??= {}).overlay = d["flags.core.overlay"]; log.push(`overlay ${id}`); };
    return e;
  }
  async create(effect) {
    await wait(DELAY);
    if (this.effects.some((e) => e.id === effect.id)) throw new Error(`${effect.id} already exists`);
    this.effects.push(effect);
  }
  async deleteEmbeddedDocuments(_type, ids) {
    await wait(DELAY);
    for (const id of ids) {
      const at = this.effects.findIndex((e) => e.id === id);
      if (at < 0) throw new Error(`${id} does not exist`);
      this.effects.splice(at, 1);
    }
    log.push(`delete ${ids}`);
  }
  async toggleStatusEffect(id, { active, overlay = false }) {
    log.push(`toggle ${id} ${active}`);
    const has = this.effects.find((e) => e.id === `dnd5e${id}`);
    if (active) return has ? true : this.create(this.effect(id, { flags: { core: { overlay } } }));
    if (has) await this.deleteEmbeddedDocuments("ActiveEffect", [has.id]);
  }
  /** Change hit points and let dnd5e 6 react the way its Actor5e#updateDowned does, then the module. */
  setHP(value) {
    this.system.attributes.hp.value = value;
    const system = this.updateDowned().catch((err) => log.push(`dnd5e failed: ${err.message}`));
    handlers.updateActor(this, { system: { attributes: { hp: { value } } } });
    return system;
  }
  async updateDowned() {
    await wait(systemDelay);
    const mode = settings["dnd5e.autoApplyDowned"] ?? "none";
    if (mode === "none") return;
    if (this.system.attributes.hp.value) {
      return this.deleteEmbeddedDocuments("ActiveEffect", this.effects.filter((e) => e.flags.dnd5e?.autoDowned).map((e) => e.id));
    }
    if (!this.inCombat || this.statuses.has("dead") || this.type !== "npc") return;
    const id = !this.system.traits.important ? "dead" : mode === "deadOnly" ? null : "unconscious";
    if (id) await this.create(this.effect(id, { flags: { dnd5e: { autoDowned: true }, core: { overlay: id === "dead" } } }));
  }
}

let combat, systemDelay;
function fight(actor) {
  combat = { combatants: [] };
  combat.deleteEmbeddedDocuments = async (_t, [id]) => { await wait(DELAY); combat.combatants = combat.combatants.filter((c) => c.id !== id); log.push("removed from combat"); };
  const c = { id: "c1", actorId: actor.id, combat, defeated: false, token: { actorLink: true } };
  c.update = async (d) => { await wait(DELAY); Object.assign(c, d); };
  combat.combatants.push(c);
  game.combats = [combat];
  return c;
}
const dead = (a) => a.effects.filter((e) => e.statuses.has("dead"));
const settled = () => wait(DELAY * 12);
let errors;

beforeEach(() => {
  settings = { "auto-defeat.mode": "defeat" };
  log = [];
  errors = [];
  systemDelay = 0;
  console.error = (...args) => errors.push(args.join(" "));
});

test("dnd5e 5: at 0 HP the creature is defeated, gets the large skull and loses its conditions", async () => {
  const a = new Actor(), c = fight(a);
  a.effects.push(a.effect("poisoned"));
  a.setHP(0);
  await settled();
  assert.equal(c.defeated, true);
  assert.equal(dead(a).length, 1);
  assert.equal(dead(a)[0].getFlag("core", "overlay"), true);
  assert.deepEqual([...a.statuses], ["dead"]);
  assert.deepEqual(errors, []);
});

for (const v14 of [false, true]) {
  test(`Foundry ${v14 ? 14 : 13}: conditions and timed effects are cleared, permanent and hidden ones stay`, async () => {
    if (v14) settings["dnd5e.autoApplyDowned"] = "none";
    const a = new Actor();
    fight(a);
    // dnd5e never counts an effect it conceals from the GM as temporary.
    const hidden = Object.assign(a.effect("cursed"), { isConcealed: true, isTemporary: false });
    a.effects.push(a.effect("poisoned"), a.effect("concentrating"), a.effect("bless", { statuses: [], timed: true }), a.effect("aura", { statuses: [] }), hidden);
    a.setHP(0);
    await settled();
    assert.deepEqual(a.effects.map((e) => e.id).sort(), ["dnd5eaura", "dnd5ecursed", "dnd5edead"]);
    assert.deepEqual(errors, []);
  });
}

test("healing undoes it", async () => {
  const a = new Actor(), c = fight(a);
  a.setHP(0);
  await settled();
  a.setHP(5);
  await settled();
  assert.equal(c.defeated, false);
  assert.equal(dead(a).length, 0);
  assert.deepEqual(errors, []);
});

test("player characters and player-owned creatures are left alone", async () => {
  for (const opts of [{ type: "character" }, { owned: true }]) {
    const a = new Actor(opts), c = fight(a);
    a.setHP(0);
    await settled();
    assert.equal(c.defeated, false);
    assert.equal(a.effects.length, 0);
  }
});

test("only the active GM's client acts, and 'Do nothing' does nothing", async () => {
  const a = new Actor(), c = fight(a);
  game.users.activeGM = { id: "other" };
  a.setHP(0);
  await settled();
  game.users.activeGM = gm;
  assert.equal(c.defeated, false);
  settings["auto-defeat.mode"] = "off";
  a.setHP(0);
  await settled();
  assert.equal(c.defeated, false);
});

for (const mode of ["none", "deadOnly", "npcs", "all"]) {
  for (const important of [false, true]) {
    for (const delay of [0, 60]) {
      test(`dnd5e 6 with Auto-Apply Downed "${mode}", important=${important}, dnd5e ${delay} ms behind: one skull, both ways`, async () => {
        settings["dnd5e.autoApplyDowned"] = mode;
        systemDelay = delay;
        const a = new Actor({ important }), c = fight(a);
        a.effects.push(a.effect("poisoned"));
        a.setHP(0);
        await settled();
        assert.equal(c.defeated, true);
        assert.deepEqual([...a.statuses], ["dead"]);
        assert.equal(dead(a).length, 1);
        assert.equal(dead(a)[0].getFlag("core", "overlay"), true);
        a.setHP(5);
        await settled();
        assert.equal(c.defeated, false);
        assert.equal(a.effects.length, 0);
        assert.deepEqual(errors, []);
        assert.deepEqual(log.filter((l) => l.startsWith("dnd5e failed")), []);
      });
    }
  }
}

test("dnd5e 6, Remove from the combat: dnd5e adds its Dead first, then the creature leaves the combat", async () => {
  settings["dnd5e.autoApplyDowned"] = "deadOnly";
  settings["auto-defeat.mode"] = "remove";
  systemDelay = 60;
  const a = new Actor();
  fight(a);
  a.setHP(0);
  await settled();
  assert.equal(combat.combatants.length, 0);
  assert.equal(dead(a).length, 1);
  assert.equal(dead(a)[0].getFlag("dnd5e", "autoDowned"), true);
  assert.deepEqual(errors, []);
});

test("a creature healed straight after dropping isn't left defeated", async () => {
  for (const mode of [undefined, "deadOnly"]) {
    if (mode) settings["dnd5e.autoApplyDowned"] = mode;
    const a = new Actor(), c = fight(a);
    a.setHP(0);
    await wait(DELAY);
    a.setHP(5);
    // dnd5e's Dead can land after dnd5e has already looked for one to take off; the module takes it off then.
    await wait(SYSTEM_WAIT + DELAY * 12);
    assert.equal(c.defeated, false, `mode ${mode}`);
    assert.equal(dead(a).length, 0, `mode ${mode}`);
    assert.deepEqual(errors, []);
  }
});

test("a creature that already has the small Dead icon gets the large skull", async () => {
  settings["dnd5e.autoApplyDowned"] = "deadOnly";
  const a = new Actor();
  fight(a);
  a.effects.push(a.effect("dead"));
  a.setHP(0);
  await settled();
  assert.equal(dead(a).length, 1);
  assert.equal(dead(a)[0].getFlag("core", "overlay"), true);
});

test("if dnd5e never adds its effect, the module marks the creature itself", async () => {
  settings["dnd5e.autoApplyDowned"] = "deadOnly";
  systemDelay = SYSTEM_WAIT * 2;
  const a = new Actor(), c = fight(a);
  a.setHP(0);
  await wait(SYSTEM_WAIT + DELAY * 6);
  assert.equal(c.defeated, true);
  assert.equal(dead(a).length, 1);
});
