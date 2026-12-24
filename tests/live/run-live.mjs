/**
 * Live test of [Grainserver] Auto Defeat on a private Foundry instance managed by FoundryKeeper's fk-live tool
 * (Adam-PC: ~/Documents/FoundryKeeper/live-test). Needs no LegendKeeper access. Runs on Foundry v13 with dnd5e 5 and
 * on v14 with dnd5e 6, whichever the instance has; the checks of dnd5e 6's own "Auto-Apply Downed" setting run only there.
 *
 *   node tests/live/run-live.mjs [instance=ad1]
 *
 * Creates the instance on first use (a copy of the test world, with the FoundryKeeper module removed so nothing
 * talks to LegendKeeper), links this checkout in as the auto-defeat module, holds the instance's test lock, runs the
 * checks in a headless Chrome as GM user claude2, then stops the server again.
 *
 * Env: FK_LIVE_HOME, FOUNDRY_USER (default claude2), HEADED=1, KEEP_UP=1 (leave the server running),
 *      SHOTS (screenshot folder, default <FK_LIVE_HOME>/auto-defeat-shots).
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync, lstatSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const MODULE_DIR = resolve(HERE, "../..");
const HOME = resolve(process.env.FK_LIVE_HOME ?? join(homedir(), "Documents/FoundryKeeper/live-test"));
const FK = join(HOME, "repo/tools/live/fk-live.mjs");
const NAME = process.argv[2] ?? "ad1";
const INST = join(HOME, "instances", NAME);
const SHOTS = resolve(process.env.SHOTS ?? join(HOME, "auto-defeat-shots"));
const USER = process.env.FOUNDRY_USER ?? "claude2";
const MOD = "auto-defeat";
const win = process.platform === "win32";

const fk = (...args) => {
  const r = spawnSync(process.execPath, [FK, ...args], { stdio: "inherit", env: process.env });
  if (r.status !== 0) throw new Error(`fk-live ${args.join(" ")} failed (${r.status})`);
};
function link(target, at) {
  try { if (lstatSync(at)) rmSync(at, { recursive: false, force: true }); } catch {}
  symlinkSync(resolve(target), at, win ? "junction" : "dir");
}

// 1. Instance: create once, swap FoundryKeeper out for this module.
if (!existsSync(join(INST, "instance.json"))) fk("init", NAME);
const fkLink = join(INST, "Data/modules/foundrykeeper");
try { if (lstatSync(fkLink)) rmSync(fkLink, { recursive: false, force: true }); } catch {}
link(MODULE_DIR, join(INST, "Data/modules", MOD));
const meta = JSON.parse(readFileSync(join(INST, "instance.json"), "utf8"));
const URL_ = `http://127.0.0.1:${meta.port}`;

// 2. Lock (same format as fk-live, so fk-live and its idle timer respect it).
const lockFile = join(INST, "test.lock");
const lockText = () => `auto defeat live test pid ${process.pid} ${new Date().toISOString()}\n`;
try { writeFileSync(lockFile, lockText(), { flag: "wx" }); }
catch (e) {
  if (e.code !== "EEXIST") throw e;
  const pid = Number(/pid (\d+)/.exec(readFileSync(lockFile, "utf8"))?.[1]);
  let alive = false; try { process.kill(pid, 0); alive = true; } catch {}
  if (alive) { console.error(`instance ${NAME} is in use: ${readFileSync(lockFile, "utf8")}`); process.exit(1); }
  writeFileSync(lockFile, lockText());
}
let cleaned = false;
const cleanUp = () => {
  if (cleaned) return; cleaned = true;
  rmSync(lockFile, { force: true });
  if (process.env.KEEP_UP) { console.log(`KEEP_UP set: server left running (stop with fk-live stop ${NAME})`); return; }
  // Only this instance: `fk-live down` would also stop other tests' servers that hold no lock at that moment.
  try { fk("stop", NAME); } catch (e) { console.error(e.message); }
};
process.on("exit", cleanUp);
process.on("SIGINT", () => process.exit(130));

// 3. Run.
const results = [];
const check = (name, ok, detail = "") => {
  results.push({ name, ok: !!ok });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  ${typeof detail === "string" ? detail : JSON.stringify(detail)}` : ""}`);
};

let browser;
try {
  fk("start", NAME);
  mkdirSync(SHOTS, { recursive: true });
  const { chromium } = await import(pathToFileURL(join(HOME, "node_modules/playwright-core/index.mjs")).href);
  browser = await chromium.launch({ channel: "chrome", headless: !process.env.HEADED,
    args: ["--enable-gpu", "--ignore-gpu-blocklist"] });
  const page = await (await browser.newContext({ viewport: { width: 1600, height: 1000 } })).newPage();
  const errors = [], ours = [];
  let phase = "login";
  page.on("pageerror", (e) => errors.push(`[${phase}] ${e.stack ?? e}`));
  // Errors, and v14's deprecation warnings, that name this module.
  page.on("console", (m) => { if (["error", "warning"].includes(m.type()) && /auto-defeat/i.test(m.text())) ours.push(`[${phase}] ${m.text()}`); });

  const login = async () => {
    await page.goto(`${URL_}/join`);
    await page.selectOption('select[name="userid"], select[name="userId"]', { label: USER }); // v13, v14
    await page.click('button[name="join"]');
    await page.waitForFunction(() => window.game?.ready === true, null, { timeout: 120000 });
  };
  await login();
  const needsReload = await page.evaluate(async (MOD) => {
    const conf = foundry.utils.deepClone(game.settings.get("core", "moduleConfiguration"));
    if (conf[MOD] && !conf.foundrykeeper) return false;
    await game.settings.set("core", "moduleConfiguration", { ...conf, [MOD]: true, foundrykeeper: false });
    return true;
  }, MOD);
  if (needsReload) { await page.waitForTimeout(1000); await login(); }

  const versions = await page.evaluate((MOD) => {
    const gl = document.createElement("canvas").getContext("webgl2");
    const info = gl?.getExtension("WEBGL_debug_renderer_info");
    return {
      foundry: game.version, dnd5e: game.system.version, active: game.modules.get(MOD)?.active, title: game.modules.get(MOD)?.title,
      incompatible: game.modules.get(MOD)?.incompatible ?? null, activeGM: game.users.activeGM?.name,
      modules: game.modules.filter((m) => m.active).map((m) => m.id), gpu: info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : null,
    };
  }, MOD);
  console.log("versions", JSON.stringify(versions));
  check("module active", versions.active);
  check("title has the [Grainserver] prefix", versions.title === "[Grainserver] Auto Defeat", versions.title);
  check("the test user is the active GM", versions.activeGM === USER, versions.activeGM);
  const v6 = Number(versions.dnd5e.split(".")[0]) >= 6;

  phase = "fixture";
  await page.evaluate(async (MOD) => {
    const NAMES = "Auto Defeat Test";
    window.ad = {
      sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
      clear: async () => {
        for (const c of game.combats.filter((c) => c.scene?.name === NAMES)) await c.delete();
        for (const s of game.scenes.filter((s) => s.name === NAMES)) await s.delete();
        for (const a of game.actors.filter((a) => a.name.startsWith("AD "))) await a.delete();
        for (const u of game.users.filter((u) => u.name === "AD Player")) await u.delete();
      },
      /** Fresh tokens of the named actor, in the current combat unless told otherwise. */
      drop: async (name, n = 1, { fight = true } = {}) => {
        const actor = game.actors.getName(name);
        const data = Array.from({ length: n }, () => {
          const i = ad.dropped++;
          return { ...actor.prototypeToken.toObject(), actorId: actor.id, x: 300 + (i % 16) * 100, y: 300 + Math.floor(i / 16) * 100 };
        });
        const tokens = await canvas.scene.createEmbeddedDocuments("Token", data);
        if (fight) await ad.combat.createEmbeddedDocuments("Combatant", tokens.map((t) => ({ tokenId: t.id, sceneId: canvas.scene.id, actorId: t.actorId, initiative: 20 - (ad.dropped % 20) })));
        return tokens;
      },
      dropped: 0,
      /** Wait until nothing about these tokens has changed for a while. */
      settle: async (tokens) => {
        let last = "", since = Date.now(), end = Date.now() + 8000;
        while (Date.now() < end) {
          const now = JSON.stringify(tokens.map(ad.state));
          if (now !== last) { last = now; since = Date.now(); }
          else if (Date.now() - since > 600) return;
          await ad.sleep(50);
        }
      },
      state: (t) => {
        const a = t.actor, c = ad.combat.combatants.find((c) => c.tokenId === t.id);
        const dead = a.effects.filter((e) => e.statuses.has("dead"));
        return { hp: a.system.attributes.hp.value, inCombat: !!c, defeated: c?.defeated ?? null, dead: dead.length,
          overlay: dead.length > 0 && dead.every((e) => e.getFlag("core", "overlay") === true), effects: a.effects.map((e) => e.name).sort() };
      },
      status: (actor, ...ids) => ids.reduce((p, id) => p.then(() => actor.toggleStatusEffect(id, { active: true })), Promise.resolve()),
      timed: (actor, extra = {}) => ActiveEffect.implementation.create({ name: "AD Timed", img: "icons/svg/aura.svg",
        duration: game.release.generation >= 14 ? { value: 10, units: "rounds" } : { rounds: 10 }, ...extra }, { parent: actor }),
      notices: [],
    };
    const notify = ui.notifications.notify;
    ui.notifications.notify = function (message, type, ...rest) {
      if (type === "error") ad.notices.push(String(message?.message ?? message));
      return notify.call(this, message, type, ...rest);
    };
    Hooks.on("dnd5e.damageActor", (actor) => { ad.damaged = (ad.damaged ?? 0) + 1; });
    await ad.clear();
    await game.settings.set(MOD, "mode", "defeat");
    const npc = (name, extra = {}) => ({ name, type: "npc", img: "icons/svg/mystery-man.svg",
      system: { attributes: { hp: { value: 20, max: 20 } }, ...(extra.system ?? {}) }, prototypeToken: { actorLink: !!extra.linked, name },
      ...(extra.ownership ? { ownership: extra.ownership } : {}) });
    const player = await User.create({ name: "AD Player", role: CONST.USER_ROLES.PLAYER });
    await Actor.create(npc("AD Goblin"));
    await Actor.create(npc("AD Boss", { linked: true }));
    await Actor.create(npc("AD Legend", { system: { traits: { important: true } } }));
    await Actor.create(npc("AD Pet", { linked: true, ownership: { default: 0, [player.id]: 3 } }));
    await Actor.create({ name: "AD Hero", type: "character", img: "icons/svg/mystery-man.svg",
      system: { attributes: { hp: { value: 20, max: 20 } } }, prototypeToken: { actorLink: true, name: "AD Hero" } });
    const scene = await Scene.create({ name: NAMES, width: 2400, height: 1600, grid: { size: 100 } });
    const drawn = new Promise((r) => Hooks.on("canvasReady", (c) => { if (c.scene?.id === scene.id) r(); }));
    await scene.activate();
    if (canvas.scene?.id !== scene.id) await scene.view();
    await Promise.race([drawn, ad.sleep(15000)]);
    ad.combat = await Combat.implementation.create({ scene: scene.id, active: true });
  }, MOD);
  await page.waitForFunction(() => canvas.ready && canvas.scene?.name === "Auto Defeat Test", null, { timeout: 30000 });

  phase = "defeat";
  const drop = await page.evaluate(async () => {
    const [a, b] = ad.pair = await ad.drop("AD Goblin", 2);
    await ad.status(a.actor, "poisoned", "prone");
    await ad.timed(a.actor);
    await ActiveEffect.implementation.create({ name: "AD Permanent", img: "icons/svg/aura.svg" }, { parent: a.actor });
    const before = ad.state(a);
    ad.damaged = 0;
    await a.actor.applyDamage(50);
    await ad.settle([a, b]);
    return { before, after: ad.state(a), other: ad.state(b), damaged: ad.damaged };
  });
  check("a goblin dropped to 0 HP is marked defeated", drop.after.defeated === true && drop.after.hp === 0, drop.after);
  check("its token gets one Dead condition, as the large skull", drop.after.dead === 1 && drop.after.overlay, drop.after);
  check("conditions and timed effects are cleared, a permanent effect stays",
    drop.before.effects.length === 4 && drop.after.effects.includes("AD Permanent")
      && !drop.after.effects.some((n) => /poison|prone|timed/i.test(n)), { before: drop.before.effects, after: drop.after.effects });
  check("the other goblin, from the same sheet, is untouched", drop.other.defeated === false && drop.other.dead === 0, drop.other);
  check("dnd5e's own damage event still fires", drop.damaged === 1, `${drop.damaged}`);
  await page.evaluate(async () => { ui.combat.activate?.({ setActive: true }) ?? ui.sidebar.changeTab?.("combat", "primary"); await canvas.animatePan({ x: 700, y: 500, scale: 1.4, duration: 0 }); await ad.sleep(800); });
  await page.screenshot({ path: join(SHOTS, `1-defeated-v${versions.foundry}.png`) });

  const heal = await page.evaluate(async () => {
    const [a] = ad.pair;
    await a.actor.update({ "system.attributes.hp.value": 5 });
    await ad.settle([a]);
    return ad.state(a);
  });
  check("healing it takes off defeated and the skull", heal.defeated === false && heal.dead === 0, heal);

  const quick = await page.evaluate(async () => {
    const [t] = await ad.drop("AD Goblin");
    await t.actor.update({ "system.attributes.hp.value": 0 });
    await t.actor.update({ "system.attributes.hp.value": 8 });
    await ad.settle([t]);
    const healed = ad.state(t);
    await t.actor.update({ "system.attributes.hp.value": 0 });
    await ad.settle([t]);
    return { healed, again: ad.state(t) };
  });
  check("dropping and healing in quick succession leaves it alive", quick.healed.defeated === false && quick.healed.dead === 0, quick.healed);
  check("and it can be defeated again", quick.again.defeated === true && quick.again.dead === 1 && quick.again.overlay, quick.again);

  const many = await page.evaluate(async () => {
    const tokens = await ad.drop("AD Goblin", 6);
    await Promise.all(tokens.map((t) => t.actor.applyDamage(99)));
    await ad.settle(tokens);
    return tokens.map(ad.state);
  });
  check("six goblins dropped at once are all defeated, with one skull each", many.every((s) => s.defeated && s.dead === 1 && s.overlay), many.map((s) => [s.defeated, s.dead]));

  const linked = await page.evaluate(async () => {
    const [t] = await ad.drop("AD Boss");
    await t.actor.update({ "system.attributes.hp.value": 0 });
    await ad.settle([t]);
    const down = ad.state(t);
    await t.actor.update({ "system.attributes.hp.value": 20 });
    await ad.settle([t]);
    return { down, up: ad.state(t) };
  });
  check("a linked boss: defeated at 0 HP, undone by healing", linked.down.defeated && linked.down.dead === 1 && linked.down.overlay
    && !linked.up.defeated && linked.up.dead === 0, linked);

  const small = await page.evaluate(async () => {
    const [t] = await ad.drop("AD Goblin");
    await ad.status(t.actor, "dead");
    const before = ad.state(t);
    await t.actor.update({ "system.attributes.hp.value": 0 });
    await ad.settle([t]);
    return { before, after: ad.state(t) };
  });
  check("a small Dead icon that was already there becomes the large skull", small.before.dead === 1 && !small.before.overlay
    && small.after.dead === 1 && small.after.overlay && small.after.defeated, small);

  const conc = await page.evaluate(async () => {
    const [caster, target] = await ad.drop("AD Goblin", 2);
    await caster.actor.toggleStatusEffect("concentrating", { active: true });
    const c = caster.actor.effects.find((e) => e.statuses.has("concentrating"));
    await ad.timed(caster.actor, { name: "AD Self", origin: c.uuid, flags: { dnd5e: { dependentOn: c.uuid } } });
    await ad.timed(target.actor, { name: "AD Hold", origin: c.uuid, flags: { dnd5e: { dependentOn: c.uuid } } });
    const notices = ad.notices.length;
    await caster.actor.applyDamage(99);
    await ad.settle([caster, target]);
    return { caster: ad.state(caster), target: ad.state(target), notices: ad.notices.slice(notices) };
  });
  check("killing a concentrating caster ends its spell on the target too", conc.caster.defeated && conc.caster.effects.length <= 2
    && !conc.caster.effects.includes("AD Self") && !conc.target.effects.includes("AD Hold") && !conc.target.defeated, conc);

  const skip = await page.evaluate(async () => {
    const before = foundry.utils.deepClone(game.settings.get("core", "combatTrackerConfig"));
    await game.settings.set("core", "combatTrackerConfig", { ...before, skipDefeated: true });
    const seen = [];
    await ad.combat.startCombat();
    for (let i = 0; i < ad.combat.turns.length; i++) { seen.push(ad.combat.combatant.defeated); await ad.combat.nextTurn(); }
    const defeated = ad.combat.turns.filter((c) => c.defeated).length;
    await game.settings.set("core", "combatTrackerConfig", before);
    return { seen, defeated, of: ad.combat.turns.length };
  });
  check("with Skip Defeated on, defeated creatures get no turn", skip.defeated > 0 && skip.seen.length > 1 && !skip.seen.includes(true), skip);

  phase = "players";
  const pcs = await page.evaluate(async () => {
    const tokens = [...await ad.drop("AD Hero"), ...await ad.drop("AD Pet")];
    for (const t of tokens) { await ad.status(t.actor, "poisoned"); await t.actor.update({ "system.attributes.hp.value": 0 }); }
    await ad.settle(tokens);
    return tokens.map((t) => ({ owned: t.actor.hasPlayerOwner, poisoned: t.actor.statuses.has("poisoned"), ...ad.state(t) }));
  });
  check("a player character at 0 HP is left alone", pcs[0].defeated === false && pcs[0].dead === 0 && pcs[0].poisoned, pcs[0]);
  check("a creature a player owns is left alone", pcs[1].owned && pcs[1].defeated === false && pcs[1].dead === 0 && pcs[1].poisoned, pcs[1]);

  const outside = await page.evaluate(async () => {
    const [t] = await ad.drop("AD Goblin", 1, { fight: false });
    await t.actor.update({ "system.attributes.hp.value": 0 });
    await ad.settle([t]);
    return ad.state(t);
  });
  check("a creature outside combat is left alone", outside.dead === 0, outside);

  phase = "modes";
  const modes = await page.evaluate(async (MOD) => {
    const [gone, still] = await ad.drop("AD Goblin", 2);
    await game.settings.set(MOD, "mode", "remove");
    await gone.actor.applyDamage(99);
    await ad.settle([gone]);
    await game.settings.set(MOD, "mode", "off");
    await still.actor.applyDamage(99);
    await ad.settle([still]);
    await game.settings.set(MOD, "mode", "defeat");
    return { gone: ad.state(gone), still: ad.state(still) };
  }, MOD);
  check("Remove from the combat takes it out of the tracker and leaves the skull", !modes.gone.inCombat && modes.gone.dead === 1 && modes.gone.overlay, modes.gone);
  check("Do nothing leaves it as it was", modes.still.inCombat && modes.still.defeated === false && modes.still.dead === 0, modes.still);

  if (v6) {
    phase = "dnd5e 6";
    for (const setting of ["none", "deadOnly", "npcs", "all"]) {
      const r = await page.evaluate(async ({ MOD, setting }) => {
        await game.settings.set("dnd5e", "autoApplyDowned", setting);
        const notices = ad.notices.length, out = {};
        const tokens = [...await ad.drop("AD Goblin", 2), ...await ad.drop("AD Legend")];
        await ad.status(tokens[0].actor, "poisoned");
        ad.damaged = 0;
        const start = Date.now();
        await Promise.all(tokens.map((t) => t.actor.applyDamage(99)));
        await ad.settle(tokens);
        out.ms = Date.now() - start - 600;
        out.damaged = ad.damaged;
        out.down = tokens.map(ad.state);
        await Promise.all(tokens.map((t) => t.actor.applyDamage(-9)));
        await ad.settle(tokens);
        out.up = tokens.map(ad.state);
        await game.settings.set(MOD, "mode", "remove");
        const [t] = await ad.drop("AD Goblin");
        await t.actor.applyDamage(99);
        await ad.settle([t]);
        out.removed = ad.state(t);
        await game.settings.set(MOD, "mode", "defeat");
        out.notices = ad.notices.slice(notices);
        await game.settings.set("dnd5e", "autoApplyDowned", "none");
        return out;
      }, { MOD, setting });
      check(`Auto-Apply Downed "${setting}": two goblins and an important NPC defeated, one large skull each, conditions cleared`,
        r.down.every((s) => s.defeated && s.dead === 1 && s.overlay && !s.effects.some((n) => /poison|unconscious/i.test(n))) && r.damaged === 3, { ms: r.ms, damaged: r.damaged, down: r.down.map((s) => [s.defeated, s.dead, s.overlay, s.effects.join("+")]) });
      check(`Auto-Apply Downed "${setting}": healing undoes all of it`, r.up.every((s) => !s.defeated && s.dead === 0 && !s.effects.some((n) => /unconscious/i.test(n))), r.up.map((s) => [s.defeated, s.dead, s.effects.join("+")]));
      check(`Auto-Apply Downed "${setting}": Remove from the combat still leaves the skull`, !r.removed.inCombat && r.removed.dead === 1 && r.removed.overlay, r.removed);
      check(`Auto-Apply Downed "${setting}": no error messages`, r.notices.length === 0, r.notices);
    }
  } else console.log("SKIP  Auto-Apply Downed checks (only dnd5e 6 has that setting)");

  const notices = await page.evaluate(() => ad.notices);
  check("no error messages on screen", notices.length === 0, notices);
  check("no errors or deprecation warnings from the module", ours.length === 0, ours.join("\n"));
  check("no page errors", errors.length === 0, errors.join("\n"));

  phase = "cleanup";
  await page.evaluate(async () => { await ad.clear(); await game.settings.set("auto-defeat", "mode", "defeat"); });
  await page.evaluate(() => game.logOut()).catch(() => {});
} catch (e) {
  console.error(e);
  check("run completed", false, e.message);
} finally {
  await browser?.close();
}

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed. Screenshots: ${SHOTS}`);
process.exitCode = failed.length ? 1 : 0;
