(() => {
  const runtimeCanvas = "resources/FiveNights2NOHACKS.cch";
  const archivePartCount = 9;
  const resourceUrls = new Map();
  const progressBox = document.getElementById("progress-container");
  const errorBox = document.getElementById("game-error");
  const bar = document.getElementById("download-bar");
  const extractBar = document.getElementById("extract-bar");
  const downloadText = document.getElementById("download-text");
  const extractText = document.getElementById("extract-text");
  function setProgress(element, label, percent) { element.style.width = `${percent}%`; label.textContent = `${percent}%`; }
  function installLocalResourceRoutes() {
    const nativeFetch = window.fetch.bind(window);
    window.fetch = (input, init) => { const url = typeof input === "string" ? input : input?.url; if (typeof url === "string" && url.startsWith("resources/")) { const asset = url.split("/").pop(); if (resourceUrls.has(asset)) return nativeFetch(resourceUrls.get(asset), init); } return nativeFetch(input, init); };
    const nativeOpen = XMLHttpRequest.prototype.open;
    XMLHttpRequest.prototype.open = function(method, url, ...rest) { if (typeof url === "string" && url.startsWith("resources/")) { const asset = url.split("/").pop(); if (resourceUrls.has(asset)) url = resourceUrls.get(asset); } return nativeOpen.call(this, method, url, ...rest); };
    for (const ElementType of [HTMLImageElement, HTMLAudioElement, HTMLVideoElement]) { const descriptor = Object.getOwnPropertyDescriptor(ElementType.prototype, "src"); if (!descriptor?.set) continue; Object.defineProperty(ElementType.prototype, "src", { configurable: true, enumerable: descriptor.enumerable, get: descriptor.get, set(value) { if (typeof value === "string" && value.startsWith("resources/")) { const asset = value.split("/").pop(); if (resourceUrls.has(asset)) value = resourceUrls.get(asset); } return descriptor.set.call(this, value); } }); }
  }
  async function startGame() {
    if (!window.JSZip) throw new Error("The local ZIP reader did not load.");
    const archiveParts = [];
    for (let index = 1; index <= archivePartCount; index++) { const response = await fetch(`./resources.zip.part${index}`); if (!response.ok) throw new Error(`Could not load game data part ${index}.`); archiveParts.push(await response.arrayBuffer()); setProgress(bar, downloadText, Math.floor((index / archivePartCount) * 100)); }
    const archive = await JSZip.loadAsync(await new Blob(archiveParts).arrayBuffer());
    const entries = Object.values(archive.files).filter((entry) => !entry.dir);
    for (let index = 0; index < entries.length; index++) { const entry = entries[index]; const filename = entry.name.split("/").pop(); resourceUrls.set(filename, URL.createObjectURL(await entry.async("blob"))); setProgress(extractBar, extractText, Math.floor(((index + 1) / entries.length) * 100)); }
    if (!resourceUrls.has(runtimeCanvas.split("/").pop())) throw new Error("The game archive is missing its runtime data.");
    installLocalResourceRoutes();
    const runtimeScript = document.createElement("script"); runtimeScript.src = "./Runtime.js"; runtimeScript.onload = () => { progressBox.hidden = true; new Runtime("MMFCanvas", runtimeCanvas); }; runtimeScript.onerror = () => { throw new Error("The local game runtime did not load."); }; document.head.appendChild(runtimeScript);
  }
  startGame().catch((error) => { console.error(error); progressBox.hidden = true; errorBox.hidden = false; errorBox.textContent = `Could not start the game: ${error.message}`; });
})();
