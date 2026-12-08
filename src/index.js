import { createServer } from "node:http";
import { fileURLToPath } from "url";
import { hostname } from "node:os";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createHash, createHmac } from "node:crypto";
import { server as wisp, logging } from "@mercuryworkshop/wisp-js/server";
import Fastify from "fastify";
import fastifyStatic from "@fastify/static";

import { scramjetPath } from "@mercuryworkshop/scramjet/path";
import { libcurlPath } from "@mercuryworkshop/libcurl-transport";
import { baremuxPath } from "@mercuryworkshop/bare-mux/node";

import { createAuth, isHttps, isKeyShaped, newKey, pathOf } from "./auth.js";
import { listGames } from "./games.js";
import { ICON_SITES, cleanDomain, createIconCache } from "./icons.js";
import { WISP_OPTIONS } from "./wisp-config.js";
import { patchScramjet } from "./scramjet-patch.js";
import { createArtCache, loadCatalogGames } from "./game-art.js";
import { createChat, sseEvent, publicMessage, DEFAULT_ROOM, ROOM_WHO } from "./chat.js";
import { createMods, PERMS, PERM_KEYS } from "./mods.js";
import { createAccounts, validName } from "./accounts.js";
import { createAvatars, fromDataUrl } from "./avatars.js";

const publicPath = fileURLToPath(new URL("../public/", import.meta.url));
const gamesPath = fileURLToPath(new URL("../public/games/", import.meta.url));

// ROKI secret-link lock (see src/auth.js).
// The secret key comes from ROKI_KEY if it is set (the server uses this), otherwise from
// roki-key.txt in the project folder, which is made the first time ROKI runs.
const keyFile = new URL("../roki-key.txt", import.meta.url);
function loadKey() {
	const fromEnv = (process.env.ROKI_KEY || "").trim();
	if (fromEnv) {
		if (!isKeyShaped(fromEnv)) throw new Error("ROKI_KEY must be 4-128 letters, numbers, - or _");
		return fromEnv;
	}
	try {
		const saved = readFileSync(keyFile, "utf8").trim();
		if (isKeyShaped(saved)) return saved;
	} catch {}
	const key = newKey();
	try {
		writeFileSync(keyFile, key + "\n");
	} catch {
		console.warn("Couldn't save roki-key.txt, so the invite link changes every restart.");
	}
	return key;
}
const rokiKey = loadKey();
const auth = createAuth(rokiKey);

// Accounts (see src/accounts.js) and the chat keep their files in data/ (ROKI_DATA_DIR changes the folder).
// Sessions are signed with a secret made from the invite key, so new invite words log everyone out
// (their accounts and passwords stay).
const dataDir = process.env.ROKI_DATA_DIR || fileURLToPath(new URL("../data/", import.meta.url));
const accounts = createAccounts({
	file: join(dataDir, "accounts.json"),
	secret: createHmac("sha256", rokiKey).update("roki-accounts-v1").digest(),
});
const isJson = (req) => String(req.headers["content-type"] || "").startsWith("application/json");
const bodyOf = (req) => (req.body && typeof req.body === "object" ? req.body : {});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Proxy server settings (see src/wisp-config.js)
logging.set_level(logging.NONE);
Object.assign(wisp.options, WISP_OPTIONS);

const fastify = Fastify({
	// Set TRUST_PROXY=1 when running behind a host's load balancer so login limits use the real visitor IP
	trustProxy: process.env.TRUST_PROXY === "1",
	serverFactory: (handler) => {
		return createServer()
			// ROKI is NOT cross-origin isolated (the Scramjet demo is). Isolation (COOP same-origin + COEP require-corp)
			// stops current Chrome and Edge from starting the SharedWorker that carries ROKI's proxy traffic (bare-mux),
			// so sites never load or the tab crashes. Scramjet only needs isolation for synchronous XHR, which is off.
			// The headers are sent as "unsafe-none" on purpose: browsers that cached ROKI's pages from when it was
			// isolated keep the old headers on a 304 unless the server sends new values.
			.on("request", (req, res) => {
				res.setHeader("Cross-Origin-Opener-Policy", "unsafe-none");
				res.setHeader("Cross-Origin-Embedder-Policy", "unsafe-none");
				handler(req, res);
			})
			.on("upgrade", (req, socket, head) => {
				// The proxy connection only opens for logged-in accounts
				if (req.url.endsWith("/wisp/") && accounts.userFromCookie(req.headers.cookie)) {
					wisp.routeRequest(req, socket, head);
				} else {
					socket.end("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
				}
			});
	},
});

// Geometry Dash submits form-encoded requests to RobTop's public game API.
// Parse those bodies so they can be relayed through ROKI instead of third-party CORS proxies.
fastify.addContentTypeParser(
	"application/x-www-form-urlencoded",
	{ parseAs: "string", bodyLimit: 128 * 1024 },
	(_req, body, done) => done(null, body),
);

// Lock every page except the login and sign-up pages and the public library files: everything else needs
// a logged-in account
fastify.addHook("onRequest", async (req, reply) => {
	const path = pathOf(req.url);
	if (auth.isOpenPath(path)) return;
	const user = accounts.userFromCookie(req.headers.cookie);
	if (user) {
		req.user = user;
		return;
	}
	if (req.method === "GET" && String(req.headers.accept || "").includes("text/html")) {
		return reply.redirect("/login");
	}
	return reply.code(401).type("text/plain").send("ROKI is private. Open your invite link to get in.");
});

// Narrow same-origin relay for Geometry Dash's API. Never accept arbitrary hosts or paths.
fastify.route({
	method: ["GET", "POST"],
	url: "/gd-api",
	bodyLimit: 128 * 1024,
	async handler(req, reply) {
		let target;
		try {
			target = new URL(String(req.query?.url || ""));
		} catch {
			return reply.code(400).type("text/plain").send("Invalid Geometry Dash API URL");
		}
		if (
			!new Set(["www.boomlings.com", "boomlings.com"]).has(target.hostname.toLowerCase()) ||
			!(["http:", "https:"].includes(target.protocol)) ||
			target.username || target.password || target.port || !/^\/database\/[a-z0-9_]+\.php$/i.test(target.pathname)
		) {
			return reply.code(400).type("text/plain").send("Only Geometry Dash database API URLs are allowed");
		}

		const method = req.method;
		// Boomlings' Cloudflare gate expects an empty User-Agent on game API requests.
		// Forwarding the browser's normal UA makes these requests fail with 403.
		const headers = { accept: "text/plain, */*", "user-agent": "" };
		const options = { method, headers, redirect: "manual", signal: AbortSignal.timeout(15_000) };
		if (method === "POST") {
			if (typeof req.body !== "string")
				return reply.code(415).type("text/plain").send("Expected a form-encoded Geometry Dash API request");
			headers["content-type"] = req.headers["content-type"] || "application/x-www-form-urlencoded";
			options.body = req.body;
		}

		try {
			const upstream = await fetch(target.href, options);
			const chunks = [];
			let size = 0;
			for await (const chunk of upstream.body || []) {
				size += chunk.length;
				if (size > 16 * 1024 * 1024)
					return reply.code(502).type("text/plain").send("Geometry Dash API response exceeded the size limit");
				chunks.push(chunk);
			}
			return reply
				.code(upstream.status)
				.type("text/plain; charset=utf-8")
				.header("Cache-Control", "no-store")
				.send(Buffer.concat(chunks));
		} catch (error) {
			return reply.code(502).type("text/plain").send("Geometry Dash API is unavailable: " + error.message);
		}
	},
});

// Infinite Craft's pair lookup is dynamic, so serve the browser request through ROKI's origin.
// The upstream host and path are fixed; callers can only supply the two crafting terms.
const infiniteCraftBuckets = new Map();
fastify.get("/infinite-craft-api/pair", async (req, reply) => {
	const first = req.query?.first;
	const second = req.query?.second;
	if (
		typeof first !== "string" ||
		typeof second !== "string" ||
		!first.trim() ||
		!second.trim() ||
		first.length > 200 ||
		second.length > 200
	) {
		return reply.code(400).type("text/plain").send("Provide two crafting terms (up to 200 characters each).");
	}

	const now = Date.now();
	const bucketKey = req.user?.name || req.ip;
	const bucket = infiniteCraftBuckets.get(bucketKey);
	if (bucket && now - bucket.startedAt < 60_000 && bucket.count >= 240) {
		return reply.code(429).type("text/plain").send("Crafting is temporarily rate limited. Try again in a minute.");
	}
	if (!bucket || now - bucket.startedAt >= 60_000) infiniteCraftBuckets.set(bucketKey, { startedAt: now, count: 1 });
	else bucket.count++;

	const target = new URL("https://neal.fun/api/infinite-craft/pair");
	target.searchParams.set("first", first);
	target.searchParams.set("second", second);
	try {
		const upstream = await fetch(target, {
			headers: { accept: "application/json, text/plain, */*" },
			signal: AbortSignal.timeout(12_000),
		});
		const body = await upstream.text();
		if (Buffer.byteLength(body) > 64 * 1024)
			return reply.code(502).type("text/plain").send("Infinite Craft API response exceeded the size limit.");
		let data;
		try {
			data = JSON.parse(body);
		} catch {
			return reply.code(502).type("text/plain").send("Infinite Craft API returned an invalid response.");
		}
		return reply
			.code(upstream.status)
			.type("application/json; charset=utf-8")
			.header("Cache-Control", "no-store")
			.send(data);
	} catch {
		return reply.code(502).type("text/plain").send("Infinite Craft API is unavailable.");
	}
});

fastify.register(fastifyStatic, {
	root: publicPath,
	decorateReply: true,
	setHeaders(reply, filePath) {
		const file = String(filePath).toLowerCase();
		if (!file.endsWith(".br")) return;
		reply.header("Content-Encoding", "br");
		if (file.endsWith(".wasm.br")) reply.type("application/wasm");
		else if (file.endsWith(".data.br")) reply.type("application/octet-stream");
	},
});

// Scramjet's main file with ROKI's WebSocket fix (see src/scramjet-patch.js); the rest of /scram/ is as installed
const scramjetAll = (() => {
	const { code, applied } = patchScramjet(readFileSync(join(scramjetPath, "scramjet.all.js"), "utf8"));
	if (!applied) console.warn("Scramjet WebSocket fix not applied (different Scramjet version?), serving it unchanged");
	const body = Buffer.from(code);
	return { body, etag: '"' + createHash("sha1").update(body).digest("base64url") + '"' };
})();
fastify.get("/scram/scramjet.all.js", (req, reply) => {
	reply.header("Cache-Control", "no-cache").header("ETag", scramjetAll.etag);
	if (req.headers["if-none-match"] === scramjetAll.etag) return reply.code(304).send();
	return reply.type("application/javascript; charset=utf-8").send(scramjetAll.body);
});

fastify.register(fastifyStatic, {
	root: scramjetPath,
	prefix: "/scram/",
	decorateReply: false,
});

fastify.register(fastifyStatic, {
	root: libcurlPath,
	prefix: "/libcurl/",
	decorateReply: false,
});

fastify.register(fastifyStatic, {
	root: baremuxPath,
	prefix: "/baremux/",
	decorateReply: false,
});

fastify.get("/login", (req, reply) => {
	if (accounts.userFromCookie(req.headers.cookie)) return reply.redirect("/");
	return reply.sendFile("login.html");
});

// Making an account needs the invite link: opening it leaves a cookie that this page checks
fastify.get("/signup", (req, reply) => {
	if (accounts.userFromCookie(req.headers.cookie)) return reply.redirect("/");
	if (!auth.isAuthed(req.headers.cookie)) return reply.redirect("/login?need=invite");
	return reply.sendFile("signup.html");
});

// The login page asks whether this browser opened the invite link (to offer "make an account")
fastify.get("/account/state", (req, reply) => {
	reply.header("Cache-Control", "no-store");
	const user = accounts.userFromCookie(req.headers.cookie);
	return { invited: auth.isAuthed(req.headers.cookie), user: user ? user.name : null };
});

fastify.post("/account/login", { bodyLimit: 2048 }, async (req, reply) => {
	reply.header("Cache-Control", "no-store");
	if (!isJson(req)) return reply.code(415).send({ error: "Send it as JSON." });
	if (!auth.allowAttempt(req.ip)) return reply.code(429).send({ error: "Too many wrong tries from here. Wait 15 minutes." });
	const body = bodyOf(req);
	const r = await accounts.login(body.username, body.password);
	if (!r.ok) {
		auth.recordFail(req.ip);
		await sleep(300);
		return reply.code(401).send({ error: r.error });
	}
	auth.recordSuccess(req.ip);
	reply.header("Set-Cookie", accounts.sessionCookie(r.user, isHttps(req)));
	return { ok: true, name: r.user.name };
});

const signups = new Map(); // ip -> times accounts were made from it
fastify.post("/account/signup", { bodyLimit: 2048 }, async (req, reply) => {
	reply.header("Cache-Control", "no-store");
	if (!isJson(req)) return reply.code(415).send({ error: "Send it as JSON." });
	if (!auth.isAuthed(req.headers.cookie)) return reply.code(403).send({ error: "Open your invite link first, then make your account." });
	const now = Date.now();
	const recent = (signups.get(req.ip) || []).filter((t) => now - t < 60 * 60 * 1000);
	if (recent.length >= 5) return reply.code(429).send({ error: "Too many new accounts from here. Try again in an hour." });
	const body = bodyOf(req);
	if (body.password !== body.confirm) return reply.code(400).send({ error: "The two passwords don't match." });
	const r = await accounts.signup(typeof body.username === "string" ? body.username.trim() : body.username, body.password);
	if (!r.ok) return reply.code(400).send({ error: r.error });
	recent.push(now);
	signups.set(req.ip, recent);
	if (signups.size > 2000) for (const [ip, list] of signups) if (!list.some((t) => now - t < 3600000)) signups.delete(ip);
	reply.header("Set-Cookie", accounts.sessionCookie(r.user, isHttps(req)));
	return { ok: true, name: r.user.name };
});

fastify.get("/account/me", (req, reply) => {
	reply.header("Cache-Control", "no-store");
	const v = viewerOf(req.user.key);
	return { name: req.user.name, owner: v.isOwner, coowner: v.role === "coowner", perms: v.perms, mod: v.isMod };
});

fastify.post("/account/password", { bodyLimit: 2048 }, async (req, reply) => {
	reply.header("Cache-Control", "no-store");
	if (!isJson(req)) return reply.code(415).send({ error: "Send it as JSON." });
	const body = bodyOf(req);
	const r = await accounts.changePassword(req.user.key, body.current, body.password);
	if (!r.ok) return reply.code(400).send({ error: r.error });
	// The new password logs out every other browser; this one gets a fresh session
	reply.header("Set-Cookie", accounts.sessionCookie(r.user, isHttps(req)));
	return { ok: true };
});

// The invite link: opening /join/<key> lets this browser make an account (or log in), then goes on.
// Anything after # in the link (like #cloak from the friend launcher) carries over to ROKI.
fastify.get("/join/:key", async (req, reply) => {
	reply.header("Cache-Control", "no-store");
	reply.header("Referrer-Policy", "no-referrer");
	const ip = req.ip;
	if (!auth.allowAttempt(ip)) return reply.redirect("/login?link=wait");
	if (!auth.checkKey(req.params.key)) {
		auth.recordFail(ip);
		await sleep(400);
		return reply.redirect("/login?link=bad");
	}
	auth.recordSuccess(ip);
	reply.header("Set-Cookie", auth.cookie(isHttps(req)));
	return reply.redirect(accounts.userFromCookie(req.headers.cookie) ? "/" : "/signup");
});

// Settings asks for this to copy the invite link and to make the friend launcher.
// Like every ROKI page, only browsers that already got in can see it.
fastify.get("/invite.json", async (req, reply) => {
	reply.header("Cache-Control", "no-store");
	return { path: auth.invitePath };
});

// Logs the account out of this browser (it can still make an account or log in again)
fastify.get("/logout", (req, reply) => {
	reply.header("Set-Cookie", accounts.clearSessionCookie());
	return reply.redirect("/login");
});

// Site icons (see src/icons.js)
// /icons/<name>.png: shortcut tiles and tab cloak templates. Open to everyone, like the lock screen,
// since they're only a fixed list of public site icons.
// /site-icon?d=<domain>: the tab cloak's "Custom" icon. Locked like every ROKI page.
const getIcon = createIconCache();
function sendIcon(reply, icon) {
	if (!icon) return reply.code(404).header("Cache-Control", "no-store").type("text/plain").send("No icon");
	reply.header("Cache-Control", "public, max-age=86400");
	reply.header("Cross-Origin-Resource-Policy", "same-origin");
	return reply.type(icon.type).send(icon.body);
}
fastify.get("/icons/:file", async (req, reply) => {
	const m = /^([a-z]+)\.png$/.exec(req.params.file);
	const domain = m && Object.hasOwn(ICON_SITES, m[1]) ? ICON_SITES[m[1]] : null;
	return sendIcon(reply, domain && (await getIcon(domain)));
});
fastify.get("/site-icon", async (req, reply) => {
	const domain = cleanDomain(req.query && req.query.d);
	return sendIcon(reply, domain && (await getIcon(domain)));
});

// /game-art?u=<game url>: a "Play online" game's cover picture (see src/game-art.js). Only games in
// public/catalog.js; open like /icons/ since it can't fetch anything else.
const catalogGames = (() => {
	try {
		return loadCatalogGames(readFileSync(join(publicPath, "catalog.js"), "utf8"));
	} catch (e) {
		console.warn("Couldn't read the games in public/catalog.js:", e.message);
		return [];
	}
})();
const gameByUrl = new Map(catalogGames.map((g) => [g.url, g]));
const getArt = createArtCache();
fastify.get("/game-art", async (req, reply) => {
	const game = gameByUrl.get(String((req.query && req.query.u) || ""));
	const art = game && (await getArt(game));
	if (!art) return reply.code(404).header("Cache-Control", "no-store").type("text/plain").send("No picture");
	reply.header("Cache-Control", "public, max-age=86400");
	reply.header("Cross-Origin-Resource-Policy", "same-origin");
	reply.header("X-Content-Type-Options", "nosniff");
	return reply.type(art.type).send(art.body);
});
// Fetch every cover once in the background after starting, so the Games page is quick the first time
setTimeout(() => {
	for (const g of catalogGames) getArt(g);
}, 15000).unref();

// The chatroom (see src/chat.js). Locked like every ROKI page, so only logged-in accounts can read or post,
// and each message goes out under its account's username. The last 200 messages are kept in data/chat.json.
const chat = createChat({ file: join(dataDir, "chat.json") });
// Profile pictures (see src/avatars.js), one per account, shown in chat in place of the letter circle
const avatars = createAvatars({ dir: join(dataDir, "avatars") });
// Mods and the permissions the Owner gave them (see src/mods.js)
const mods = createMods({ file: join(dataDir, "mods.json") });
// Who an account is right now: its tag and what it may do. Owners may do everything.
function viewerOf(key) {
	const u = accounts.byKey(key);
	const isOwner = !!u && u.role === "owner";
	const perms = isOwner ? [...PERM_KEYS] : mods.perms(key);
	return { key, name: u ? u.name : "", role: u ? u.role : null, isOwner, isMod: perms.length > 0, perms };
}
const can = (req, perm) => {
	const v = viewerOf(req.user.key);
	return v.isOwner || v.perms.includes(perm);
};

// New messages arrive here as server-sent events. A reconnecting page sends Last-Event-ID and gets what it missed.
fastify.get("/chat/stream", (req, reply) => {
	reply.hijack();
	const res = reply.raw;
	res.writeHead(200, {
		"Content-Type": "text/event-stream; charset=utf-8",
		"Cache-Control": "no-store, no-transform",
		"X-Accel-Buffering": "no",
		Connection: "keep-alive",
	});
	const after = Number(req.headers["last-event-id"]) || 0;
	const viewer = () => viewerOf(req.user.key);
	const me = viewer();
	let out = "retry: 3000\n\n" + sseEvent("ready", {
		after,
		owners: accounts.owners(),
		coowners: accounts.coowners(),
		mods: mods.list().map((m) => m.name),
		pinned: chat.pinned(),
		avatars: avatars.versions(),
		rooms: chat.rooms(me),
		me: { name: me.name, owner: me.isOwner, perms: me.perms },
		defaultRoom: DEFAULT_ROOM,
		rules: ROOM_WHO,
	});
	for (const m of chat.history(after, me)) out += sseEvent("msg", publicMessage(m), m.id);
	out += sseEvent("live", {}); // everything after this is new
	res.write(out);
	const stop = chat.subscribe((e) => res.write(e), viewer);
	// A comment every 15 s keeps proxies in front of ROKI (CloudFront, Cloudflare) from closing a quiet stream
	const beat = setInterval(() => res.write(": ping\n\n"), 15_000);
	req.raw.on("close", () => {
		clearInterval(beat);
		stop();
	});
});

fastify.post("/chat/send", { bodyLimit: 4096 }, async (req, reply) => {
	reply.header("Cache-Control", "no-store");
	if (!String(req.headers["content-type"] || "").startsWith("application/json")) {
		return reply.code(415).send({ error: "Send the message as JSON." });
	}
	const room = typeof bodyOf(req).room === "string" ? bodyOf(req).room : DEFAULT_ROOM;
	const r = chat.post(viewerOf(req.user.key), room, bodyOf(req).text);
	if (!r.ok) return reply.code(r.status).send({ error: r.error });
	return { ok: true, id: r.message.id };
});

// Anyone can report a message to the mods (one open report per person per message)
fastify.post("/chat/report", { bodyLimit: 1024 }, async (req, reply) => {
	reply.header("Cache-Control", "no-store");
	if (!isJson(req)) return reply.code(415).send({ error: "Send it as JSON." });
	const r = chat.report(viewerOf(req.user.key), Number(bodyOf(req).id));
	if (!r.ok) return reply.code(r.status).send({ error: r.error });
	return { ok: true, duplicate: !!r.duplicate };
});

// Start (or open) a private one-person chat with another account
fastify.post("/chat/dm", { bodyLimit: 1024 }, async (req, reply) => {
	reply.header("Cache-Control", "no-store");
	if (!isJson(req)) return reply.code(415).send({ error: "Send it as JSON." });
	const name = typeof bodyOf(req).name === "string" ? bodyOf(req).name.trim() : "";
	const other = validName(name) ? accounts.byKey(name.toLowerCase()) : null;
	if (!other) return reply.code(404).send({ error: "No account with that username." });
	const me = viewerOf(req.user.key);
	if (other.key === me.key) return reply.code(400).send({ error: "Pick someone other than yourself." });
	if (other.banned) return reply.code(400).send({ error: "That account can't chat right now." });
	const room = chat.openDM(me, other);
	const text = bodyOf(req).text;
	if (typeof text === "string" && text.trim()) {
		const sent = chat.post(me, room.id, text);
		if (!sent.ok) return reply.code(sent.status).send({ error: sent.error, id: room.id });
	}
	return { ok: true, id: room.id };
});

// Open reports, for mods with the Review reports permission
fastify.get("/chat/reports", (req, reply) => {
	reply.header("Cache-Control", "no-store");
	if (!can(req, "reports")) return reply.code(403).send({ error: "You can't review reports." });
	return { reports: chat.openReports() };
});
fastify.post("/chat/reports/resolve", { bodyLimit: 1024 }, async (req, reply) => {
	reply.header("Cache-Control", "no-store");
	if (!isJson(req)) return reply.code(415).send({ error: "Send it as JSON." });
	if (!can(req, "reports")) return reply.code(403).send({ error: "You can't review reports." });
	const id = Number(bodyOf(req).id);
	const action = bodyOf(req).action;
	const report = chat.openReports().find((r) => r.id === id);
	if (!report) return reply.code(404).send({ error: "That report is already handled." });
	if (action === "delete") {
		if (!can(req, "delete")) return reply.code(403).send({ error: "You can't delete messages." });
		chat.remove(report.msgId);
		chat.resolveReport(id, "deleted");
		logAdmin(req, `deleted a reported message from ${report.name}`);
	} else {
		chat.resolveReport(id, "dismissed");
	}
	return { ok: true };
});

// Your own profile picture, sent as a data: URL. The chat page shows the new one to everyone right away.
fastify.post("/chat/avatar", { bodyLimit: 300_000 }, async (req, reply) => {
	reply.header("Cache-Control", "no-store");
	if (!String(req.headers["content-type"] || "").startsWith("application/json")) {
		return reply.code(415).send({ error: "Send the picture as JSON." });
	}
	const buf = fromDataUrl(bodyOf(req).image);
	if (!buf) return reply.code(400).send({ error: "Use a PNG, JPG or GIF picture." });
	const r = avatars.set(req.user.name, buf);
	if (!r.ok) return reply.code(r.status).send({ error: r.error });
	chat.notify("avatar", { name: req.user.name.toLowerCase(), v: r.v });
	return { ok: true, v: r.v };
});

// An account's picture. The chat page adds ?v=<version> so a new picture is never served from an old cache.
fastify.get("/chat/avatar/:name", (req, reply) => {
	const f = validName(req.params.name) ? avatars.file(req.params.name) : null;
	if (!f) return reply.code(404).header("Cache-Control", "no-store").type("text/plain").send("No picture");
	reply.header("Cache-Control", "private, max-age=86400");
	reply.header("X-Content-Type-Options", "nosniff");
	return reply.type(f.type).send(readFileSync(f.path));
});

// The pinned announcement, for the banner on everyone's home page
fastify.get("/announcement", (req, reply) => {
	reply.header("Cache-Control", "no-store");
	return { pinned: chat.pinned() };
});

/* ---------- Admin page (Owner accounts only; every route checks on the server) ---------- */
const adminLogFile = join(dataDir, "admin-log.json");
let adminLog = [];
try {
	adminLog = JSON.parse(readFileSync(adminLogFile, "utf8")).filter((x) => x && typeof x.what === "string");
} catch {
	// no log yet
}
function logAdmin(req, what) {
	adminLog.push({ at: Date.now(), by: req.user.name, what });
	adminLog = adminLog.slice(-100);
	try {
		writeFileSync(adminLogFile, JSON.stringify(adminLog));
	} catch {
		// the log is a convenience; the action already happened
	}
}
async function ownerOnly(req, reply) {
	reply.header("Cache-Control", "no-store");
	if (!req.user || req.user.role !== "owner") return reply.code(403).send({ error: "Only the Owner can do that." });
	if (req.method === "POST" && !isJson(req)) return reply.code(415).send({ error: "Send it as JSON." });
}
const admin = (path, handler) => fastify.post(path, { preHandler: ownerOnly, bodyLimit: 4096 }, handler);
// Admin panel actions: the Owner, or a mod who has the admin panel AND this permission
const adminPanel = (perm, path, handler) =>
	fastify.post(
		path,
		{
			preHandler: async (req, reply) => {
				reply.header("Cache-Control", "no-store");
				if (!isJson(req)) return reply.code(415).send({ error: "Send it as JSON." });
				if (!can(req, "panel") || !can(req, perm)) return reply.code(403).send({ error: "You don't have permission to do that." });
			},
			bodyLimit: 4096,
		},
		handler,
	);
// Opening the admin page: the Owner, or a mod with the admin panel permission
async function panelOnly(req, reply) {
	reply.header("Cache-Control", "no-store");
	if (!req.user || !can(req, "panel")) return reply.code(403).send({ error: "Only the Owner and mods the Owner allows can use this page." });
}
// Moderation: the Owner, or a mod who was given this permission
const modAction = (perm, path, handler) =>
	fastify.post(
		path,
		{
			preHandler: async (req, reply) => {
				reply.header("Cache-Control", "no-store");
				if (!isJson(req)) return reply.code(415).send({ error: "Send it as JSON." });
				if (!can(req, perm)) return reply.code(403).send({ error: "You don't have permission to do that." });
			},
			bodyLimit: 4096,
		},
		handler,
	);
const MUTE_TIMES = { "10m": 10 * 60 * 1000, "1h": 60 * 60 * 1000, "1d": 24 * 60 * 60 * 1000, forever: null };
const MUTE_WORDS = { "10m": "10 minutes", "1h": "1 hour", "1d": "1 day", forever: "until unmuted" };
// The account an admin action is about (refusing the owner's own account where that would lock them out)
function target(req, reply, { notSelf } = {}) {
	const name = typeof bodyOf(req).name === "string" ? bodyOf(req).name.trim() : "";
	const acct = accounts.list().find((a) => a.name.toLowerCase() === name.toLowerCase());
	if (!acct) {
		reply.code(404).send({ error: "No account with that username." });
		return null;
	}
	if (notSelf && acct.name.toLowerCase() === req.user.key) {
		reply.code(400).send({ error: notSelf });
		return null;
	}
	return acct;
}

fastify.get("/admin/state", { preHandler: panelOnly }, async (req) => {
	const online = new Set(chat.onlineNames().map((n) => n.toLowerCase()));
	const muted = new Map(chat.mutes().map((m) => [m.key, m.until]));
	const mem = process.memoryUsage();
	// What this viewer may see on the page. The page hides the parts they can't use, and the server
	// leaves their data out too.
	const v = viewerOf(req.user.key);
	const grants = Object.fromEntries(PERM_KEYS.map((p) => [p, v.isOwner || v.perms.includes(p)]));
	return {
		me: req.user.name,
		owner: v.isOwner,
		grants,
		stats: {
			onlineNow: online.size,
			accounts: accounts.count(),
			...chat.stats(),
			uptimeSec: Math.round(process.uptime()),
			memoryMB: Math.round(mem.rss / 1048576),
		},
		accounts: !grants.accounts
			? []
			: accounts
					.list()
					.map((a) => {
						const key = a.name.toLowerCase();
						return { ...a, online: online.has(key), muted: muted.has(key), mutedUntil: muted.get(key) ?? null };
					})
					.sort((x, y) => Number(y.online) - Number(x.online) || (y.seen || y.created) - (x.seen || x.created)),
		hourly: chat.hourly(),
		pinned: chat.pinned(),
		// The Owner sees public rooms only; one-person chats stay private
		messages: chat
			.history(0, viewerOf(req.user.key))
			.filter((m) => !chat.room(m.room)?.dm)
			.slice(-40)
			.reverse()
			.map((m) => ({ ...m, roomName: chat.room(m.room)?.name || "" })),
		rooms: chat.rooms(viewerOf(req.user.key)).filter((r) => !r.dm),
		reports: grants.reports ? chat.openReports() : [],
		// Pictures that changed since the Owner last looked at them
		pictures: grants.pictures
			? Object.entries(avatars.versions())
					.filter(([key, v]) => (chat.reviewed()[key] ?? 0) !== v)
					.map(([key, v]) => ({ key, v }))
			: [],
		// Only the Owner sees and changes who the mods are
		mods: v.isOwner ? mods.list().map((m) => ({ name: m.name, perms: m.perms })) : [],
		perms: PERMS,
		log: grants.audit ? adminLog.slice(-100).reverse() : [],
	};
});

modAction("delete", "/admin/chat/delete", async (req, reply) => {
	const id = Number(bodyOf(req).id);
	const m = chat.message(id);
	if (!m || !chat.remove(id)) return reply.code(404).send({ error: "That message is already gone." });
	logAdmin(req, `deleted a message from ${m.name}`);
	return { ok: true };
});
modAction("pictures", "/admin/chat/avatar/remove", async (req, reply) => {
	const name = bodyOf(req).name;
	if (!validName(name) || !avatars.remove(name)) return reply.code(404).send({ error: "That account has no picture." });
	chat.notify("avatar", { name: name.toLowerCase(), v: null });
	logAdmin(req, `removed ${name}'s profile picture`);
	return { ok: true };
});
// Marks a new picture as looked at, so it leaves "Needs review"
modAction("pictures", "/admin/picture/reviewed", async (req, reply) => {
	const name = bodyOf(req).name;
	const v = validName(name) ? avatars.versions()[name.toLowerCase()] : undefined;
	if (!v) return reply.code(404).send({ error: "That account has no picture." });
	chat.markReviewed(name.toLowerCase(), v);
	return { ok: true };
});

adminPanel("rooms", "/admin/chat/clear", async (req, reply) => {
	const room = typeof bodyOf(req).room === "string" ? bodyOf(req).room : DEFAULT_ROOM;
	const target_ = chat.room(room);
	if (!target_ || target_.dm) return reply.code(404).send({ error: "That room isn't there." });
	chat.clearRoom(room);
	logAdmin(req, `cleared ${chat.room(room).name}`);
	return { ok: true };
});
modAction("mute", "/admin/chat/mute", async (req, reply) => {
	const acct = target(req, reply, { notSelf: "You can't mute yourself." });
	if (!acct) return;
	if (acct.role === "owner") return reply.code(400).send({ error: "Owners can't be muted." });
	const time = bodyOf(req).time;
	if (!(time in MUTE_TIMES)) return reply.code(400).send({ error: "Pick how long to mute them." });
	chat.mute(acct.name.toLowerCase(), acct.name, MUTE_TIMES[time]);
	logAdmin(req, `muted ${acct.name} (${MUTE_WORDS[time]})`);
	return { ok: true };
});
modAction("mute", "/admin/chat/unmute", async (req, reply) => {
	const acct = target(req, reply);
	if (!acct) return;
	chat.unmute(acct.name.toLowerCase());
	logAdmin(req, `unmuted ${acct.name}`);
	return { ok: true };
});
// Mods: the Owner picks which permissions each one has. An empty list takes the mod away.
admin("/admin/mods/set", async (req, reply) => {
	const acct = target(req, reply, { notSelf: "You can't change your own permissions here." });
	if (!acct) return;
	if (acct.role === "owner") return reply.code(400).send({ error: "Owners already have every permission." });
	const perms = Array.isArray(bodyOf(req).perms) ? bodyOf(req).perms.filter((p) => PERM_KEYS.includes(p)) : [];
	const had = mods.perms(acct.name.toLowerCase()).length > 0;
	const now = mods.set(acct.name.toLowerCase(), acct.name, perms, req.user.name);
	if (!now.length && had) logAdmin(req, `took away ${acct.name}'s mod`);
	else if (now.length) logAdmin(req, `${had ? "changed" : "gave"} ${acct.name}'s mod permissions (${now.map((p) => PERMS[p].toLowerCase()).join(", ")})`);
	return { ok: true, perms: now };
});

// Rooms: the Owner makes, renames, locks, archives and deletes them
adminPanel("rooms", "/admin/rooms/create", async (req, reply) => {
	const who = bodyOf(req).who;
	const r = chat.createRoom({ name: bodyOf(req).name, who: ROOM_WHO.includes(who) ? who : "everyone" });
	if (!r.ok) return reply.code(400).send({ error: r.error });
	logAdmin(req, `created the room ${String(bodyOf(req).name).trim()}`);
	return { ok: true, id: r.id };
});
adminPanel("rooms", "/admin/rooms/update", async (req, reply) => {
	const body = bodyOf(req);
	const before = chat.room(body.id);
	if (!before) return reply.code(404).send({ error: "That room isn't there." });
	const changes = {};
	for (const k of ["name", "who", "locked", "archived"]) if (k in body) changes[k] = body[k];
	const r = chat.updateRoom(body.id, changes);
	if (!r.ok) return reply.code(400).send({ error: r.error });
	const what = [];
	if (changes.name && changes.name !== before.name) what.push(`renamed #${before.name} to ${r.room.name}`);
	if ("locked" in changes && before.locked !== !!changes.locked) what.push(`${changes.locked ? "locked" : "unlocked"} #${before.name}`);
	if ("archived" in changes && before.archived !== !!changes.archived) what.push(`${changes.archived ? "archived" : "restored"} #${before.name}`);
	if ("who" in changes && before.who !== changes.who) what.push(`set who can post in #${before.name} to ${changes.who}`);
	for (const w of what) logAdmin(req, w);
	return { ok: true, room: r.room };
});
adminPanel("rooms", "/admin/rooms/delete", async (req, reply) => {
	const id = bodyOf(req).id;
	const before = chat.room(id);
	if (!before || !chat.deleteRoom(id)) return reply.code(400).send({ error: "That room can't be deleted." });
	logAdmin(req, `deleted the room ${before.name}`);
	return { ok: true };
});

modAction("pin", "/admin/pin", async (req, reply) => {
	const text = bodyOf(req).text;
	const r = chat.setPinned(typeof text === "string" && text.trim() ? text : null, req.user.name);
	if (!r.ok) return reply.code(400).send({ error: r.error });
	logAdmin(req, r.pinned ? "pinned an announcement" : "removed the announcement");
	return { ok: true };
});
admin("/admin/account/reset", async (req, reply) => {
	const acct = target(req, reply);
	if (!acct) return;
	const r = await accounts.resetPassword(acct.name, bodyOf(req).password);
	if (!r.ok) return reply.code(400).send({ error: r.error });
	logAdmin(req, `reset ${acct.name}'s password`);
	return { ok: true };
});
admin("/admin/account/delete", async (req, reply) => {
	const acct = target(req, reply, { notSelf: "You can't delete your own account here." });
	if (!acct) return;
	accounts.remove(acct.name);
	chat.unmute(acct.name.toLowerCase());
	logAdmin(req, `deleted ${acct.name}'s account`);
	return { ok: true };
});
admin("/admin/account/ban", async (req, reply) => {
	const banned = bodyOf(req).banned === true;
	const acct = target(req, reply, { notSelf: banned ? "You can't ban yourself." : false });
	if (!acct) return;
	accounts.setBanned(acct.name, banned);
	logAdmin(req, `${banned ? "banned" : "unbanned"} ${acct.name}`);
	return { ok: true };
});
// Co-Owner tag: the Owner gives it to friends. Co-Owners get the owner-only skins (GOD and True Form too).
admin("/admin/account/coowner", async (req, reply) => {
	const on = bodyOf(req).coowner === true;
	const acct = target(req, reply, { notSelf: "You can't change your own tag here." });
	if (!acct) return;
	if (acct.role === "owner") return reply.code(400).send({ error: "That account is an Owner. Owners can't be made Co-Owners." });
	accounts.setRole(acct.name, on ? "coowner" : null);
	logAdmin(req, `${on ? "made" : "removed"} ${acct.name} ${on ? "a Co-Owner" : "as Co-Owner"}`);
	return { ok: true };
});
admin("/admin/account/owner", async (req, reply) => {
	const owner = bodyOf(req).owner === true;
	const acct = target(req, reply, { notSelf: owner ? false : "You can't take away your own Owner tag here." });
	if (!acct) return;
	accounts.setRole(acct.name, owner ? "owner" : null);
	logAdmin(req, `${owner ? "made" : "removed"} ${acct.name} ${owner ? "an Owner" : "as Owner"}`);
	return { ok: true };
});

// The Games page asks for this list (see src/games.js). It's locked like everything else.
fastify.get("/game-covers/fireboy-watergirl.webp", (req, reply) => {
	reply.header("Cache-Control", "no-store");
	return reply.type("image/webp").send(readFileSync(join(gamesPath, "fireboy-watergirl-cover.webp")));
});

fastify.get("/games/list.json", async (req, reply) => {
	reply.header("Cache-Control", "no-store");
	return { games: listGames(gamesPath) };
});

fastify.setNotFoundHandler((res, reply) => {
	return reply.code(404).type("text/html").sendFile("404.html");
});

fastify.server.on("listening", () => {
	const address = fastify.server.address();

	// by default we are listening on 0.0.0.0 (every interface)
	// we just need to list a few
	console.log("Listening on:");
	console.log(`\thttp://localhost:${address.port}`);
	console.log(`\thttp://${hostname()}:${address.port}`);
	console.log(
		`\thttp://${
			address.family === "IPv6" ? `[${address.address}]` : address.address
		}:${address.port}`
	);

	console.log("\nROKI is private. Open this invite link to get in (it's also in Settings once you're in):");
	console.log(`\thttp://localhost:${address.port}${auth.invitePath}\n`);
});

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

function shutdown() {
	console.log("SIGTERM signal received: closing HTTP server");
	fastify.close();
	process.exit(0);
}

let port = parseInt(process.env.PORT || "");

if (isNaN(port)) port = 8080;

fastify.listen({
	port: port,
	host: "0.0.0.0",
});
