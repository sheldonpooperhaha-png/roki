// The Admin page, for Owner accounts. The server checks the Owner role on every admin request; this page
// only shows the controls. Everything is drawn with textContent (and createElementNS for the chart).
"use strict";
(() => {
	const $ = (id) => document.getElementById(id);
	const page = $("admin-main");
	const navBtn = $("admin-nav");
	if (!page || !navBtn) return;

	const statsEl = $("admin-stats");
	const accountsEl = $("admin-accounts");
	const accStatus = $("admin-acc-status");
	const pinText = $("admin-pin-text");
	const pinStatus = $("admin-pin-status");
	const msgsEl = $("admin-msgs");
	const chatStatus = $("admin-chat-status");
	const logEl = $("admin-log");
	const logMini = $("admin-log-mini");
	const chartEl = $("admin-chart");
	const reviewEl = $("admin-review");
	const reviewN = $("admin-review-n");
	const chatBadge = $("admin-chat-badge");
	const modList = $("mod-list");
	const modN = $("admin-mod-n");
	const modPerms = $("mod-perms");
	const modStatus = $("mod-status");
	const modName = $("mod-name");
	const roomsEl = $("admin-rooms");
	const roomsN = $("admin-rooms-n");
	const roomStatus = $("room-status");
	const clearRoom = $("admin-clear-room");
	const title = $("admin-title");
	const sub = $("admin-sub");
	const findEl = $("admin-find");

	const TABS = {
		overview: ["Overview", "Owners, and the mods the Owner allows, can see this page."],
		accounts: ["Accounts", "Everyone with a ROKI account. Give people mod, mute them or ban them."],
		chat: ["Chat", "Announcements, the latest messages and the rooms."],
		log: ["Audit log", "Every admin action, newest first."],
	};

	let me = "";
	let isOwner = false;
	let grants = {}; // what this viewer may do here (the server sends it)
	let showing = false;
	let timer = null;
	let pinLoaded = false;
	let resetOpen = null; // the account whose "new password" box is open
	let perms = {}; // permission key -> label (the server sends them)
	let modsByName = new Map(); // lowercased name -> perms
	let accounts = []; // the last list from the server
	let rooms = []; // the last list of public rooms
	let renaming = null; // the room whose name is being edited
	let editingMod = null; // a mod's name whose permissions are loaded into the form
	const armed = new Map(); // button -> timeout, for "click again to confirm"

	// Only Owners see the Admin button
	fetch("/account/me", { cache: "no-store" })
		.then((r) => (r.ok ? r.json() : null))
		.then((d) => {
			if (d && (d.owner || (d.perms || []).includes("panel"))) navBtn.hidden = false;
		})
		.catch(() => {});

	const timeFmt = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
	const dateFmt = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", year: "numeric" });
	function ago(at) {
		if (!at) return "Never";
		const s = Math.max(0, (Date.now() - at) / 1000);
		if (s < 60) return "Just now";
		if (s < 3600) return `${Math.floor(s / 60)} min ago`;
		if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
		return `${Math.floor(s / 86400)} days ago`;
	}
	function uptime(sec) {
		const d = Math.floor(sec / 86400);
		const h = Math.floor((sec % 86400) / 3600);
		const m = Math.floor((sec % 3600) / 60);
		return d ? `${d}d ${h}h` : h ? `${h}h ${m}m` : `${m}m`;
	}
	const el = (tag, cls, text) => {
		const e = document.createElement(tag);
		if (cls) e.className = cls;
		if (text !== undefined) e.textContent = text;
		return e;
	};
	function say(where, text, bad) {
		where.textContent = text || "";
		where.classList.toggle("bad", !!bad);
	}

	async function post(path, body, statusEl) {
		try {
			const r = await fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body || {}) });
			const d = await r.json().catch(() => ({}));
			if (!r.ok) {
				if (statusEl) say(statusEl, d.error || "That didn't work. Try again.", true);
				return null;
			}
			return d;
		} catch (e) {
			if (statusEl) say(statusEl, "Can't reach ROKI right now.", true);
			return null;
		}
	}

	// Dangerous buttons need a second click within 4 seconds
	function confirmed(btn, label) {
		if (armed.has(btn)) {
			clearTimeout(armed.get(btn));
			armed.delete(btn);
			return true;
		}
		const old = btn.textContent;
		btn.textContent = label;
		btn.classList.add("armed");
		armed.set(btn, setTimeout(() => {
			armed.delete(btn);
			btn.textContent = old;
			btn.classList.remove("armed");
		}, 4000));
		return false;
	}

	const permLabel = (k) => perms[k] || k;
	const permList = (list) => (list || []).map(permLabel).join(", ");

	/* ---------- Tabs ---------- */
	function showTab(name) {
		if (!TABS[name]) name = "overview";
		for (const p of page.querySelectorAll("[data-pane]")) p.hidden = p.dataset.pane !== name;
		for (const b of page.querySelectorAll("button.adm-tab")) {
			if (b.dataset.tab === name) b.setAttribute("aria-current", "page");
			else b.removeAttribute("aria-current");
		}
		title.textContent = TABS[name][0];
		sub.textContent = TABS[name][1];
		findEl.hidden = name !== "accounts";
		try { localStorage.setItem("roki:admin-tab", name); } catch (e) {}
	}
	page.addEventListener("click", (e) => {
		const t = e.target.closest("[data-tab]");
		if (!t || !t.dataset.tab) return;
		showTab(t.dataset.tab);
		refresh(true); // show what's new as soon as the tab opens
	});

	// Hide the tabs, cards and buttons this viewer's permissions don't cover
	function applyGrants() {
		const show = (node, on) => {
			if (node) node.hidden = !on;
		};
		const card = (id) => $(id)?.closest(".adm-card");
		const tab = (name) => page.querySelector(`button.adm-tab[data-tab="${name}"]`);
		show(tab("accounts"), !!grants.accounts);
		show(tab("log"), !!grants.audit);
		show(tab("chat"), !!(grants.pin || grants.delete || grants.mute || grants.rooms));
		show(card("admin-review"), !!(grants.reports || grants.pictures));
		show(card("mod-form"), isOwner);
		show(card("dm-form"), isOwner);
		show(card("admin-rooms"), !!grants.rooms);
		show(card("admin-log-mini"), !!grants.audit);
		show(card("admin-pin-text"), !!grants.pin);
		show(card("admin-msgs"), !!(grants.delete || grants.mute || grants.rooms));
		show($("admin-clear")?.parentElement, !!grants.rooms);
		// If the tab you're on was taken away, move to the overview
		const current = page.querySelector("button.adm-tab[aria-current=\"page\"]");
		if (current && current.hidden) showTab("overview");
	}

	/* ---------- Drawing ---------- */
	function drawStats(s, needs) {
		const tiles = [
			["Online now", s.onlineNow, "in Chat right now"],
			["Messages today", s.last24h, `${s.total} since Chat started`],
			["Accounts", s.accounts, "made so far"],
			["Needs review", needs, needs ? "reports and new pictures" : "nothing waiting"],
		];
		statsEl.replaceChildren(
			...tiles.map(([label, value, note], i) => {
				const t = el("div", "adm-stat" + (i === 3 && needs ? " warn" : ""));
				t.append(el("span", "adm-stat-label", label), el("strong", "adm-stat-value", String(value)), el("span", "adm-stat-note", note));
				return t;
			}),
		);
	}

	// Messages per hour for the last 24 hours, drawn with real numbers from the server
	function drawChart(hourly) {
		const W = 600;
		const H = 220;
		const base = 190;
		const top = 30;
		const max = Math.max(1, ...hourly);
		const avg = hourly.reduce((a, b) => a + b, 0) / 24;
		const NS = "http://www.w3.org/2000/svg";
		const svg = document.createElementNS(NS, "svg");
		svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
		svg.setAttribute("role", "img");
		svg.setAttribute("aria-label", `Messages per hour for the last 24 hours. Busiest hour had ${max} messages. Average ${Math.round(avg)} an hour.`);
		svg.setAttribute("class", "adm-svg");
		const line = (y, dash) => {
			const l = document.createElementNS(NS, "line");
			l.setAttribute("x1", "0");
			l.setAttribute("x2", String(W));
			l.setAttribute("y1", String(y));
			l.setAttribute("y2", String(y));
			l.setAttribute("class", dash ? "adm-avg" : "adm-grid-line");
			if (dash) l.setAttribute("stroke-dasharray", "4 5");
			svg.append(l);
		};
		line(base, false);
		const slot = W / 24;
		const bw = slot * 0.62;
		hourly.forEach((n, i) => {
			const h = Math.max(n ? 3 : 0, Math.round(((base - top) * n) / max));
			const r = document.createElementNS(NS, "rect");
			r.setAttribute("x", String(i * slot + (slot - bw) / 2));
			r.setAttribute("y", String(base - h));
			r.setAttribute("width", String(bw));
			r.setAttribute("height", String(h));
			r.setAttribute("rx", "3");
			r.setAttribute("class", i === 23 ? "adm-bar now" : "adm-bar");
			const tip = document.createElementNS(NS, "title");
			const hr = new Date(Date.now() - (23 - i) * 3600000);
			tip.textContent = `${timeFmt.format(hr)}: ${n} message${n === 1 ? "" : "s"}`;
			r.append(tip);
			svg.append(r);
		});
		if (avg > 0) {
			const ay = base - ((base - top) * avg) / max;
			line(ay, true);
		}
		for (const i of [0, 6, 12, 18, 23]) {
			const t = document.createElementNS(NS, "text");
			t.setAttribute("x", String(i * slot + slot / 2));
			t.setAttribute("y", String(base + 22));
			t.setAttribute("text-anchor", i === 0 ? "start" : i === 23 ? "end" : "middle");
			t.setAttribute("class", "adm-axis");
			const hr = new Date(Date.now() - (23 - i) * 3600000);
			t.textContent = timeFmt.format(hr);
			svg.append(t);
		}
		if (!hourly.some((n) => n > 0)) {
			chartEl.replaceChildren(el("p", "adm-empty", "No messages in the last 24 hours."));
			return;
		}
		chartEl.replaceChildren(svg);
	}

	function drawReview(d) {
		const items = [];
		for (const rep of d.reports || []) {
			const li = el("li", "adm-item report");
			const top = el("div", "adm-item-top");
			top.append(el("strong", "", "Report"), el("span", "adm-muted", `${rep.name} in #${(d.rooms || []).find((r) => r.id === rep.room)?.name || "a room"}`));
			const quote = el("p", "adm-item-text", rep.text);
			const btns = el("div", "adm-item-btns");
			const review = el("button", "adm-btn", "Dismiss");
			review.type = "button";
			review.dataset.act = "dismiss-report";
			review.dataset.id = String(rep.id);
			const del = el("button", "adm-btn danger", "Delete message");
			del.type = "button";
			del.dataset.act = "delete-report";
			del.dataset.id = String(rep.id);
			btns.append(review, del);
			li.append(top, quote, btns);
			items.push(li);
		}
		for (const p of d.pictures || []) {
			const li = el("li", "adm-item picture");
			const top = el("div", "adm-item-top");
			top.append(el("strong", "", "Picture"), el("span", "adm-muted", `${p.key} set a new profile picture`));
			const btns = el("div", "adm-item-btns");
			const ok = el("button", "adm-btn", "Looks fine");
			ok.type = "button";
			ok.dataset.act = "picture-ok";
			ok.dataset.name = p.key;
			const rm = el("button", "adm-btn danger", "Remove picture");
			rm.type = "button";
			rm.dataset.act = "picture-remove";
			rm.dataset.name = p.key;
			btns.append(ok, rm);
			li.append(top, btns);
			items.push(li);
		}
		if (!items.length) items.push(el("li", "adm-empty", "Nothing needs review."));
		reviewEl.replaceChildren(...items);
		const n = (d.reports || []).length + (d.pictures || []).length;
		reviewN.textContent = `${n} open`;
		reviewN.classList.toggle("warn", n > 0);
		chatBadge.hidden = n === 0;
		chatBadge.textContent = String(n);
	}

	function drawAccounts(list) {
		const q = (findEl.value || "").trim().toLowerCase();
		const shown = q ? list.filter((a) => a.name.toLowerCase().includes(q)) : list;
		const rows = [];
		for (const a of shown) {
			const self = a.name === me;
			const tr = el("tr");
			const nameCell = el("td", "adm-name");
			const dot = el("span", "adm-dot" + (a.online ? " on" : ""));
			dot.title = a.online ? "Online now" : "Offline";
			nameCell.append(dot, el("strong", "", a.name));
			if (a.role === "owner") nameCell.append(badge("Owner", "owner"));
			if (a.role === "coowner") nameCell.append(badge("Co-Owner", "coowner"));
			if (modsByName.has(a.name.toLowerCase())) nameCell.append(badge("Mod", "mod"));
			if (a.banned) nameCell.append(badge("Banned", "banned"));
			if (a.muted) nameCell.append(badge(a.mutedUntil ? `Muted until ${timeFmt.format(new Date(a.mutedUntil))}` : "Muted", "muted"));
			const joined = el("td", "", a.created ? dateFmt.format(new Date(a.created)) : "—");
			const seen = el("td", "", a.online ? "Online now" : ago(a.seen));
			const actionsCell = el("td");
			const actions = el("div", "adm-actions");
			actionsCell.append(actions);
			if (self) {
				actions.append(el("span", "adm-you", "That's you"));
			} else {
				if (grants.mute && a.muted) {
					actions.append(actionBtn("Unmute", "unmute", a.name));
				} else if (grants.mute) {
					const sel = el("select", "adm-select small");
					sel.setAttribute("aria-label", `Mute ${a.name}`);
					for (const [v, t] of [["", "Mute…"], ["10m", "10 minutes"], ["1h", "1 hour"], ["1d", "1 day"], ["forever", "Until unmuted"]]) {
						const o = el("option", "", t);
						o.value = v;
						sel.append(o);
					}
					sel.dataset.name = a.name;
					actions.append(sel);
				}
				if (isOwner) {
					if (a.role !== "owner") actions.append(actionBtn(modsByName.has(a.name.toLowerCase()) ? "Edit mod" : "Give mod", "givemod", a.name));
					actions.append(actionBtn("Reset password", "reset", a.name));
					actions.append(actionBtn(a.banned ? "Unban" : "Ban", a.banned ? "unban" : "ban", a.name, !a.banned));
					actions.append(actionBtn(a.role === "owner" ? "Remove Owner" : "Make Owner", a.role === "owner" ? "unowner" : "owner", a.name));
					if (a.role !== "owner") actions.append(actionBtn(a.role === "coowner" ? "Remove Co-Owner" : "Make Co-Owner", a.role === "coowner" ? "uncoowner" : "coowner", a.name));
					actions.append(actionBtn("Delete", "delete", a.name, true));
				}
			}
			tr.append(nameCell, joined, seen, actionsCell);
			rows.push(tr);
			if (resetOpen === a.name) {
				const r = el("tr", "adm-reset-row");
				const td = el("td");
				td.colSpan = 4;
				const form = el("form", "adm-reset");
				const input = el("input", "adm-input");
				input.type = "password";
				input.placeholder = `New password for ${a.name} (at least 6 characters)`;
				input.autocomplete = "new-password";
				input.maxLength = 128;
				input.setAttribute("aria-label", `New password for ${a.name}`);
				const save = el("button", "adm-btn primary", "Set password");
				save.type = "submit";
				const cancel = el("button", "adm-btn", "Cancel");
				cancel.type = "button";
				cancel.addEventListener("click", () => {
					resetOpen = null;
					refresh(true);
				});
				form.addEventListener("submit", async (e) => {
					e.preventDefault();
					const d = await post("/admin/account/reset", { name: a.name, password: input.value }, accStatus);
					if (d) {
						say(accStatus, `${a.name}'s password is changed. Tell them the new one; they're logged out everywhere.`);
						resetOpen = null;
						refresh(true);
					}
				});
				form.append(input, save, cancel);
				td.append(form);
				r.append(td);
				rows.push(r);
				setTimeout(() => input.focus(), 0);
			}
		}
		if (!shown.length) {
			const tr = el("tr");
			const td = el("td", "adm-empty", q ? "No account matches that name." : "No accounts yet.");
			td.colSpan = 4;
			tr.append(td);
			rows.push(tr);
		}
		accountsEl.replaceChildren(...rows);
	}

	function badge(text, cls) {
		return el("span", `adm-pill ${cls}`, text);
	}
	function actionBtn(label, act, name, danger) {
		const b = el("button", "adm-btn small" + (danger ? " danger" : ""), label);
		b.type = "button";
		b.dataset.act = act;
		b.dataset.name = name;
		return b;
	}

	function drawMessages(list) {
		if (!list.length) {
			msgsEl.replaceChildren(el("li", "adm-empty", "No messages."));
			return;
		}
		msgsEl.replaceChildren(
			...list.slice(0, 15).map((m) => {
				const li = el("li", "adm-msg");
				const top = el("div", "adm-msg-top");
				top.append(el("strong", "", m.name), el("span", "adm-muted", `#${m.roomName || "roki-chat"} · ${timeFmt.format(new Date(m.at))}`));
				const text = el("p", "adm-msg-text", m.text);
				const btns = el("div", "adm-item-btns");
				if (grants.delete) {
					const del = el("button", "adm-btn small danger", "Delete");
					del.type = "button";
					del.dataset.act = "delmsg";
					del.dataset.id = String(m.id);
					btns.append(del);
				}
				if (grants.mute && m.name !== me) {
					const mute = el("button", "adm-btn small", "Mute 10 min");
					mute.type = "button";
					mute.dataset.act = "mute10";
					mute.dataset.name = m.name;
					btns.append(mute);
				}
				li.append(top, text, btns);
				return li;
			}),
		);
	}

	function drawLog(list, target, limit) {
		if (!list.length) {
			target.replaceChildren(el("li", "adm-empty", "Nothing yet."));
			return;
		}
		target.replaceChildren(
			...list.slice(0, limit).map((x) => {
				const li = el("li", "adm-log-row");
				li.append(el("span", "adm-log-time", `${dateFmt.format(new Date(x.at))}, ${timeFmt.format(new Date(x.at))}`), el("span", "adm-log-what", ` ${x.by} ${x.what}`));
				return li;
			}),
		);
	}

	function drawMods(list) {
		modsByName = new Map(list.map((m) => [m.name.toLowerCase(), m.perms]));
		modN.textContent = list.length ? `${list.length} mod${list.length === 1 ? "" : "s"}` : "";
		if (!list.length) {
			modList.replaceChildren(el("li", "adm-empty", "No mods yet. Owners can do everything."));
			return;
		}
		modList.replaceChildren(
			...list.map((m) => {
				const li = el("li", "adm-mod-row");
				const info = el("div", "adm-mod-info");
				info.append(el("strong", "", m.name), el("span", "adm-muted", permList(m.perms) || "No permissions"));
				const btns = el("div", "adm-item-btns");
				const edit = el("button", "adm-btn small", "Edit");
				edit.type = "button";
				edit.dataset.act = "editmod";
				edit.dataset.name = m.name;
				const rm = el("button", "adm-btn small danger", "Remove mod");
				rm.type = "button";
				rm.dataset.act = "removemod";
				rm.dataset.name = m.name;
				btns.append(edit, rm);
				li.append(info, btns);
				return li;
			}),
		);
	}

	function drawPermBoxes(checked) {
		if (!Object.keys(perms).length) return;
		if (modPerms.dataset.ready) {
			for (const cb of modPerms.querySelectorAll("input[type=checkbox]")) cb.checked = checked.includes(cb.value);
			return;
		}
		modPerms.dataset.ready = "1";
		modPerms.replaceChildren(
			...Object.entries(perms).map(([k, label]) => {
				const lab = el("label", "adm-check");
				const cb = el("input");
				cb.type = "checkbox";
				cb.value = k;
				cb.checked = checked.includes(k);
				lab.append(cb, el("span", "", label));
				return lab;
			}),
		);
	}

	function drawRooms(list) {
		rooms = list;
		roomsN.textContent = `${list.length} room${list.length === 1 ? "" : "s"}`;
		const rows = list.map((r) => {
			const li = el("li", "adm-room-row");
			const info = el("div", "adm-room-info");
			if (renaming === r.id) {
				const input = el("input", "adm-input");
				input.value = r.name;
				input.maxLength = 24;
				input.setAttribute("aria-label", "New room name");
				const save = el("button", "adm-btn small primary", "Save name");
				save.type = "button";
				save.dataset.act = "saveroom";
				save.dataset.id = r.id;
				const cancel = el("button", "adm-btn small", "Cancel");
				cancel.type = "button";
				cancel.dataset.act = "cancelrename";
				info.append(input, save, cancel);
				setTimeout(() => input.focus(), 0);
			} else {
				info.append(el("strong", "", `# ${r.name}`));
				if (r.locked) info.append(badge("Locked", "warn"));
				if (r.archived) info.append(badge("Archived", "muted"));
			}
			const btns = el("div", "adm-item-btns");
			const sel = el("select", "adm-select small");
			sel.setAttribute("aria-label", `Who can post in ${r.name}`);
			sel.dataset.id = r.id;
			for (const [v, t] of [["everyone", "Everyone can post"], ["mods", "Mods only"], ["owners", "Owners only"]]) {
				const o = el("option", "", t);
				o.value = v;
				o.selected = r.who === v;
				sel.append(o);
			}
			const rename = el("button", "adm-btn small", "Rename");
			rename.type = "button";
			rename.dataset.act = "rename";
			rename.dataset.id = r.id;
			const lock = el("button", "adm-btn small", r.locked ? "Unlock" : "Lock");
			lock.type = "button";
			lock.dataset.act = "lock";
			lock.dataset.id = r.id;
			const arch = el("button", "adm-btn small", r.archived ? "Restore" : "Archive");
			arch.type = "button";
			arch.dataset.act = "archive";
			arch.dataset.id = r.id;
			btns.append(sel, rename, lock, arch);
			if (r.id !== "roki-chat") {
				const del = el("button", "adm-btn small danger", "Delete");
				del.type = "button";
				del.dataset.act = "deleteroom";
				del.dataset.id = r.id;
				btns.append(del);
			}
			li.append(info, btns);
			return li;
		});
		roomsEl.replaceChildren(...(rows.length ? rows : [el("li", "adm-empty", "No rooms yet.")]));
		const cur = clearRoom.value;
		clearRoom.replaceChildren(...list.map((r) => {
			const o = el("option", "", `# ${r.name}`);
			o.value = r.id;
			return o;
		}));
		if (cur && list.some((r) => r.id === cur)) clearRoom.value = cur;
	}

	// redraw: true after one of your own actions, so the table always shows the result
	async function refresh(redraw) {
		let d;
		try {
			const r = await fetch("/admin/state", { cache: "no-store" });
			if (r.status === 403) {
				say(accStatus, "You don't have access to the admin panel.", true);
				return;
			}
			d = await r.json();
		} catch (e) {
			say(accStatus, "Can't reach ROKI right now.", true);
			return;
		}
		me = d.me;
		isOwner = !!d.owner;
		grants = d.grants || {};
		perms = d.perms || perms;
		applyGrants();
		drawMods(d.mods || []);
		const needs = (d.reports || []).length + (d.pictures || []).length;
		drawStats(d.stats, needs);
		drawChart(d.hourly || []);
		drawReview(d);
		accounts = d.accounts;
		// The every-8-seconds refresh doesn't redraw the table while you're using it; your own actions always do
		if (redraw === true || !accountsEl.contains(document.activeElement)) drawAccounts(accounts);
		drawMessages(d.messages);
		drawLog(d.log, logEl, 100);
		drawLog(d.log, logMini, 5);
		if (!roomsEl.contains(document.activeElement) || redraw === true) drawRooms(d.rooms || []);
		if (!modPerms.dataset.ready && Object.keys(perms).length) drawPermBoxes(["reports", "mute", "delete"]);
		if (!pinLoaded || document.activeElement !== pinText) {
			pinText.value = d.pinned ? d.pinned.text : "";
			pinLoaded = true;
		}
		say(pinStatus, d.pinned ? `Pinned by ${d.pinned.by} at ${timeFmt.format(new Date(d.pinned.at))}.` : "Nothing is pinned right now.");
	}

	/* ---------- Actions ---------- */
	findEl.addEventListener("input", () => drawAccounts(accounts));

	accountsEl.addEventListener("change", async (e) => {
		const sel = e.target.closest("select.adm-select");
		if (!sel || !sel.value) return;
		const d = await post("/admin/chat/mute", { name: sel.dataset.name, time: sel.value }, accStatus);
		if (d) say(accStatus, `${sel.dataset.name} is muted.`);
		refresh(true);
	});
	accountsEl.addEventListener("click", async (e) => {
		const b = e.target.closest("button[data-act]");
		if (!b) return;
		const name = b.dataset.name;
		const act = b.dataset.act;
		if (act === "reset") {
			resetOpen = name;
			say(accStatus, "");
			refresh(true);
			return;
		}
		if (act === "givemod") {
			modName.value = name;
			editingMod = name;
			drawPermBoxes(modsByName.get(name.toLowerCase()) || ["reports", "mute", "delete"]);
			say(modStatus, "");
			$("mod-form").scrollIntoView({ block: "center", behavior: "smooth" });
			modName.focus();
			showTab("overview");
			return;
		}
		if (act === "delete" && !confirmed(b, `Delete ${name}? Click again`)) return;
		if (act === "ban" && !confirmed(b, `Ban ${name}? Click again`)) return;
		const calls = {
			unmute: ["/admin/chat/unmute", { name }, `${name} can chat again.`],
			ban: ["/admin/account/ban", { name, banned: true }, `${name} is banned and logged out.`],
			unban: ["/admin/account/ban", { name, banned: false }, `${name} can log in again.`],
			owner: ["/admin/account/owner", { name, owner: true }, `${name} is now an Owner.`],
			unowner: ["/admin/account/owner", { name, owner: false }, `${name} isn't an Owner anymore.`],
			coowner: ["/admin/account/coowner", { name, coowner: true }, `${name} is now a Co-Owner.`],
			uncoowner: ["/admin/account/coowner", { name, coowner: false }, `${name} isn't a Co-Owner anymore.`],
			delete: ["/admin/account/delete", { name }, `${name}'s account is deleted.`],
		};
		const [path, body, done] = calls[act];
		b.disabled = true;
		const d = await post(path, body, accStatus);
		if (d) say(accStatus, done);
		refresh(true);
	});

	// Overview: needs review
	reviewEl.addEventListener("click", async (e) => {
		const b = e.target.closest("button[data-act]");
		if (!b) return;
		const act = b.dataset.act;
		b.disabled = true;
		if (act === "dismiss-report" || act === "delete-report") {
			if (act === "delete-report" && !confirmed(b, "Delete this message? Click again")) return void (b.disabled = false);
			await post("/chat/reports/resolve", { id: Number(b.dataset.id), action: act === "delete-report" ? "delete" : "dismiss" }, null);
		} else if (act === "picture-ok") {
			await post("/admin/picture/reviewed", { name: b.dataset.name }, null);
		} else if (act === "picture-remove") {
			if (!confirmed(b, "Remove this picture? Click again")) return void (b.disabled = false);
			await post("/admin/chat/avatar/remove", { name: b.dataset.name }, null);
		}
		refresh(true);
	});

	// Give mod: the form, and the list below it
	modName.addEventListener("input", () => {
		const key = modName.value.trim().toLowerCase();
		editingMod = null;
		drawPermBoxes(modsByName.get(key) || ["reports", "mute", "delete"]);
		say(modStatus, "");
	});
	$("mod-form").addEventListener("submit", async (e) => {
		e.preventDefault();
		const name = modName.value.trim();
		if (!name) return say(modStatus, "Type their username first.", true);
		const chosen = [...modPerms.querySelectorAll("input[type=checkbox]:checked")].map((c) => c.value);
		if (!chosen.length) return say(modStatus, "Pick at least one permission, or use Remove mod on the list.", true);
		const d = await post("/admin/mods/set", { name, perms: chosen }, modStatus);
		if (d) {
			say(modStatus, `${name} is a mod with: ${permList(d.perms)}.`);
			modName.value = "";
			editingMod = null;
			drawPermBoxes(["reports", "mute", "delete"]);
			refresh(true);
		}
	});
	modList.addEventListener("click", async (e) => {
		const b = e.target.closest("button[data-act]");
		if (!b) return;
		const name = b.dataset.name;
		if (b.dataset.act === "editmod") {
			modName.value = name;
			editingMod = name;
			drawPermBoxes(modsByName.get(name.toLowerCase()) || []);
			modName.focus();
			return;
		}
		if (!confirmed(b, "Remove this mod? Click again")) return;
		b.disabled = true;
		const d = await post("/admin/mods/set", { name, perms: [] }, modStatus);
		if (d) say(modStatus, `${name} is no longer a mod.`);
		refresh(true);
	});

	// New chat with one person (a private chat, as the Owner)
	$("dm-form").addEventListener("submit", async (e) => {
		e.preventDefault();
		const status = $("dm-status");
		const name = $("dm-user").value.trim();
		if (!name) return say(status, "Type their username first.", true);
		const text = $("dm-note").value.trim();
		try {
			const r = await fetch("/chat/dm", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name, text }) });
			const d = await r.json().catch(() => ({}));
			if (!r.ok) return say(status, d.error || "That didn't work.", true);
			$("dm-user").value = "";
			$("dm-note").value = "";
			say(status, `Chat opened with ${name}. Find it under Private chats in Chat.`);
		} catch (err) {
			say(status, "Can't reach ROKI right now.", true);
		}
	});

	// Chat rooms: create, rename, lock, archive, change who can post, delete
	$("room-form").addEventListener("submit", async (e) => {
		e.preventDefault();
		const name = $("room-name").value.trim();
		if (!name) return say(roomStatus, "Give the room a name first.", true);
		const d = await post("/admin/rooms/create", { name, who: $("room-who").value }, roomStatus);
		if (d) {
			say(roomStatus, `Created #${name}.`);
			$("room-name").value = "";
			refresh(true);
		}
	});
	roomsEl.addEventListener("change", async (e) => {
		const sel = e.target.closest("select[data-id]");
		if (!sel) return;
		const d = await post("/admin/rooms/update", { id: sel.dataset.id, who: sel.value }, roomStatus);
		if (d) say(roomStatus, "Saved.");
		refresh(true);
	});
	roomsEl.addEventListener("click", async (e) => {
		const b = e.target.closest("button[data-act]");
		if (!b) return;
		const id = b.dataset.id;
		const r = rooms.find((x) => x.id === id);
		const act = b.dataset.act;
		if (act === "rename") {
			renaming = id;
			refresh(true);
			return;
		}
		if (act === "cancelrename") {
			renaming = null;
			refresh(true);
			return;
		}
		if (act === "saveroom") {
			const input = b.parentElement.querySelector("input");
			const d = await post("/admin/rooms/update", { id, name: input.value }, roomStatus);
			if (d) {
				renaming = null;
				say(roomStatus, "Renamed.");
				refresh(true);
			}
			return;
		}
		if (act === "deleteroom") {
			if (!confirmed(b, "Delete this room and its messages? Click again")) return;
		}
		const calls = {
			lock: ["/admin/rooms/update", { id, locked: !r.locked }, r.locked ? "Unlocked." : "Locked. Only Owners can post now."],
			archive: ["/admin/rooms/update", { id, archived: !r.archived }, r.archived ? "Restored." : "Archived. Only Owners can see it now."],
			deleteroom: ["/admin/rooms/delete", { id }, "Room deleted."],
		};
		if (!calls[act]) return;
		const [path, body, done] = calls[act];
		b.disabled = true;
		const d = await post(path, body, roomStatus);
		if (d) say(roomStatus, done);
		refresh(true);
	});

	// Chat tab: messages, announcement, clearing a room
	msgsEl.addEventListener("click", async (e) => {
		const b = e.target.closest("button[data-act]");
		if (!b) return;
		b.disabled = true;
		if (b.dataset.act === "delmsg") {
			const d = await post("/admin/chat/delete", { id: Number(b.dataset.id) }, chatStatus);
			if (d) say(chatStatus, "Message deleted.");
		} else {
			const d = await post("/admin/chat/mute", { name: b.dataset.name, time: "10m" }, chatStatus);
			if (d) say(chatStatus, `${b.dataset.name} is muted for 10 minutes.`);
		}
		refresh(true);
	});
	$("admin-clear").addEventListener("click", async (e) => {
		const room = clearRoom.value;
		const name = clearRoom.options[clearRoom.selectedIndex]?.textContent || "this room";
		if (!room) return;
		if (!confirmed(e.currentTarget, `Clear ${name}? Click again`)) return;
		const d = await post("/admin/chat/clear", { room }, chatStatus);
		if (d) say(chatStatus, `${name} is cleared.`);
		refresh(true);
	});
	$("admin-pin-save").addEventListener("click", async () => {
		if (!pinText.value.trim()) return say(pinStatus, "Type the announcement first.", true);
		const d = await post("/admin/pin", { text: pinText.value }, pinStatus);
		if (d) {
			pinLoaded = false;
			refresh(true);
		}
	});
	$("admin-pin-clear").addEventListener("click", async () => {
		const d = await post("/admin/pin", { text: "" }, pinStatus);
		if (d) {
			pinLoaded = false;
			refresh(true);
		}
	});

	document.addEventListener("roki:page", (e) => {
		showing = e.detail === "admin";
		clearInterval(timer);
		if (!showing) return;
		let saved = "overview";
		try { saved = localStorage.getItem("roki:admin-tab") || "overview"; } catch (err) {}
		showTab(saved);
		refresh();
		timer = setInterval(() => { if (!document.hidden) refresh(); }, 8000);
	});
	if (!page.hidden) document.dispatchEvent(new CustomEvent("roki:page", { detail: "admin" }));
})();
