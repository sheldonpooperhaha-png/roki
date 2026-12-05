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
	const form = $("chat-form");
	const input = $("chat-input");
	const sendBtn = $("chat-send");
	const statusEl = $("chat-status");
	const jump = $("chat-jump");
	const badge = $("chat-badge");
	const pinBar = $("chat-pin");
	const pinTextEl = $("chat-pin-text");
	const pinBy = $("chat-pin-by");

	const store = {
		get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } },
		set(k, v) { try { localStorage.setItem(k, v); } catch (e) {} },
	};

	let myName = ""; // the logged-in account's username, which the server puts on every message
	let source = null;
	let lastId = 0;
	let showing = false;
	let unread = 0;
	let lastShown = null; // the last message drawn, to group messages from the same person
	let lastLi = null;
	let catchingUp = true; // the saved history sent when the page first connects isn't "unread"
	let owners = new Set(); // lowercased usernames with the Owner tag (the server sends them)
	let coowners = new Set(); // lowercased usernames with the Co-Owner tag
	let amOwner = false; // Owners get Delete and Mute buttons on messages
	let avatars = {}; // lowercased username -> picture version (only people with a picture are listed)
	let msgs = []; // what's on screen, so a deleted message can be taken out and the rest redrawn
	const isOwner = (name) => owners.has(String(name).toLowerCase());
	const isCoOwner = (name) => coowners.has(String(name).toLowerCase());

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

	const nearBottom = () => scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 90;
	function toBottom() {
		scroller.scrollTop = scroller.scrollHeight;
		jump.hidden = true;
	}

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
		if (myName && myName.toLowerCase() === name) paintPreview();
	}

	// Messages from the same person a few minutes apart sit together: one avatar and name for the group,
	// with the corners between their bubbles tucked in
	function draw(m, live) {
		const stick = nearBottom();
		const mine = m.name === myName;
		if (!lastShown || new Date(lastShown.at).toDateString() !== new Date(m.at).toDateString()) {
			const day = document.createElement("li");
			day.className = "chat-day";
			day.textContent = dayLabel(m.at);
			log.append(day);
			lastShown = null;
		}
		const grouped = lastShown && lastShown.name === m.name && m.at - lastShown.at < 3 * 60 * 1000;
		const li = document.createElement("li");
		li.className = `chat-msg ${mine ? "mine" : "theirs"} last` + (grouped ? "" : " first") + (live ? " new" : "") + (isOwner(m.name) ? " owner" : isCoOwner(m.name) ? " coowner" : "");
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
			const time = document.createElement("time");
			time.dateTime = new Date(m.at).toISOString();
			time.textContent = timeFmt.format(new Date(m.at));
			meta.append(who);
			if (isOwner(m.name)) {
				const tag = document.createElement("span");
				tag.className = "chat-tag";
				tag.textContent = "Owner";
				meta.append(tag);
			}
			meta.append(time);
			body.append(meta);
		}
		const bubble = document.createElement("p");
		bubble.className = "chat-bubble";
		bubble.textContent = m.text;
		bubble.title = timeFmt.format(new Date(m.at));
		body.append(bubble);
		li.append(avatar, body);
		if (amOwner) li.append(tools(m, mine));
		log.append(li);
		lastShown = m;
		lastLi = li;
		while (log.children.length > 320) log.firstElementChild.remove();
		empty.hidden = true;
		if (stick || mine) toBottom();
		else jump.hidden = false;
	}

	function tools(m, mine) {
		const box = document.createElement("div");
		box.className = "chat-tools";
		const del = document.createElement("button");
		del.type = "button";
		del.className = "chat-tool";
		del.dataset.act = "delete";
		del.dataset.id = String(m.id);
		del.title = "Delete this message";
		del.setAttribute("aria-label", "Delete this message");
		del.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/></svg>';
		box.append(del);
		if (!mine) {
			const mute = document.createElement("button");
			mute.type = "button";
			mute.className = "chat-tool";
			mute.dataset.act = "mute";
			mute.dataset.name = m.name;
			mute.title = `Mute ${m.name} for 10 minutes`;
			mute.setAttribute("aria-label", `Mute ${m.name} for 10 minutes`);
			mute.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 10v4h4l5 4V6L7 10zM16 9l5 6M21 9l-5 6"/></svg>';
			box.append(mute);
		}
		const pic = document.createElement("button");
		pic.type = "button";
		pic.className = "chat-tool";
		pic.dataset.act = "avatar-remove";
		pic.dataset.name = m.name;
		pic.title = `Remove ${m.name}'s picture`;
		pic.setAttribute("aria-label", `Remove ${m.name}'s picture`);
		pic.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M8 8l8 8M16 8l-8 8"/></svg>';
		box.append(pic);
		return box;
	}

	// Draws everything again (after a delete, a clear, or learning you're an Owner)
	function redraw() {
		log.replaceChildren();
		lastShown = null;
		lastLi = null;
		for (const m of msgs) draw(m, false);
		empty.hidden = msgs.length > 0;
		toBottom();
	}

	function showPin(p) {
		pinBar.hidden = !p;
		if (!p) return;
		pinTextEl.textContent = p.text;
		pinBy.textContent = `Pinned by ${p.by}`;
	}

	function setUnread(n) {
		unread = n;
		badge.hidden = n <= 0;
		badge.textContent = n > 9 ? "9+" : String(n);
	}

	// Your username comes from your account; the page waits for it so your own messages land on the right
	const meReady = fetch("/account/me", { cache: "no-store" })
		.then((r) => (r.ok ? r.json() : null))
		.then((d) => {
			if (!d || !d.name) return;
			myName = d.name;
			amOwner = !!d.owner;
			me.textContent = `You're ${myName} · everyone with a ROKI account can see this`;
		})
		.catch(() => {});

	async function connect() {
		if (source) return;
		source = "starting";
		await meReady;
		store.set("roki:chat-used", "1");
		source = new EventSource("/chat/stream");
		source.addEventListener("ready", (e) => {
			setStatus("");
			try {
				const d = JSON.parse(e.data);
				owners = new Set((d.owners || []).map((n) => String(n).toLowerCase()));
				coowners = new Set((d.coowners || []).map((n) => String(n).toLowerCase()));
				avatars = d.avatars || {};
				showPin(d.pinned || null);
			} catch (err) {}
			catchingUp = lastId === 0;
			if (!lastId) empty.hidden = log.children.length > 0;
		});
		source.addEventListener("live", () => { catchingUp = false; });
		source.addEventListener("msg", (e) => {
			let m;
			try { m = JSON.parse(e.data); } catch (err) { return; }
			if (!m || !(m.id > lastId)) return;
			lastId = m.id;
			msgs.push(m);
			if (msgs.length > 320) msgs = msgs.slice(-300);
			draw(m, !catchingUp);
			if (!catchingUp && !showing && m.name !== myName) setUnread(unread + 1);
		});
		source.addEventListener("delete", (e) => {
			try {
				const id = JSON.parse(e.data).id;
				const before = msgs.length;
				msgs = msgs.filter((m) => m.id !== id);
				if (msgs.length !== before) redraw();
			} catch (err) {}
		});
		source.addEventListener("clear", () => {
			msgs = [];
			redraw();
		});
		source.addEventListener("pinned", (e) => {
			try { showPin(JSON.parse(e.data)); } catch (err) {}
		});
		source.addEventListener("online", (e) => {
			try {
				const n = JSON.parse(e.data).n;
				online.textContent = n === 1 ? "Just you" : `${n} online`;
				online.classList.add("live");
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

	// The send button lights up when there's something to send; a counter shows near the 300-character limit
	function updateBar() {
		const n = Array.from(input.value).length;
		sendBtn.disabled = sending || !input.value.trim();
		count.hidden = n < 240;
		count.textContent = `${n}/300`;
		count.classList.toggle("bad", n >= 300);
	}
	input.addEventListener("input", updateBar);

	let sending = false;
	form.addEventListener("submit", async (e) => {
		e.preventDefault();
		const text = input.value.trim();
		if (!text || sending) return;
		sending = true;
		updateBar();
		try {
			const res = await fetch("/chat/send", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ text }),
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

	// Owner buttons on messages
	log.addEventListener("click", async (e) => {
		const b = e.target.closest("button.chat-tool");
		if (!b) return;
		const act = b.dataset.act;
		b.disabled = true;
		try {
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
		if (!showing) return;
		connect();
		setUnread(0);
		requestAnimationFrame(toBottom);
		input.focus();
	});

	// Connect right away, so the unread badge and the home page's "N online" work without opening Chat first
	connect();
	if (!page.hidden) document.dispatchEvent(new CustomEvent("roki:page", { detail: "chat" }));
})();
