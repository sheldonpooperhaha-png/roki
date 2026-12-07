// ROKI's Chat page. Messages arrive from /chat/stream (server-sent events, which reconnect on their own and
// pick up anything missed); sending is a POST to /chat/send. Everything is shown with textContent, so a
// message can never run code or change the page.
"use strict";
(() => {
	const $ = (id) => document.getElementById(id);
	const page = $("chat-main");
	if (!page) return;
	const log = $("chat-log");
	const scroller = $("chat-scroll");
	const count = $("chat-count");
	const empty = $("chat-empty");
	const online = $("chat-online");
	const me = $("chat-me");
	const titleEl = $("chat-title");
	const form = $("chat-form");
	const input = $("chat-input");
	const sendBtn = $("chat-send");
	const statusEl = $("chat-status");
	const jump = $("chat-jump");
	const badge = $("chat-badge");
	const pinBar = $("chat-pin");
	const pinTextEl = $("chat-pin-text");
	const pinBy = $("chat-pin-by");
	const roomsEl = $("chat-rooms");
	const dmsEl = $("chat-dms");
	const peopleEl = $("chat-people");
	const onlineN = $("chat-online-n");
	const rulesEl = $("chat-rules");
	const newRoomBtn = $("chat-new-room");
	const newRoomForm = $("chat-newroom");
	const dmForm = $("chat-dm-form");
	const dmName = $("chat-dm-name");
	const dmStatus = $("chat-dm-status");
	const announceCard = $("chat-announce-card");
	const announce = $("chat-announce");
	const announceStatus = $("chat-announce-status");
	const reportsCard = $("chat-reports-card");
	const reportsEl = $("chat-reports");
	const reportsN = $("chat-reports-n");
	const reportsStatus = $("chat-reports-status");

	const store = {
		get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } },
		set(k, v) { try { localStorage.setItem(k, v); } catch (e) {} },
	};

	const DEFAULT_ROOM = "roki-chat";
	let myName = ""; // the logged-in account's username, which the server puts on every message
	let me_ = { name: "", owner: false, perms: [] };
	let source = null;
	let lastId = 0; // message ids are shared by every room, so one number is enough to resume
	let showing = false;
	let catchingUp = true; // the saved history sent when the page first connects isn't "unread"
	let rooms = new Map(); // room id -> { id, name, who, locked, archived, dm: [names] | null }
	let current = DEFAULT_ROOM;
	let msgsBy = new Map(); // room id -> messages (so switching rooms doesn't lose them)
	let unreadBy = new Map(); // room id -> unread count
	let lastShown = null; // the last message drawn, to group messages from the same person
	let lastLi = null;
	let owners = new Set(); // lowercased usernames with the Owner tag (the server sends them)
	let coowners = new Set(); // lowercased usernames with the Co-Owner tag
	let mods = new Set(); // lowercased usernames with mod permissions
	let avatars = {}; // lowercased username -> picture version (only people with a picture are listed)
	let onlineNames = [];
	let pinned = null;
	const isOwner = (name) => owners.has(String(name).toLowerCase());
	const isCoOwner = (name) => coowners.has(String(name).toLowerCase());
	const isMod = (name) => mods.has(String(name).toLowerCase());
	const hasPerm = (p) => me_.owner || me_.perms.includes(p);
	const isMine = (name) => String(name).toLowerCase() === myName.toLowerCase();

	const timeFmt = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
	const dayFmt = new Intl.DateTimeFormat(undefined, { weekday: "long", month: "long", day: "numeric" });
	function dayLabel(at) {
		const d = new Date(at);
		const today = new Date();
		const yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1);
		if (d.toDateString() === today.toDateString()) return "Today";
		if (d.toDateString() === yesterday.toDateString()) return "Yesterday";
		return dayFmt.format(d);
	}

	// Each name gets its own color
	function hue(name) {
		let h = 0;
		for (const ch of name.toLowerCase()) h = (h * 31 + ch.codePointAt(0)) % 360;
		return h;
	}

	function setStatus(text, isError) {
		statusEl.textContent = text || "";
		statusEl.classList.toggle("bad", !!isError);
	}
	function setNote(el, text, isError) {
		el.textContent = text || "";
		el.classList.toggle("bad", !!isError);
	}

	const nearBottom = () => scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 90;
	function toBottom() {
		scroller.scrollTop = scroller.scrollHeight;
		jump.hidden = true;
	}

	/* ---------- Rooms ---------- */
	const roomTitle = (r) => (r.dm ? r.dm.find((n) => n.toLowerCase() !== myName.toLowerCase()) || r.dm[0] : r.name);
	function canPost(r) {
		if (!r || r.archived) return false;
		if (r.dm) return true;
		if (r.locked) return me_.owner;
		if (r.who === "owners") return me_.owner;
		if (r.who === "mods") return me_.owner || me_.perms.length > 0;
		return true;
	}
	function whyNot(r) {
		if (!r) return "";
		if (r.archived) return "This room is archived.";
		if (r.locked && !me_.owner) return "This room is locked. Only Owners can post.";
		if (r.who === "owners" && !me_.owner) return "Only Owners can post here.";
		if (r.who === "mods" && !canPost(r)) return "Only mods can post here.";
		return "";
	}
	function rulesFor(r) {
		if (!r) return "";
		if (r.dm) return "Private. Only you two can see these messages.";
		if (r.archived) return "This room is archived. Owners can still see it.";
		if (r.locked) return "This room is locked while the Owner has it closed.";
		if (r.who === "owners") return "Only Owners can post here. Everyone else can read.";
		if (r.who === "mods") return "Only mods can post here. Everyone else can read.";
		return "Be kind. No spam. Keep it to the room's topic.";
	}
	function sortRooms(list) {
		return list.sort((a, b) => (a.id === DEFAULT_ROOM ? -1 : 0) - (b.id === DEFAULT_ROOM ? -1 : 0) || roomTitle(a).localeCompare(roomTitle(b)));
	}

	function roomItem(r) {
		const li = document.createElement("li");
		const b = document.createElement("button");
		b.type = "button";
		b.className = "chat-room-item" + (r.id === current ? " on" : "");
		b.dataset.room = r.id;
		if (r.id === current) b.setAttribute("aria-current", "true");
		const name = document.createElement("span");
		name.className = "chat-room-name";
		name.textContent = r.dm ? roomTitle(r) : `# ${r.name}`;
		b.append(name);
		const tags = [];
		if (r.locked) tags.push("Locked");
		if (r.archived) tags.push("Archived");
		if (!r.dm && r.who !== "everyone") tags.push(r.who === "mods" ? "Mods" : "Owners");
		for (const t of tags) {
			const tag = document.createElement("span");
			tag.className = "chat-room-tag";
			tag.textContent = t;
			b.append(tag);
		}
		const n = unreadBy.get(r.id) || 0;
		if (n > 0) {
			const u = document.createElement("span");
			u.className = "chat-unread";
			u.textContent = n > 9 ? "9+" : String(n);
			u.setAttribute("aria-label", `${n} unread`);
			b.append(u);
		}
		li.append(b);
		return li;
	}

	function renderRooms() {
		const all = [...rooms.values()];
		roomsEl.replaceChildren(...sortRooms(all.filter((r) => !r.dm)).map(roomItem));
		const dms = all.filter((r) => r.dm).sort((a, b) => roomTitle(a).localeCompare(roomTitle(b)));
		dmsEl.replaceChildren(...dms.map(roomItem));
		if (!dms.length) {
			const none = document.createElement("li");
			none.className = "chat-none";
			none.textContent = "No private chats yet.";
			dmsEl.append(none);
		}
		newRoomBtn.hidden = !me_.owner;
		setBadge();
	}

	function setBadge() {
		let total = 0;
		for (const [id, n] of unreadBy) if (id !== current || !showing) total += n;
		badge.hidden = total <= 0;
		badge.textContent = total > 9 ? "9+" : String(total);
	}

	function updateHeader() {
		const r = rooms.get(current);
		if (!r) return;
		titleEl.textContent = r.dm ? roomTitle(r) : r.name;
		me.textContent = r.dm ? "Private chat · only you two can see it" : `${myName ? `You're ${myName}` : "Everyone"} · ${r.who === "everyone" ? "everyone can post" : r.who === "mods" ? "mods only" : "owners only"}${r.locked ? " · locked" : ""}`;
		rulesEl.textContent = rulesFor(r);
		const ok = canPost(r);
		input.disabled = !ok;
		input.placeholder = ok ? (r.dm ? `Message ${roomTitle(r)}` : `Message #${r.name}`) : whyNot(r) || "You can't post here";
		updateBar();
	}

	function switchRoom(id) {
		if (!rooms.has(id)) id = DEFAULT_ROOM;
		current = id;
		store.set("roki:chat-room", id);
		unreadBy.delete(id);
		renderRooms();
		updateHeader();
		redraw();
		setBadge();
		if (showing) input.focus();
	}

	function upsertRoom(r) {
		if (!r || !r.id) return;
		rooms.set(r.id, r);
		if (!msgsBy.has(r.id)) msgsBy.set(r.id, []);
		renderRooms();
		if (r.id === current) updateHeader();
	}

	/* ---------- Messages ---------- */
	// The round avatar: the person's picture if they have one, otherwise their first letter
	function paintAvatar(el, name) {
		const key = String(name).toLowerCase();
		el.replaceChildren();
		if (avatars[key]) {
			const img = document.createElement("img");
			img.alt = "";
			img.width = 34;
			img.height = 34;
			img.decoding = "async";
			img.src = `/chat/avatar/${encodeURIComponent(key)}?v=${avatars[key]}`;
			el.append(img);
		} else {
			el.textContent = Array.from(String(name) || "?")[0].toUpperCase();
		}
	}

	// Repaints one person's avatars on screen (and your own preview) after their picture changes
	function applyAvatar(name) {
		for (const li of log.querySelectorAll(".chat-msg.first")) {
			if (li.dataset.name.toLowerCase() === name) paintAvatar(li.querySelector(".chat-avatar"), li.dataset.name);
		}
		for (const li of peopleEl.querySelectorAll("[data-name]")) {
			if (li.dataset.name.toLowerCase() === name) paintAvatar(li.querySelector(".chat-avatar"), li.dataset.name);
		}
		if (myName && myName.toLowerCase() === name) paintPreview();
	}

	// Messages from the same person a few minutes apart sit together: one avatar and name for the group
	function draw(m, live) {
		const stick = nearBottom();
		const mine = isMine(m.name);
		if (!lastShown || new Date(lastShown.at).toDateString() !== new Date(m.at).toDateString()) {
			const day = document.createElement("li");
			day.className = "chat-day";
			day.textContent = dayLabel(m.at);
			log.append(day);
			lastShown = null;
		}
		const grouped = lastShown && lastShown.name === m.name && m.at - lastShown.at < 3 * 60 * 1000;
		const li = document.createElement("li");
		const tag = isOwner(m.name) ? " owner" : isCoOwner(m.name) ? " coowner" : "";
		li.className = `chat-msg ${mine ? "mine" : "theirs"} last` + (grouped ? "" : " first") + (live ? " new" : "") + tag;
		li.dataset.name = m.name;
		li.dataset.id = String(m.id);
		li.style.setProperty("--h", hue(m.name));
		if (grouped && lastLi) lastLi.classList.remove("last");

		const avatar = document.createElement("span");
		avatar.className = "chat-avatar";
		avatar.setAttribute("aria-hidden", "true");
		if (!grouped) paintAvatar(avatar, m.name);
		const body = document.createElement("div");
		body.className = "chat-body";
		if (!grouped) {
			const meta = document.createElement("div");
			meta.className = "chat-meta";
			const who = document.createElement("span");
			who.className = "chat-who";
			who.textContent = mine ? "You" : m.name;
			meta.append(who);
			const role = isOwner(m.name) ? "Owner" : isCoOwner(m.name) ? "Co-Owner" : isMod(m.name) ? "Mod" : "";
			if (role) {
				const t = document.createElement("span");
				t.className = "chat-tag";
				t.textContent = role;
				meta.append(t);
			}
			const time = document.createElement("time");
			time.dateTime = new Date(m.at).toISOString();
			time.textContent = timeFmt.format(new Date(m.at));
			meta.append(time);
			body.append(meta);
		}
		const bubble = document.createElement("p");
		bubble.className = "chat-bubble";
		bubble.textContent = m.text;
		bubble.title = timeFmt.format(new Date(m.at));
		body.append(bubble);
		li.append(avatar, body);
		const t = tools(m, mine);
		if (t) li.append(t);
		log.append(li);
		lastShown = m;
		lastLi = li;
		while (log.children.length > 320) log.firstElementChild.remove();
		empty.hidden = true;
		if (stick || mine) toBottom();
		else jump.hidden = false;
	}

	const ICON = {
		trash: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/></svg>',
		mute: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 10v4h4l5 4V6L7 10zM16 9l5 6M21 9l-5 6"/></svg>',
		pic: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M8 8l8 8M16 8l-8 8"/></svg>',
		flag: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 21V4M5 4h11l-2 4 2 4H5"/></svg>',
	};
	// The small buttons on a message. Everyone can report; the rest depend on the permissions the Owner gave.
	function tools(m, mine) {
		const parts = [];
		const btn = (act, label, icon, extra = {}) => {
			const b = document.createElement("button");
			b.type = "button";
			b.className = "chat-tool";
			b.dataset.act = act;
			for (const [k, v] of Object.entries(extra)) b.dataset[k] = v;
			b.title = label;
			b.setAttribute("aria-label", label);
			b.innerHTML = icon;
			parts.push(b);
		};
		if (!mine) btn("report", "Report this message", ICON.flag, { id: String(m.id) });
		if (hasPerm("delete")) btn("delete", "Delete this message", ICON.trash, { id: String(m.id) });
		if (!mine && hasPerm("mute") && !isOwner(m.name)) btn("mute", `Mute ${m.name} for 10 minutes`, ICON.mute, { name: m.name });
		if (hasPerm("pictures") && avatars[m.name.toLowerCase()] && !isOwner(m.name)) btn("avatar-remove", `Remove ${m.name}'s picture`, ICON.pic, { name: m.name });
		if (!parts.length) return null;
		const box = document.createElement("div");
		box.className = "chat-tools";
		box.append(...parts);
		return box;
	}

	// Draws the current room again (after a switch, a delete, a clear or a permission change)
	function redraw() {
		log.replaceChildren();
		lastShown = null;
		lastLi = null;
		const list = msgsBy.get(current) || [];
		for (const m of list) draw(m, false);
		empty.hidden = list.length > 0;
		toBottom();
	}

	function showPin(p) {
		pinned = p || null;
		pinBar.hidden = !pinned;
		if (pinned) {
			pinTextEl.textContent = pinned.text;
			pinBy.textContent = `Pinned by ${pinned.by}`;
		}
		if (document.activeElement !== announce) announce.value = pinned ? pinned.text : "";
		setNote(announceStatus, pinned ? `Pinned by ${pinned.by}.` : "Nothing is pinned right now.");
	}

	function renderPeople() {
		onlineN.textContent = onlineNames.length ? `(${onlineNames.length})` : "";
		const items = onlineNames.map((name) => {
			const li = document.createElement("li");
			li.dataset.name = name;
			const b = document.createElement("button");
			b.type = "button";
			b.className = "chat-person";
			b.title = `Message ${name}`;
			const av = document.createElement("span");
			av.className = "chat-avatar";
			av.setAttribute("aria-hidden", "true");
			paintAvatar(av, name);
			const n = document.createElement("span");
			n.className = "chat-person-name";
			n.textContent = isMine(name) ? `${name} (you)` : name;
			b.append(av, n);
			const role = isOwner(name) ? "Owner" : isCoOwner(name) ? "Co-Owner" : isMod(name) ? "Mod" : "";
			if (role) {
				const t = document.createElement("span");
				t.className = "chat-tag";
				t.textContent = role;
				b.append(t);
			}
			li.append(b);
			return li;
		});
		peopleEl.replaceChildren(...items);
		if (!items.length) {
			const none = document.createElement("li");
			none.className = "chat-none";
			none.textContent = "Just you for now.";
			peopleEl.append(none);
		}
	}

	/* ---------- Reports and announcement (mods) ---------- */
	async function loadReports() {
		if (!hasPerm("reports")) return;
		try {
			const r = await fetch("/chat/reports", { cache: "no-store" });
			const d = await r.json().catch(() => ({}));
			if (!r.ok) return;
			const list = d.reports || [];
			reportsN.textContent = list.length ? `(${list.length})` : "";
			reportsEl.replaceChildren(...list.map(reportItem));
			if (!list.length) {
				const none = document.createElement("li");
				none.className = "chat-none";
				none.textContent = "No open reports.";
				reportsEl.append(none);
			}
		} catch (err) {
			setNote(reportsStatus, "Can't load reports right now.", true);
		}
	}
	function reportItem(rep) {
		const li = document.createElement("li");
		li.className = "chat-report";
		const top = document.createElement("p");
		top.className = "chat-report-top";
		top.textContent = `${rep.name} in #${(rooms.get(rep.room) || {}).name || "a room"}`;
		const quote = document.createElement("p");
		quote.className = "chat-report-text";
		quote.textContent = rep.text;
		const row = document.createElement("div");
		row.className = "chat-report-btns";
		const dismiss = document.createElement("button");
		dismiss.type = "button";
		dismiss.className = "chat-mini";
		dismiss.dataset.act = "dismiss";
		dismiss.dataset.id = String(rep.id);
		dismiss.textContent = "Dismiss";
		row.append(dismiss);
		if (hasPerm("delete")) {
			const del = document.createElement("button");
			del.type = "button";
			del.className = "chat-mini danger";
			del.dataset.act = "remove";
			del.dataset.id = String(rep.id);
			del.textContent = "Delete message";
			row.append(del);
		}
		li.append(top, quote, row);
		return li;
	}
	reportsEl.addEventListener("click", async (e) => {
		const b = e.target.closest("button[data-act]");
		if (!b) return;
		b.disabled = true;
		const action = b.dataset.act === "remove" ? "delete" : "dismiss";
		try {
			const r = await fetch("/chat/reports/resolve", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ id: Number(b.dataset.id), action }),
			});
			const d = await r.json().catch(() => ({}));
			if (!r.ok) setNote(reportsStatus, d.error || "That didn't work.", true);
			else setNote(reportsStatus, action === "delete" ? "Message deleted." : "Report dismissed.");
		} catch (err) {
			setNote(reportsStatus, "Can't reach ROKI right now.", true);
		}
		loadReports();
	});
	announce.addEventListener("input", () => setNote(announceStatus, ""));
	$("chat-announce-save").addEventListener("click", async () => {
		if (!announce.value.trim()) return setNote(announceStatus, "Type the announcement first.", true);
		await postJson("/admin/pin", { text: announce.value }, announceStatus, "Pinned.");
	});
	$("chat-announce-clear").addEventListener("click", async () => {
		await postJson("/admin/pin", { text: "" }, announceStatus, "Removed.");
	});

	async function postJson(path, body, noteEl, done) {
		try {
			const r = await fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
			const d = await r.json().catch(() => ({}));
			if (!r.ok) {
				setNote(noteEl, d.error || "That didn't work.", true);
				return null;
			}
			if (done) setNote(noteEl, done);
			return d;
		} catch (err) {
			setNote(noteEl, "Can't reach ROKI right now.", true);
			return null;
		}
	}

	/* ---------- Connection ---------- */
	let meReady = null;
	function loadMe() {
		if (!meReady) meReady = (window.rokiAccountReady || fetch("/account/me", { cache: "no-store" }).then((r) => (r.ok ? r.json() : null)))
			.then((d) => {
				if (!d || !d.name) return;
				myName = d.name;
				me_ = { name: d.name, owner: !!d.owner, perms: d.perms || [] };
			})
			.catch(() => {});
		return meReady;
	}

	async function connect() {
		if (source) return;
		source = "starting";
		await loadMe();
		store.set("roki:chat-used", "1");
		source = new EventSource("/chat/stream");
		source.addEventListener("ready", (e) => {
			setStatus("");
			try {
				const d = JSON.parse(e.data);
				owners = new Set((d.owners || []).map((n) => String(n).toLowerCase()));
				coowners = new Set((d.coowners || []).map((n) => String(n).toLowerCase()));
				mods = new Set((d.mods || []).map((n) => String(n).toLowerCase()));
				avatars = d.avatars || {};
				if (d.me) {
					myName = d.me.name || myName;
					me_ = { name: d.me.name, owner: !!d.me.owner, perms: d.me.perms || [] };
				}
				rooms = new Map((d.rooms || []).map((r) => [r.id, r]));
				for (const r of rooms.values()) if (!msgsBy.has(r.id)) msgsBy.set(r.id, []);
				const saved = store.get("roki:chat-room");
				current = rooms.has(saved) ? saved : d.defaultRoom || DEFAULT_ROOM;
				showPin(d.pinned || null);
				announceCard.hidden = !hasPerm("pin");
				reportsCard.hidden = !hasPerm("reports");
				newRoomBtn.hidden = !me_.owner;
				switchRoom(current);
				loadReports();
			} catch (err) {}
			catchingUp = lastId === 0;
		});
		source.addEventListener("live", () => { catchingUp = false; });
		source.addEventListener("msg", (e) => {
			let m;
			try { m = JSON.parse(e.data); } catch (err) { return; }
			if (!m || !(m.id > lastId)) return;
			lastId = m.id;
			if (!msgsBy.has(m.room)) msgsBy.set(m.room, []);
			const list = msgsBy.get(m.room);
			list.push(m);
			if (list.length > 320) list.splice(0, list.length - 300);
			if (m.room === current && showing) draw(m, !catchingUp);
			if (!catchingUp && !isMine(m.name) && (m.room !== current || !showing)) {
				unreadBy.set(m.room, (unreadBy.get(m.room) || 0) + 1);
				renderRooms();
			}
			if (!isMine(m.name) && !catchingUp) setBadge();
		});
		source.addEventListener("delete", (e) => {
			try {
				const { id, room } = JSON.parse(e.data);
				const list = msgsBy.get(room);
				if (!list) return;
				const before = list.length;
				msgsBy.set(room, list.filter((m) => m.id !== id));
				if (msgsBy.get(room).length !== before && room === current) redraw();
			} catch (err) {}
		});
		source.addEventListener("clear", (e) => {
			try {
				const { room } = JSON.parse(e.data);
				msgsBy.set(room, []);
				if (room === current) redraw();
			} catch (err) {}
		});
		source.addEventListener("room", (e) => {
			try { upsertRoom(JSON.parse(e.data).room); } catch (err) {}
		});
		source.addEventListener("roomgone", (e) => {
			try {
				const { id } = JSON.parse(e.data);
				rooms.delete(id);
				msgsBy.delete(id);
				unreadBy.delete(id);
				if (id === current) switchRoom(DEFAULT_ROOM);
				else renderRooms();
			} catch (err) {}
		});
		source.addEventListener("pinned", (e) => {
			try { showPin(JSON.parse(e.data)); } catch (err) {}
		});
		source.addEventListener("online", (e) => {
			try {
				const d = JSON.parse(e.data);
				const n = d.n;
				online.textContent = n === 1 ? "Just you" : `${n} online`;
				online.classList.add("live");
				onlineNames = Array.isArray(d.names) ? d.names : [];
				renderPeople();
				document.dispatchEvent(new CustomEvent("roki:online", { detail: n })); // the home page's Chat button
			} catch (err) {}
		});
		source.addEventListener("avatar", (e) => {
			try {
				const { name, v } = JSON.parse(e.data);
				if (v) avatars[name] = v;
				else delete avatars[name];
				applyAvatar(name);
			} catch (err) {}
		});
		source.onerror = () => {
			online.textContent = "Reconnecting…";
			online.classList.remove("live");
			document.dispatchEvent(new CustomEvent("roki:online", { detail: null }));
		};
	}

	/* ---------- Rooms and chats (side panel) ---------- */
	roomsEl.addEventListener("click", (e) => {
		const b = e.target.closest("button.chat-room-item");
		if (b) switchRoom(b.dataset.room);
	});
	dmsEl.addEventListener("click", (e) => {
		const b = e.target.closest("button.chat-room-item");
		if (b) switchRoom(b.dataset.room);
	});
	peopleEl.addEventListener("click", (e) => {
		const b = e.target.closest("button.chat-person");
		if (!b) return;
		const name = b.closest("li").dataset.name;
		if (isMine(name)) return;
		dmName.value = name;
		dmName.focus();
		setNote(dmStatus, `Click Start to open a private chat with ${name}.`);
	});
	dmName.addEventListener("input", () => setNote(dmStatus, ""));
	dmForm.addEventListener("submit", async (e) => {
		e.preventDefault();
		const name = dmName.value.trim();
		if (!name) return setNote(dmStatus, "Type their username first.", true);
		const d = await postJson("/chat/dm", { name }, dmStatus, "");
		if (!d) return;
		await waitForRoom(d.id);
		dmName.value = "";
		setNote(dmStatus, "");
		switchRoom(d.id);
	});
	// The room comes over the event stream; wait a moment for it if it hasn't arrived yet
	async function waitForRoom(id) {
		for (let i = 0; i < 20 && !rooms.has(id); i++) await new Promise((r) => setTimeout(r, 100));
	}

	newRoomBtn.addEventListener("click", () => {
		newRoomForm.hidden = !newRoomForm.hidden;
		if (!newRoomForm.hidden) $("chat-room-name").focus();
	});
	$("chat-room-cancel").addEventListener("click", () => {
		newRoomForm.hidden = true;
		setNote($("chat-room-status"), "");
	});
	newRoomForm.addEventListener("submit", async (e) => {
		e.preventDefault();
		const nameEl = $("chat-room-name");
		const status = $("chat-room-status");
		const d = await postJson("/admin/rooms/create", { name: nameEl.value, who: $("chat-room-who").value }, status, "");
		if (!d) return;
		await waitForRoom(d.id);
		nameEl.value = "";
		newRoomForm.hidden = true;
		setNote(status, "");
		switchRoom(d.id);
	});

	/* ---------- Sending ---------- */
	// The send button lights up when there's something to send; a counter shows near the 300-character limit
	function updateBar() {
		const n = Array.from(input.value).length;
		sendBtn.disabled = sending || !input.value.trim() || input.disabled;
		count.hidden = n < 240;
		count.textContent = `${n}/300`;
		count.classList.toggle("bad", n >= 300);
	}
	input.addEventListener("input", updateBar);

	let sending = false;
	form.addEventListener("submit", async (e) => {
		e.preventDefault();
		const text = input.value.trim();
		if (!text || sending || input.disabled) return;
		sending = true;
		updateBar();
		try {
			const res = await fetch("/chat/send", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ text, room: current }),
			});
			const data = await res.json().catch(() => ({}));
			if (res.ok) {
				input.value = "";
				setStatus("");
				updateBar();
			} else if (res.status === 401) {
				setStatus("You're logged out of ROKI. Reload the page and log in again to chat.", true);
			} else {
				setStatus(data.error || "Couldn't send that. Try again.", true);
			}
		} catch (err) {
			setStatus("Can't reach ROKI right now. Check your connection and try again.", true);
		} finally {
			sending = false;
			updateBar();
			input.focus();
		}
	});

	scroller.addEventListener("scroll", () => { if (nearBottom()) jump.hidden = true; });

	// Message buttons (report, and the moderation ones the permissions allow)
	log.addEventListener("click", async (e) => {
		const b = e.target.closest("button.chat-tool");
		if (!b) return;
		const act = b.dataset.act;
		b.disabled = true;
		try {
			if (act === "report") {
				const d = await postJson("/chat/report", { id: Number(b.dataset.id) }, statusEl, "");
				if (d) setStatus(d.duplicate ? "You already reported this message." : "Thanks. The mods will look at it.");
				else setStatus("", false);
				return;
			}
			const url = { delete: "/admin/chat/delete", mute: "/admin/chat/mute", "avatar-remove": "/admin/chat/avatar/remove" }[act];
			const data = act === "delete" ? { id: Number(b.dataset.id) } : act === "mute" ? { name: b.dataset.name, time: "10m" } : { name: b.dataset.name };
			const r = await fetch(url, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify(data),
			});
			const d = await r.json().catch(() => ({}));
			if (!r.ok) setStatus(d.error || "That didn't work.", true);
			else if (act === "mute") setStatus(`${b.dataset.name} is muted for 10 minutes.`);
			else if (act === "avatar-remove") setStatus(`${b.dataset.name}'s picture is removed.`);
		} catch (err) {
			setStatus("Can't reach ROKI right now.", true);
		}
		b.disabled = false;
	});

	// Your own picture: choose a PNG, JPG or GIF, check the preview, then save. Still pictures are cropped to a
	// square here, so the file sent is small and has no hidden data (GIFs are sent as they are).
	const picOpen = $("chat-pic-open");
	const picPanel = $("chat-pic");
	const picFile = $("chat-pic-file");
	const picPreview = $("chat-pic-preview");
	const picSave = $("chat-pic-save");
	const MAX_PIC = 200_000;
	let picData = null; // the picture chosen but not saved yet
	function paintPreview() {
		if (!picData) paintAvatar(picPreview, myName || "?");
	}
	function readAsDataUrl(f) {
		return new Promise((resolve, reject) => {
			const r = new FileReader();
			r.onload = () => resolve(r.result);
			r.onerror = () => reject(r.error);
			r.readAsDataURL(f);
		});
	}
	async function squareDataUrl(src, type) {
		const img = new Image();
		img.src = src;
		await img.decode();
		const side = Math.min(img.naturalWidth, img.naturalHeight);
		const c = document.createElement("canvas");
		c.width = c.height = Math.min(256, side);
		const ctx = c.getContext("2d");
		if (type === "image/jpeg") {
			ctx.fillStyle = "#ffffff";
			ctx.fillRect(0, 0, c.width, c.height);
		}
		ctx.drawImage(img, (img.naturalWidth - side) / 2, (img.naturalHeight - side) / 2, side, side, 0, 0, c.width, c.height);
		return c.toDataURL(type === "image/png" ? "image/png" : "image/jpeg", 0.9);
	}
	picOpen.addEventListener("click", () => {
		picPanel.hidden = !picPanel.hidden;
		picOpen.setAttribute("aria-expanded", String(!picPanel.hidden));
		paintPreview();
	});
	$("chat-pic-choose").addEventListener("click", () => picFile.click());
	$("chat-pic-cancel").addEventListener("click", () => {
		picData = null;
		picFile.value = "";
		picSave.disabled = true;
		picPanel.hidden = true;
		picOpen.setAttribute("aria-expanded", "false");
		paintPreview();
	});
	picFile.addEventListener("change", async () => {
		const f = picFile.files[0];
		picData = null;
		picSave.disabled = true;
		if (!f) return;
		if (!["image/png", "image/jpeg", "image/gif"].includes(f.type)) return setStatus("Use a PNG, JPG or GIF picture.", true);
		if (f.size > MAX_PIC) return setStatus("That picture is too big. Keep it under 200 KB.", true);
		try {
			const url = await readAsDataUrl(f);
			picData = f.type === "image/gif" ? url : await squareDataUrl(url, f.type);
			if (picData.length * 0.75 > MAX_PIC) {
				picData = null;
				return setStatus("That picture is still too big. Try a smaller one.", true);
			}
			const img = document.createElement("img");
			img.alt = "";
			img.src = picData;
			picPreview.replaceChildren(img);
			picSave.disabled = false;
			setStatus("");
		} catch (err) {
			picData = null;
			setStatus("Couldn't read that picture.", true);
		}
	});
	picSave.addEventListener("click", async () => {
		if (!picData) return;
		picSave.disabled = true;
		try {
			const r = await fetch("/chat/avatar", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ image: picData }),
			});
			const d = await r.json().catch(() => ({}));
			if (!r.ok) {
				setStatus(d.error || "That didn't work.", true);
				picSave.disabled = false;
				return;
			}
			avatars[myName.toLowerCase()] = d.v;
			picData = null;
			picFile.value = "";
			applyAvatar(myName.toLowerCase());
			setStatus("Your picture is saved.");
		} catch (err) {
			setStatus("Can't reach ROKI right now.", true);
			picSave.disabled = false;
		}
	});

	jump.addEventListener("click", toBottom);

	document.addEventListener("roki:page", (e) => {
		showing = e.detail === "chat";
		syncReportRefresh();
		if (!showing) return;
		connect();
		unreadBy.delete(current);
		renderRooms();
		redraw(); // messages that arrived while Chat was hidden
		requestAnimationFrame(toBottom);
		loadReports();
		input.focus();
	});

	// Schedule report refreshes only while Chat is open and the browser tab is visible.
	let reportsTimer = 0;
	function syncReportRefresh() {
		clearTimeout(reportsTimer);
		reportsTimer = 0;
		if (showing && !document.hidden) reportsTimer = setTimeout(() => {
			loadReports();
			syncReportRefresh();
		}, 20000);
	}
	document.addEventListener("visibilitychange", syncReportRefresh);

	// Wait until Chat is opened before starting a live connection or fetching account details.
})();
