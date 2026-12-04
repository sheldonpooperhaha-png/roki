// Local compatibility for the Poki hooks used by this game.
// Ads, tracking, and external Poki requests are not needed for gameplay.
window.PokiSDK = {
	init: () => Promise.resolve(),
	setDebug: () => {},
	gameLoadingStart: () => {},
	gameLoadingFinished: () => {},
	gameplayStart: () => {},
	gameplayStop: () => {},
	commercialBreak: () => Promise.resolve(),
	rewardedBreak: () => Promise.resolve(false),
};
