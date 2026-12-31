const DB_KEY = "retro-shelf-v1";
const DICTIONARY_KEY = "retro-shelf-dictionaries-v1";
const IDB_NAME = "retro-shelf-db";
const IDB_STORE = "collection";
const COVER_TEMPLATES_KEY = "retro-shelf-cover-templates-v1";
const DISPLAY_SETTINGS_KEY = "retro-shelf-display-settings-v1";
const COLLECTION_VIEW_KEY = "retro-shelf-collection-view-v1";
const DEFAULT_DISPLAY_SETTINGS = { fields: ["title", "platform", "publisher", "editions", "region", "clearStatus"], dimCleared: true, coverBorder: true, coverRounded: true, theme: "system" };
let displaySettings = { ...DEFAULT_DISPLAY_SETTINGS, fields: [...DEFAULT_DISPLAY_SETTINGS.fields] };
let coverTemplates = [];
const $ = (id) => document.getElementById(id);
let games = [];
let dictionaries = normalizeDictionaries(null);
let currentCover = "";
let activeDetailId = null;
let activeFilters = { title: [], platform: [], publisher: [], edition: [], code: [], seriesParent: [], seriesChild: [], genre: [], releaseDate: [], clearStatus: [], preorder: [] };
let activeDictionaryCategoryId = "hardware";
let pendingDictionaryDelete = null;
let toastTimer;

// ── Storage and persistence ───────────────────────────────────────────────
function makeId(prefix = "id") { return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 9)}`; }
function openDb() {
  return new Promise((resolve, reject) => {
    if (!("indexedDB" in window)) { reject(new Error("IndexedDB is not available")); return; }
    const req = indexedDB.open(IDB_NAME, 1);
    req.onupgradeneeded = () => { if (!req.result.objectStoreNames.contains(IDB_STORE)) req.result.createObjectStore(IDB_STORE); };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
async function readStored(key, fallbackValue) {
  try {
    const db = await openDb();
    const result = await new Promise((resolve, reject) => {
      const req = db.transaction(IDB_STORE, "readonly").objectStore(IDB_STORE).get(key);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    db.close();
    if (result !== undefined) return result;
  } catch (_) { /* Try the small-data fallback below. */ }
  try {
    const local = localStorage.getItem(key);
    return local === null ? fallbackValue : JSON.parse(local);
  } catch (_) { return fallbackValue; }
}
async function writeStored(key, value) {
  try {
    const db = await openDb();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, "readwrite");
      tx.objectStore(IDB_STORE).put(value, key);
      tx.oncomplete = resolve; tx.onerror = () => reject(tx.error); tx.onabort = () => reject(tx.error);
    });
    db.close();
    return true;
  } catch (_) {
    try { localStorage.setItem(key, JSON.stringify(value)); return true; }
    catch (_) { return false; }
  }
}
async function loadGames() {
  const stored = await readStored(DB_KEY, []);
  return Array.isArray(stored) ? stored : [];
}
async function persist() {
  const ok = await writeStored(DB_KEY, games);
  if (!ok) { showToast("保存できませんでした。端末の空き容量を確認し、バックアップを取ってください。"); return false; }
  render();
  return true;
}
async function persistDictionaries() {
  const ok = await writeStored(DICTIONARY_KEY, dictionaries);
  if (!ok) showToast("辞書を保存できませんでした。バックアップを取ってから再度お試しください。");
  return ok;
}
function unique(values) { return [...new Set(values)]; }
function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}
function showToast(message) {
  const toast = $("toast"); toast.textContent = message; toast.classList.add("show");
  clearTimeout(toastTimer); toastTimer = setTimeout(() => toast.classList.remove("show"), 2800);
}
// ── Dictionary normalization and master data ──────────────────────────────
function normalizeName(value) {
  return String(value ?? "").normalize("NFKC").trim().replace(/\s+/g, " ").toLocaleLowerCase();
}
function entry(name, aliases = []) { return { id: makeId("entry"), name, aliases }; }
function defaultCategories() {
  // 新規利用者にはマスターデータをプリセットせず、すべて利用者自身が追加する。
  return [
    { id: "hardware", name: "ハード", binding: "platform", multiple: false, required: true, builtIn: true, entries: [] },
    { id: "maker", name: "メーカー", binding: "publisher", multiple: false, required: false, builtIn: true, entries: [] },
    { id: "series", name: "シリーズ", binding: "series", multiple: false, required: false, builtIn: true, entries: [] },
    { id: "region", name: "地域", binding: "region", multiple: false, required: false, builtIn: true, entries: [] },
    { id: "genre", name: "ジャンル", binding: "genres", multiple: true, required: false, builtIn: true, entries: [] },
    { id: "tag", name: "タグ", binding: "tags", multiple: true, required: false, builtIn: true, entries: [] },
    { id: "edition", name: "エディション", binding: "editions", multiple: true, required: false, builtIn: true, entries: [] }
  ];
}

function normalizeEntry(raw) {
  const name = String(raw?.name || "").trim();
  const aliases = unique((Array.isArray(raw?.aliases) ? raw.aliases : []).map(x => String(x).trim()).filter(Boolean));
  const lookupConfig = raw?.lookupConfig && typeof raw.lookupConfig === "object" && !Array.isArray(raw.lookupConfig) ? { ...raw.lookupConfig } : {};
  let legacyLookupType = String(raw?.lookupType || raw?.coverProvider || "");
  if (["gametdb-wii", "gametdb-gc"].includes(legacyLookupType)) { lookupConfig.consolePath ||= legacyLookupType.endsWith("gc") ? "gc" : "wii"; legacyLookupType = "emulator-db-id"; }
  if (["psx-covers", "ps2-covers", "psp-covers"].includes(legacyLookupType)) legacyLookupType = "serial-image";
  if (legacyLookupType === "gamedb-gba") legacyLookupType = "code-title-image";
  // One-time migration from v0.40 dictionary fields into the CSV-driven pipeline.
  if (!lookupConfig.codeTemplate && typeof raw?.codeConfig?.template === "string") lookupConfig.codeTemplate = raw.codeConfig.template;
  if (!lookupConfig.variables && raw?.codeConfig?.variables) lookupConfig.variables = raw.codeConfig.variables;
  if (!lookupConfig.steps && legacyLookupType === "code-title-image" && raw?.titleDataUrls?.length) {
    lookupConfig.steps = [
      { op: "extract", from: "input.code", pattern: "(?:AGB[- ]?)?([A-Z0-9]{4})", groups: { gameCode: 1 } },
      { op: "fetch", url: raw.titleDataUrls[0], response: "json", as: "database" },
      { op: "lookup", from: "database", key: "${gameCode}", as: "record", region: "${region}" },
      { op: "assign", target: "title", paths: ["record.title", "record.name", "record"] },
      { op: "assign", target: "imageKey", paths: ["record.imageKey", "record.title", "record.name", "title"] }
    ];
  }
  if (!lookupConfig.steps && legacyLookupType === "emulator-db-id" && raw?.titleDataUrls?.length) {
    const prefixPattern = lookupConfig.consolePath === "gc" ? "DOL-([A-Z0-9]{4})" : "RVL-[A-Z0-9]([A-Z0-9]{4})";
    lookupConfig.extensions ||= ["png", "jpg"];
    lookupConfig.steps = [
      { op: "fetch", urls: raw.titleDataUrls, response: "text", as: "source", combine: true },
      { op: "parseDat", from: "source", as: "records" },
      { op: "resolveGameId", from: "records", target: "gameId", prefixPattern, titleSource: "input.title", codeSource: "input.code", makerCodeSource: "input.makerCode", regionSource: "input.region", regionMap: { JPN: "J", USA: "E", EUR: "P" } }
    ];
  }
  if (!lookupConfig.steps && legacyLookupType === "serial-image") {
    lookupConfig.steps = [{ op: "extract", from: "input.code", pattern: "([A-Z]{4})-?([0-9]{5})", groups: { serialPrefix: 1, serialNumber: 2 } }, { op: "set", target: "serial", value: "${serialPrefix}-${serialNumber}" }];
  }
  if (lookupConfig.codeTemplate && !lookupConfig.variables) lookupConfig.variables = {};
  return {
    id: String(raw?.id || makeId("entry")), name,
    aliases: raw?.category === "地域" || raw?.categoryId === "region" ? [] : aliases,
    coverUrlTemplate: String(raw?.coverUrlTemplate || "").trim(),
    lookupConfig,
    coverRegionCode: String(raw?.coverRegionCode || ""),
    makerCode: String(raw?.makerCode || ""),
    parentId: String(raw?.parentId || "")
  };
}
function normalizeDictionaries(raw) {
  const defaults = defaultCategories();
  const source = Array.isArray(raw?.categories) ? raw.categories : [];
  const consumed = new Set();
  const categories = defaults.map(def => {
    const foundIndex = source.findIndex(c => c && (c.id === def.id || normalizeName(c.name) === normalizeName(def.name) || (def.id === "region" && (c.id === "language" || normalizeName(c.name) === normalizeName("言語")))));
    if (foundIndex < 0) return def;
    consumed.add(foundIndex);
    const found = source[foundIndex];
    return { ...def, id: def.id, name: def.name, binding: def.binding, multiple: def.multiple, required: def.required,
      builtIn: true, entries: Array.isArray(found.entries) ? found.entries.map(rawEntry => normalizeEntry(def.id === "region" ? { ...rawEntry, name: rawEntry.regionCode || rawEntry.name, aliases: [] } : rawEntry)).filter(e => e.name) : def.entries };
  });
  source.forEach((rawCategory, index) => {
    if (consumed.has(index) || !rawCategory || !String(rawCategory.name || "").trim()) return;
    const name = String(rawCategory.name).trim();
    if (categories.some(c => normalizeName(c.name) === normalizeName(name))) return;
    categories.push({ id: String(rawCategory.id || makeId("category")), name, binding: null, multiple: false, required: false, builtIn: false,
      entries: (Array.isArray(rawCategory.entries) ? rawCategory.entries : []).map(normalizeEntry).filter(e => e.name) });
  });
  const regionCategory = categories.find(category => category.id === "region");
  if (regionCategory) for (const item of regionCategory.entries) { item.aliases = []; delete item.regionCode; }
  return { version: 2, categories };
}
function getCategory(id) { return dictionaries.categories.find(c => c.id === id); }
function resolveEntry(category, value) {
  const key = normalizeName(value);
  if (!category || !key) return null;
  return category.entries.find(e => normalizeName(e.name) === key || e.aliases.some(a => normalizeName(a) === key)) || null;
}
function addEntry(category, name, aliases = []) {
  const item = { id: makeId("entry"), name: String(name).trim(), aliases: unique(aliases.map(x => String(x).trim()).filter(x => x && normalizeName(x) !== normalizeName(name))) };
  category.entries.push(item); return item;
}
function canonicalizeValue(categoryId, value, createMissing = true) {
  const text = String(value ?? "").trim();
  if (!text) return "";
  const category = getCategory(categoryId);
  if (!category) return text;
  const found = resolveEntry(category, text);
  if (found) return found.name;
  if (createMissing) return addEntry(category, text).name;
  return text;
}
function splitList(value) { return String(value ?? "").split(/[,，、|;；\n\r]+/).map(x => x.trim()).filter(Boolean); }
function canonicalizeGame(game, createMissing = true) {
  game.platform = canonicalizeValue("hardware", game.platform, createMissing);
  game.publisher = canonicalizeValue("maker", game.publisher, createMissing);
  game.series = canonicalizeValue("series", game.series, createMissing);
  game.region = canonicalizeValue("region", game.region || game.language || "", createMissing); delete game.language;
  game.genres = unique((Array.isArray(game.genres) ? game.genres : splitList(game.genres)).map(x => canonicalizeValue("genre", x, createMissing)).filter(Boolean));
  game.tags = unique((Array.isArray(game.tags) ? game.tags : splitList(game.tags)).map(x => canonicalizeValue("tag", x, createMissing)).filter(Boolean));
  game.editions = unique((Array.isArray(game.editions) ? game.editions : splitList(game.editions)).map(x => canonicalizeValue("edition", x, createMissing)).filter(Boolean));
  const editionCategory = getCategory("edition");
  const newCodes = {};
  Object.entries(game.codes || {}).forEach(([codeEdition, value]) => {
    const formal = canonicalizeValue("edition", codeEdition, createMissing);
    if (formal) newCodes[formal] = value;
  });
  game.codes = newCodes;
  return game;
}
function mergeLegacySeriesAliases(aliasMap) {
  if (!aliasMap || typeof aliasMap !== "object") return;
  const category = getCategory("series");
  Object.entries(aliasMap).forEach(([alias, formal]) => {
    const name = String(formal || "").trim(); const alt = String(alias || "").trim();
    if (!name || !alt || normalizeName(name) === normalizeName(alt)) return;
    let target = resolveEntry(category, name);
    if (!target) target = addEntry(category, name);
    const current = resolveEntry(category, alt);
    if (!current) target.aliases.push(alt);
    else if (current.id === target.id && !target.aliases.some(a => normalizeName(a) === normalizeName(alt))) target.aliases.push(alt);
  });
}
function entryMatchesValue(entryToMatch, value) {
  const key = normalizeName(value);
  return !!key && [entryToMatch.name, ...entryToMatch.aliases].some(x => normalizeName(x) === key);
}
function entryUseCount(category, targetEntry) {
  if (!category?.binding) return 0;
  return games.filter(game => {
    const raw = game[category.binding];
    if (Array.isArray(raw)) return raw.some(value => entryMatchesValue(targetEntry, value));
    if (raw && entryMatchesValue(targetEntry, raw)) return true;
    if (category.binding === "editions" && Object.keys(game.codes || {}).some(k => entryMatchesValue(targetEntry, k))) return true;
    return false;
  }).length;
}
function replaceEntryReferences(category, targetEntry, replacement) {
  if (!category?.binding) return;
  games = games.map(game => {
    const copy = { ...game };
    const field = category.binding;
    if (Array.isArray(copy[field])) {
      copy[field] = replacement === null ? copy[field].filter(v => !entryMatchesValue(targetEntry, v)) : unique(copy[field].map(v => entryMatchesValue(targetEntry, v) ? replacement : v));
    } else if (copy[field] && entryMatchesValue(targetEntry, copy[field])) copy[field] = replacement === null ? "" : replacement;
    if (field === "editions") {
      const updatedCodes = {};
      Object.entries(copy.codes || {}).forEach(([key, val]) => {
        if (entryMatchesValue(targetEntry, key)) { if (replacement !== null) updatedCodes[replacement] = val; }
        else updatedCodes[key] = val;
      });
      copy.codes = updatedCodes;
    }
    copy.updatedAt = new Date().toISOString();
    return copy;
  });
}
function checkCollision(category, name, aliases, ignoreId = "") {
  const proposed = unique([name, ...aliases].map(normalizeName).filter(Boolean));
  for (const other of category.entries) {
    if (other.id === ignoreId) continue;
    const otherKeys = new Set([other.name, ...other.aliases].map(normalizeName).filter(Boolean));
    const collision = proposed.find(key => otherKeys.has(key));
    if (collision) return other.name;
  }
  return null;
}
function parseAliases(text) { return unique(String(text || "").split(/[、,，|\n\r]+/).map(s => s.trim()).filter(Boolean)); }

// ── Registration form and code fields ────────────────────────────────────
function editionsSelected() { return [...$("editionOptions").querySelectorAll('input[type="checkbox"]:checked')].map(input => input.value); }
function renderEditionOptions(selectedValues = []) {
  const category = getCategory("edition") || { entries: [] };
  const entries = Array.isArray(category.entries) ? category.entries : [];
  const selected = new Set(selectedValues.map(v => canonicalizeValue("edition", v, false)));
  $("editionOptions").innerHTML = entries.map(item => `<label class="chip"><input type="checkbox" value="${escapeHtml(item.name)}" ${selected.has(item.name) ? "checked" : ""}>${escapeHtml(item.name)}</label>`).join("");
}

function templateTokens(template) {
  const tokens = [];
  String(template || "").replace(/\$\{([a-zA-Z][a-zA-Z0-9_]*)(?:\|([^}]*))?\}/g, (_, key, fallback = "") => {
    if (!tokens.some(token => token.key === key)) tokens.push({ key, fallback });
    return _;
  });
  return tokens;
}
function renderRegionOptions(selected = $("region")?.value || "") {
  const select = $("region"); if (!select) return;
  const entries = getCategory("region")?.entries || [];
  select.innerHTML = '<option value="">未選択</option>' + entries.map(item => `<option value="${escapeHtml(item.name)}">${escapeHtml(item.name)}</option>`).join("");
  if (entries.some(item => item.name === selected)) select.value = selected;
}
function selectedRegionEntry() { return getCategory("region")?.entries.find(item => item.name === String($("region")?.value || "").trim()) || null; }
function templateRegionValue() { return selectedRegionEntry()?.name || String($("region")?.value || "").trim(); }
function templateCoverRegionValue() { return selectedRegionEntry()?.coverRegionCode || ""; }
function templateMakerCodeValue() { const publisher = $("publisher")?.value || ""; return resolveEntry(getCategory("maker"), publisher)?.makerCode || ""; }
function getTemplateValue(key, values = {}, definitions = {}) {
  if (key === "region") return templateRegionValue();
  if (key === "coverRegion") return templateCoverRegionValue();
  const source = definitions[key]?.source;
  if (source) return readPath({ input: { title: $("title")?.value.trim() || "", platform: $("platform")?.value.trim() || "", makerCode: templateMakerCodeValue(), region: templateRegionValue(), coverRegion: templateCoverRegionValue() } }, source);
  return values[key] ?? "";
}
function renderCodeFields(existing = {}) {
  const selected = editionsSelected(), box = $("editionCodes");
  const hardware = getHardwareEntry($("platform").value);
  const config = hardware?.lookupConfig || {};
  const template = String(config.codeTemplate || "");
  if (!template || !selected.length) {
    box.innerHTML = '<small class="muted">ハード辞書の lookupConfig.codeTemplate を設定し、エディションを選択すると入力欄が表示されます。</small>';
    return;
  }
  const definitions = config.variables || {};
  const tokens = templateTokens(template).filter(token => !["region", "coverRegion"].includes(token.key) && !definitions[token.key]?.source);
  if (!tokens.length) { box.innerHTML = '<small class="muted">入力が必要な変数はありません。</small>'; return; }
  const parseTemplate = raw => {
    if (!raw) return {};
    const pieces = template.split(/(\$\{[a-zA-Z][a-zA-Z0-9_]*(?:\|[^}]*)?\})/g);
    let pattern = "^", keys = [];
    for (const piece of pieces) {
      const m = piece.match(/^\$\{([a-zA-Z][a-zA-Z0-9_]*)(?:\|([^}]*))?\}$/);
      if (m) { if (["region", "coverRegion"].includes(m[1]) || definitions[m[1]]?.source) pattern += ".*?"; else { pattern += "(.*?)"; keys.push(m[1]); } }
      else pattern += piece.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    }
    try { const match = String(raw).match(new RegExp(pattern + "$", "i")); const result = {}; if (match) keys.forEach((key, i) => result[key] = match[i + 1] || ""); return result; } catch (_) { return {}; }
  };
  box.innerHTML = selected.map(ed => {
    const parsed = parseTemplate(existing[ed] || "");
    const pieces = template.split(/(\$\{[a-zA-Z][a-zA-Z0-9_]*(?:\|[^}]*)?\})/g);
    const controls = pieces.map(piece => {
      const m = piece.match(/^\$\{([a-zA-Z][a-zA-Z0-9_]*)(?:\|([^}]*))?\}$/);
      if (!m) return `<span class="code-template-fixed">${escapeHtml(piece)}</span>`;
      const [, key, fallback = ""] = m;
      if (["region", "coverRegion"].includes(key) || definitions[key]?.source) return `<span class="code-template-fixed">${escapeHtml(getTemplateValue(key, {}, definitions) || "（未設定）")}</span>`;
      const def = definitions[key] || {}, value = parsed[key] || fallback || "";
      return `<label class="code-template-field"><span>${escapeHtml(def.label || key)}</span><input data-template-key="${escapeHtml(key)}" aria-label="${escapeHtml(ed)} ${escapeHtml(def.label || key)}" value="${escapeHtml(value)}" placeholder="${escapeHtml(def.placeholder || fallback || key)}" ${def.maxLength ? `maxlength="${Number(def.maxLength)}"` : ""} autocomplete="off"></label>`;
    }).join("");
    return `<div class="code-row"><span class="code-edition-label">${escapeHtml(ed)}</span><span class="generic-code-composer">${controls}<input type="hidden" data-code-edition="${escapeHtml(ed)}" value=""></span></div>`;
  }).join("");
  box.querySelectorAll(".code-row").forEach(row => {
    const sync = () => {
      const values = {};
      let valid = (!template.includes("${region}") || Boolean(templateRegionValue())) && (!template.includes("${coverRegion}") || Boolean(templateCoverRegionValue()));
      for (const token of templateTokens(template)) {
        const definition = definitions[token.key];
        if (definition?.source && definition.required !== false && !getTemplateValue(token.key, {}, definitions)) valid = false;
      }
      row.querySelectorAll("[data-template-key]").forEach(input => {
        const key = input.dataset.templateKey, def = definitions[key] || {};
        let value = input.value;
        if (def.characterSet === "alphanumeric") value = value.replace(/[^A-Za-z0-9]/g, "");
        if (def.characterSet === "digits") value = value.replace(/[^0-9]/g, "");
        if (def.characterSet === "letters") value = value.replace(/[^A-Za-z]/g, "");
        if (def.transform === "upper") value = value.toUpperCase();
        if (def.transform === "lower") value = value.toLowerCase();
        input.value = value; values[key] = value;
        if (def.required !== false && !value) valid = false;
        if (def.minLength && value.length < Number(def.minLength)) valid = false;
        if (def.maxLength && value.length > Number(def.maxLength)) valid = false;
        if (def.pattern && value && !(new RegExp(`^(?:${def.pattern})$`)).test(value)) valid = false;
      });
      let output = template.replace(/\$\{([a-zA-Z][a-zA-Z0-9_]*)(?:\|([^}]*))?\}/g, (_, key, fallback = "") => encodeURIComponent(getTemplateValue(key, values, definitions) || fallback));
      if (/\$\{[^}]+\}/.test(output)) valid = false;
      row.querySelector("[data-code-edition]").value = valid ? decodeURIComponent(output.replace(/%(?![0-9A-F]{2})/gi, "%25")) : "";
    };
    row.querySelectorAll("[data-template-key]").forEach(input => input.addEventListener("input", sync)); sync();
  });
}
let ocrTargetEdition = "";
let tesseractLoadPromise = null;
let ocrWorkerPromise = null;
let paddleOcrPromise = null;
let paddleOcrUnavailable = false;
let activeOcrEngine = "未初期化";
let ocrCameraStream = null;
let ocrScanActive = false;
let ocrScanBusy = false;
let ocrScanTimer = null;
let lastOcrCandidate = "";
let ocrScanLinePosition = 0.76;
async function loadPaddleOcr() {
  if (paddleOcrUnavailable) throw new Error("PaddleOCRはこの環境で利用できません");
  if (!paddleOcrPromise) paddleOcrPromise = (async () => {
    // Official PaddleOCR.js browser SDK. Detection + recognition scans the full frame,
    // so the user does not need to align tiny package text to one fixed strip.
    const module = await import("https://esm.sh/@paddleocr/paddleocr-js@0.4.2");
    const PaddleOCR = module.PaddleOCR || module.default?.PaddleOCR;
    if (!PaddleOCR?.create) throw new Error("PaddleOCR.jsを初期化できませんでした");
    const engine = await PaddleOCR.create({ lang: "en", ocrVersion: "PP-OCRv5", ortOptions: { backend: "auto" } });
    activeOcrEngine = "PaddleOCR PP-OCRv5";
    return engine;
  })().catch(error => { paddleOcrPromise = null; paddleOcrUnavailable = true; throw error; });
  return paddleOcrPromise;
}
async function loadTesseract() {
  if (window.Tesseract) return window.Tesseract;
  if (!tesseractLoadPromise) tesseractLoadPromise = new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = "https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js";
    script.async = true;
    script.onload = () => window.Tesseract ? resolve(window.Tesseract) : reject(new Error("Tesseractを読み込めませんでした"));
    script.onerror = () => { tesseractLoadPromise = null; reject(new Error("Tesseractを読み込めません。通信状態を確認してください")); };
    document.head.appendChild(script);
  });
  return tesseractLoadPromise;
}
async function getOcrWorker() {
  const Tesseract = await loadTesseract();
  if (!ocrWorkerPromise) ocrWorkerPromise = Tesseract.createWorker("eng").then(async worker => {
    try { await worker.setParameters({ tessedit_pageseg_mode: "11", tessedit_char_whitelist: "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789()- ", load_system_dawg: "0", load_freq_dawg: "0" }); } catch (_) {}
    activeOcrEngine = "Tesseract.js fallback";
    return worker;
  }).catch(error => { ocrWorkerPromise = null; throw error; });
  return ocrWorkerPromise;
}
function normalizeOcrText(raw) {
  return String(raw || "").normalize("NFKC").toUpperCase()
    .replace(/[–—−‐‑]/g, "-").replace(/[|]/g, "I")
    .replace(/[（]/g, "(").replace(/[）]/g, ")")
    .replace(/[\r\n]+/g, " ").replace(/\s+/g, " ").trim();
}
function suggestCodeFromOcr(raw, platform = "") {
  const text = normalizeOcrText(raw);
  // Nintendo Wii: the middle character after RVL may vary (P/R/2/L etc.).
  const wii = text.match(/RVL\s*[- ]?\s*([A-Z0-9])\s*[- ]?\s*([A-Z0-9]{4})(?:\s*[([]?\s*(JPN|USA|EUR|AUS|KOR|TWN|CHN|JAP|PAL|NTSC-U|NTSC-J)\s*[)\]]?)?/);
  if (wii) {
    const region = ({ JAP: "JPN", PAL: "EUR", "NTSC-U": "USA", "NTSC-J": "JPN" })[wii[3]] || wii[3] || "";
    return { code: `RVL-${wii[1]}-${wii[2]}${region ? `(${region})` : ""}`, platform: "Wii", region, serial: wii[2], confidenceType: "wii-pattern" };
  }
  // GameCube retail/package code. Parenthesized three-letter group is retained as part of raw code,
  // but not confused with the four-character title serial.
  const gc = text.match(/DOL\s*[- ]\s*([A-Z0-9]{4})\s*[- ]?\(?\s*(JPN|USA|EUR|AUS|KOR|TWN|CHN|PAL)\s*\)?/);
  if (gc) return { code: `DOL-${gc[1]}(${gc[2]})`, platform: "GameCube", region: gc[2], serial: gc[1], confidenceType: "gc-pattern" };
  const gcPartial = text.match(/DOL\s*[- ]\s*([A-Z0-9]{4})/);
  if (gcPartial) return { code: `DOL-${gcPartial[1]}`, platform: "GameCube", region: "", serial: gcPartial[1], confidenceType: "gc-pattern" };
  // Nintendo handheld/home consoles: pattern-based hardware classification only;
  // database lookup remains a separate capability and is not implied by recognition.
  const nintendo = [
    { re: /\b(CTR\s*[- ]?\s*P\s*[- ]?\s*[A-Z0-9]{4}[A-Z]?)\b/, platform: "Nintendo 3DS" },
    { re: /\b(NTR\s*[- ]?\s*P?\s*[- ]?\s*[A-Z0-9]{4})\b/, platform: "Nintendo DS" },
    { re: /\b(HAC\s*[- ]?\s*P\s*[- ]?\s*[A-Z0-9]{4}[A-Z]?)\b/, platform: "Nintendo Switch" },
    { re: /\b(WUP\s*[- ]?\s*P\s*[- ]?\s*[A-Z0-9]{4}[A-Z]?)\b/, platform: "Wii U" },
    { re: /\b(AGB\s*[- ]?\s*[A-Z0-9]{4})\b/, platform: "Game Boy Advance" }
  ];
  for (const item of nintendo) {
    const match = text.match(item.re);
    if (match) return { code: match[1].replace(/\s+/g, "").replace(/\//g, "/"), platform: item.platform, region: "", serial: match[1], confidenceType: "platform-pattern" };
  }
  // Sony product-code families. These identify likely hardware from the prefix;
  // they do not yet claim automatic title-database lookup support.
  const sony = [
    { re: /\b((?:SCPS|SCES|SCUS|SLPS|SLES|SLUS|SIPS|PAPX|PCSG|PCSE|PCSH|PCSF|PCSB|ULJM|ULUS|ULES|ULKS|BLJM|BLUS|BLES|BCAS|BCES|PLJM|CUSA|PCSA|ELJM|PPSA)[- ]?[A-Z0-9]{4,6})\b/, platform: "PlayStation系" }
  ];
  for (const item of sony) {
    const match = text.match(item.re);
    if (match) {
      const prefix = match[1].replace(/\s+/g, "").slice(0, 4);
      const platform = /^(ULJ|ULU|ULE|ULK)/.test(prefix) ? "PSP" : /^(PCSG|PCSE|PCSH|PCSA)/.test(prefix) ? "PlayStation Vita" : /^(BLJ|BLU|BLE|BCA|BCE)/.test(prefix) ? "PlayStation 3" : /^(PLJ|CUSA)/.test(prefix) ? "PlayStation 4" : /^(ELJ|PPSA)/.test(prefix) ? "PlayStation 5" : "PlayStation";
      return { code: match[1].replace(/\s+/g, ""), platform, region: "", serial: match[1], confidenceType: "platform-pattern" };
    }
  }
  if (platform) {
    const token = text.match(/\b[A-Z0-9][A-Z0-9._-]{3,18}[A-Z0-9]\b/);
    if (token) return { code: token[0], platform, region: "", serial: token[0], confidenceType: "generic" };
  }
  return null;
}
async function recognizeImage(image) {
  try {
    const engine = await loadPaddleOcr();
    const results = await engine.predict(image);
    const items = (results || []).flatMap(result => result.items || []);
    const text = items.map(item => item.text || "").filter(Boolean).join(" ");
    if (text) return { text, items, engine: "PaddleOCR PP-OCRv5" };
  } catch (error) {
    console.warn("PaddleOCR unavailable; using Tesseract fallback", error);
  }
  const worker = await getOcrWorker();
  const result = await worker.recognize(image);
  return { text: String(result?.data?.text || ""), items: [], engine: "Tesseract.js fallback" };
}
function showOcrCandidate(candidate) {
  const list = $("ocrCandidates");
  if (!candidate?.code) return;
  const normalized = String(candidate.code).replace(/\s+/g, " ").trim();
  const identity = `${candidate.platform}|${normalized}`;
  if (identity === lastOcrCandidate) return;
  lastOcrCandidate = identity;
  list.innerHTML = `<button type="button" class="ocr-candidate" data-ocr-candidate="${escapeHtml(normalized)}" data-ocr-platform="${escapeHtml(candidate.platform || "")}"><span class="ocr-candidate-label">${escapeHtml(candidate.platform || "ハード不明")}・読み取った品番</span><strong>${escapeHtml(normalized)}</strong><span class="ocr-candidate-hint">タップして確定</span></button>`;
  $("ocrScanStatus").textContent = `${candidate.platform || "ハード不明"}の品番候補です。正しければ表示をタップしてください。`;
}
function stopOcrCamera() {
  ocrScanActive = false; ocrScanBusy = false;
  if (ocrScanTimer) clearTimeout(ocrScanTimer);
  ocrScanTimer = null;
  if (ocrCameraStream) ocrCameraStream.getTracks().forEach(track => track.stop());
  ocrCameraStream = null;
  const video = $("ocrVideo");
  if (video) { video.pause(); video.srcObject = null; }
  if ($("ocrManualScan")) $("ocrManualScan").disabled = true;
}
function updateOcrScanLine() {
  const slider = $("ocrScanLine"), guide = document.querySelector(".ocr-guide-frame");
  if (!slider || !guide) return;
  ocrScanLinePosition = Number(slider.value) / 100;
  guide.style.top = `${slider.value}%`;
}
$("ocrScanLine").addEventListener("input", () => {
  updateOcrScanLine();
  if ($("ocrScanStatus")) $("ocrScanStatus").textContent = "読み取り線を品番の高さに合わせています。合わせたら再スキャンしてください。";
});

async function scanOcrFrame() {
  if (!ocrScanActive || ocrScanBusy) return;
  const video = $("ocrVideo"), canvas = $("ocrCanvas");
  if (!video || video.readyState < 2 || !video.videoWidth) { ocrScanTimer = setTimeout(scanOcrFrame, 500); return; }
  ocrScanBusy = true;
  try {
    // PaddleOCR performs text detection over the entire frame. This avoids missing
    // packages whose product code is not at a fixed vertical position.
    const maxSide = 1800, ratio = Math.min(1, maxSide / Math.max(video.videoWidth, video.videoHeight));
    canvas.width = Math.round(video.videoWidth * ratio); canvas.height = Math.round(video.videoHeight * ratio);
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    ctx.filter = "contrast(1.18) saturate(0.75)";
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    ctx.filter = "none";
    const result = await recognizeImage(canvas);
    const raw = String(result.text || "").trim();
    $("ocrRawText").value = raw;
    const candidate = suggestCodeFromOcr(raw, $("platform").value);
    if (candidate) showOcrCandidate(candidate);
    else if (!lastOcrCandidate) $("ocrScanStatus").textContent = `${result.engine}で画面全体を解析中。品番が映るようにカメラを動かしてください。`;
  } catch (error) {
    $("ocrScanStatus").textContent = error.message || "OCRを実行できませんでした。画像選択をお試しください。";
  } finally {
    ocrScanBusy = false;
    if (ocrScanActive) ocrScanTimer = setTimeout(scanOcrFrame, activeOcrEngine.startsWith("Paddle") ? 1800 : 1200);
  }
}
async function openOcrScanner(edition) {
  ocrTargetEdition = edition || ""; lastOcrCandidate = ""; ocrScanLinePosition = 0.76; $("ocrScanLine").value = "76"; updateOcrScanLine(); $("ocrManualScan").disabled = true;
  $("ocrCandidates").innerHTML = ""; $("ocrRawText").value = "";
  $("ocrScanStatus").textContent = "カメラを起動しています…";
  $("codeOcrDialog").showModal();
  if (!navigator.mediaDevices?.getUserMedia) {
    $("ocrScanStatus").textContent = "このブラウザではカメラを起動できません。画像を選択してください。"; return;
  }
  try {
    ocrCameraStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: "environment" }, width: { ideal: 2560 }, height: { ideal: 1440 }, frameRate: { ideal: 20, max: 30 } }, audio: false });
    const video = $("ocrVideo"); video.srcObject = ocrCameraStream;
    await video.play(); ocrScanActive = true; $("ocrManualScan").disabled = false;
    const cameraSettings = ocrCameraStream.getVideoTracks()[0]?.getSettings?.() || {};
    $("ocrScanStatus").textContent = `全画面から品番を自動探索します（映像 ${cameraSettings.width || video.videoWidth}×${cameraSettings.height || video.videoHeight}）。初回はOCRモデルの読み込みに時間がかかります。`;
    scanOcrFrame();
  } catch (error) {
    stopOcrCamera();
    $("ocrScanStatus").textContent = "カメラを起動できませんでした。権限を確認するか、画像を選択してください。";
  }
}
$("autoOcrScan").addEventListener("click", () => openOcrScanner(""));
$("editionCodes").addEventListener("click", event => {
  const button = event.target.closest("[data-ocr-edition]");
  if (!button) return;
  openOcrScanner(button.dataset.ocrEdition || "");
});
$("ocrChooseImage").addEventListener("click", () => { stopOcrCamera(); $("codeOcrDialog").close(); $("codeOcrInput").click(); });
$("ocrManualScan").addEventListener("click", () => { lastOcrCandidate = ""; scanOcrFrame(); });
$("codeOcrInput").addEventListener("change", async event => {
  const file = event.target.files?.[0]; if (!file) return;
  if (!file.type.startsWith("image/")) { showToast("画像ファイルを選択してください"); return; }
  if (!$("codeOcrDialog").open) $("codeOcrDialog").showModal();
  $("ocrScanStatus").textContent = "画像から文字を読み取っています…";
  try {
    const result = await recognizeImage(file);
    const raw = String(result?.text || "").trim();
    if (!raw) throw new Error("文字を読み取れませんでした。明るさとピントを確認して再撮影してください");
    $("ocrRawText").value = raw;
    const candidate = suggestCodeFromOcr(raw, $("platform").value);
    if (candidate) showOcrCandidate(candidate);
    else $("ocrScanStatus").textContent = "品番らしい文字列を特定できませんでした。再撮影するか、読み取った文字を確認してください。";
  } catch (error) {
    $("ocrScanStatus").textContent = error.message || "OCRに失敗しました";
  } finally { event.target.value = ""; }
});
function closeCodeOcrDialog() { stopOcrCamera(); $("codeOcrDialog").close(); }
$("closeCodeOcr").addEventListener("click", closeCodeOcrDialog);
$("cancelCodeOcr").addEventListener("click", closeCodeOcrDialog);
$("codeOcrDialog").addEventListener("close", stopOcrCamera);
function applyRecognizedPackageCode(value, detectedPlatform = "") {
  const normalized = String(value || "").normalize("NFKC").trim().toUpperCase();
  if (detectedPlatform) {
    const entries = getCategory("platform")?.entries || [];
    const match = entries.find(item => detectedPlatform === "Wii" ? /\bwii\b/i.test(item.name) : detectedPlatform === "GameCube" ? /game\s*cube|gamecube|ゲームキューブ/i.test(item.name) : false);
    if (match) $("platform").value = match.name;
    else $("platform").value = detectedPlatform;
    $("platform").dispatchEvent(new Event("change", { bubbles: true }));
  }
  if (!normalized) { showToast("品番を認識できませんでした"); return; }
  const selectedEditions = editionsSelected();
  if (!ocrTargetEdition) ocrTargetEdition = selectedEditions[0] || (getCategory("edition")?.entries || [])[0]?.name || "";
  if (ocrTargetEdition && !selectedEditions.includes(ocrTargetEdition)) renderEditionOptions([ocrTargetEdition]);
  const template = getHardwareEntry($("platform").value)?.lookupConfig?.codeTemplate || "";
  renderCodeFields();
  const inputs = [...$("editionCodes").querySelectorAll("[data-template-key]")];
  if (inputs.length === 1) {
    inputs[0].value = normalized;
    inputs[0].dispatchEvent(new Event("input", { bubbles: true }));
  } else if (template && inputs.length > 1) {
    const pieces = template.split(/(\$\{[a-zA-Z][a-zA-Z0-9_]*(?:\|[^}]*)?\})/g);
    let pattern = "^", keys = [];
    for (const piece of pieces) {
      const token = piece.match(/^\$\{([a-zA-Z][a-zA-Z0-9_]*)(?:\|[^}]*)?\}$/);
      if (token) { if (token[1] === "region") pattern += ".*?"; else { pattern += "(.+?)"; keys.push(token[1]); } }
      else pattern += piece.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    }
    try {
      const match = normalized.match(new RegExp(pattern + "$", "i"));
      if (match) keys.forEach((key, index) => {
        const input = inputs.find(item => item.dataset.templateKey === key);
        if (input) { input.value = match[index + 1] || ""; input.dispatchEvent(new Event("input", { bubbles: true })); }
      });
    } catch (_) {}
  }
  closeCodeOcrDialog();
  showToast(`${ocrTargetEdition || "選択したエディション"}の品番を反映しました。保存前に確認してください`);
}
$("ocrCandidates").addEventListener("click", event => {
  const candidate = event.target.closest("[data-ocr-candidate]");
  if (candidate) applyRecognizedPackageCode(candidate.dataset.ocrCandidate, candidate.dataset.ocrPlatform || "");
});

$("addEditionBtn").addEventListener("click", async () => {
  const value = $("customEdition").value.trim(); if (!value) return;
  const category = getCategory("edition"); let item = resolveEntry(category, value);
  if (!item) { item = addEntry(category, value); if (!await persistDictionaries()) { category.entries = category.entries.filter(x => x.id !== item.id); return; } }
  const old = {}; $("editionCodes").querySelectorAll("[data-code-edition]").forEach(input => old[input.dataset.codeEdition] = input.value);
  renderEditionOptions(unique([...editionsSelected(), item.name])); $("customEdition").value = ""; renderCodeFields(old); updateDatalists();
});
$("customEdition").addEventListener("keydown", e => { if (e.key === "Enter") { e.preventDefault(); $("addEditionBtn").click(); } });

function updateDatalists() {
  const category = getCategory("region");
  const select = $("region");
  if (select && category) {
    const current = select.value;
    select.innerHTML = `<option value="">未選択</option>` + category.entries.map(item => `<option value="${escapeHtml(item.name)}">${escapeHtml(item.name)}</option>`).join("");
    if ([...select.options].some(option => option.value === current)) select.value = current;
  }
}
function setupSingleValueSuggestions(inputId, categoryId, popupId) {
  const input = $(inputId), popup = $(popupId);
  if (!input || !popup) return;
  function hide() { popup.hidden = true; popup.innerHTML = ""; }
  function render() {
    const category = getCategory(categoryId);
    if (!category) return hide();
    const query = normalizeSearchText(input.value);
    const matches = category.entries.filter(item => !query || normalizeSearchText(item.name).includes(query) || item.aliases.some(alias => normalizeSearchText(alias).includes(query))).slice(0, 12);
    if (!matches.length) return hide();
    popup.innerHTML = matches.map(item => {
      const parent = categoryId === "series" ? category.entries.find(entry => entry.id === item.parentId) : null;
      const label = parent ? `${parent.name} › ${item.name}` : item.name;
      return `<button type="button" class="suggestion-option" data-suggestion-value="${escapeHtml(item.name)}">${escapeHtml(label)}</button>`;
    }).join("");
    popup.hidden = false;
  }
  input.addEventListener("input", render); input.addEventListener("focus", render); input.addEventListener("click", render);
  input.addEventListener("keydown", event => { if (event.key === "Escape") hide(); if (event.key === "ArrowDown" && !popup.hidden) { event.preventDefault(); popup.querySelector("button")?.focus(); } });
  popup.addEventListener("pointerdown", event => { if (event.target.closest("[data-suggestion-value]")) event.preventDefault(); });
  popup.addEventListener("click", event => { const button = event.target.closest("[data-suggestion-value]"); if (!button) return; input.value = button.dataset.suggestionValue; hide(); input.focus(); input.dispatchEvent(new Event("change", { bubbles: true })); });
  document.addEventListener("click", event => { if (event.target !== input && !popup.contains(event.target)) hide(); });
}
setupSingleValueSuggestions("platform", "hardware", "platformSuggestions");
setupSingleValueSuggestions("publisher", "maker", "publisherSuggestions");
setupSingleValueSuggestions("series", "series", "seriesSuggestions");
// ジャンル・タグは datalist の複数値入力に依存せず、現在の区切り後の語句で候補を再表示する。
function setupMultiValueSuggestions(inputId, categoryId, popupId) {
  const input = $(inputId), popup = $(popupId);
  if (!input || !popup) return;
  function currentPart() {
    const value = input.value;
    const last = Math.max(value.lastIndexOf(","), value.lastIndexOf("，"), value.lastIndexOf("、"), value.lastIndexOf(";"), value.lastIndexOf("；"), value.lastIndexOf("|"), value.lastIndexOf("\n"));
    return { prefix: last >= 0 ? value.slice(0, last + 1) : "", query: (last >= 0 ? value.slice(last + 1) : value).trim(), selected: splitList(last >= 0 ? value.slice(0, last) : "") };
  }
  function hide() { popup.hidden = true; popup.innerHTML = ""; }
  function render() {
    const category = getCategory(categoryId), part = currentPart();
    if (!category) return hide();
    const q = normalizeSearchText(part.query);
    const matches = category.entries.filter(item => !part.selected.some(v => normalizeName(v) === normalizeName(item.name)) && (!q || normalizeSearchText(item.name).includes(q) || item.aliases.some(a => normalizeSearchText(a).includes(q)))).slice(0, 12);
    if (!matches.length) return hide();
    popup.innerHTML = matches.map(item => `<button type="button" class="suggestion-option" data-suggestion-value="${escapeHtml(item.name)}">${escapeHtml(item.name)}</button>`).join("");
    popup.hidden = false;
  }
  input.addEventListener("input", render);
  input.addEventListener("focus", render);
  input.addEventListener("click", render);
  input.addEventListener("keydown", event => { if (event.key === "Escape") hide(); });
  popup.addEventListener("pointerdown", event => { if (event.target.closest("[data-suggestion-value]")) event.preventDefault(); });
  popup.addEventListener("click", event => {
    const button = event.target.closest("[data-suggestion-value]"); if (!button) return;
    const part = currentPart();
    input.value = `${part.prefix}${button.dataset.suggestionValue}, `;
    input.focus(); render();
  });
  document.addEventListener("click", event => { if (event.target !== input && !popup.contains(event.target)) hide(); });
}
setupMultiValueSuggestions("genres", "genre", "genreSuggestions");
setupMultiValueSuggestions("tags", "tag", "tagSuggestions");

function normalizeSearchText(value) {
  let text = String(value ?? "").normalize("NFKC").toLocaleLowerCase("ja");
  // カタカナをひらがなへ統一し、全角・半角や空白・記号の違いを吸収する。
  text = [...text].map(ch => { const cp = ch.codePointAt(0); return cp >= 0x30A1 && cp <= 0x30F6 ? String.fromCodePoint(cp - 0x60) : ch; }).join("");
  return text.replace(/[\s\p{P}\p{S}]+/gu, "");
}
function searchVariants(categoryId, value) {
  const variants = [String(value ?? "")];
  const category = getCategory(categoryId);
  const found = category && resolveEntry(category, String(value ?? ""));
  if (found) variants.push(found.name, ...(found.aliases || []));
  return variants;
}
async function saveCollectionView() {
  // Persist the sort preference only; transient search and filter selections reset on reload.
  return writeStored(COLLECTION_VIEW_KEY, { sort: $("sortSelect")?.value || "title-asc" });
}
function getSeriesEntry(value) { return resolveEntry(getCategory("series"), String(value || "")); }
function seriesDisplayName(value) {
  const category = getCategory("series"), item = getSeriesEntry(value);
  if (!item) return String(value || "");
  const parent = category?.entries.find(entry => entry.id === item.parentId);
  // Child first, parent second, as requested.
  return parent ? `${item.name} < ${parent.name}` : item.name;
}
function seriesFilterNames(value) {
  const category = getCategory("series"), item = getSeriesEntry(value);
  const parent = item?.parentId ? category?.entries.find(entry => entry.id === item.parentId) : null;
  return {
    parent: parent?.name || (item ? item.name : String(value || "")),
    child: parent ? item.name : ""
  };
}
function gameMatchesSearch(game, query) {
  const needle = normalizeSearchText(query);
  if (!needle) return true;
  const values = [
    ...searchVariants("hardware", game.platform), ...searchVariants("maker", game.publisher), ...searchVariants("region", game.region),
    ...(game.editions || []).flatMap(value => searchVariants("edition", value)),
    ...Object.values(game.codes || {}), game.title, game.series, seriesDisplayName(game.series), ...(game.genres || []), ...(game.tags || []), game.notes,
    game.releaseDate, game.releaseDate ? game.releaseDate.replace(/-/g, "/") : "",
    game.clearStatus === "cleared" ? "クリア済み クリア済 クリア" : "未クリア 未プレイ",
    game.preorder ? "予約済み 予約済 予約 preorder preordered" : "予約していない 未予約"
  ];
  const expanded = [...values];
  [ ["series", game.series], ...(game.genres || []).map(v => ["genre", v]), ...(game.tags || []).map(v => ["tag", v]) ].forEach(([categoryId, value]) => expanded.push(...searchVariants(categoryId, value)));
  return expanded.some(value => normalizeSearchText(value).includes(needle));
}
function isGameReleased(game) {
  if (!game.releaseDate) return false;
  const now = new Date();
  const todayLocal = `${now.getFullYear()}-${String(now.getMonth()+1).padStart(2,"0")}-${String(now.getDate()).padStart(2,"0")}`;
  return game.releaseDate <= todayLocal;
}
function gameMatchesFilters(game, ignorePlatform = false) {
  const f = activeFilters;
  const released = isGameReleased(game);
  // By default the collection represents owned/released titles only. Upcoming or undated titles appear only when a preorder filter is explicitly selected.
  if (!released && !f.preorder.length) return false;
  if (!ignorePlatform && f.platform.length && !f.platform.includes(game.platform || "ハード未設定")) return false;
  if (f.publisher.length && !f.publisher.includes(game.publisher || "メーカー未設定")) return false;
  if (f.edition.length && !(game.editions || []).some(x => f.edition.includes(x))) return false;
  if (f.title.length && !f.title.includes(game.title)) return false;
  if (f.code.length && !Object.values(game.codes || {}).some(value => f.code.includes(value))) return false;
  const seriesNames = seriesFilterNames(game.series);
  if (f.seriesParent.length && !f.seriesParent.includes(seriesNames.parent)) return false;
  if (f.seriesChild.length && (!seriesNames.child || !f.seriesChild.includes(seriesNames.child))) return false;
  if (f.genre.length && !(game.genres || []).some(x => f.genre.includes(x))) return false;
  if (f.releaseDate.length) {
    const from = f.releaseDate[0] || "";
    const to = f.releaseDate[1] || "";
    if (!game.releaseDate || (from && game.releaseDate < from) || (to && game.releaseDate > to)) return false;
  }
  // 未発売・発売日未設定タイトルを「未クリア」に含めない。
  if (f.clearStatus.length && (!released || !f.clearStatus.includes(game.clearStatus === "cleared" ? "cleared" : "unplayed"))) return false;
  // 「未予約」は未発売タイトルだけを対象にする。発売済みタイトルは含めない。
  if (f.preorder.length && (released || !f.preorder.includes(game.preorder ? "yes" : "no"))) return false;
  return true;
}
function getVisibleGames() {
  const query = ($("searchInput")?.value || "").trim();
  const sort = $("sortSelect")?.value || "title-asc";
  const visible = games.filter(game => gameMatchesSearch(game, query) && gameMatchesFilters(game));
  const titleCmp = (a,b) => (a.title || "").localeCompare(b.title || "", "ja", { numeric: true, sensitivity: "base" });
  const platformOrder = new Map((getCategory("hardware")?.entries || []).map((entry, index) => [normalizeName(entry.name), index]));
  const seriesOrder = new Map((getCategory("series")?.entries || []).map((entry, index) => [normalizeName(entry.name), index]));
  visible.sort((a,b) => {
    if (sort === "title-desc") return titleCmp(b,a);
    if (sort === "platform") return (platformOrder.get(normalizeName(a.platform)) ?? 999999) - (platformOrder.get(normalizeName(b.platform)) ?? 999999) || titleCmp(a,b);
    if (sort === "series") return (seriesOrder.get(normalizeName(a.series)) ?? 999999) - (seriesOrder.get(normalizeName(b.series)) ?? 999999) || titleCmp(a,b);
    if (sort === "recent") return String(b.createdAt || "").localeCompare(String(a.createdAt || "")) || titleCmp(a,b);
    if (sort === "updated") return String(b.updatedAt || "").localeCompare(String(a.updatedAt || "")) || titleCmp(a,b);
    if (sort === "release-asc") return (a.releaseDate || "9999-99-99").localeCompare(b.releaseDate || "9999-99-99") || titleCmp(a,b);
    if (sort === "release-desc") return (b.releaseDate || "0000-00-00").localeCompare(a.releaseDate || "0000-00-00") || titleCmp(a,b);
    return titleCmp(a,b);
  });
  return visible;
}
function render() {
  const grid = $("gameGrid");
  const visibleGames = getVisibleGames();
  $("gameCount").textContent = games.filter(isGameReleased).length;
  $("gameCountLabel").textContent = "所持タイトル数";
  const hardwareCounts = new Map();
  const queryForHardware = ($("searchInput")?.value || "").trim();
  // Hardware chips stay available for multi-select; counts honor search and other filters but not the platform filter itself.
  games.filter(game => gameMatchesSearch(game, queryForHardware) && gameMatchesFilters(game, true)).forEach(game => {
    const platform = game.platform || "ハード未設定";
    hardwareCounts.set(platform, (hardwareCounts.get(platform) || 0) + 1);
  });
  const platformOrderForCounts = new Map((getCategory("hardware")?.entries || []).map((entry, index) => [normalizeName(entry.name), index]));
  $("hardwareCounts").innerHTML = [...hardwareCounts.entries()].sort((a,b) => (platformOrderForCounts.get(normalizeName(a[0])) ?? 999999) - (platformOrderForCounts.get(normalizeName(b[0])) ?? 999999) || a[0].localeCompare(b[0], "ja")).map(([name,count]) => {
    const active = activeFilters.platform.includes(name) ? " is-active" : "";
    return `<button type="button" class="hardware-count${active}" data-platform-filter="${escapeHtml(name)}" aria-pressed="${active ? "true" : "false"}"><span>${escapeHtml(name)}</span><strong>${count}</strong></button>`;
  }).join("") || '<span class="muted">該当ハードなし</span>';
  $("hardwareCounts").querySelectorAll("[data-platform-filter]").forEach(button => button.addEventListener("click", () => {
    const platform = button.dataset.platformFilter;
    activeFilters.platform = activeFilters.platform.includes(platform) ? activeFilters.platform.filter(value => value !== platform) : [...activeFilters.platform, platform];
    render(); saveCollectionView();
  }));
  updateDatalists();
  $("visibleCount").textContent = `ヒット数 ${visibleGames.length}件`;
  const activeFilterCount = Object.entries(activeFilters).reduce((sum, [key, values]) => sum + (key === "releaseDate" ? values.filter(Boolean).length : values.length), 0);
  $("filterBadge").textContent = activeFilterCount ? String(activeFilterCount) : "";
  $("filterBadge").hidden = activeFilterCount === 0;
  if (!games.length) {
    $("emptyHint").hidden = false;
    $("emptyHint").textContent = "箱絵を登録して並べよう";
    grid.innerHTML = '<div class="empty-state"><b>コレクションはまだ空です</b>最初のゲームを登録して、箱絵を並べてみましょう。<br><br><button class="primary" onclick="openNewGame()">＋ 最初のゲームを登録</button></div>'; return;
  }
  if (!visibleGames.length) {
    $("emptyHint").hidden = false;
    $("emptyHint").textContent = "検索・絞り込み条件に一致するタイトルがありません。";
    grid.innerHTML = '<div class="empty-state"><b>該当するタイトルがありません</b>検索語や絞り込み条件を変更してください。</div>'; return;
  }
  $("emptyHint").hidden = true;
  const fields = new Set(displaySettings.fields || DEFAULT_DISPLAY_SETTINGS.fields);
  grid.innerHTML = visibleGames.map(game => {
    const dim = displaySettings.dimCleared && game.clearStatus === "cleared" ? " is-cleared" : "";
    const meta = [];
    if (fields.has("publisher") && game.publisher) meta.push(game.publisher);
    if (fields.has("region") && game.region) meta.push(game.region);
    if (fields.has("clearStatus")) meta.push(game.clearStatus === "cleared" ? "クリア済み" : "未クリア");
    const tags = [];
    if (fields.has("editions")) tags.push(...(game.editions || []).slice(0,2));
    if (fields.has("series") && game.series) tags.push(seriesDisplayName(game.series));
    if (fields.has("genres")) tags.push(...(game.genres || []).slice(0,2));
    if (fields.has("tags")) tags.push(...(game.tags || []).slice(0,2));
    if (fields.has("codes")) tags.push(...Object.values(game.codes || {}).filter(Boolean).slice(0,1));
    const showTitle = fields.has("title"), showPlatform = fields.has("platform");
    const coverClasses = `cover${displaySettings.coverBorder !== false ? " cover-bordered" : ""}${displaySettings.coverRounded !== false ? " cover-rounded" : ""}`;
    return `<article class="game-card${dim}" data-open="${escapeHtml(game.id)}" tabindex="0" role="button" aria-label="${escapeHtml(game.title)}の詳細"><div class="${coverClasses}">${game.cover ? `<img src="${game.cover}" alt="${escapeHtml(game.title)}の表ジャケット" loading="lazy" referrerpolicy="no-referrer">` : '<div class="no-cover">画像なし</div>'}</div>${showTitle ? `<div class="game-title">${escapeHtml(game.title)}</div>` : ""}${showPlatform || meta.length ? `<div class="game-meta">${showPlatform ? escapeHtml(game.platform) : ""}${meta.length ? (showPlatform ? " · " : "") + escapeHtml(meta.join(" · ")) : ""}</div>` : ""}${tags.length ? `<div>${tags.map(tag => `<span class="mini-tag">${escapeHtml(tag)}</span>`).join("")}</div>` : ""}</article>`;
  }).join("");
  grid.querySelectorAll("[data-open]").forEach(el => {
    const go = () => openDetail(el.dataset.open);
    el.addEventListener("click", go);
    el.addEventListener("keydown", e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); go(); } });
  });
}
function renderFilterGroups() {
  if (activeFilters.clearStatus.length) activeFilters.preorder = [];
  if (activeFilters.preorder.length) activeFilters.clearStatus = [];
  activeFilters.clearStatus = activeFilters.clearStatus.slice(0, 1);
  activeFilters.preorder = activeFilters.preorder.slice(0, 1);
  const uniqueValues = values => [...new Set(values.filter(Boolean))].sort((a,b) => a.localeCompare(b, "ja"));
  const groups = [
    ["platform", "ハード", uniqueValues(games.map(g => g.platform || "ハード未設定"))],
    ["publisher", "メーカー", uniqueValues(games.map(g => g.publisher || "メーカー未設定"))],
    ["edition", "エディション", uniqueValues(games.flatMap(g => g.editions || []))],
    ["seriesParent", "親シリーズ", uniqueValues(games.map(g => seriesFilterNames(g.series).parent))],
    ["seriesChild", "子シリーズ", uniqueValues(games.map(g => seriesFilterNames(g.series).child))],
    ["genre", "ジャンル", uniqueValues(games.flatMap(g => g.genres || []))],
    ["clearStatus", "クリア状況", [["unplayed", "未クリア"], ["cleared", "クリア済み"]]],
    ["preorder", "予約状況", [["yes", "予約済み"], ["no", "未予約"]]]
  ];
  const dateRange = `<section class="filter-group date-range-group" data-filter-group="releaseDate"><h3>発売日</h3><div class="date-range-fields"><label>開始日<input id="filterReleaseFrom" type="date" value="${escapeHtml(activeFilters.releaseDate[0] || "")}"></label><span aria-hidden="true">〜</span><label>終了日<input id="filterReleaseTo" type="date" value="${escapeHtml(activeFilters.releaseDate[1] || "")}"></label></div><p class="small muted">片方だけでも指定できます。</p></section>`;
  const groupMarkup = groups.map(([key, label, values]) => `<section class="filter-group" data-filter-group="${key}"><h3>${escapeHtml(label)}</h3><div class="filter-options">${values.map(item => { const value = Array.isArray(item) ? item[0] : item; const text = Array.isArray(item) ? item[1] : item; const checked = activeFilters[key].includes(value) ? " checked" : ""; return `<label class="filter-option"><input type="checkbox" data-filter-category="${key}" value="${escapeHtml(value)}"${checked}><span>${escapeHtml(text)}</span></label>`; }).join("") || '<span class="muted small">選択肢がありません</span>'}</div></section>`).join("");
  $("filterGroups").innerHTML = groupMarkup.replace('<section class="filter-group" data-filter-group="clearStatus">', dateRange + '<section class="filter-group" data-filter-group="clearStatus">');
  const syncStatusFilterChoices = () => {
    const clearSelected = [...$("filterGroups").querySelectorAll('[data-filter-category="clearStatus"]')].some(input => input.checked);
    const preorderSelected = [...$("filterGroups").querySelectorAll('[data-filter-category="preorder"]')].some(input => input.checked);
    $("filterGroups").querySelectorAll('[data-filter-category="clearStatus"]').forEach(input => { input.disabled = preorderSelected && !input.checked; });
    $("filterGroups").querySelectorAll('[data-filter-category="preorder"]').forEach(input => { input.disabled = clearSelected && !input.checked; });
  };
  $("filterGroups").querySelectorAll('[data-filter-category="clearStatus"], [data-filter-category="preorder"]').forEach(input => input.addEventListener("change", () => {
    const category = input.dataset.filterCategory;
    if (input.checked) {
      $("filterGroups").querySelectorAll(`[data-filter-category="${category}"]`).forEach(other => { if (other !== input) other.checked = false; });
      const otherCategory = category === "clearStatus" ? "preorder" : "clearStatus";
      $("filterGroups").querySelectorAll(`[data-filter-category="${otherCategory}"]`).forEach(other => { other.checked = false; });
    }
    syncStatusFilterChoices();
  }));
  syncStatusFilterChoices();
}
$("searchInput").addEventListener("input", () => { render(); saveCollectionView(); });
$("sortSelect").addEventListener("change", () => { render(); saveCollectionView(); });
$("filterBtn").addEventListener("click", () => { renderFilterGroups(); $("filterDialog").showModal(); });
$("closeFilter").addEventListener("click", () => $("filterDialog").close());
$("applyFilters").addEventListener("click", () => {
  const next = { title: [], platform: [], publisher: [], edition: [], code: [], seriesParent: [], seriesChild: [], genre: [], releaseDate: [], clearStatus: [], preorder: [] };
  $("filterGroups").querySelectorAll("input[data-filter-category]:checked").forEach(input => next[input.dataset.filterCategory].push(input.value));
  const dateFrom = $("filterReleaseFrom")?.value || "";
  const dateTo = $("filterReleaseTo")?.value || "";
  if (dateFrom && dateTo && dateFrom > dateTo) { alert("発売日の開始日は終了日以前の日付にしてください。"); return; }
  next.releaseDate = (dateFrom || dateTo) ? [dateFrom, dateTo] : [];
  if (next.clearStatus.length) next.preorder = [];
  if (next.preorder.length) next.clearStatus = [];
  next.clearStatus = next.clearStatus.slice(0, 1); next.preorder = next.preorder.slice(0, 1);
  activeFilters = next; $("filterDialog").close(); render(); saveCollectionView();
});
$("clearFilters").addEventListener("click", () => {
  activeFilters = { title: [], platform: [], publisher: [], edition: [], code: [], seriesParent: [], seriesChild: [], genre: [], releaseDate: [], clearStatus: [], preorder: [] };
  $("filterGroups").querySelectorAll("input[data-filter-category]").forEach(input => { input.checked = false; });
  if ($("filterReleaseFrom")) $("filterReleaseFrom").value = "";
  if ($("filterReleaseTo")) $("filterReleaseTo").value = "";
  render(); saveCollectionView();
});

function openNewGame() { resetForm(); $("formTitle").textContent = "ゲームを登録"; $("gameDialog").showModal(); }
function updateReleaseStatusFields() {
  const releaseDate = $("releaseDate").value;
  const today = new Date();
  const todayLocal = `${today.getFullYear()}-${String(today.getMonth()+1).padStart(2,"0")}-${String(today.getDate()).padStart(2,"0")}`;
  const released = Boolean(releaseDate && releaseDate <= todayLocal);
  $("clearStatusField").hidden = !released;
  $("preorderStatusField").hidden = released;
  if (released) $("preorderStatus").checked = false;
  else { $("clearStatus").value = "unplayed"; }
  $("preorderStatusField").classList.toggle("status-control-active", !released);
  $("clearStatusField").classList.toggle("status-control-active", released);
}
$("releaseDate").addEventListener("change", updateReleaseStatusFields);

function resetForm() {
  $("gameForm").reset(); $("gameId").value = ""; currentCover = ""; $("coverPreview").hidden = true; $("coverPreview").src = ""; $("coverPlaceholder").hidden = false; $("formError").textContent = "";
  renderEditionOptions([]); renderCodeFields(); $("coverUrl").value = ""; $("clearStatus").value = "unplayed"; $("releaseDate").value = ""; $("preorderStatus").checked = false; updateReleaseStatusFields();
}
$("addBtn").addEventListener("click", openNewGame);
$("closeGame").addEventListener("click", () => $("gameDialog").close());
$("cancelGame").addEventListener("click", () => $("gameDialog").close());
$("coverInput").addEventListener("change", async event => {
  const file = event.target.files?.[0]; if (!file) return;
  if (!file.type.startsWith("image/")) { showToast("画像ファイルを選択してください"); return; }
  try { currentCover = await resizeImage(file, 900, 0.82); $("coverPreview").src = currentCover; $("coverPreview").hidden = false; $("coverPlaceholder").hidden = true; }
  catch (_) { showToast("画像を読み込めませんでした"); }
});
function resizeImage(file, maxEdge = 900, quality = 0.82) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader(); reader.onerror = reject;
    reader.onload = () => {
      const image = new Image(); image.onerror = reject;
      image.onload = () => {
        const scale = Math.min(1, maxEdge / Math.max(image.width, image.height));
        const canvas = document.createElement("canvas"); canvas.width = Math.round(image.width * scale); canvas.height = Math.round(image.height * scale);
        canvas.getContext("2d").drawImage(image, 0, 0, canvas.width, canvas.height); resolve(canvas.toDataURL("image/jpeg", quality));
      };
      image.src = reader.result;
    };
    reader.readAsDataURL(file);
  });
}
function openTitleImageSearch() {
  const title = $("title").value.trim(), platform = $("platform").value.trim();
  if (!title || !platform) { showToast("タイトルとハードを入力してください"); return; }
  const query = [title, platform, "ゲーム パッケージ 表紙"].filter(Boolean).join(" ");
  window.open("https://www.google.com/search?tbm=isch&q=" + encodeURIComponent(query), "_blank", "noopener,noreferrer");
}
$("searchCoverBtn").addEventListener("click", openTitleImageSearch);
function makeCoverUrl(template, values = {}) {
  const context = { region: templateRegionValue(), coverRegion: templateCoverRegionValue(), ...values };
  return String(template || "").replace(/\$\{([a-zA-Z][a-zA-Z0-9_]*)\}/g, (token, key) => Object.prototype.hasOwnProperty.call(context, key) ? encodeURIComponent(String(context[key] ?? "")) : token);
}
// ── Cover image loading and lookup ───────────────────────────────────────
function normalizeImageUrl(value) {
  try {
    const url = new URL(String(value || "").trim());
    if (!["http:", "https:"].includes(url.protocol)) return "";
    if (location.protocol === "https:" && url.protocol === "http:") return "";
    return url.href;
  } catch (_) {
    return "";
  }
}
function probeImage(url, timeoutMs = 12000) {
  return new Promise(resolve => {
    const image = new Image();
    let settled = false;
    const finish = result => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      image.onload = null;
      image.onerror = null;
      resolve(result);
    };
    const timer = setTimeout(() => finish(false), timeoutMs);
    image.referrerPolicy = "no-referrer";
    image.onload = () => finish(image.naturalWidth > 0 && image.naturalHeight > 0);
    image.onerror = () => finish(false);
    image.src = url;
    if (image.complete) finish(image.naturalWidth > 0 && image.naturalHeight > 0);
  });
}
function applyCoverUrl(url) {
  currentCover = url;
  $("coverUrl").value = url;
  $("coverPreview").referrerPolicy = "no-referrer";
  $("coverPreview").src = url;
  $("coverPreview").hidden = false;
  $("coverPlaceholder").hidden = true;
}
$("useCoverUrl").addEventListener("click", async () => {
  const url = normalizeImageUrl($("coverUrl").value);
  if (!url) {
    showToast("有効な画像URLを入力してください（HTTPSページではHTTPSの画像URLが必要です）");
    return;
  }
  const button = $("useCoverUrl");
  const originalText = button.textContent;
  button.disabled = true;
  button.textContent = "画像を確認中…";
  try {
    if (!await probeImage(url)) {
      showToast("画像を読み込めません。画像ファイルへの直接URLか、公開設定を確認してください");
      return;
    }
    applyCoverUrl(url);
    showToast("画像URLからジャケットを読み込みました");
  } finally {
    button.disabled = false;
    button.textContent = originalText;
  }
});
let lastCoverLookupLog = "取得ログはまだありません。";
function setCoverLookupLog(lines) { lastCoverLookupLog = Array.isArray(lines) ? lines.join("\n") : String(lines || ""); const target = $("coverLookupLog"); if (target) target.textContent = lastCoverLookupLog; }
function getHardwareEntry(platform) { return resolveEntry(getCategory("hardware"), platform); }
function readPath(object, path) { return String(path || "").split(".").filter(Boolean).reduce((value, key) => value == null ? undefined : value[key], object); }
function interpolateConfig(value, context) {
  if (typeof value !== "string") return value;
  return value.replace(/\$\{([a-zA-Z][a-zA-Z0-9_]*)\}/g, (_, key) => String(context[key] ?? ""));
}
function normalizeGameTitle(value) { return String(value || "").normalize("NFKC").toLocaleLowerCase().replace(/[^\p{L}\p{N}]/gu, ""); }
function parseGameDat(text) {
  const records = new Map();
  const add = (id, name) => { id = String(id || "").trim().toUpperCase(); name = String(name || "").trim(); if (/^[A-Z0-9]{6}$/.test(id) && name) { if (!records.has(id)) records.set(id, { id, names: [] }); if (!records.get(id).names.includes(name)) records.get(id).names.push(name); } };
  let name = "", serial = "", inGame = false;
  const flush = () => { add(serial, name); name = ""; serial = ""; };
  for (const line of String(text || "").split(/\r?\n/)) {
    const direct = line.match(/^\s*([A-Z0-9]{6})\s*=\s*(.*?)\s*$/); if (direct) { add(direct[1], direct[2]); continue; }
    if (/^\s*game\s*\(/i.test(line)) { if (inGame) flush(); inGame = true; continue; }
    if (!inGame) continue;
    const nm = line.match(/^\s*name\s+"((?:[^"\\]|\\.)*)"/i); if (nm && !name) name = nm[1].replace(/\\"/g, '"');
    const id = line.match(/^\s*serial\s+"([A-Z0-9]{6})"/i); if (id && !serial) serial = id[1];
  }
  if (inGame) flush();
  return [...records.values()];
}
async function executeLookupPipeline(hardware, input) {
  const config = hardware.lookupConfig || {}, context = {
    region: input.region, coverRegion: templateCoverRegionValue(),
    input: { title: input.title, platform: input.platform, region: input.region, code: input.codes[0] || "", codes: input.codes, makerCode: templateMakerCodeValue() }
  };
  for (const [key, definition] of Object.entries(config.variables || {})) {
    if (definition?.source) context[key] = readPath(context, definition.source);
    else if (definition && Object.prototype.hasOwnProperty.call(definition, "default")) context[key] = definition.default;
  }
  const state = {}, logs = [`ハード: ${input.platform}`, `品番: ${context.input.code || "（未入力）"}`, `地域: ${context.region || "（未選択）"}`];
  setCoverLookupLog(logs);
  const steps = Array.isArray(config.steps) ? config.steps : [];
  for (const step of steps) {
    const op = step.op;
    if (op === "extract") {
      const source = String(readPath(context, step.from) ?? ""); const match = source.match(new RegExp(step.pattern, step.flags || "i"));
      if (!match) { if (step.required !== false) throw new Error(step.error || `変数抽出に失敗しました: ${step.from}`); continue; }
      Object.entries(step.groups || {}).forEach(([key, group]) => context[key] = match[Number(group)] || "");
      logs.push(`抽出: ${Object.keys(step.groups || {}).map(key => `${key}=${context[key]}`).join(", ")}`);
    } else if (op === "fetch") {
      const urls = (Array.isArray(step.urls) ? step.urls : [step.url]).filter(Boolean).map(url => normalizeImageUrl(interpolateConfig(url, context))).filter(Boolean);
      if (!urls.length && step.required !== false) throw new Error("データ取得URLが不正です");
      const results = await Promise.allSettled(urls.map(async url => { const response = await fetch(url, { cache: "no-cache" }); if (!response.ok) throw new Error(`${url} (HTTP ${response.status})`); return step.response === "text" ? await response.text() : await response.json(); }));
      const values = results.filter(result => result.status === "fulfilled").map(result => result.value);
      if (values.length) { state[step.as] = step.response === "text" && step.combine !== false ? values.join("\n") : (step.multiple ? values : values[0]); logs.push(`データ取得: ${values.length}/${urls.length}件成功`); }
      else if (step.required !== false) throw new Error(`データ取得失敗: ${results.map(result => result.reason?.message || "").join(" / ")}`);
    } else if (op === "parseDat") {
      state[step.as] = parseGameDat(state[step.from]); logs.push(`DBレコード: ${state[step.as].length}件`);
    } else if (op === "lookup") {
      const source = state[step.from] ?? readPath(context, step.from); const key = interpolateConfig(step.key, context);
      let record = source?.[key] ?? source?.[key.toLowerCase()] ?? source?.[key.toUpperCase()];
      if (record && step.region) { const region = interpolateConfig(step.region, context); if (record[region] && typeof record[region] === "object") record = record[region]; }
      if (record == null && step.required !== false) throw new Error(step.error || `${key} に一致するデータがありません`);
      state[step.as] = record;
    } else if (op === "assign") {
      const paths = step.paths || [step.path]; let value;
      for (const path of paths) { const [root, ...rest] = String(path).split("."); const base = state[root] ?? context[root]; value = typeof base === "string" ? base : (rest.length ? readPath(base, rest.join(".")) : base); if (value !== undefined && value !== null && value !== "") break; }
      if ((value === undefined || value === null || value === "") && step.required) throw new Error(`${step.target} を取得できませんでした`);
      if (value !== undefined && value !== null) context[step.target] = String(value).trim();
    } else if (op === "resolveGameId") {
      const records = state[step.from] || [];
      const titleValue = step.titleSource ? readPath(context, step.titleSource) : "";
      const codeValue = step.codeSource ? readPath(context, step.codeSource) : "";
      const makerValue = step.makerCodeSource ? readPath(context, step.makerCodeSource) : "";
      const regionValue = step.regionSource ? readPath(context, step.regionSource) : "";
      const titleKey = normalizeGameTitle(titleValue);
      const prefixMatch = String(codeValue || "").toUpperCase().match(new RegExp(step.prefixPattern || "([A-Z0-9]{4})"));
      const prefix = prefixMatch?.[1] || ""; const regionMap = step.regionMap || {};
      let candidates = titleKey ? records.filter(record => record.names.some(name => normalizeGameTitle(name) === titleKey)) : [];
      if (!candidates.length && prefix && makerValue) { const exact = records.find(record => record.id === `${prefix}${makerValue}`); if (exact) candidates = [exact]; }
      if (prefix) { const matched = candidates.filter(record => record.id.startsWith(prefix)); if (matched.length) candidates = matched; else if (!candidates.length) candidates = records.filter(record => record.id.startsWith(prefix)); }
      if (makerValue) { const matched = candidates.filter(record => record.id.endsWith(makerValue)); if (matched.length) candidates = matched; }
      const regionChar = regionMap[regionValue] || ""; if (regionChar) { const matched = candidates.filter(record => record.id[3] === regionChar); if (matched.length) candidates = matched; }
      if (candidates.length !== 1) throw new Error(candidates.length ? `ゲームID候補が複数あります: ${candidates.map(x => x.id).join(", ")}` : "品番・タイトルに一致するゲームIDが見つかりません");
      context[step.target || "gameId"] = candidates[0].id;
    } else if (op === "set") {
      context[step.target] = interpolateConfig(step.value, context);
    } else throw new Error(`未対応の処理命令: ${op}`);
    setCoverLookupLog(logs);
  }
  const template = hardware.coverUrlTemplate;
  if (!template) throw new Error("カバー画像URLテンプレートが未設定です");
  const candidates = [];
  const extensions = config.extensions || [config.extension || "png"];
  const coverRegions = config.coverRegions || [context.coverRegion || ""];
  for (const coverRegion of coverRegions) for (const extension of extensions) {
    const rawUrl = makeCoverUrl(template, { ...context, coverRegion, extension });
    if (rawUrl.includes("${")) throw new Error(`URLテンプレートに未定義の変数があります: ${rawUrl}`);
    const url = normalizeImageUrl(rawUrl);
    if (url) candidates.push(url);
  }
  for (const url of unique(candidates)) { logs.push(`画像確認: ${url}`); setCoverLookupLog(logs); if (await probeImage(url)) { logs.push("結果: 画像を取得しました"); setCoverLookupLog(logs); return { url, title: input.title, variables: context }; } }
  setCoverLookupLog(logs); throw new Error("画像が見つかりませんでした。生成URL・変数・配信元を確認してください");
}
$("lookupCodeCoverBtn").addEventListener("click", async () => {
  const title = $("title").value.trim(), platform = $("platform").value.trim(), region = $("region").value.trim();
  const codes = [...$("editionCodes").querySelectorAll("[data-code-edition]")].map(input => input.value.trim()).filter(Boolean);
  const hardware = getHardwareEntry(platform);
  if (!title || !platform) { showToast("タイトルとハードを入力してください"); return; }
  if (!hardware?.coverUrlTemplate) { showToast("このハードの辞書にカバー画像URLテンプレートがありません"); return; }
  const button = $("lookupCodeCoverBtn"), original = button.textContent; button.disabled = true; button.textContent = "画像取得中…";
  const attempts = codes.length ? codes : [""];
  try {
    let result, lastError;
    for (const code of attempts) {
      try { result = await executeLookupPipeline(hardware, { title, platform, region, codes: code ? [code] : [] }); break; }
      catch (error) { lastError = error; }
    }
    if (!result) throw lastError || new Error("画像を取得できませんでした");
    applyCoverUrl(result.url); showToast("カバー画像を取得しました");
  } catch (error) { setCoverLookupLog(`${lastCoverLookupLog}\nエラー: ${error.message || "取得に失敗しました"}`); showToast(error.message || "画像を取得できませんでした"); }
  finally { button.disabled = false; button.textContent = original; }
});

// ── Collection rendering, filtering, and detail views ────────────────────
function detailFilterTerm(category, value, displayValue = value) {
  const text = String(value ?? "").trim();
  if (!text) return escapeHtml(displayValue ?? "");
  return `<button type="button" class="detail-filter-term" data-detail-filter="${escapeHtml(category)}" data-filter-value="${escapeHtml(text)}" aria-label="${escapeHtml(displayValue ?? text)}で絞り込み">${escapeHtml(displayValue ?? text)}</button>`;
}
function detailFilterTerms(category, values, separator = "、", display = value => value) {
  return values.filter(value => String(value ?? "").trim()).map(value => detailFilterTerm(category, value, display(value))).join(escapeHtml(separator));
}
function detailTagTerm(value) {
  const text = String(value ?? "").trim();
  if (!text) return "";
  return `<button type="button" class="detail-tag-search" data-detail-search="${escapeHtml(text)}" aria-label="タグ「${escapeHtml(text)}」で検索">#${escapeHtml(text.replace(/^#+/, ""))}</button>`;
}
function openDetail(id) {
  const game = games.find(item => item.id === id); if (!game) return; activeDetailId = id;
  const detailCoverClasses = `detail-cover${displaySettings.coverBorder !== false ? " cover-bordered" : ""}${displaySettings.coverRounded !== false ? " cover-rounded" : ""}`;
  const image = game.cover ? `<img class="${detailCoverClasses}" src="${game.cover}" alt="${escapeHtml(game.title)}の表ジャケット" referrerpolicy="no-referrer">` : `<div class="${detailCoverClasses} empty">画像なし</div>`;
  const rows = [];
  if (game.publisher) rows.push(["メーカー", detailFilterTerm("publisher", game.publisher)]);
  if (game.region) rows.push(["地域", escapeHtml(game.region)]);
  if ((game.editions || []).length) rows.push(["エディション", detailFilterTerms("edition", game.editions)]);
  const codeEntries = Object.entries(game.codes || {}).filter(([, value]) => value);
  const codes = codeEntries.map(([key, value]) => {
    const label = (game.editions || []).length <= 1 ? "" : `${escapeHtml(key)}: `;
    return `${label}${detailFilterTerm("code", value)}`;
  }).join(" / ");
  if (codes) rows.push(["品番", codes]);
  if (game.series) {
    const seriesNames = seriesFilterNames(game.series);
    const seriesEntry = getSeriesEntry(game.series);
    const parentEntry = seriesEntry?.parentId ? getCategory("series")?.entries.find(entry => entry.id === seriesEntry.parentId) : null;
    const seriesMarkup = parentEntry
      ? `${detailFilterTerm("seriesChild", seriesNames.child, seriesNames.child)} &lt; ${detailFilterTerm("seriesParent", seriesNames.parent, seriesNames.parent)}`
      : detailFilterTerm("seriesParent", seriesNames.parent, seriesNames.parent);
    rows.push(["シリーズ", seriesMarkup]);
  }
  if ((game.genres || []).length) rows.push(["ジャンル", detailFilterTerms("genre", game.genres)]);
  if (game.releaseDate) rows.push(["発売日", detailFilterTerm("releaseDate", game.releaseDate)]);
  if ((game.tags || []).length) rows.push(["タグ", game.tags.map(detailTagTerm).join(" ")]);
  if (game.notes) rows.push(["メモ", escapeHtml(game.notes)]);
  const released = isGameReleased(game);
  const statusText = released ? (game.clearStatus === "cleared" ? "クリア済み" : "未クリア") : (game.preorder ? "予約済み" : "未予約");
  const statusCategory = released ? "clearStatus" : "preorder";
  const statusValue = released ? (game.clearStatus === "cleared" ? "cleared" : "unplayed") : (game.preorder ? "yes" : "no");
  $("detailContent").innerHTML = `${image}<h3 class="detail-title">${detailFilterTerm("title", game.title)}</h3><div class="detail-platform-row"><button type="button" class="detail-platform detail-filter-term" data-detail-filter="platform" data-filter-value="${escapeHtml(game.platform)}" aria-label="${escapeHtml(game.platform)}で絞り込み">${escapeHtml(game.platform)}</button><button type="button" class="detail-status detail-filter-term" data-detail-filter="${statusCategory}" data-filter-value="${statusValue}" aria-label="${escapeHtml(statusText)}で絞り込み">${escapeHtml(statusText)}</button></div><dl class="detail-list">${rows.map(([key, value]) => `<dt>${escapeHtml(key)}</dt><dd>${value || ""}</dd>`).join("")}</dl>`;
  $("detailDialog").showModal();
}
$("detailContent").addEventListener("click", event => {
  const tagTarget = event.target.closest("[data-detail-search]");
  if (tagTarget) {
    $("searchInput").value = tagTarget.dataset.detailSearch || "";
    activeFilters = { title: [], platform: [], publisher: [], edition: [], code: [], seriesParent: [], seriesChild: [], genre: [], releaseDate: [], clearStatus: [], preorder: [] };
    $("detailDialog").close(); render(); $("searchInput").focus(); return;
  }
  const filterTarget = event.target.closest("[data-detail-filter]");
  if (!filterTarget) return;
  const category = filterTarget.dataset.detailFilter;
  const value = filterTarget.dataset.filterValue || "";
  activeFilters = { title: [], platform: [], publisher: [], edition: [], code: [], seriesParent: [], seriesChild: [], genre: [], releaseDate: [], clearStatus: [], preorder: [] };
  if (Object.prototype.hasOwnProperty.call(activeFilters, category)) activeFilters[category] = category === "releaseDate" ? [value, value] : [value];
  $("searchInput").value = "";
  $("detailDialog").close(); render();
});
$("closeDetail").addEventListener("click", () => $("detailDialog").close());
$("editGame").addEventListener("click", () => { const game = games.find(item => item.id === activeDetailId); if (!game) return; $("detailDialog").close(); fillForm(game); $("formTitle").textContent = "ゲームを編集"; $("gameDialog").showModal(); });
function fillForm(game) {
  resetForm(); $("gameId").value = game.id; $("title").value = game.title || ""; $("platform").value = game.platform || ""; $("publisher").value = game.publisher || ""; $("series").value = game.series || ""; $("region").value = game.region || "";
  $("genres").value = (game.genres || []).join(", "); $("tags").value = (game.tags || []).join(", "); $("notes").value = game.notes || ""; $("clearStatus").value = game.clearStatus === "cleared" ? "cleared" : "unplayed"; $("releaseDate").value = game.releaseDate || ""; $("preorderStatus").checked = game.preorder === true;
  currentCover = game.cover || ""; $("coverUrl").value = /^https?:\/\//i.test(currentCover) ? currentCover : "";
  if (currentCover) { $("coverPreview").src = currentCover; $("coverPreview").hidden = false; $("coverPlaceholder").hidden = true; }
  (game.editions || []).forEach(ed => canonicalizeValue("edition", ed, true));
  renderEditionOptions(game.editions || []); renderCodeFields(game.codes || {});
  $("editionCodes").querySelectorAll("[data-code-edition]").forEach(input => input.value = (game.codes || {})[input.dataset.codeEdition] || "");
  updateReleaseStatusFields();
}
$("deleteGame").addEventListener("click", async () => {
  const game = games.find(item => item.id === activeDetailId); if (!game) return;
  if (confirm(`「${game.title}」を削除しますか？`)) { games = games.filter(item => item.id !== activeDetailId); await persist(); $("detailDialog").close(); showToast("削除しました"); }
});
$("gameForm").addEventListener("submit", async event => {
  event.preventDefault();
  const title = $("title").value.trim(), platform = $("platform").value.trim();
  if (!title || !platform) { $("formError").textContent = "タイトルとハードを入力してください。"; return; }
  const codes = {}; $("editionCodes").querySelectorAll("[data-code-edition]").forEach(input => { if (input.value.trim()) codes[input.dataset.codeEdition] = input.value.trim(); });
  const id = $("gameId").value || makeId("game"); const old = games.find(game => game.id === id);
  let item = { id, title, platform, publisher: $("publisher").value.trim(), editions: editionsSelected(), codes, region: $("region").value.trim(), series: $("series").value.trim(), genres: splitList($("genres").value), tags: splitList($("tags").value), notes: $("notes").value.trim(), releaseDate: $("releaseDate").value || "", preorder: $("preorderStatus").checked, clearStatus: $("clearStatus").value === "cleared" ? "cleared" : "unplayed", cover: currentCover, createdAt: old?.createdAt || new Date().toISOString(), updatedAt: new Date().toISOString() };
  item = canonicalizeGame(item, true);
  const now = new Date();
  const todayLocal = `${now.getFullYear()}-${String(now.getMonth()+1).padStart(2,"0")}-${String(now.getDate()).padStart(2,"0")}`;
  if (item.releaseDate && item.releaseDate <= todayLocal) item.preorder = false;
  else item.clearStatus = "unplayed";
  const nextGames = old ? games.map(game => game.id === id ? item : game) : [...games, item];
  const dictSaved = await persistDictionaries();
  if (!dictSaved) { $("formError").textContent = "辞書の保存に失敗しました。保存領域を確認してください。"; return; }
  games = nextGames;
  if (await persist()) { $("gameDialog").close(); $("coverInput").value = ""; showToast(old ? "変更を保存しました" : "ゲームを登録しました。入力した新しい名称は辞書にも追加しました"); }
});

// Master dictionary manager
// ── Dictionary editor ────────────────────────────────────────────────────
function currentDictionaryCategory() { return getCategory(activeDictionaryCategoryId) || dictionaries.categories[0]; }
function renderDictionaryCategories() {
  const select = $("dictCategorySelect");
  select.innerHTML = dictionaries.categories.map(category => `<option value="${escapeHtml(category.id)}">${escapeHtml(category.name)}${category.builtIn ? "" : "（自由追加）"}</option>`).join("");
  if (!getCategory(activeDictionaryCategoryId)) activeDictionaryCategoryId = dictionaries.categories[0]?.id || "hardware";
  select.value = activeDictionaryCategoryId;
  const category = currentDictionaryCategory();
  $("renameDictionaryCategory").hidden = !category || category.builtIn;
  $("deleteDictionaryCategory").hidden = !category || category.builtIn;
  renderDictionaryEntries();
}
function renderDictionaryEntries() {
  const category = currentDictionaryCategory(); const list = $("dictEntryList");
  if (!category) { list.innerHTML = '<p class="muted">辞書の種類を選択してください。</p>'; return; }
  if (!category.entries.length) { list.innerHTML = '<div class="dict-empty">項目はまだありません。右上の「項目を追加」から登録できます。</div>'; return; }
  list.innerHTML = category.entries.map(item => {
    const uses = entryUseCount(category, item);
    const parent = category.id === "series" ? category.entries.find(entry => entry.id === item.parentId) : null;
    return `<article class="dict-entry"><div class="dict-entry-text"><strong>${escapeHtml(item.name)}</strong>${parent ? `<span class="dict-usage">親シリーズ：${escapeHtml(parent.name)}</span>` : ""}${category.id === "region" ? "" : `<span class="dict-aliases">別名：${item.aliases.length ? escapeHtml(item.aliases.join("、")) : "なし"}</span>`}<span class="dict-usage">${category.binding ? `ゲームで使用中：${uses}件` : "独立した辞書項目"}</span>${category.id === "hardware" && item.coverUrlTemplate ? '<span class="dict-usage">画像URL設定済み</span>' : ""}</div><div class="dict-entry-actions"><button type="button" class="quiet" data-move-entry="${escapeHtml(item.id)}" data-direction="-1" aria-label="${escapeHtml(item.name)}を上へ" ${category.entries[0]?.id === item.id ? "disabled" : ""}>↑</button><button type="button" class="quiet" data-move-entry="${escapeHtml(item.id)}" data-direction="1" aria-label="${escapeHtml(item.name)}を下へ" ${category.entries.at(-1)?.id === item.id ? "disabled" : ""}>↓</button><button type="button" class="quiet" data-edit-entry="${escapeHtml(item.id)}">編集</button><button type="button" class="quiet" data-delete-entry="${escapeHtml(item.id)}">削除</button></div></article>`;
  }).join("");
  list.querySelectorAll("[data-edit-entry]").forEach(button => button.addEventListener("click", () => {
    const item = category.entries.find(e => e.id === button.dataset.editEntry); if (item) showDictionaryEntryEditor(item);
  }));
  list.querySelectorAll("[data-delete-entry]").forEach(button => button.addEventListener("click", () => {
    const item = category.entries.find(e => e.id === button.dataset.deleteEntry); if (item) openDictionaryDelete(category, item);
  }));
  list.querySelectorAll("[data-move-entry]").forEach(button => button.addEventListener("click", async () => {
    const index = category.entries.findIndex(e => e.id === button.dataset.moveEntry);
    const target = index + Number(button.dataset.direction);
    if (index < 0 || target < 0 || target >= category.entries.length) return;
    [category.entries[index], category.entries[target]] = [category.entries[target], category.entries[index]];
    if (await persistDictionaries()) { renderDictionaryEntries(); updateDatalists(); render(); showToast("表示順を保存しました"); }
  }));
}

function showDictionaryEntryEditor(item = null) {
  $("dictEntryEditor").hidden = false; $("dictEntryId").value = item?.id || ""; $("dictEditorHeading").textContent = item ? "辞書項目を編集" : "辞書項目を追加";
  const activeCategory = currentDictionaryCategory(), isHardware = activeCategory?.id === "hardware", isRegion = activeCategory?.id === "region";
  $("dictEntryName").value = item?.name || ""; $("dictEntryAliases").value = isRegion ? "" : (item?.aliases || []).join("、"); $("dictEntryError").textContent = "";
  const nameLabel = document.querySelector('label[for="dictEntryName"]'); if (nameLabel) nameLabel.textContent = isRegion ? "地域コード（JPN / USA / EUR）" : "項目名";
  $("dictEntryName").maxLength = isRegion ? 8 : 160;
  $("dictEntryAliases").closest(".field").hidden = isRegion;
  $("makerCodeField").hidden = activeCategory?.id !== "maker";
  $("regionCodeField").hidden = !isRegion;
  $("dictEntryCoverRegionCode").value = isRegion ? (item?.coverRegionCode || "") : "";
  $("hardwareCoverUrlField").hidden = !isHardware;
  $("dictEntryLookupConfig").value = isHardware ? JSON.stringify(item?.lookupConfig || {}, null, 2) : "{}";
  $("dictEntryCoverUrl").value = isHardware ? (item?.coverUrlTemplate || "") : "";
  $("dictEntryMakerCode").value = activeCategory?.id === "maker" ? (item?.makerCode || "") : "";
  $("hardwareProviderHelp").textContent = isHardware ? "lookupConfig に型番テンプレート・変数定義・取得手順をまとめます。処理命令は共通エンジンが実行します。" : "";
  const isSeries = activeCategory?.id === "series"; $("seriesParentField").hidden = !isSeries;
  if (isSeries) { const parents = activeCategory.entries.filter(entry => !entry.parentId && entry.id !== item?.id); $("dictEntryParent").innerHTML = `<option value="">なし（親シリーズ）</option>` + parents.map(entry => `<option value="${escapeHtml(entry.id)}" ${entry.id === item?.parentId ? "selected" : ""}>${escapeHtml(entry.name)}</option>`).join(""); }
  $("dictEntryName").focus();
}
function hideDictionaryEntryEditor() { $("dictEntryEditor").hidden = true; $("dictEntryId").value = ""; $("dictEntryName").value = ""; $("dictEntryAliases").value = ""; $("dictEntryCoverUrl").value = ""; $("dictEntryLookupConfig").value = "{}"; $("dictEntryMakerCode").value = ""; $("dictEntryCoverRegionCode").value = ""; $("hardwareCoverUrlField").hidden = true; $("seriesParentField").hidden = true; $("dictEntryError").textContent = ""; }
$("openDictionary").addEventListener("click", () => { renderDictionaryCategories(); $("dictionaryDialog").showModal(); });
$("closeDictionary").addEventListener("click", () => $("dictionaryDialog").close());
$("closeDictionaryBottom").addEventListener("click", () => $("dictionaryDialog").close());
$("dictCategorySelect").addEventListener("change", () => { activeDictionaryCategoryId = $("dictCategorySelect").value; hideDictionaryEntryEditor(); renderDictionaryCategories(); });
$("newDictionaryEntry").addEventListener("click", () => showDictionaryEntryEditor());
$("cancelDictionaryEntry").addEventListener("click", hideDictionaryEntryEditor);
$("saveDictionaryEntry").addEventListener("click", async () => {
  const category = currentDictionaryCategory(); if (!category) return;
  const name = $("dictEntryName").value.trim(), isRegion = category.id === "region";
  const aliases = isRegion ? [] : parseAliases($("dictEntryAliases").value);
  const id = $("dictEntryId").value, existing = category.entries.find(item => item.id === id);
  if (!name) { $("dictEntryError").textContent = "名称を入力してください。"; return; }
  const collision = checkCollision(category, name, aliases, id);
  if (collision) { $("dictEntryError").textContent = `「${collision}」と重複しています。`; return; }
  const coverUrlTemplate = category.id === "hardware" ? $("dictEntryCoverUrl").value.trim() : (existing?.coverUrlTemplate || "");
  let lookupConfig = existing?.lookupConfig || {};
  if (category.id === "hardware") {
    try { lookupConfig = JSON.parse($("dictEntryLookupConfig").value || "{}"); if (!lookupConfig || Array.isArray(lookupConfig) || typeof lookupConfig !== "object") throw new Error(); }
    catch (_) { $("dictEntryError").textContent = "lookupConfig はJSONオブジェクトで入力してください。"; return; }
    if (coverUrlTemplate && !/^https?:\/\//i.test(coverUrlTemplate)) { $("dictEntryError").textContent = "画像URLは http:// または https:// から始めてください。"; return; }
  }
  const parentId = category.id === "series" ? $("dictEntryParent").value : (existing?.parentId || "");
  if (isRegion && !$("dictEntryCoverRegionCode").value.trim()) { $("dictEntryError").textContent = "画像取得用コードを入力してください。"; return; }
  if (category.id === "series" && parentId && parentId === id) { $("dictEntryError").textContent = "自分自身を親シリーズにはできません。"; return; }
  if (existing) {
    const oldSnapshot = { ...existing, aliases: [...(existing.aliases || [])] };
    if (existing.name !== name) replaceEntryReferences(category, oldSnapshot, name);
    existing.name = name; existing.aliases = aliases;
    if (category.id === "hardware") { existing.coverUrlTemplate = coverUrlTemplate; existing.lookupConfig = lookupConfig; delete existing.lookupType; delete existing.titleDataUrls; delete existing.codeConfig; }
    if (isRegion) { existing.aliases = []; existing.coverRegionCode = $("dictEntryCoverRegionCode").value.trim().toUpperCase(); delete existing.regionCode; }
    if (category.id === "maker") existing.makerCode = $("dictEntryMakerCode").value.trim().toUpperCase().replace(/[^A-Z0-9]/g, "");
    if (category.id === "series") existing.parentId = parentId;
  } else {
    const item = { id: makeId("entry"), name, aliases, ...(category.id === "hardware" ? { coverUrlTemplate, lookupConfig } : {}), ...(category.id === "series" ? { parentId } : {}), ...(isRegion ? { coverRegionCode: $("dictEntryCoverRegionCode").value.trim().toUpperCase() } : {}), ...(category.id === "maker" ? { makerCode: $("dictEntryMakerCode").value.trim().toUpperCase().replace(/[^A-Z0-9]/g, "") } : {}) };
    category.entries.push(item);
  }
  if (!await persistDictionaries() || !await persist()) return;
  hideDictionaryEntryEditor(); renderDictionaryCategories(); renderRegionOptions(); updateDatalists(); showToast(existing ? "辞書項目を更新しました" : "辞書項目を追加しました");
});
$("addDictionaryCategory").addEventListener("click", async () => {
  const name = $("newDictionaryCategory").value.trim(); if (!name) { showToast("追加する辞書の種類名を入力してください"); return; }
  if (dictionaries.categories.some(category => normalizeName(category.name) === normalizeName(name))) { showToast("同じ名前の辞書がすでにあります"); return; }
  const category = { id: makeId("category"), name, binding: null, multiple: false, required: false, builtIn: false, entries: [] };
  dictionaries.categories.push(category); activeDictionaryCategoryId = category.id; $("newDictionaryCategory").value = "";
  if (await persistDictionaries()) { renderDictionaryCategories(); showToast(`「${name}」辞書を追加しました`); }
});
$("newDictionaryCategory").addEventListener("keydown", event => { if (event.key === "Enter") { event.preventDefault(); $("addDictionaryCategory").click(); } });
$("renameDictionaryCategory").addEventListener("click", async () => {
  const category = currentDictionaryCategory(); if (!category || category.builtIn) return;
  const name = prompt("新しい辞書の種類名を入力してください", category.name); if (name === null) return;
  const trimmed = name.trim(); if (!trimmed) { showToast("辞書の種類名は空にできません"); return; }
  if (dictionaries.categories.some(other => other.id !== category.id && normalizeName(other.name) === normalizeName(trimmed))) { showToast("同じ名前の辞書がすでにあります"); return; }
  category.name = trimmed;
  if (await persistDictionaries()) { renderDictionaryCategories(); showToast("辞書の種類名を変更しました"); }
});
$("deleteDictionaryCategory").addEventListener("click", async () => {
  const category = currentDictionaryCategory(); if (!category || category.builtIn) return;
  const message = `「${category.name}」辞書を削除しますか？\n登録項目 ${category.entries.length}件も削除されます。この種類はゲーム登録フォームには紐づいていません。`;
  if (!confirm(message)) return;
  dictionaries.categories = dictionaries.categories.filter(other => other.id !== category.id); activeDictionaryCategoryId = "hardware";
  if (await persistDictionaries()) { renderDictionaryCategories(); showToast("辞書の種類を削除しました"); }
});
function openDictionaryDelete(category, item) {
  pendingDictionaryDelete = { categoryId: category.id, entryId: item.id };
  const uses = entryUseCount(category, item);
  $("dictDeleteMessage").textContent = `「${item.name}」を削除します。${category.binding ? `現在、${uses}件のゲームで参照されています。` : ""}どの方法で削除するか選んでください。`;
  $("deleteDictAndReferences").hidden = !category.binding || uses === 0;
  $("dictDeleteDialog").showModal();
}
function closeDictionaryDelete() { pendingDictionaryDelete = null; $("dictDeleteDialog").close(); }
$("cancelDictDelete").addEventListener("click", closeDictionaryDelete);
$("cancelDictDeleteTop").addEventListener("click", closeDictionaryDelete);
$("deleteDictOnly").addEventListener("click", async () => performDictionaryDelete(false));
$("deleteDictAndReferences").addEventListener("click", async () => performDictionaryDelete(true));
async function performDictionaryDelete(removeReferences) {
  if (!pendingDictionaryDelete) return;
  const category = getCategory(pendingDictionaryDelete.categoryId); const item = category?.entries.find(e => e.id === pendingDictionaryDelete.entryId);
  if (!category || !item) { closeDictionaryDelete(); return; }
  const snapshot = { ...item, aliases: [...item.aliases] };
  if (removeReferences) replaceEntryReferences(category, snapshot, null);
  category.entries = category.entries.filter(e => e.id !== item.id);
  if (!await persistDictionaries()) return;
  if (removeReferences && !await persist()) return;
  closeDictionaryDelete(); renderDictionaryCategories(); render(); showToast(removeReferences ? "辞書項目とゲーム側の関連値を削除しました" : "辞書項目を削除しました。ゲーム側の値は残しています");
}

// Display settings for collection cards and detail panels.
function applyTheme(theme = "system") {
  const root = document.documentElement;
  root.dataset.theme = ["light", "dark"].includes(theme) ? theme : "system";
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.content = theme === "light" ? "#f5f6f8" : theme === "dark" ? "#111315" : ((window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches) ? "#111315" : "#f5f6f8");
}

function renderDisplaySettings() {
  applyTheme(displaySettings.theme || "system");
  const fields = new Set(displaySettings.fields || DEFAULT_DISPLAY_SETTINGS.fields);
  $("displayFields")?.querySelectorAll('input[type="checkbox"]').forEach(input => { input.checked = fields.has(input.value); });
  if ($("dimClearedGames")) $("dimClearedGames").checked = displaySettings.dimCleared !== false;
  if ($("coverBorderSetting")) $("coverBorderSetting").checked = displaySettings.coverBorder !== false;
  if ($("coverRoundedSetting")) $("coverRoundedSetting").checked = displaySettings.coverRounded !== false;
  if ($("themeSetting")) $("themeSetting").value = ["system", "light", "dark"].includes(displaySettings.theme) ? displaySettings.theme : "system";
}
$("saveDisplaySettings").addEventListener("click", async () => {
  displaySettings = { fields: [...$("displayFields").querySelectorAll('input[type="checkbox"]')].filter(input => input.checked).map(input => input.value), dimCleared: $("dimClearedGames").checked, coverBorder: $("coverBorderSetting").checked, coverRounded: $("coverRoundedSetting").checked };
  displaySettings.theme = $("themeSetting")?.value || "system";
  applyTheme(displaySettings.theme);
  const ok = await writeStored(DISPLAY_SETTINGS_KEY, displaySettings);
  render(); $("dataMessage").textContent = ok ? "表示設定を保存しました。" : "表示設定を保存できませんでした。";
  showToast(ok ? "表示設定を保存しました" : "保存に失敗しました");
});

// Settings and CSV / JSON data tools
$("settingsBtn").addEventListener("click", () => $("settingsDialog").showModal());
$("closeSettings").addEventListener("click", () => $("settingsDialog").close());
$("closeSettingsBottom").addEventListener("click", () => $("settingsDialog").close());
function download(name, content, type) {
  const blob = new Blob([content], { type }); const url = URL.createObjectURL(blob); const anchor = document.createElement("a"); anchor.href = url; anchor.download = name; anchor.click(); setTimeout(() => URL.revokeObjectURL(url), 1500);
}
function askExportFilename(defaultBase, extension) {
  const entered = prompt(`出力するファイル名を入力してください（${extension} は自動で付きます）。`, defaultBase);
  if (entered === null) return null;
  let base = entered.trim().replace(/\.(csv|yuzo|rshelf|json)$/i, "").replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_").replace(/[. ]+$/g, "");
  if (!base) base = defaultBase;
  return `${base}${extension}`;
}
function csvCell(value) { let text = String(value ?? ""); if (/^[=+\-@]/.test(text)) text = "'" + text; return '"' + text.replace(/"/g, '""') + '"'; }
function csvText(rows) { return "\ufeff" + rows.map(row => row.map(csvCell).join(",")).join("\r\n"); }
$("exportCsv").addEventListener("click", () => {
  const headers = ["title", "platform", "publisher", "editions", "codes", "region", "series", "genres", "tags", "notes", "clearStatus", "releaseDate", "preorder", "coverIncluded", "id"];
  const rows = [headers, ...games.map(game => [game.title, game.platform, game.publisher, (game.editions || []).join("|"), JSON.stringify(game.codes || {}), game.region || "", game.series, (game.genres || []).join("|"), (game.tags || []).join("|"), game.notes, game.clearStatus || "unplayed", game.releaseDate || "", game.preorder ? "yes" : "no", game.cover ? "yes" : "no", game.id])];
  const filename = askExportFilename("yuuzo-games", ".csv"); if (!filename) return;
  download(filename, csvText(rows), "text/csv;charset=utf-8"); $("dataMessage").textContent = `ゲームCSVを書き出しました（${filename}）。画像本体は含まれません。`;
});
function exportDictionaryCsv() {
  const rows = [["category", "name", "aliases", "coverUrlTemplate", "lookupConfig", "coverRegionCode", "makerCode", "parentName"]];
  dictionaries.categories.forEach(category => {
    if (!category.entries.length) rows.push([category.name, "", "", "", "", "", "", ""]);
    category.entries.forEach(item => {
      const parent = category.id === "series" ? category.entries.find(entry => entry.id === item.parentId) : null;
      rows.push([category.name, item.name, category.id === "region" ? "" : (item.aliases || []).join("|"), item.coverUrlTemplate || "", category.id === "hardware" ? JSON.stringify(item.lookupConfig || {}) : "", item.coverRegionCode || "", item.makerCode || "", parent?.name || ""]);
    });
  });
  const filename = askExportFilename("yuuzo-dictionaries", ".csv"); if (!filename) return;
  download(filename, csvText(rows), "text/csv;charset=utf-8"); $("dataMessage").textContent = `辞書CSVを書き出しました（${filename}）。`;
}
$("exportDictionaryCsv").addEventListener("click", exportDictionaryCsv);
function parseCsv(text) {
  text = text.replace(/^\ufeff/, ""); const rows = []; let row = [], cell = "", quoted = false;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (quoted) { if (char === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (char === '"') quoted = false; else cell += char; }
    else if (char === '"') quoted = true;
    else if (char === ",") { row.push(cell); cell = ""; }
    else if (char === "\n") { row.push(cell.replace(/\r$/, "")); rows.push(row); row = []; cell = ""; }
    else cell += char;
  }
  if (cell.length || row.length) { row.push(cell.replace(/\r$/, "")); rows.push(row); }
  return rows;
}
$("importCsv").addEventListener("change", async event => {
  const file = event.target.files?.[0]; if (!file) return;
  try {
    const rows = parseCsv(await file.text()); if (rows.length < 2) throw new Error("empty");
    const headers = rows.shift().map(x => x.trim()); const idx = key => headers.indexOf(key); let added = 0;
    for (const row of rows) {
      const title = row[idx("title")]?.trim(), platform = row[idx("platform")]?.trim(); if (!title || !platform) continue;
      let codes = {}; try { codes = JSON.parse(row[idx("codes")] || "{}"); } catch (_) { /* Keep empty codes for malformed CSV cells. */ }
      const item = canonicalizeGame({ id: makeId("game"), title, platform, publisher: row[idx("publisher")] || "", region: (idx("region") >= 0 ? row[idx("region")] : row[idx("language")]) || "", editions: (row[idx("editions")] || "").split("|").filter(Boolean), codes, series: row[idx("series")] || "", genres: (row[idx("genres")] || "").split("|").filter(Boolean), tags: (row[idx("tags")] || "").split("|").filter(Boolean), notes: row[idx("notes")] || "", clearStatus: row[idx("clearStatus")] === "cleared" ? "cleared" : "unplayed", releaseDate: row[idx("releaseDate")] || "", preorder: ["yes", "true", "1"].includes(String(row[idx("preorder")] || "").toLowerCase()), cover: "", createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() }, true);
      games.push(item); added++;
    }
    await persistDictionaries(); await persist(); $("dataMessage").textContent = `${added}件を追加しました。CSVからは画像を復元できません。`; showToast(`${added}件を読み込みました`);
  } catch (_) { $("dataMessage").textContent = "ゲームCSVを読み込めませんでした。列名と形式を確認してください。"; }
  event.target.value = "";
});
function findOrCreateCategoryByName(name) {
  if (normalizeName(name) === normalizeName("言語")) return getCategory("region");
  let category = dictionaries.categories.find(c => normalizeName(c.name) === normalizeName(name));
  if (!category) { category = { id: makeId("category"), name: String(name).trim(), binding: null, multiple: false, required: false, builtIn: false, entries: [] }; dictionaries.categories.push(category); }
  return category;
}
$("importDictionaryCsv").addEventListener("change", async event => {
  const file = event.target.files?.[0]; if (!file) return;
  try {
    const rows = parseCsv(await file.text()); if (rows.length < 2) throw new Error("empty");
    const headers = rows.shift().map(x => x.trim()), idx = key => headers.indexOf(key);
    if (idx("category") < 0 || idx("name") < 0) throw new Error("columns");
    let added = 0, merged = 0, skipped = 0;
    for (const row of rows) {
      const categoryName = (row[idx("category")] || "").trim(); if (!categoryName) continue;
      const category = findOrCreateCategoryByName(categoryName);
      const rawName = (row[idx("name")] || "").trim();
      const name = category.id === "region" && idx("regionCode") >= 0 && row[idx("regionCode")] ? row[idx("regionCode")].trim() : rawName;
      if (!name) continue;
      const aliases = category.id === "region" ? [] : unique((idx("aliases") >= 0 ? row[idx("aliases")] || "" : "").split("|").map(x => x.trim()).filter(Boolean));
      let existing = category.entries.find(item => normalizeName(item.name) === normalizeName(name));
      let config = {};
      if (category.id === "hardware") {
        try { config = JSON.parse((idx("lookupConfig") >= 0 ? row[idx("lookupConfig")] : "") || "{}"); } catch (_) { config = {}; }
        if (!config.codeTemplate && idx("codeConfig") >= 0 && row[idx("codeConfig")]) { try { config.codeTemplate = JSON.parse(row[idx("codeConfig")]).template || ""; } catch (_) {} }
        if (!config.steps && idx("lookupType") >= 0 && idx("titleDataUrls") >= 0 && row[idx("titleDataUrls")]) {
          const urls = row[idx("titleDataUrls")].split("|").filter(Boolean);
          if (row[idx("lookupType")] === "code-title-image") config.steps = [{ op: "extract", from: "input.code", pattern: "(?:AGB[- ]?)?([A-Z0-9]{4})", groups: { gameCode: 1 } }, { op: "fetch", url: urls[0], response: "json", as: "database" }, { op: "lookup", from: "database", key: "${gameCode}", as: "record", region: "${region}" }, { op: "assign", target: "title", paths: ["record.title", "record.name", "record"] }, { op: "assign", target: "imageKey", paths: ["record.imageKey", "record.title", "record.name", "title"] }];
          if (row[idx("lookupType")] === "emulator-db-id") { const prefixPattern = config.consolePath === "gc" ? "DOL-([A-Z0-9]{4})" : "RVL-[A-Z0-9]([A-Z0-9]{4})"; config.extensions ||= ["png", "jpg"]; config.steps = [{ op: "fetch", urls, response: "text", as: "source", combine: true }, { op: "parseDat", from: "source", as: "records" }, { op: "resolveGameId", from: "records", target: "gameId", prefixPattern, titleSource: "input.title", codeSource: "input.code", makerCodeSource: "input.makerCode", regionSource: "input.region", regionMap: { JPN: "J", USA: "E", EUR: "P" } }]; }
          if (row[idx("lookupType")] === "serial-image") config.steps = [{ op: "extract", from: "input.code", pattern: "([A-Z]{4})-?([0-9]{5})", groups: { serialPrefix: 1, serialNumber: 2 } }, { op: "set", target: "serial", value: "${serialPrefix}-${serialNumber}" }];
        }
      }
      if (existing) {
        if (category.id !== "region") { const proposed = unique([...(existing.aliases || []), ...aliases]); if (checkCollision(category, existing.name, proposed, existing.id)) { skipped++; continue; } existing.aliases = proposed; }
        if (category.id === "region") { existing.aliases = []; existing.coverRegionCode = row[idx("coverRegionCode")] || existing.coverRegionCode || ""; delete existing.regionCode; }
        if (category.id === "maker") existing.makerCode = row[idx("makerCode")] || existing.makerCode || "";
        if (category.id === "hardware") { existing.coverUrlTemplate = row[idx("coverUrlTemplate")] || existing.coverUrlTemplate || ""; if (Object.keys(config).length) existing.lookupConfig = config; delete existing.lookupType; delete existing.titleDataUrls; delete existing.codeConfig; }
        merged++;
      } else {
        if (checkCollision(category, name, aliases)) { skipped++; continue; }
        const item = addEntry(category, name, aliases);
        if (category.id === "region") { item.aliases = []; item.coverRegionCode = row[idx("coverRegionCode")] || ""; }
        if (category.id === "maker") item.makerCode = row[idx("makerCode")] || "";
        if (category.id === "hardware") { item.coverUrlTemplate = row[idx("coverUrlTemplate")] || ""; item.lookupConfig = config; }
        added++;
      }
    }
    const seriesCategory = getCategory("series");
    if (seriesCategory && idx("parentName") >= 0) for (const row of rows) {
      if (normalizeName(row[idx("category")] || "") !== normalizeName(seriesCategory.name)) continue;
      const child = resolveEntry(seriesCategory, (row[idx("name")] || "").trim()), parent = resolveEntry(seriesCategory, (row[idx("parentName")] || "").trim());
      if (child) child.parentId = parent && parent.id !== child.id ? parent.id : "";
    }
    await persistDictionaries(); await persist(); renderDictionaryCategories(); renderRegionOptions(); updateDatalists();
    $("dataMessage").textContent = `辞書CSVを読み込みました。新規 ${added}件、統合 ${merged}件、重複スキップ ${skipped}件。旧CSVの廃止列も可能な範囲で移行しました。`;
    showToast(`辞書項目を${added + merged}件反映しました`);
  } catch (_) { $("dataMessage").textContent = "辞書CSVを読み込めませんでした。category・name・lookupConfigの形式を確認してください。"; }
  event.target.value = "";
});

$("backupJson").addEventListener("click", async () => {
  // Export a complete snapshot of every persisted app data/settings key.
  const collectionView = { sort: $("sortSelect")?.value || "title-asc" };
  const legacyCoverTemplates = await readStored(COVER_TEMPLATES_KEY, coverTemplates);
  const snapshot = {
    format: "retro-shelf-complete-backup-v6",
    exportedAt: new Date().toISOString(),
    games, dictionaries, displaySettings,
    collectionView,
    coverTemplates: Array.isArray(legacyCoverTemplates) ? legacyCoverTemplates : coverTemplates
  };
  const filename = askExportFilename("yuuzo-backup", ".yuzo"); if (!filename) return;
  download(filename, JSON.stringify(snapshot, null, 2), "application/json");
  $("dataMessage").textContent = `ゲーム情報・ジャケット画像・全マスタ辞書・URLテンプレート・表示設定を含む完全バックアップを書き出しました（${filename}）。検索語と絞り込み状態は含みません。`;
});
$("restoreBackup").addEventListener("change", async event => {
  const file = event.target.files?.[0]; if (!file) return;
  try {
    const snapshot = JSON.parse(await file.text());
    if (!snapshot || !Array.isArray(snapshot.games) || !snapshot.dictionaries || !Array.isArray(snapshot.dictionaries.categories)) {
      throw new Error("このファイルは遊蔵の完全バックアップとして認識できません。ゲーム情報・辞書が含まれているか確認してください。");
    }
    if (!confirm(`「${file.name}」から復元しますか？\n\n現在のゲーム情報・辞書・表示設定はバックアップの内容に置き換わります。復元後に元へ戻すには、現在のデータのバックアップが必要です。`)) return;
    const nextDictionaries = normalizeDictionaries(snapshot.dictionaries);
    const currentDictionaries = dictionaries;
    dictionaries = nextDictionaries;
    let nextGames;
    try { nextGames = snapshot.games.map(game => canonicalizeGame({ ...game }, false)); }
    finally { dictionaries = currentDictionaries; }
    const rawSettings = snapshot.displaySettings && typeof snapshot.displaySettings === "object" ? snapshot.displaySettings : DEFAULT_DISPLAY_SETTINGS;
    const allowedFields = ["title","platform","publisher","editions","codes","series","region","genres","tags","clearStatus","notes"];
    const nextDisplaySettings = {
      fields: (Array.isArray(rawSettings.fields) ? rawSettings.fields : DEFAULT_DISPLAY_SETTINGS.fields).map(value => value === "language" ? "region" : value).filter(value => allowedFields.includes(value)),
      dimCleared: rawSettings.dimCleared !== false,
      coverBorder: rawSettings.coverBorder !== false,
      coverRounded: rawSettings.coverRounded !== false,
      theme: ["system","light","dark"].includes(rawSettings.theme) ? rawSettings.theme : "system"
    };
    const view = snapshot.collectionView && typeof snapshot.collectionView === "object" ? snapshot.collectionView : {};
    const validSorts = ["title-asc","title-desc","platform","series","release-asc","release-desc","recent","updated"];
    const nextView = { sort: validSorts.includes(view.sort) ? view.sort : "title-asc" };
    const nextTemplates = Array.isArray(snapshot.coverTemplates) ? snapshot.coverTemplates.map(item => ({ platform: String(item.platform || ""), url: String(item.url || "") })).filter(item => item.platform && item.url) : [];
    const before = {
      games: await readStored(DB_KEY, games), dictionaries: await readStored(DICTIONARY_KEY, dictionaries),
      display: await readStored(DISPLAY_SETTINGS_KEY, displaySettings), view: await readStored(COLLECTION_VIEW_KEY, { sort: $("sortSelect").value }),
      templates: await readStored(COVER_TEMPLATES_KEY, coverTemplates)
    };
    const writes = [
      [DB_KEY, nextGames], [DICTIONARY_KEY, nextDictionaries], [DISPLAY_SETTINGS_KEY, nextDisplaySettings],
      [COLLECTION_VIEW_KEY, nextView], [COVER_TEMPLATES_KEY, nextTemplates]
    ];
    for (const [key, value] of writes) {
      if (!await writeStored(key, value)) {
        for (const [rollbackKey, rollbackValue] of [[DB_KEY,before.games],[DICTIONARY_KEY,before.dictionaries],[DISPLAY_SETTINGS_KEY,before.display],[COLLECTION_VIEW_KEY,before.view],[COVER_TEMPLATES_KEY,before.templates]]) await writeStored(rollbackKey, rollbackValue);
        throw new Error("保存領域への書き込みに失敗しました。復元を中止し、保存領域を確認してください。");
      }
    }
    games = nextGames; dictionaries = nextDictionaries; displaySettings = nextDisplaySettings; coverTemplates = nextTemplates;
    activeFilters = { title: [], platform: [], publisher: [], edition: [], code: [], seriesParent: [], seriesChild: [], genre: [], releaseDate: [], clearStatus: [], preorder: [] };
    $("searchInput").value = ""; $("sortSelect").value = nextView.sort;
    renderDisplaySettings(); updateDatalists(); renderDictionaryCategories(); render();
    $("dataMessage").textContent = `完全バックアップを復元しました（ゲーム ${games.length}件）。`;
    showToast(`完全バックアップを復元しました（${games.length}件）`);
  } catch (error) {
    $("dataMessage").textContent = error.message || "バックアップを復元できませんでした。ファイル形式を確認してください。";
  } finally { event.target.value = ""; }
});
async function loadBundledDictionaryCsv() {
  const response = await fetch("./yuzo_dictionary_cover_settings.csv", { cache: "no-cache" });
  if (!response.ok) throw new Error(`辞書CSVを読み込めませんでした（HTTP ${response.status}）`);
  const rows = parseCsv(await response.text());
  if (rows.length < 2) throw new Error("辞書CSVに項目がありません");
  const headers = rows.shift().map(value => value.trim()), idx = key => headers.indexOf(key);
  if (idx("category") < 0 || idx("name") < 0) throw new Error("辞書CSVの列が正しくありません");
  for (const row of rows) {
    const category = findOrCreateCategoryByName((row[idx("category")] || "").trim());
    const name = (row[idx("name")] || "").trim(); if (!name) continue;
    if (category.entries.some(item => normalizeName(item.name) === normalizeName(name))) continue;
    const aliases = category.id === "region" ? [] : (row[idx("aliases")] || "").split("|").map(value => value.trim()).filter(Boolean);
    const item = addEntry(category, name, aliases);
    if (category.id === "region") { item.aliases = []; item.coverRegionCode = row[idx("coverRegionCode")] || ""; }
    if (category.id === "maker") item.makerCode = row[idx("makerCode")] || "";
    if (category.id === "hardware") {
      item.coverUrlTemplate = row[idx("coverUrlTemplate")] || "";
      try { item.lookupConfig = JSON.parse(row[idx("lookupConfig")] || "{}"); } catch (_) { throw new Error(`${name} のlookupConfig JSONが不正です`); }
    }
  }
  const series = getCategory("series");
  if (series && idx("parentName") >= 0) for (const row of rows) {
    if (normalizeName(row[idx("category")] || "") !== normalizeName(series.name)) continue;
    const child = resolveEntry(series, row[idx("name")] || ""), parent = resolveEntry(series, row[idx("parentName")] || "");
    if (child) child.parentId = parent && parent.id !== child.id ? parent.id : "";
  }
}
if ("serviceWorker" in navigator && location.protocol.startsWith("http")) navigator.serviceWorker.register("./sw.js").catch(() => {});
(async function initialize() {
  games = await loadGames();
  const storedView = await readStored(COLLECTION_VIEW_KEY, null);
  // Search and filter choices are temporary and always reset at launch; keep sort only.
  $("searchInput").value = "";
  activeFilters = { title: [], platform: [], publisher: [], edition: [], code: [], seriesParent: [], seriesChild: [], genre: [], releaseDate: [], clearStatus: [], preorder: [] };
  if (storedView && typeof storedView === "object" && ["title-asc", "title-desc", "platform", "series", "release-asc", "release-desc", "recent", "updated"].includes(storedView.sort)) $("sortSelect").value = storedView.sort;
  await writeStored(COLLECTION_VIEW_KEY, { sort: $("sortSelect").value || "title-asc" });
  const storedDictionaries = await readStored(DICTIONARY_KEY, null);
  dictionaries = normalizeDictionaries(storedDictionaries);
  if (storedDictionaries === null) {
    try { await loadBundledDictionaryCsv(); await persistDictionaries(); }
    catch (error) { console.warn("Bundled dictionary CSV could not be loaded:", error); }
  }
  renderRegionOptions();
  const storedTemplates = await readStored(COVER_TEMPLATES_KEY, null);
  coverTemplates = Array.isArray(storedTemplates) ? storedTemplates.map(item => ({ platform: String(item.platform || ""), url: String(item.url || "") })).filter(item => item.platform && item.url) : [];
  const hardwareCategory = getCategory("hardware");
  // Clear legacy global templates. Users configure cover URL templates per hardware themselves.
  if (storedTemplates === null || coverTemplates.length) {
    await writeStored(COVER_TEMPLATES_KEY, []);
  }
  const storedDisplay = await readStored(DISPLAY_SETTINGS_KEY, null);
  if (storedDisplay && Array.isArray(storedDisplay.fields)) displaySettings = { fields: storedDisplay.fields.map(x => x === "language" ? "region" : x).filter(x => ["title","platform","publisher","editions","codes","series","region","genres","tags","clearStatus","notes"].includes(x)), dimCleared: storedDisplay.dimCleared !== false, coverBorder: storedDisplay.coverBorder !== false, coverRounded: storedDisplay.coverRounded !== false, theme: ["system","light","dark"].includes(storedDisplay.theme) ? storedDisplay.theme : "system" };
  renderDisplaySettings();
  try { mergeLegacySeriesAliases(JSON.parse(localStorage.getItem("retro-shelf-series-aliases") || "{}")); } catch (_) { /* No legacy series alias data. */ }
  games.forEach(game => canonicalizeGame(game, true));
  const dictionariesSaved = await persistDictionaries();
  if (dictionariesSaved) { try { localStorage.removeItem("retro-shelf-series-aliases"); } catch (_) { /* Optional legacy migration cleanup. */ } }
  await persist();
})();
