// Local compatibility layer for the Poki SDK hooks used by this game.
// Ads and Poki analytics are disabled; core gameplay runs from the local build.
window.PokiSDK = {
  init: () => Promise.resolve(),
  gameLoadingStart() {},
  gameLoadingFinished() {},
  gameplayStart() {},
  gameplayStop() {},
  commercialBreak: () => Promise.resolve(),
  rewardedBreak: () => Promise.resolve(false),
  customEvent() {},
};