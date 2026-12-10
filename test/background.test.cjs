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

/** Événement factice qui garde ses écouteurs pour pouvoir les déclencher. */
const evt = () => {
  const ls = [];
  return { ls, addListener: (f) => ls.push(f), removeListener() {} };
};
const tick = () => new Promise((r) => setImmediate(r));

/** Navigateur factice dont l'état (stockage, alarmes, horloge) survit aux réveils. */
function navigateur(settings, rules = []) {
  const etat = { now: 1_000_000_000_000, alarms: new Map(), local: {}, historique: new Set(), suppressions: 0 };
  etat.local["mnn.config"] = { settings: Object.assign({ enabled: true, periodic: true }, settings), rules };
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
    history: {
      onVisited: evt(),
      async search({ startTime, endTime }) {
        await tick(); // un vrai parcours d'historique prend du temps
        const dans = startTime <= etat.now && etat.now <= endTime;
        return dans ? [...etat.historique].map((url) => ({ url, lastVisitTime: etat.now })) : [];
      },
      async deleteUrl({ url }) {
        await tick();
        etat.suppressions++;
        etat.historique.delete(url); // supprimer une URL déjà absente réussit aussi
      },
    },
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
  await laisserFiler();
}

async function laisserFiler(n = 50) {
  for (let i = 0; i < n; i++) await tick();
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

test("un balayage demandé pendant un autre ne compte pas deux fois", async () => {
  // Chromium : l'alarme en retard survit au redémarrage et sonne en même
  // temps que le balayage de onStartup.
  const regle = { id: "r1", enabled: true, kind: "block", type: "domain", value: "bruit.test", mode: "both" };
  const nav = navigateur({ intervalMinutes: 30 }, [regle]);
  for (let i = 0; i < 3; i++) nav.etat.historique.add(`https://bruit.test/${i}`);
  await reveiller(nav);
  const { browser } = nav;
  const alarme = { name: "mnn-sweep", scheduledTime: nav.etat.now - 1, periodInMinutes: 30 };
  browser.runtime.onStartup.ls.forEach((f) => f());
  browser.alarms.onAlarm.ls.forEach((f) => f(alarme));
  await laisserFiler(2000); // le parcours remonte l'historique par fenêtres de 90 jours
  assert.equal(nav.etat.historique.size, 0, "historique nettoyé");
  assert.equal(nav.etat.suppressions, 3, "chaque URL supprimée une seule fois");
  assert.equal(nav.etat.local["mnn.stats"].totalDeleted, 3);
});
