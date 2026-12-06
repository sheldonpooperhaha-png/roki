// Profile pictures for the chatroom. One picture per account, kept as a file in data/avatars/ with the
// account's lowercase name as its file name. Each picture gets a version number when it's set, so pages can
// show the new one without caching the old. Only real PNG, JPEG and GIF files are kept (checked by their
// first bytes, not by the name the upload came with), and each one is capped in size.
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { validName } from "./accounts.js";

export const MAX_AVATAR_BYTES = 200_000;

const TYPES = { png: "image/png", jpeg: "image/jpeg", gif: "image/gif" };
const EXTS = { png: "png", jpeg: "jpg", gif: "gif" };

// The picture type from its first bytes, or null if it isn't a PNG, JPEG or GIF
export function sniff(buf) {
	if (buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return "png";
	if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "jpeg";
	if (buf.length >= 6) {
		const head = buf.toString("latin1", 0, 6);
		if (head === "GIF87a" || head === "GIF89a") return "gif";
	}
	return null;
}

// Reads a picture sent as a data: URL (base64). Returns the raw bytes or null.
export function fromDataUrl(s) {
	if (typeof s !== "string") return null;
	const m = /^data:([a-z/+.-]+);base64,([A-Za-z0-9+/=\r\n]+)$/i.exec(s);
	if (!m) return null;
	return Buffer.from(m[2].replace(/\s+/g, ""), "base64");
}

export function createAvatars({ dir, now = Date.now } = {}) {
	mkdirSync(dir, { recursive: true });
	const indexFile = join(dir, "avatars.json");
	let index = {}; // lowercase name -> { type, v }

	try {
		const saved = JSON.parse(readFileSync(indexFile, "utf8"));
		for (const [k, v] of Object.entries(saved || {})) {
			if (validName(k) && TYPES[v.type] && Number.isFinite(v.v)) index[k] = { type: v.type, v: v.v };
		}
	} catch {
		// nothing saved yet
	}

	function save() {
		const tmp = indexFile + ".tmp";
		writeFileSync(tmp, JSON.stringify(index));
		renameSync(tmp, indexFile);
	}

	const fileFor = (key, type) => join(dir, `${key}.${EXTS[type]}`);

	return {
		// Sets the picture for an account. Returns { ok, v } or { ok: false, status, error }.
		set(name, buf) {
			const key = String(name || "").toLowerCase();
			if (!validName(key)) return { ok: false, status: 400, error: "That account name can't have a picture." };
			if (!Buffer.isBuffer(buf) || buf.length === 0) return { ok: false, status: 400, error: "Pick a picture first." };
			if (buf.length > MAX_AVATAR_BYTES) return { ok: false, status: 413, error: "That picture is too big. Keep it under 200 KB." };
			const type = sniff(buf);
			if (!type) return { ok: false, status: 415, error: "Use a PNG, JPG or GIF picture." };
			const prev = index[key];
			if (prev && prev.type !== type) unlinkSync(fileFor(key, prev.type));
			writeFileSync(fileFor(key, type), buf);
			const v = Math.max(now(), (prev ? prev.v : 0) + 1);
			index[key] = { type, v };
			save();
			return { ok: true, v };
		},

		// Removes an account's picture. Returns true if there was one.
		remove(name) {
			const key = String(name || "").toLowerCase();
			const prev = index[key];
			if (!prev) return false;
			const f = fileFor(key, prev.type);
			if (existsSync(f)) unlinkSync(f);
			delete index[key];
			save();
			return true;
		},

		// Every account's picture version, for the chat page (accounts without one aren't listed)
		versions() {
			const out = {};
			for (const [k, v] of Object.entries(index)) out[k] = v.v;
			return out;
		},

		// The file to send for an account's picture, or null
		file(name) {
			const key = String(name || "").toLowerCase();
			const prev = index[key];
			if (!prev) return null;
			return { path: fileFor(key, prev.type), type: TYPES[prev.type], v: prev.v };
		},
	};
}
