"use strict";
(async () => {
  const S = self.MNN;
  const t = S.t;
  S.localizeDom();
  const ver = browser.runtime.getManifest().version;
  document.getElementById("titre").textContent = t("nouveautesTitre", [ver]) || "No Noise " + ver;

  const keys = ["nouveautesPoint1", "nouveautesPoint2", "nouveautesPoint3", "nouveautesPoint4"];
  const ul = document.getElementById("points");
  for (const key of keys) {
    const msg = t(key);
    if (!msg) continue;
    const li = document.createElement("li");
    li.textContent = msg;
    ul.appendChild(li);
  }

  // Un seul onboarding : cette page suffit à l'install. La bannière options
  // (mnn.firstRun) ne reste que si l'onglet nouveautés n'a jamais pu s'ouvrir.
  try {
    await browser.storage.local.remove(["mnn.firstRun", "shc.firstRun"]);
  } catch (e) {
    /* */
  }

  document.getElementById("ouvrir").addEventListener("click", () => {
    browser.runtime.openOptionsPage();
  });
})();
