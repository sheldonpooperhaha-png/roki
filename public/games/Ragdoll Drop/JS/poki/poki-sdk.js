/* Local compatibility shim for the Unity build's Poki bridge.
 * Ads and Poki network services are not needed to play the game. */
(function () {
  "use strict";

  var sdk = {
    init: function () { return Promise.resolve(); },
    initWithVideoHB: function () { return Promise.resolve(); },
    gameLoadingStart: function () {},
    gameLoadingProgress: function () {},
    gameLoadingFinished: function () {},
    gameInteractive: function () {},
    gameplayStart: function () {},
    gameplayStop: function () {},
    roundStart: function () {},
    roundEnd: function () {},
    setDebug: function () {},
    customEvent: function () {},
    commercialBreak: function () { return Promise.resolve(); },
    rewardedBreak: function () { return Promise.resolve(false); },
    displayAd: function () {},
    destroyAd: function () {},
    getLeaderboard: function () { return Promise.resolve([]); },
    shareableURL: function () { return Promise.resolve(window.location.href); },
    getSharableURL: function () { return Promise.resolve(window.location.href); },
    getURLParam: function (key) {
      var params = new URLSearchParams(window.location.search);
      return params.get("gd" + key) || params.get(key) || "";
    }
  };

  window.PokiSDK = sdk;
})();
