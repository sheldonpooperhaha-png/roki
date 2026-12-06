// Mods: accounts the Owner has given some moderation powers. Each one has a list of permissions (see PERMS).
// Owners can do everything, so they never need a row here. Saved to a file so mods survive a restart.
import { readFileSync, renameSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";

// The admin panel is split into permissions: "panel" opens the page, the rest unlock its parts.
// Giving mods, account actions (ban, reset, delete, owner) always stay with the Owner.
export const PERMS = {
	panel: "Open the admin panel",
	accounts: "See the accounts list",
	rooms: "Manage chat rooms",
	reports: "Review reports",
	mute: "Mute people",
	delete: "Delete messages",
	pictures: "Remove profile pictures",
	pin: "Pin announcements",
	audit: "View the audit log",
};
export const PERM_KEYS = Object.keys(PERMS);

export function createMods({ file = null } = {}) {
	let mods = {}; // account key -> { name, perms: [...], by, at }
	if (file) {
		try {
			const saved = JSON.parse(readFileSync(file, "utf8"));
			if (saved && typeof saved === "object") {
				for (const [key, m] of Object.entries(saved)) {
					if (m && typeof m.name === "string") mods[key] = { name: m.name, perms: (m.perms || []).filter((p) => PERM_KEYS.includes(p)), by: m.by || null, at: m.at || 0 };
				}
			}
		} catch {
			// no mods yet
		}
	}
	function save() {
		if (!file) return;
		try {
			mkdirSync(dirname(file), { recursive: true });
			const tmp = file + ".tmp";
			writeFileSync(tmp, JSON.stringify(mods));
			renameSync(tmp, file);
		} catch (e) {
			console.warn("Couldn't save the mods:", e.message);
		}
	}
	return {
		list: () => Object.entries(mods).map(([key, m]) => ({ key, ...m })),
		// Permissions of an account key (an empty list when it isn't a mod)
		perms: (key) => (mods[key] ? [...mods[key].perms] : []),
		// Gives (or changes) a mod's permissions. An empty list removes the mod.
		set(key, name, perms, by) {
			const clean = PERM_KEYS.filter((p) => perms.includes(p));
			if (!clean.length) {
				delete mods[key];
			} else {
				mods[key] = { name, perms: clean, by, at: Date.now() };
			}
			save();
			return clean;
		},
		remove(key) {
			if (!mods[key]) return false;
			delete mods[key];
			save();
			return true;
		},
	};
}
