// Christmas snow: flakes fall over the page and pile up on buttons, links and tiles.
// Sweep the mouse fast across the pile and it's thrown off the bottom of the page.
// Runs only while the Christmas theme is on. The canvas ignores clicks, so the page still works.
(() => {
	"use strict";

	const SURFACES = "button, a[href], input, select, textarea, .section-btn, .tile, .card, .big-search, .hero-search, .dock-link";
	const MAX_FALLING = 110;
	const MAX_PILE = 420;
	const MAX_LAYERS = 14;
	const WIPE_RADIUS = 34;

	const still = window.matchMedia("(prefers-reduced-motion: reduce)");
	const pointer = { x: 0, y: 0, vx: 0, vy: 0, seen: 0 };
	let canvas = null;
	let ctx = null;
	let raf = 0;
	let last = 0;
	let surfaces = [];
	let surfacesAt = -1000;
	let falling = [];
	let piles = [];

	const rand = (a, b) => a + Math.random() * (b - a);
	const isChristmas = () => document.documentElement.getAttribute("data-theme") === "christmas";
	const pileY = (layer) => 2 + Math.min(layer, MAX_LAYERS) * 1.6;

	function resize() {
		if (!canvas) return;
		const dpr = Math.min(window.devicePixelRatio || 1, 2);
		canvas.width = Math.floor(window.innerWidth * dpr);
		canvas.height = Math.floor(window.innerHeight * dpr);
		ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
	}

	function refreshSurfaces(now) {
		if (now - surfacesAt < 400) return;
		surfacesAt = now;
		surfaces = Array.from(document.querySelectorAll(SURFACES)).filter((el) => !el.closest(".chrome, [hidden]"));
	}

	function onPointer(e) {
		if (pointer.seen) {
			pointer.vx = Math.max(-60, Math.min(60, e.clientX - pointer.x));
			pointer.vy = Math.max(-60, Math.min(60, e.clientY - pointer.y));
		}
		pointer.x = e.clientX;
		pointer.y = e.clientY;
		pointer.seen = performance.now();
	}

	function newFlake() {
		return { x: rand(0, window.innerWidth), y: rand(-40, -5), vx: rand(-0.2, 0.2), vy: rand(0.8, 1.6), r: rand(1.4, 3), a: rand(0.6, 1), ph: rand(0, 6.28), gone: false };
	}

	function frame(now) {
		raf = requestAnimationFrame(frame);
		const k = Math.min(3, (now - last) / 16.67);
		last = now;
		const h = window.innerHeight;
		const w = window.innerWidth;

		refreshSurfaces(now);
		piles = piles.filter((p) => p.el.isConnected);
		const rects = new Map();
		for (const el of surfaces) {
			if (!el.isConnected) continue;
			const r = el.getBoundingClientRect();
			if (r.width > 24 && r.height > 14) rects.set(el, r);
		}
		const layers = new Map();
		for (const p of piles) layers.set(p.el, (layers.get(p.el) || 0) + 1);

		// Wipe: a fast sweep of the mouse throws the snow it passes over off the bottom of the page
		const sweeping = now - pointer.seen < 150 && Math.hypot(pointer.vx, pointer.vy) > 3;
		if (sweeping) {
			const near = (x, y) => Math.hypot(x - pointer.x, y - pointer.y) < WIPE_RADIUS;
			const flick = () => ({ vx: pointer.vx * 0.35 + rand(-0.6, 0.6), vy: Math.max(0, pointer.vy) * 0.35 + rand(1.2, 2.6) });
			for (let i = piles.length - 1; i >= 0; i--) {
				const p = piles[i];
				const r = rects.get(p.el);
				if (!r) continue;
				const x = r.left + p.ox * r.width;
				const y = r.top - pileY(p.layer);
				if (near(x, y)) {
					piles.splice(i, 1);
					falling.push({ x, y, r: rand(1.4, 2.8), a: rand(0.7, 1), ph: 0, gone: true, ...flick() });
				}
			}
			for (const f of falling) {
				if (!f.gone && near(f.x, f.y)) {
					f.gone = true;
					Object.assign(f, flick());
				}
			}
		}
		const decay = Math.pow(0.8, k);
		pointer.vx *= decay;
		pointer.vy *= decay;

		// Fall, land on the first surface under a flake, or leave through the bottom
		const next = [];
		for (const f of falling) {
			if (f.gone) {
				f.x += f.vx * k;
				f.y += f.vy * k;
				f.vy += 0.12 * k;
				if (f.y < h + 30) next.push(f);
				continue;
			}
			const prevY = f.y;
			f.x += (f.vx + Math.sin(now / 900 + f.ph) * 0.25) * k;
			f.y += f.vy * k;
			let landed = null;
			for (const [el, r] of rects) {
				if (f.x >= r.left && f.x <= r.right && prevY + f.r <= r.top && f.y + f.r >= r.top) {
					landed = { el, r };
					break;
				}
			}
			if (landed) {
				const n = layers.get(landed.el) || 0;
				if (piles.length < MAX_PILE) {
					piles.push({ el: landed.el, ox: Math.max(0, Math.min(1, (f.x - landed.r.left) / landed.r.width)), layer: n });
					layers.set(landed.el, n + 1);
				}
				continue;
			}
			if (f.y < h + 10) next.push(f);
		}
		falling = next;
		if (falling.length < MAX_FALLING && Math.random() < 0.5 * k) falling.push(newFlake());

		// Draw
		ctx.clearRect(0, 0, w, h);
		ctx.fillStyle = "#fff6e4";
		for (const p of piles) {
			const r = rects.get(p.el);
			if (!r) continue;
			const x = r.left + p.ox * r.width;
			const y = r.top - pileY(p.layer);
			if (y < -4 || y > h + 4) continue;
			ctx.globalAlpha = 0.95;
			ctx.beginPath();
			ctx.arc(x, y, 2.6, 0, Math.PI * 2);
			ctx.fill();
		}
		for (const f of falling) {
			ctx.globalAlpha = f.a;
			ctx.beginPath();
			ctx.arc(f.x, f.y, f.r, 0, Math.PI * 2);
			ctx.fill();
		}
		ctx.globalAlpha = 1;
	}

	function start() {
		if (canvas || still.matches) return;
		canvas = document.createElement("canvas");
		canvas.setAttribute("aria-hidden", "true");
		canvas.style.cssText = "position:fixed;inset:0;width:100%;height:100%;pointer-events:none;z-index:2";
		ctx = canvas.getContext("2d");
		document.body.appendChild(canvas);
		resize();
		falling = [];
		piles = [];
		surfaces = [];
		surfacesAt = -1000;
		last = performance.now();
		window.addEventListener("resize", resize);
		window.addEventListener("pointermove", onPointer, { passive: true });
		raf = requestAnimationFrame(frame);
	}

	function stop() {
		cancelAnimationFrame(raf);
		window.removeEventListener("resize", resize);
		window.removeEventListener("pointermove", onPointer);
		if (canvas) canvas.remove();
		canvas = null;
		ctx = null;
		falling = [];
		piles = [];
		surfaces = [];
		pointer.seen = 0;
	}

	function sync() {
		if (isChristmas()) start();
		else stop();
	}

	new MutationObserver(sync).observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
	still.addEventListener("change", sync);
	sync();
})();
