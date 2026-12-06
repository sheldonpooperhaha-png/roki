// ROKI games: anything in public/games shows up on the Games page.
// A game is either a folder with an index.html inside, or a single .html file.
// For a picture, add cover.png / .jpg / .webp / .avif / .gif / .svg inside the folder,
// or an image with the same name next to a single file (snake.html + snake.png).
import { readdirSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const COVER_EXTS = [".gif", ".png", ".jpg", ".jpeg", ".webp", ".avif", ".svg"];

function pokiCover(dir) {
	try {
		const url = new URL(readFileSync(join(dir, "cover.url"), "utf8").trim());
		return url.protocol === "https:" && url.hostname === "img.poki-cdn.com" ? url.href : null;
	} catch {
		return null;
	}
}

// "star-catcher" -> "Star Catcher"
export function gameName(s) {
	return String(s)
		.replace(/[-_]+/g, " ")
		.replace(/\s+/g, " ")
		.trim()
		.split(" ")
		.map((w) => (w ? w.charAt(0).toUpperCase() + w.slice(1) : w))
		.join(" ");
}

export function listGames(gamesPath) {
	let entries;
	try {
		entries = readdirSync(gamesPath, { withFileTypes: true });
	} catch {
		return [];
	}
	const games = [];
	for (const e of entries) {
		if (e.name.startsWith(".") || e.name.startsWith("_")) continue;
		if (e.isDirectory()) {
			const dir = join(gamesPath, e.name);
			if (!existsSync(join(dir, "index.html"))) continue;
			const enc = encodeURIComponent(e.name);
			const coverFile = COVER_EXTS.map((x) => "cover" + x).find((f) => existsSync(join(dir, f)));
			// Use a dedicated cover URL to avoid stale cached failures on the original asset path.
			const cover = e.name === "Fireboy & Watergirl" && coverFile
				? "/games/fireboy-watergirl-cover-alt.svg"
				: coverFile ? `/games/${enc}/${coverFile}` : pokiCover(dir);
			games.push({ id: e.name, name: gameName(e.name), url: `/games/${enc}/`, cover });
		} else if (e.isFile() && /\.html?$/i.test(e.name)) {
			const base = e.name.replace(/\.html?$/i, "");
			if (!base || base.toLowerCase() === "index") continue;
			const cover = COVER_EXTS.map((x) => base + x).find((f) => existsSync(join(gamesPath, f)));
			games.push({
				id: base,
				name: gameName(base),
				url: `/games/${encodeURIComponent(e.name)}`,
				cover: cover ? `/games/${encodeURIComponent(cover)}` : null,
			});
		}
	}
	return games.sort((a, b) => a.name.localeCompare(b.name));
}
