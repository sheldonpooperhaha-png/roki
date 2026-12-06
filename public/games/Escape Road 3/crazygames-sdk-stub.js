// Local no-network compatibility layer for platform services not available on ROKI.
(() => {
	const key = (name) => `escape-road-3:${name}`;
	const data = {
		getItem: async (name) => localStorage.getItem(key(name)),
		setItem: async (name, value) => localStorage.setItem(key(name), String(value)),
		removeItem: async (name) => localStorage.removeItem(key(name)),
		clear: async () => {
			for (const name of Object.keys(localStorage)) {
				if (name.startsWith('escape-road-3:')) localStorage.removeItem(name);
			}
		},
		syncUnityGameData: async () => undefined,
	};
	const done = async () => undefined;
	window.CrazyGames = {
		SDK: {
			init: done,
			isQaTool: () => false,
			environment: { name: 'ROKI', platform: 'web', device: 'desktop' },
			ad: { hasAdblock: async () => false, requestAd: done },
			analytics: { trackOrder: done },
			banner: { requestOverlayBanners: done },
			data,
			game: {
				gameplayStart: done,
				gameplayStop: done,
				happytime: done,
				hideInviteButton: done,
				showInviteButton: done,
				inviteLink: async () => window.location.href,
				settings: {},
			},
			user: {
				addAuthListener: () => undefined,
				addScore: done,
				getUser: async () => null,
				getUserToken: async () => null,
				getXsollaUserToken: async () => null,
				isUserAccountAvailable: false,
				showAccountLinkPrompt: done,
				showAuthPrompt: done,
				systemInfo: {},
			},
		},
	};
})();
