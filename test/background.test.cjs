"use strict";
/*
 * Cycle de vie de l'alarme périodique (run with `node --test`).
 * Firefox MV3 = event page : elle est suspendue après ~30 s d'inactivité et
 * background.js est réévalué à chaque réveil (visite d'une page, popup…).
 * Le réveil ne doit pas repousser l'échéance du balayage.
 */
const assert = require("node:assert");
const { test } = require("node:test");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const SRC = path.join(__dirname, "..", "extension", "src");
const code = (f) => fs.readFileSync(path.join(SRC, f), "utf8");
const FICHIERS = ["common/core.js", "background.js"].map((f) => [f, code(f)]);

const evt = () => ({ addListener() {}, removeListener() {} });

/** Navigateur factice dont l'état (stockage, alarmes, horloge) survit aux réveils. */
function navigateur(settings) {
  const etat = { now: 1_000_000_000_000, alarms: new Map(), local: {} };
  etat.local["mnn.config"] = { settings: Object.assign({ enabled: true, periodic: true }, settings), rules: [] };
  const zone = (store) => ({
    async get(keys) {
      const ks = keys == null ? Object.keys(store) : [].concat(keys);
      return Object.fromEntries(ks.filter((k) => k in store).map((k) => [k, store[k]]));
    },
    async set(o) {
      Object.assign(store, o);
    },
    async remove(keys) {
      for (const k of [].concat(keys)) delete store[k];
    },
  });
  const browser = {
    i18n: { getMessage: () => "", getUILanguage: () => "en" },
    runtime: { onInstalled: evt(), onStartup: evt(), onMessage: evt(), getURL: (u) => u, sendMessage: async () => {} },
    storage: { local: zone(etat.local), onChanged: evt() },
    permissions: { contains: async () => false, onAdded: evt(), onRemoved: evt() },
    history: { onVisited: evt(), search: async () => [], deleteUrl: async () => {} },
    contextMenus: { onClicked: evt(), removeAll: async () => {}, create() {} },
    commands: { onCommand: evt() },
    action: { setBadgeBackgroundColor: async () => {}, setBadgeText: async () => {}, setTitle: async () => {} },
    alarms: {
      onAlarm: evt(),
      async get(name) {
        return etat.alarms.get(name);
      },
      async clear(name) {
        return etat.alarms.delete(name);
      },
      create(name, info) {
        const delai = info.when != null ? info.when - etat.now : (info.delayInMinutes || info.periodInMinutes) * 60000;
        etat.alarms.set(name, { name, scheduledTime: etat.now + delai, periodInMinutes: info.periodInMinutes });
      },
    },
  };
  return { etat, browser };
}

/** Un réveil de l'event page : nouveau contexte, même navigateur. */
async function reveiller({ etat, browser }) {
  const ctx = { browser, console, setTimeout, clearTimeout, URL, Date: horloge(etat) };
  ctx.self = ctx;
  vm.createContext(ctx);
  for (const [f, src] of FICHIERS) vm.runInContext(src, ctx, { filename: f });
  // init() est asynchrone : laisser ses promesses se résoudre.
  for (let i = 0; i < 50; i++) await new Promise((r) => setImmediate(r));
}

function horloge(etat) {
  return class extends Date {
    constructor(...a) {
      super(...(a.length ? a : [etat.now]));
    }
    static now() {
      return etat.now;
    }
  };
}

test("le premier démarrage arme l'alarme à l'intervalle", async () => {
  const nav = navigateur({ intervalMinutes: 30 });
  await reveiller(nav);
  const a = nav.etat.alarms.get("mnn-sweep");
  assert.ok(a, "alarme créée");
  assert.equal(a.periodInMinutes, 30);
  assert.equal(a.scheduledTime, nav.etat.now + 30 * 60000);
});

test("un réveil de l'event page ne repousse pas l'échéance", async () => {
  const nav = navigateur({ intervalMinutes: 30 });
  await reveiller(nav);
  const echeance = nav.etat.alarms.get("mnn-sweep").scheduledTime;
  // L'utilisateur navigue : réveils toutes les 5 minutes.
  for (let i = 0; i < 5; i++) {
    nav.etat.now += 5 * 60000;
    await reveiller(nav);
  }
  assert.equal(nav.etat.alarms.get("mnn-sweep").scheduledTime, echeance);
});

test("un intervalle modifié réarme l'alarme", async () => {
  const nav = navigateur({ intervalMinutes: 30 });
  await reveiller(nav);
  nav.etat.local["mnn.config"].settings.intervalMinutes = 10;
  nav.etat.now += 60000;
  await reveiller(nav);
  const a = nav.etat.alarms.get("mnn-sweep");
  assert.equal(a.periodInMinutes, 10);
  assert.equal(a.scheduledTime, nav.etat.now + 10 * 60000);
});

test("le mode périodique coupé supprime l'alarme", async () => {
  const nav = navigateur({ intervalMinutes: 30 });
  await reveiller(nav);
  nav.etat.local["mnn.config"].settings.periodic = false;
  await reveiller(nav);
  assert.equal(nav.etat.alarms.has("mnn-sweep"), false);
});
