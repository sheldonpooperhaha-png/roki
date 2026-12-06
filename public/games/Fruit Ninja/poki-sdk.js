// Local compatibility layer for the optional Poki ad hooks used by the game.
// Keeps gameplay self-contained; advertising and telemetry calls are skipped.
(() => {
  const done = () => {};
  window.PokiSDK = {
    init: () => Promise.resolve(),
    setDebug: done,
    gameLoadingFinished: done,
    gameplayStart: done,
    gameplayStop: done,
    happyTime: done,
    commercialBreak: (resume) => { if (typeof resume === "function") resume(); return Promise.resolve(); },
    rewardedBreak: (resume) => { if (typeof resume === "function") resume(false); return Promise.resolve(false); },
  };
})();
