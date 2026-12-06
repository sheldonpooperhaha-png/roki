// Small local compatibility layer for Tag's Poki platform hooks.
// Gameplay is local; ads and telemetry are intentionally unavailable.
(() => {
  const done = () => Promise.resolve();
  window.PokiSDK = {
    init: done,
    setDebug() {},
    gameLoadingStart() {},
    gameLoadingFinished() {},
    gameplayStart() {},
    gameplayStop() {},
    happyTime() {},
    commercialBreak: done,
    rewardedBreak: () => Promise.resolve(false),
    shareableURL: () => Promise.resolve(window.location.href),
    customEvent() {},
  };
})();
