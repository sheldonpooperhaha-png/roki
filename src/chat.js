// ROKI's chat: public rooms for everyone with a ROKI account, plus private one-person chats. Keeps the
// last messages of each room (saved to a file so a restart doesn't wipe them) and pushes new ones to every
// open Chat page that is allowed to see them. Plain text only: names and messages are cleaned here and shown
// with textContent on the page.
import { readFileSync, renameSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";

export const MAX_NAME = 20;
export const MAX_TEXT = 300;
export const MAX_ROOM_NAME = 24;
export const DEFAULT_ROOM = "roki-chat";
export const ROOM_WHO = ["everyone", "mods", "owners"];
const DAY = 24 * 60 * 60 * 1000;

// Control characters, and invisible characters that can flip or hide text (bidi overrides, zero-width)
const HIDDEN = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u00ad\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/g;
const cut = (s, n) => Array.from(s).slice(0, n).join("");

export function cleanName(input) {
	if (typeof input !== "string") return null;
	const s = cut(input.replace(HIDDEN, "").replace(/\s+/g, " ").trim(), MAX_NAME).trim();
	return s || null;
}

export function cleanRoomName(input) {
	if (typeof input !== "string") return null;
	const s = cut(input.replace(HIDDEN, "").replace(/\s+/g, " ").trim(), MAX_ROOM_NAME).trim();
	return s || null;
}

export function cleanText(input) {
	if (typeof input !== "string") return null;
	const s = input
		.replace(/\r\n?/g, "\n")
		.replace(HIDDEN, "")
		.split("\n")
		.map((line) => line.replace(/[ \t]+/g, " ").trim())
		.join("\n")
		.replace(/\n{3,}/g, "\n\n")
		.trim();
	if (!s) return null;
	return Array.from(s).length > MAX_TEXT ? false : s;
}

// One server-sent event
export const sseEvent = (name, data, id) => (id !== undefined ? `id: ${id}\n` : "") + `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`;

// The room id for a one-person chat between two account keys (lowercase names), the same both ways round
export const dmId = (a, b) => "dm-" + [a, b].sort().join("+");

export function createChat({
	file = null,
	max = 200, // messages kept per room
	burst = 5, // messages one person can send...
	windowMs = 10_000, // ...in this long
	gapMs = 700, // and at least this far apart
	roomPerMin = 120, // everyone together, per minute
	now = Date.now,
	saveDelay = 1000,
} = {}) {
	let rooms = new Map(); // id -> { id, name, who, locked, archived, dm: [{ key, name }] | null }
	let messages = []; // every kept message, with its room id
	let nextId = 1;
	let mutes = {}; // account key -> { name, until (ms, or null for "until unmuted") }
	let pinned = null; // { text, by, at }
	let recent = []; // when messages were sent in the last 24 hours (for the admin stats)
	let total = 0;
	let reports = []; // { id, msgId, room, name, text, at, by, status: "open" | "dismissed" | "deleted" }
	let reviewed = {}; // account key -> picture version the admin has already looked at
	const listeners = new Map(); // fn -> function that returns the viewer ({ key, name, isOwner, perms })
	const senders = new Map(); // who -> recent send times
	let roomSends = [];
	let saveTimer = null;

	const makeRoom = (id, name, extra = {}) => ({ id, name, who: "everyone", locked: false, archived: false, dm: null, ...extra });
	rooms.set(DEFAULT_ROOM, makeRoom(DEFAULT_ROOM, "roki-chat"));

	if (file) {
		try {
			const saved = JSON.parse(readFileSync(file, "utf8"));
			if (Array.isArray(saved.rooms)) {
				for (const r of saved.rooms) {
					if (r && typeof r.id === "string" && cleanRoomName(r.name)) {
						rooms.set(r.id, makeRoom(r.id, cleanRoomName(r.name), {
							who: ROOM_WHO.includes(r.who) ? r.who : "everyone",
							locked: r.locked === true,
							archived: r.archived === true,
							dm: Array.isArray(r.dm) ? r.dm : null,
						}));
					}
				}
			}
			if (Array.isArray(saved.messages)) {
				messages = saved.messages
					.filter((m) => m && Number.isInteger(m.id) && cleanName(m.name) && typeof m.text === "string" && Number.isFinite(m.at))
					.map((m) => ({ ...m, room: typeof m.room === "string" ? m.room : DEFAULT_ROOM }))
					.filter((m) => rooms.has(m.room));
			}
			nextId = Math.max(Number(saved.nextId) || 0, ...messages.map((m) => m.id + 1), 1);
			if (saved.mutes && typeof saved.mutes === "object") mutes = saved.mutes;
			if (saved.pinned && typeof saved.pinned.text === "string") pinned = saved.pinned;
			if (Array.isArray(saved.recent)) recent = saved.recent.filter(Number.isFinite);
			if (Array.isArray(saved.reports)) reports = saved.reports.filter((r) => r && Number.isInteger(r.id));
			if (saved.reviewed && typeof saved.reviewed === "object") reviewed = saved.reviewed;
			total = Number(saved.total) || messages.length;
		} catch {
			// no history yet
		}
	}
	const counts = new Map();
	for (const m of messages) counts.set(m.room, (counts.get(m.room) || 0) + 1);
	const trimRoom = (id) => {
		if ((counts.get(id) || 0) <= max) return;
		const keep = new Set(messages.filter((m) => m.room === id).slice(-max).map((m) => m.id));
		messages = messages.filter((m) => m.room !== id || keep.has(m.id));
		counts.set(id, max);
	};
	for (const id of rooms.keys()) trimRoom(id);

	function save() {
		if (!file || saveTimer) return;
		saveTimer = setTimeout(() => {
			saveTimer = null;
			try {
				mkdirSync(dirname(file), { recursive: true });
				const tmp = file + ".tmp";
				const data = {
					nextId,
					rooms: [...rooms.values()],
					messages,
					mutes,
					pinned,
					recent,
					total,
					reports,
					reviewed,
				};
				writeFileSync(tmp, JSON.stringify(data));
				renameSync(tmp, file);
			} catch (e) {
				console.warn("Couldn't save the chat:", e.message);
			}
		}, saveDelay);
		saveTimer.unref?.();
	}

	function sendAll(text, roomId) {
		for (const [fn, viewerOf] of listeners) {
			try {
				if (roomId === undefined || canSee(rooms.get(roomId), viewerOf())) fn(text);
			} catch {
				// a closed connection; its own cleanup removes it
			}
		}
	}

	// Tells each open page about a room: its details if that person may see it, otherwise that it's gone for them
	function sendRoomState(room) {
		for (const [fn, viewerOf] of listeners) {
			try {
				fn(canSee(room, viewerOf()) ? sseEvent("room", { room: roomInfo(room) }) : sseEvent("roomgone", { id: room.id }));
			} catch {
				// a closed connection; its own cleanup removes it
			}
		}
	}

	function canSee(room, v) {
		if (!room || !v) return false;
		if (room.dm) return room.dm.some((p) => p.key === v.key);
		if (room.archived) return v.isOwner;
		return true;
	}

	// Who may post in a room, and why not
	function postBlock(room, v) {
		if (!room || !canSee(room, v)) return "That chat isn't there.";
		if (room.archived) return "This room is archived.";
		if (room.dm) return null;
		if (room.locked && !v.isOwner) return "This room is locked.";
		if (room.who === "owners" && !v.isOwner) return "Only Owners can post here.";
		if (room.who === "mods" && !v.isOwner && !v.isMod) return "Only mods can post here.";
		return null;
	}

	function activeMute(who) {
		const m = mutes[who];
		if (!m) return null;
		if (m.until !== null && m.until <= now()) {
			delete mutes[who];
			save();
			return null;
		}
		return m;
	}

	const onlineEvent = () => sseEvent("online", { n: listeners.size, names: [...new Set([...listeners.values()].map((f) => f().name).filter(Boolean))] });
	const roomInfo = (r) => ({
		id: r.id,
		name: r.name,
		who: r.who,
		locked: r.locked,
		archived: r.archived,
		dm: r.dm ? r.dm.map((p) => p.name) : null,
		dmKeys: r.dm ? r.dm.map((p) => p.key) : null,
	});

	return {
		// Rooms the viewer can see (public rooms, their own one-person chats, and archived rooms for Owners)
		rooms(v) {
			return [...rooms.values()].filter((r) => canSee(r, v)).map(roomInfo);
		},
		room: (id) => (rooms.has(id) ? roomInfo(rooms.get(id)) : null),
		canSee: (id, v) => canSee(rooms.get(id), v),
		// Messages after `afterId` in every room the viewer can see (all of them when it's 0)
		history(afterId, v) {
			return messages.filter((m) => m.id > afterId && canSee(rooms.get(m.room), v));
		},
		roomHistory: (id, v) => messages.filter((m) => m.room === id && canSee(rooms.get(id), v)),

		// Room management (Owners)
		createRoom({ name, who }) {
			const n = cleanRoomName(name);
			if (!n) return { ok: false, error: "Give the room a name." };
			const w = ROOM_WHO.includes(who) ? who : "everyone";
			let base = n.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "room";
			let id = base;
			for (let i = 2; rooms.has(id); i++) id = `${base}-${i}`;
			rooms.set(id, makeRoom(id, n, { who: w }));
			save();
			sendRoomState(rooms.get(id));
			return { ok: true, id };
		},
		updateRoom(id, changes) {
			const r = rooms.get(id);
			if (!r || r.dm) return { ok: false, error: "That room isn't there." };
			if ("name" in changes) {
				const n = cleanRoomName(changes.name);
				if (!n) return { ok: false, error: "Give the room a name." };
				r.name = n;
			}
			if ("who" in changes && ROOM_WHO.includes(changes.who)) r.who = changes.who;
			if ("locked" in changes) r.locked = changes.locked === true;
			if ("archived" in changes) r.archived = changes.archived === true;
			save();
			sendRoomState(r);
			return { ok: true, room: roomInfo(r) };
		},
		deleteRoom(id) {
			if (id === DEFAULT_ROOM || !rooms.has(id) || rooms.get(id).dm) return false;
			const gone = rooms.get(id);
			rooms.delete(id);
			messages = messages.filter((m) => m.room !== id);
			counts.delete(id);
			save();
			for (const [fn, viewerOf] of listeners) {
				try {
					if (canSee(gone, viewerOf())) fn(sseEvent("roomgone", { id }));
				} catch {
					// a closed connection
				}
			}
			return true;
		},
		// Opens (or finds) the one-person chat between two accounts
		openDM(a, b) {
			const id = dmId(a.key, b.key);
			if (!rooms.has(id)) {
				rooms.set(id, makeRoom(id, `${a.name} & ${b.name}`, { who: "dm", dm: [{ key: a.key, name: a.name }, { key: b.key, name: b.name }] }));
				save();
				sendRoomState(rooms.get(id));
			}
			return rooms.get(id);
		},

		post(v, roomId, text) {
			const room = rooms.get(roomId);
			const n = cleanName(v.name);
			if (!n) return { ok: false, status: 400, error: "Pick a name first." };
			const block = postBlock(room, v);
			if (block) return { ok: false, status: 403, error: block };
			const muted = activeMute(v.key);
			if (muted) {
				const left = muted.until === null ? null : Math.ceil((muted.until - now()) / 60000);
				return {
					ok: false,
					status: 403,
					error: left === null ? "You're muted in Chat." : `You're muted for ${left} more minute${left === 1 ? "" : "s"}.`,
				};
			}
			const t = cleanText(text);
			if (t === false) return { ok: false, status: 400, error: `Messages can be up to ${MAX_TEXT} characters.` };
			if (!t) return { ok: false, status: 400, error: "Type a message first." };

			const at = now();
			const mine = (senders.get(v.key) || []).filter((x) => at - x < windowMs);
			roomSends = roomSends.filter((x) => at - x < 60_000);
			if (mine.length >= burst || (mine.length && at - mine[mine.length - 1] < gapMs) || roomSends.length >= roomPerMin) {
				return { ok: false, status: 429, error: "Slow down a little, then try again." };
			}
			const last = messages.filter((m) => m.room === roomId).at(-1);
			if (last && last.name === n && last.text === t && at - last.at < 30_000) {
				return { ok: false, status: 409, error: "You just sent that." };
			}
			mine.push(at);
			senders.set(v.key, mine);
			roomSends.push(at);
			if (senders.size > 2000) for (const [k, list] of senders) if (!list.some((x) => at - x < windowMs)) senders.delete(k);

			const message = { id: nextId++, room: roomId, name: n, key: v.key, text: t, at };
			messages.push(message);
			counts.set(roomId, (counts.get(roomId) || 0) + 1);
			trimRoom(roomId);
			recent = recent.filter((x) => at - x < DAY);
			recent.push(at);
			total++;
			save();
			sendAll(sseEvent("msg", publicMessage(message), message.id), roomId);
			return { ok: true, message };
		},

		/* ---------- Moderation ---------- */
		remove(id) {
			const i = messages.findIndex((m) => m.id === id);
			if (i < 0) return null;
			const [gone] = messages.splice(i, 1);
			counts.set(gone.room, Math.max(0, (counts.get(gone.room) || 1) - 1));
			save();
			sendAll(sseEvent("delete", { id, room: gone.room }), gone.room);
			return gone;
		},
		message: (id) => messages.find((m) => m.id === id) || null,
		clearRoom(roomId) {
			messages = messages.filter((m) => m.room !== roomId);
			counts.set(roomId, 0);
			save();
			sendAll(sseEvent("clear", { room: roomId }), roomId);
		},
		// ms: how long, or null for "until unmuted"
		mute(who, name, ms) {
			mutes[who] = { name, until: ms === null ? null : now() + ms };
			save();
		},
		unmute(who) {
			const had = !!mutes[who];
			delete mutes[who];
			save();
			return had;
		},
		muteOf: (who) => activeMute(who),
		mutes() {
			for (const who of Object.keys(mutes)) activeMute(who);
			return Object.entries(mutes).map(([key, m]) => ({ key, name: m.name, until: m.until }));
		},
		setPinned(text, by) {
			const t = text === null ? null : cleanText(text);
			if (t === false) return { ok: false, error: `Announcements can be up to ${MAX_TEXT} characters.` };
			pinned = t ? { text: t, by, at: now() } : null;
			save();
			sendAll(sseEvent("pinned", pinned));
			return { ok: true, pinned };
		},
		pinned: () => pinned,

		// Reports from any account. One open report per person per message.
		report(v, msgId) {
			const m = messages.find((x) => x.id === msgId);
			if (!m || !canSee(rooms.get(m.room), v)) return { ok: false, status: 404, error: "That message is already gone." };
			if (rooms.get(m.room).dm) return { ok: false, status: 400, error: "Private chats can't be reported." };
			if (m.key === v.key) return { ok: false, status: 400, error: "You can't report your own message." };
			if (reports.some((r) => r.msgId === msgId && r.by === v.key && r.status === "open")) return { ok: true, duplicate: true };
			reports.push({ id: nextId++, msgId, room: m.room, name: m.name, text: m.text, at: now(), by: v.key, status: "open" });
			reports = reports.slice(-200);
			save();
			return { ok: true };
		},
		openReports: () => reports.filter((r) => r.status === "open"),
		resolveReport(id, status) {
			const r = reports.find((x) => x.id === id && x.status === "open");
			if (!r) return false;
			r.status = status;
			save();
			return true;
		},
		// Pictures the admin has looked at, as account key -> version
		reviewed: () => ({ ...reviewed }),
		markReviewed(key, v) {
			reviewed[key] = v;
			save();
		},

		stats() {
			const at = now();
			recent = recent.filter((x) => at - x < DAY);
			return { last24h: recent.length, total, kept: messages.length };
		},
		// Messages sent in each of the last 24 hours, oldest first
		hourly() {
			const at = now();
			const buckets = new Array(24).fill(0);
			for (const t of recent) {
				const ago = Math.floor((at - t) / 3600000);
				if (ago >= 0 && ago < 24) buckets[23 - ago]++;
			}
			return buckets;
		},

		// Sends any other event (such as a new profile picture) to every open Chat page
		notify(name, data) {
			sendAll(sseEvent(name, data));
		},

		// fn gets each new event as server-sent-event text; viewerOf returns the viewer right now.
		// Returns a function that stops it.
		subscribe(fn, viewerOf) {
			listeners.set(fn, viewerOf);
			sendAll(onlineEvent());
			return () => {
				if (listeners.delete(fn)) sendAll(onlineEvent());
			};
		},
		// Account names with Chat open right now
		onlineNames: () => [...new Set([...listeners.values()].map((f) => f().name).filter(Boolean))],

		online: () => listeners.size,
		onlineEvent,
	};
}

// What other people see of a message (the account key stays on the server)
export function publicMessage(m) {
	return { id: m.id, room: m.room, name: m.name, text: m.text, at: m.at };
}
