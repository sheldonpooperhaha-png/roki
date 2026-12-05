// ROKI offline compatibility shim for the optional Poki ad SDK.
window.PokiSDK = {
  init: () => Promise.resolve(),
  setDebug: () => {},
  gameLoadingStart: () => {},
  gameLoadingProgress: () => {},
  gameLoadingFinished: () => {},
  gameplayStart: () => {},
  gameplayStop: () => {},
  commercialBreak: () => Promise.resolve(),
  happyTime: () => {}
};
