(() => {
  const noOp = () => {};
  window.PokiSDK = new Proxy({
    init: () => Promise.resolve(),
    commercialBreak: () => Promise.resolve(),
    rewardedBreak: () => Promise.resolve(false),
    isAdBlocked: () => false,
  }, { get(target, key) { return key in target ? target[key] : noOp; } });
})();
