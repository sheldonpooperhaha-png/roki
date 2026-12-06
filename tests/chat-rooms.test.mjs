// Chat rooms, one-person chats, locks, archives, reports and the 24-hour counts. Run: node --test tests/
import { test } from "node:test";
import assert from "node:assert/strict";
import { createChat, DEFAULT_ROOM, dmId } from "../src/chat.js";
import { createMods, PERM_KEYS } from "../src/mods.js";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const person = (key, name, extra = {}) => ({ key, name, role: null, isOwner: false, isMod: false, perms: [], ...extra });
const owner = person("youssef", "Youssef", { isOwner: true, perms: [...PERM_KEYS] });
const alex = person("alex", "Alex");
const sam = person("sam", "Sam");
const mod = person("jordan", "Jordan", { isMod: true, perms: ["delete", "mute"] });

function setup(extra = {}) {
	let t = 1_000_000;
	const chat = createChat({ now: () => t, burst: 100, gapMs: 0, roomPerMin: 10_000, ...extra });
	return { chat, tick: (ms) => (t += ms), setNow: (v) => (t = v) };
}

test("the default room exists and everyone can post and read it", () => {
	const { chat } = setup();
	assert.ok(chat.room(DEFAULT_ROOM));
	const r = chat.post(alex, DEFAULT_ROOM, "hi all");
	assert.equal(r.ok, true);
	assert.equal(chat.history(0, sam).length, 1);
});

test("a message is shown with its room and without the account key", () => {
	const { chat } = setup();
	chat.post(alex, DEFAULT_ROOM, "hello");
	const [m] = chat.history(0, sam);
	assert.equal(m.room, DEFAULT_ROOM);
	assert.equal(m.name, "Alex");
});

test("a locked room only takes posts from Owners", () => {
	const { chat } = setup();
	const r = chat.createRoom({ name: "Quiet", who: "everyone" });
	chat.updateRoom(r.id, { locked: true });
	assert.equal(chat.post(alex, r.id, "hi").ok, false);
	assert.equal(chat.post(owner, r.id, "announcement").ok, true);
});

test("a mods-only room takes posts from Owners and mods, not everyone", () => {
	const { chat } = setup();
	const r = chat.createRoom({ name: "Staff", who: "mods" });
	assert.equal(chat.post(alex, r.id, "hi").status, 403);
	assert.equal(chat.post(mod, r.id, "hi").ok, true);
	assert.equal(chat.post(owner, r.id, "hi").ok, true);
});

test("an owners-only room takes posts from Owners only", () => {
	const { chat } = setup();
	const r = chat.createRoom({ name: "Owners", who: "owners" });
	assert.equal(chat.post(mod, r.id, "hi").ok, false);
	assert.equal(chat.post(owner, r.id, "hi").ok, true);
});

test("an archived room is hidden from everyone but Owners and takes no posts", () => {
	const { chat } = setup();
	const r = chat.createRoom({ name: "Old", who: "everyone" });
	chat.post(alex, r.id, "remember this");
	chat.updateRoom(r.id, { archived: true });
	assert.ok(!chat.rooms(alex).some((x) => x.id === r.id));
	assert.ok(chat.rooms(owner).some((x) => x.id === r.id));
	assert.equal(chat.post(alex, r.id, "still here?").ok, false);
	assert.equal(chat.history(0, alex).some((m) => m.room === r.id), false);
});

test("a one-person chat is seen only by the two people in it, not by Owners", () => {
	const { chat } = setup();
	const d = chat.openDM(alex, sam);
	assert.equal(d.id, dmId("alex", "sam"));
	assert.equal(chat.openDM(sam, alex).id, d.id, "the same chat both ways round");
	chat.post(alex, d.id, "secret");
	assert.equal(chat.history(0, sam).some((m) => m.text === "secret"), true);
	assert.equal(chat.history(0, owner).some((m) => m.text === "secret"), false);
	assert.equal(chat.rooms(owner).some((r) => r.id === d.id), false);
	assert.equal(chat.rooms(sam).some((r) => r.id === d.id), true);
});

test("room names are cleaned and rooms get unique ids", () => {
	const { chat } = setup();
	const a = chat.createRoom({ name: "  Builds  ", who: "everyone" });
	const b = chat.createRoom({ name: "Builds", who: "everyone" });
	assert.notEqual(a.id, b.id);
	assert.equal(chat.room(a.id).name, "Builds");
	assert.equal(chat.createRoom({ name: "   ", who: "everyone" }).ok, false);
});

test("deleting a room removes its messages; the default room can't be deleted", () => {
	const { chat } = setup();
	const r = chat.createRoom({ name: "Temp", who: "everyone" });
	chat.post(alex, r.id, "bye");
	assert.equal(chat.deleteRoom(r.id), true);
	assert.equal(chat.history(0, owner).some((m) => m.room === r.id), false);
	assert.equal(chat.deleteRoom(DEFAULT_ROOM), false);
});

test("reports: one open report per person per message, and you can't report yourself", () => {
	const { chat } = setup();
	const sent = chat.post(alex, DEFAULT_ROOM, "spam link").message;
	assert.equal(chat.report(alex, sent.id).ok, false, "own message");
	assert.equal(chat.report(sam, sent.id).ok, true);
	assert.equal(chat.report(sam, sent.id).duplicate, true);
	assert.equal(chat.openReports().length, 1);
	chat.resolveReport(chat.openReports()[0].id, "dismissed");
	assert.equal(chat.openReports().length, 0);
});

test("removing a message takes it out of the room", () => {
	const { chat } = setup();
	const m = chat.post(alex, DEFAULT_ROOM, "remove me").message;
	assert.ok(chat.remove(m.id));
	assert.equal(chat.history(0, sam).length, 0);
});

test("hourly counts add up to the messages in the last 24 hours", () => {
	const { chat, tick } = setup();
	chat.post(alex, DEFAULT_ROOM, "one");
	tick(3600_000 * 2);
	chat.post(alex, DEFAULT_ROOM, "two");
	tick(1000);
	const buckets = chat.hourly();
	assert.equal(buckets.length, 24);
	assert.equal(buckets.reduce((a, b) => a + b, 0), 2);
	assert.equal(buckets[21], 1);
	assert.equal(buckets[23], 1);
});

test("a muted person is told how long, and can post again after", () => {
	const { chat, tick } = setup();
	chat.mute(alex.key, "Alex", 60_000);
	const blocked = chat.post(alex, DEFAULT_ROOM, "hi");
	assert.equal(blocked.status, 403);
	tick(61_000);
	assert.equal(chat.post(alex, DEFAULT_ROOM, "hi").ok, true);
});

test("mod permissions are saved, cleaned and removable", () => {
	const dir = mkdtempSync(join(tmpdir(), "roki-mods-"));
	try {
		const file = join(dir, "mods.json");
		const m = createMods({ file });
		// Permissions are kept in the order PERM_KEYS lists them, and unknown ones are dropped
		assert.deepEqual(m.set("jordan", "Jordan", ["delete", "bogus", "mute"], "youssef"), ["mute", "delete"]);
		assert.deepEqual(m.perms("jordan"), ["mute", "delete"]);
		assert.deepEqual(createMods({ file }).perms("jordan"), ["mute", "delete"], "survives a restart");
		assert.deepEqual(m.set("jordan", "Jordan", [], "youssef"), []);
		assert.deepEqual(m.perms("jordan"), []);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});
