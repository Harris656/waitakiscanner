// Pallet Scanner Lite: batch scanning on Android, as an installable web app.
// Scan GS1-128 cartons (scanner acting as a keyboard, or the camera), total the weight,
// compare it with the target for the chosen product and dryer, then email a summary.
// Everything is saved on the device (localStorage), so it works with no network.
"use strict";

const APP_VERSION = "1.6.0";
const KEYS = {
  settings: "psl.settings",
  batch: "psl.batch",      // the batch being scanned
  history: "psl.history",  // finished batches, newest first
  counts: "psl.counts",    // {product: finished batches}, for sorting the product list
};
const HISTORY_LIMIT = 200;
const MAX_MANUAL_WEIGHT = 10000;

const $ = (id) => document.getElementById(id);

// ------------------------------------------------------------------ small helpers
const clone = (value) => JSON.parse(JSON.stringify(value));
const nowIso = () => new Date().toISOString();
const makeId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
// Shifts the decimal point in text ("12.345e2" is exactly 1234.5), so 12.345 rounds to
// 12.35 as people expect; 12.345 * 100 would be 1234.4999… and round down.
const round2 = (n) => Number(Math.round(Number(`${n}e2`)) + "e-2");
const sameName = (a, b) => a.trim().toLowerCase() === b.trim().toLowerCase();

const fmtKg = (n) => n.toLocaleString("en-NZ", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const fmtNum = (n) => n.toLocaleString("en-NZ", { maximumFractionDigits: 6 });
const fmtTime = (iso) => new Date(iso).toLocaleTimeString("en-NZ", { hour: "2-digit", minute: "2-digit" });
const fmtDateTime = (iso) => new Date(iso).toLocaleString("en-NZ", {
  day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit",
});
const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** Build an element: el("p", {class: "hint"}, "text", childNode). */
function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value === false || value === null || value === undefined) continue;
    if (key === "class") node.className = value;
    else if (key.startsWith("on")) node.addEventListener(key.slice(2), value);
    else if (value === true) node.setAttribute(key, "");
    else node.setAttribute(key, value);
  }
  for (const child of children.flat()) {
    if (child === null || child === undefined || child === false) continue;
    node.append(typeof child === "number" ? String(child) : child);
  }
  return node;
}

function field(label, input, hint) {
  return el("label", { class: "field" }, el("span", {}, label), input,
    hint ? el("small", { class: "hint" }, hint) : null);
}

// ------------------------------------------------------------------ saving on the device
function load(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

function save(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    showMessage("Couldn't save on this device. The device may be full: free up some " +
      "space, then try again.");
    return false;
  }
}

function loadSettings() {
  const base = { ...clone(DEFAULT_SETTINGS), deviceName: "", theme: "dark", lastProduct: "", lastDryer: "",
    lastMe: "", lastEd: "" };
  return { ...base, ...(load(KEYS.settings, null) || {}) };
}

const newBatch = () => ({ id: makeId(), startedAt: nowIso(), scans: [], removed: [] });

const state = {
  settings: loadSettings(),
  batch: load(KEYS.batch, null) || newBatch(),
  history: load(KEYS.history, []),
  counts: load(KEYS.counts, {}),
  removeMode: false,
  freshId: null, // the carton just scanned, highlighted for a moment
};

const saveSettings = () => save(KEYS.settings, state.settings);
const saveBatch = () => save(KEYS.batch, state.batch);

// ------------------------------------------------------------------ products, dryers, target
const findProduct = (name) => state.settings.products.find((p) => p.name === name);
const findDryer = (name) => state.settings.dryers.find((d) => d.name === name);

/** Product names, most finished batches first; ties in alphabetical order. */
function sortedProducts() {
  return state.settings.products.map((p) => p.name).sort((a, b) =>
    (state.counts[b] || 0) - (state.counts[a] || 0) || a.localeCompare(b, "en-NZ", { sensitivity: "base" }));
}

/** Products that can be made in this dryer (all of them if it isn't limited). */
function productsForDryer(dryerName) {
  const products = sortedProducts();
  const limitedTo = findDryer(dryerName)?.products || [];
  if (limitedTo.length) {
    const allowed = products.filter((name) => limitedTo.includes(name));
    if (allowed.length) return allowed;
  }
  return products;
}

function currentSelection() {
  const product = findProduct(state.settings.lastProduct);
  const dryer = findDryer(state.settings.lastDryer);
  const target = product && dryer ? calculateTargetWeight(product.weight, dryer.multiplier) : null;
  return { product, dryer, target };
}

const batchTotal = (scans) => round2(scans.reduce((sum, s) => sum + s.weight, 0));

/** Under / ok / over, with a plain-English explanation. Same rules as the desktop program. */
function batchStatus(total, target, allowance) {
  if (!target || target <= 0) {
    return { key: "invalid", text: "No target", detail: "Choose a dryer and product to get a target weight." };
  }
  if (total < target) {
    return { key: "under", text: "Underweight", detail: `${fmtKg(target - total)} kg to go to reach ${fmtNum(target)} kg` };
  }
  const over = total - target;
  if (over > allowance) {
    return { key: "over", text: "Overweight",
      detail: `${fmtKg(over)} kg over the ${fmtNum(target)} kg target. Allowance is ${fmtNum(allowance)} kg.` };
  }
  let detail = `${fmtNum(target)} kg target reached`;
  if (over >= 0.005) detail += `, ${fmtKg(over)} kg over (allowance ${fmtNum(allowance)} kg)`;
  return { key: "ok", text: "Target reached", detail };
}

// ------------------------------------------------------------------ messages and sounds
let messageTimer = null;
let audioContext = null;

function showMessage(text, error = true) {
  const box = $("message");
  box.textContent = text;
  box.className = "message " + (error ? "error" : "ok");
  if (error) feedback(false);
  clearTimeout(messageTimer);
  messageTimer = setTimeout(clearMessage, error ? 9000 : 6000);
}

function clearMessage() {
  clearTimeout(messageTimer);
  $("message").textContent = "";
}

/** A beep and a buzz. Errors are low and long so they're noticed on a noisy floor. */
function feedback(ok) {
  try {
    audioContext ||= new AudioContext();
    const osc = audioContext.createOscillator();
    const gain = audioContext.createGain();
    osc.type = ok ? "sine" : "square";
    osc.frequency.value = ok ? 1500 : 280;
    gain.gain.value = ok ? 0.2 : 0.12;
    osc.connect(gain).connect(audioContext.destination);
    const t = audioContext.currentTime;
    osc.start(t);
    osc.stop(t + (ok ? 0.08 : 0.4));
  } catch { /* no sound available: the vibration and message still show */ }
  navigator.vibrate?.(ok ? 40 : [150, 80, 150]);
}

// ------------------------------------------------------------------ dialogs
/**
 * Show the dialog and resolve with the value of the button pressed (null if closed with
 * Back). Buttons with `check: true` run `validate` first; if it returns a message the
 * dialog stays open and shows it. The `primary` button is also pressed by Enter.
 * focus: put the cursor in the first box. Only where typing is the point, because on
 * Android it brings up the on-screen keyboard, which can cover the dialog.
 */
function openDialog({ title, body = [], buttons, validate, focus = false }) {
  return new Promise((resolve) => {
    const dialog = $("dialog");
    const error = el("p", { class: "warning-text", hidden: true });
    $("dialog-title").textContent = title;
    $("dialog-body").replaceChildren(...body, error);
    const row = $("dialog-buttons");
    row.replaceChildren();

    const finish = (value) => {
      dialog.close();
      resolve(value);
      setTimeout(focusScan, 50);
    };
    const press = (button) => {
      if (button.check && validate) {
        const problem = validate();
        if (problem) {
          error.textContent = problem;
          error.hidden = false;
          feedback(false);
          return;
        }
      }
      finish(button.value);
    };
    let defaultButton = null;
    for (const button of buttons) {
      const node = el("button", {
        type: button.primary ? "submit" : "button",
        class: "button " + (button.class || ""),
      }, button.label);
      node.addEventListener("click", (e) => { e.preventDefault(); press(button); });
      if (button.primary) defaultButton = button;
      row.append(node);
    }
    $("dialog-form").onsubmit = (e) => {
      e.preventDefault();
      if (defaultButton) press(defaultButton);
    };
    dialog.oncancel = (e) => { e.preventDefault(); finish(null); };
    dialog.showModal();
    const firstInput = $("dialog-body").querySelector("input, textarea, select");
    if (focus && firstInput) firstInput.focus();
    else document.activeElement?.blur?.();
  });
}

async function confirmAction(title, text, okLabel, danger = false) {
  const body = (Array.isArray(text) ? text : [text]).map((t) => (typeof t === "string" ? el("p", {}, t) : t));
  const answer = await openDialog({
    title, body,
    buttons: [
      { label: "Cancel", value: false },
      { label: okLabel, value: true, primary: true, class: danger ? "danger" : "primary" },
    ],
  });
  return answer === true;
}

const dialogOpen = () => $("dialog").open;

// ------------------------------------------------------------------ screens and Back
const SCREEN_TITLES = { scan: "Pallet Scanner Lite", settings: "Settings", history: "Finished batches" };

function showScreen(name) {
  for (const screen of ["scan", "settings", "history"]) {
    $(`${screen}-screen`).hidden = screen !== name;
  }
  $("screen-title").textContent = SCREEN_TITLES[name];
  $("back-button").hidden = name === "scan";
  $("history-button").hidden = name !== "scan";
  $("settings-button").hidden = name !== "scan";
  if (name === "settings") renderSettings();
  if (name === "history") renderHistory();
  if (name === "scan") {
    setRemoveMode(false, false);
    refreshDropdowns(false);
    renderBatch();
    focusScan();
  } else {
    setRemoveMode(false, false);
  }
  window.scrollTo(0, 0);
}

// Settings, History and the camera are added to the browser history, so Android's Back
// gesture returns to scanning instead of closing the app.
function openView(view) {
  history.pushState({ view }, "");
  applyView(view);
}

function applyView(view) {
  if (view !== "camera" && cameraOpen()) stopCamera();
  if (view === "camera") return; // the camera opens itself (it needs permission first)
  const screen = view === "settings" || view === "history" ? view : "scan";
  if (!$(`${screen}-screen`).hidden) {
    focusScan(); // e.g. back from the camera: keep remove mode and the message as they were
    return;
  }
  showScreen(screen);
}

window.addEventListener("popstate", (e) => applyView(e.state?.view || "scan"));

function goBack() {
  if (history.state?.view) history.back();
  else applyView("scan");
}

// ------------------------------------------------------------------ scanning screen
function focusScan() {
  if (!$("scan-screen").hidden && !dialogOpen() && !cameraOpen()) {
    $("barcode-input").focus({ preventScroll: true });
  }
}

function updateReady() {
  const ready = $("ready-output");
  const focused = document.activeElement === $("barcode-input");
  ready.classList.toggle("not-ready", !focused);
  ready.classList.toggle("removing", focused && state.removeMode);
  ready.textContent = !focused ? "● Not ready: tap the scan box"
    : state.removeMode ? "● Ready to remove" : "● Ready";
}

function fillSelect(select, names, selected, emptyText) {
  select.replaceChildren(...(names.length ? names : [null]).map((name) =>
    name === null ? el("option", { value: "", disabled: true, selected: true }, emptyText)
      : el("option", { value: name, selected: name === selected }, name)));
}

/** Fill the dryer and product boxes, limiting products to what the dryer is used for. */
function refreshDropdowns(announce) {
  const s = state.settings;
  const dryers = s.dryers.map((d) => d.name);
  if (!dryers.includes(s.lastDryer)) s.lastDryer = dryers[0] || "";
  fillSelect($("dryer-select"), dryers, s.lastDryer, "No dryers: add one in Settings");

  const allowed = productsForDryer(s.lastDryer);
  const previous = s.lastProduct;
  if (!allowed.includes(previous)) {
    s.lastProduct = allowed[0] || "";
    if (announce && previous && s.lastProduct) {
      showMessage(allowed.length === 1
        ? `${s.lastDryer} is only used for ${s.lastProduct}, so the product was changed.`
        : `${previous} isn't made in ${s.lastDryer}, so the product was changed to ${s.lastProduct}.`, false);
    }
  }
  fillSelect($("product-select"), allowed, s.lastProduct, "No products: add one in Settings");
  saveSettings();
  renderReadout();
}

function renderReadout() {
  const { target } = currentSelection();
  const allowance = Number(state.settings.overweightTolerance) || 0;
  const total = batchTotal(state.batch.scans);
  const status = batchStatus(total, target, allowance);

  $("target-output").textContent = target ? `${fmtNum(target)} kg` : "–";
  $("readout").dataset.status = status.key;
  $("total-output").textContent = fmtKg(total);
  $("status-output").textContent = status.text;
  $("detail-output").textContent = status.detail;
  $("count-output").textContent = plural(state.batch.scans.length, "carton");

  // Bar: the fill is the total; the outlined zone runs from the target to target + allowance
  const gauge = $("gauge");
  gauge.classList.toggle("has-target", Boolean(target));
  const scale = Math.max((target || 0) + allowance * 2, total * 1.02, 1);
  const pct = (v) => `${Math.min(v / scale, 1) * 100}%`;
  $("gauge-fill").style.width = pct(total);
  if (target) {
    $("gauge-zone").style.left = pct(target);
    $("gauge-zone").style.width = `calc(${pct(target + allowance)} - ${pct(target)})`;
    $("gauge-mark").style.left = pct(target);
    $("gauge-mark").classList.toggle("near-end", target / scale > 0.85);
    $("gauge-label").textContent = `${fmtNum(target)} kg`;
  }
}

function renderBatch() {
  const list = $("scan-list");
  const scans = state.batch.scans;
  const rows = [];
  for (let i = scans.length - 1; i >= 0; i--) { // newest at the top
    const scan = scans[i];
    rows.push(el("li", {
      class: scan.id === state.freshId ? "fresh" : null,
      onclick: () => askRemoveScan(scan.id),
    },
    el("span", { class: "num" }, `${i + 1}.`),
    el("span", { class: "weight" }, `${fmtKg(scan.weight)} kg`),
    el("span", { class: "time" }, fmtTime(scan.at)),
    idsLine(scan),
    el("span", { class: "code" }, scan.barcode ? GS1.display(scan.barcode) : "Entered by hand")));
  }
  list.replaceChildren(...rows);
  $("empty-list").hidden = scans.length > 0;
  renderRunningTotals();
  renderReadout();
}

/** Totals for each ME/ED combination so far. Worked out from the cartons on the list each
 *  time, so removing or clearing cartons takes them off their totals too. */
function renderRunningTotals() {
  const scans = state.batch.scans;
  $("totals-panel").hidden = scans.length === 0;
  $("running-totals").replaceChildren(scans.length
    ? totalsTable({ scans, total: batchTotal(scans) },
      { me: state.settings.lastMe.trim(), ed: state.settings.lastEd.trim() })
    : "");
}

const displayKey = (barcode) => GS1.display(barcode).trim();

/** The ME and ED numbers for a row in the cartons list, with missing ones in amber. */
function idsLine(scan) {
  const part = (label, value) => el("span", {},
    el("span", { class: "label" }, label),
    value ? value : el("span", { class: "missing" }, "none"));
  return el("span", { class: "ids" }, part("ME", scan.me), part("ED", scan.ed));
}

/** Cartons and weight for each ME/ED combination, in order (the same as the laptop PDF). */
function meEdTotals(scans) {
  const groups = new Map();
  for (const s of scans) {
    const me = s.me || "", ed = s.ed || "";
    const key = JSON.stringify([me, ed]);
    const group = groups.get(key) || { me, ed, cartons: 0, weight: 0 };
    group.cartons += 1;
    group.weight = round2(group.weight + s.weight);
    groups.set(key, group);
  }
  const order = (a, b) => a.localeCompare(b, "en-NZ", { numeric: true });
  return [...groups.values()].sort((a, b) => order(a.me, b.me) || order(a.ed, b.ed));
}

/** The ME/ED totals as a table: on the scan screen, and in the Finish and History dialogs.
 *  current: the numbers in the boxes now, whose row is marked (scan screen only). */
function totalsTable(record, current = null) {
  const cell = (text, cls) => el("td", { class: cls }, text);
  const isCurrent = (g) => current && g.me === current.me && g.ed === current.ed;
  const rows = meEdTotals(record.scans).map((g) => el("tr", { class: isCurrent(g) ? "current" : null },
    cell(g.me || "–"), cell(g.ed || "–"), cell(String(g.cartons), "n"), cell(`${fmtKg(g.weight)} kg`, "n")));
  return el("table", { class: "totals-table" },
    el("thead", {}, el("tr", {}, el("th", {}, "ME number"), el("th", {}, "ED number"),
      el("th", { class: "n" }, "Cartons"), el("th", { class: "n" }, "Weight"))),
    el("tbody", {}, rows),
    el("tfoot", {}, el("tr", {}, cell("Total"), cell(""), cell(String(record.scans.length), "n"),
      cell(`${fmtKg(record.total)} kg`, "n"))));
}

/**
 * Deal with one scanned barcode. Returns {kind, text} so the camera screen can show it.
 * quiet: from the camera, where a label's other barcodes (no weight in them) are
 * skipped without an error beep.
 */
function handleBarcode(raw, { quiet = false } = {}) {
  const barcode = raw.trim();
  if (!barcode) return null;
  if (state.removeMode) return removeByBarcode(barcode);

  if (/^PAL\d{23}$/.test(displayKey(barcode))) {
    return fail("That's a pallet label. The Lite app can't add whole pallets: scan the cartons instead.");
  }
  const weight = GS1.extractWeight(barcode);
  if (weight === null) {
    if (quiet) return { kind: "hint", text: "That barcode has no weight in it. Try the other barcode on the label." };
    return fail("Couldn't read a weight from that barcode. Scan it again or add the weight by hand.");
  }
  const key = displayKey(barcode);
  if (state.batch.scans.some((s) => s.barcode && displayKey(s.barcode) === key)) {
    return fail("Duplicate: this carton is already on the list.");
  }
  addScan(weight, barcode);
  const text = `Added a ${fmtKg(weight)} kg carton.`;
  showMessage(text, false);
  return { kind: "ok", text };
}

function fail(text) {
  showMessage(text, true);
  return { kind: "error", text };
}

function addScan(weight, barcode) {
  // The ME/ED numbers in the boxes when it's scanned, as on the laptops
  const scan = {
    id: makeId(), barcode, weight, at: nowIso(),
    me: state.settings.lastMe.trim(), ed: state.settings.lastEd.trim(),
  };
  state.batch.scans.push(scan);
  saveBatch();
  state.freshId = scan.id;
  renderBatch();
  setTimeout(() => {
    if (state.freshId === scan.id) { state.freshId = null; renderBatch(); }
  }, 2500);
}

/** Take a scan off the list. It's kept in the batch's `removed` list as a record. */
function removeScan(id) {
  const index = state.batch.scans.findIndex((s) => s.id === id);
  if (index === -1) return null;
  const [scan] = state.batch.scans.splice(index, 1);
  state.batch.removed.push({ ...scan, removedAt: nowIso() });
  saveBatch();
  renderBatch();
  return scan;
}

function removedNote(scan) {
  const left = state.batch.scans.length;
  const note = `Removed a ${fmtKg(scan.weight)} kg carton. `;
  return left ? note + `${plural(left, "carton")} left.` : note + "The list is now empty.";
}

function removeByBarcode(barcode) {
  const key = displayKey(barcode);
  const scan = state.batch.scans.find((s) => s.barcode && displayKey(s.barcode) === key);
  if (!scan) {
    return fail("That isn't on the list, so nothing was removed. To add cartons, press Done removing first.");
  }
  removeScan(scan.id);
  const text = removedNote(scan);
  if (!state.batch.scans.length) setRemoveMode(false, false);
  showMessage(text, false);
  return { kind: "ok", text };
}

async function askRemoveScan(id) {
  const scan = state.batch.scans.find((s) => s.id === id);
  if (!scan) return;
  const how = scan.barcode ? `scanned at ${fmtTime(scan.at)}` : `entered by hand at ${fmtTime(scan.at)}`;
  if (await confirmAction("Remove this carton?", `${fmtKg(scan.weight)} kg, ${how}.`, "Remove", true)) {
    removeScan(id);
    showMessage(removedNote(scan), false);
    if (!state.batch.scans.length) setRemoveMode(false, false);
  }
}

/** Remove mode: each scan takes that carton off the list. Made obvious (red) so nobody
 *  keeps scanning new cartons in it by mistake. */
function setRemoveMode(on, announce = true) {
  if (on && !state.batch.scans.length) {
    showMessage("There are no cartons on the list to remove.");
    return;
  }
  state.removeMode = on;
  $("scan-panel-root").classList.toggle("removing", on);
  $("scan-heading").textContent = on ? "Scan to remove" : "Scan barcode";
  $("remove-mode-button").textContent = on ? "Done removing" : "Remove by scanning";
  $("barcode-input").placeholder = on ? "Scan a carton to take it off the list"
    : "Scan with the scanner, or use the camera";
  if (announce) {
    if (on) showMessage("Scan each carton to take off the list. Press Done removing to go back to adding cartons.", false);
    else clearMessage();
  }
  updateReady();
  focusScan();
}

async function addWeightByHand() {
  const input = el("input", { type: "number", inputmode: "decimal", min: "0.01", max: MAX_MANUAL_WEIGHT, step: "any" });
  const answer = await openDialog({
    title: "Add weight by hand",
    focus: true,
    body: [field("Carton weight (kg)", input)],
    buttons: [{ label: "Cancel", value: null }, { label: "Add", value: "add", primary: true, class: "primary", check: true }],
    validate: () => {
      const weight = Number(input.value);
      if (!input.value || !Number.isFinite(weight) || weight < 0.01 || weight > MAX_MANUAL_WEIGHT) {
        return `Type a weight between 0.01 and ${fmtNum(MAX_MANUAL_WEIGHT)} kg.`;
      }
      return null;
    },
  });
  if (answer === "add") {
    const weight = round2(Number(input.value));
    addScan(weight, null);
    showMessage(`Added a ${fmtKg(weight)} kg carton (entered by hand).`, false);
  }
}

async function typeBarcode() {
  const input = el("input", { type: "text", autocomplete: "off", autocapitalize: "off", spellcheck: "false" });
  const answer = await openDialog({
    title: "Type a barcode",
    focus: true,
    body: [field("Barcode (the numbers under the bars)", input,
      "Type all the digits. Brackets and spaces are fine, e.g. (01)09412345678901(3102)001234")],
    buttons: [{ label: "Cancel", value: null }, { label: "Add", value: "add", primary: true, class: "primary", check: true }],
    validate: () => (input.value.trim() ? null : "Type the barcode first."),
  });
  if (answer === "add") handleBarcode(input.value.replace(/[()\s]/g, ""));
}

async function clearBatch() {
  const scans = state.batch.scans;
  if (!scans.length) {
    showMessage("There's nothing to clear: the list is already empty.");
    return;
  }
  const ok = await confirmAction("Clear this batch?", [
    `This takes all ${plural(scans.length, "carton")} (${fmtKg(batchTotal(scans))} kg) off the list.`,
    "Use this to start over after a mistake. It won't count as a finished batch.",
  ], "Clear batch", true);
  if (!ok) return;
  const at = nowIso();
  state.batch.removed.push(...scans.map((s) => ({ ...s, removedAt: at })));
  state.batch.scans = [];
  saveBatch();
  setRemoveMode(false, false);
  renderBatch();
  showMessage("The batch was cleared. Start scanning again when ready.", false);
}

// ------------------------------------------------------------------ finishing and email
// Finished batches are sent to the email service (a Google Apps Script, see config.js),
// which emails the summary with two CSVs attached. A batch is saved in History first with
// sendStatus "waiting", and sent in the background: straight away, and again whenever
// the device comes back online, until it goes through.
const RETRY_EVERY_MS = 2 * 60 * 1000;
const SEND_TIMEOUT_MS = 30 * 1000;
const emailReady = () => Boolean(EMAIL_SERVICE.url && EMAIL_SERVICE.key);

function summaryList(record) {
  const status = batchStatus(record.total, record.target, record.allowance);
  const rows = [
    ["Product", record.product || "–"],
    ["Dryer", record.dryer || "–"],
    ["Target", record.target ? `${fmtNum(record.target)} kg` : "–"],
    ["Total", `${fmtKg(record.total)} kg`],
    ["Cartons", String(record.scans.length)],
    ["Result", status.text],
  ];
  return el("dl", { class: "summary" }, rows.flatMap(([k, v]) => [el("dt", {}, k), el("dd", {}, v)]));
}

function buildRecord() {
  const { product, dryer, target } = currentSelection();
  const allowance = Number(state.settings.overweightTolerance) || 0;
  return {
    ...clone(state.batch),
    finishedAt: nowIso(),
    product: product?.name || "",
    productWeight: product?.weight ?? null,
    dryer: dryer?.name || "",
    multiplier: dryer?.multiplier ?? null,
    target,
    allowance,
    total: batchTotal(state.batch.scans),
    deviceName: state.settings.deviceName || "",
  };
}

// Power Automate picks the emails out by this subject start, so keep it as "Batch:"
function emailSubject(record) {
  const status = batchStatus(record.total, record.target, record.allowance);
  return `Batch: ${record.product || "No product"} in ${record.dryer || "no dryer"}, ` +
    `${fmtKg(record.total)} kg` + (record.target ? ` of ${fmtNum(record.target)} kg` : "") +
    ` (${status.text})`;
}

const barcodeText = (s) => (s.barcode ? GS1.display(s.barcode) : "Entered by hand");

/** Plain-text copy of the email, for email programs that don't show the formatted one. */
function emailBody(record) {
  const status = batchStatus(record.total, record.target, record.allowance);
  const lines = [
    `Product:  ${record.product || "–"}`,
    `Dryer:    ${record.dryer || "–"}` + (record.multiplier != null ? ` (multiplier ${fmtNum(record.multiplier)})` : ""),
    `Target:   ${record.target ? `${fmtNum(record.target)} kg` : "–"} (allowance ${fmtNum(record.allowance)} kg)`,
    `Total:    ${fmtKg(record.total)} kg`,
    `Result:   ${status.text}. ${status.detail}`,
    `Cartons:  ${record.scans.length}`,
    `Started:  ${fmtDateTime(record.startedAt)}`,
    `Finished: ${fmtDateTime(record.finishedAt)}`,
  ];
  if (record.deviceName) lines.push(`Device:   ${record.deviceName}`);
  lines.push("", "Source breakdown:");
  for (const g of meEdTotals(record.scans)) {
    lines.push(`  ME ${g.me || "–"}, ED ${g.ed || "–"}: ${plural(g.cartons, "carton")}, ${fmtKg(g.weight)} kg`);
  }
  lines.push("", "Cartons scanned:");
  record.scans.forEach((s, i) => {
    lines.push(`  ${i + 1}. ${fmtKg(s.weight)} kg at ${fmtTime(s.at)}, ME ${s.me || "–"}, ED ${s.ed || "–"}, ${barcodeText(s)}`);
  });
  if (record.removed?.length) {
    lines.push("", "Removed during the batch (not counted):");
    for (const s of record.removed) {
      lines.push(`  ${fmtKg(s.weight)} kg, scanned ${fmtTime(s.at)}, removed ${fmtTime(s.removedAt)}, ${barcodeText(s)}`);
    }
  }
  lines.push("", `Attached: ${csvFilename(record, "summary")} and ${csvFilename(record, "breakdown")}.`);
  return lines.join("\r\n");
}

const htmlEscape = (value) => String(value ?? "").replace(/[&<>"']/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

// Colours of the result banner, the same as the app's readout
const EMAIL_STATUS_COLOURS = {
  under: ["#E8A33D", "#1E1A14"], ok: ["#2E9E5B", "#FFFFFF"],
  over: ["#D64541", "#FFFFFF"], invalid: ["#55595F", "#FFFFFF"],
};

/** The formatted email. Simple tables with inline styles, because Outlook ignores most
 *  other HTML/CSS. Everything typed in (names, ME/ED numbers) is escaped. */
function emailHtml(record) {
  const status = batchStatus(record.total, record.target, record.allowance);
  const [bannerBg, bannerFg] = EMAIL_STATUS_COLOURS[status.key];
  const e = htmlEscape;
  const pad = "padding:6px 10px;";
  const line = "border-bottom:1px solid #D0D5DB;";
  const th = (text, right) => `<th style="${pad}${line}background:#EEF1F4;color:#333333;font-weight:600;` +
    `text-align:${right ? "right" : "left"};white-space:nowrap">${e(text)}</th>`;
  const td = (text, { right = false, bold = false, mono = false } = {}) => `<td style="${pad}${line}` +
    `text-align:${right ? "right" : "left"};${bold ? "font-weight:700;" : ""}` +
    `${mono ? "font-family:Consolas,monospace;font-size:12px;" : ""}${right ? "white-space:nowrap;" : ""}">${text}</td>`;
  const table = (head, rows) => `<table cellpadding="0" cellspacing="0" style="border-collapse:collapse;` +
    `width:100%;max-width:760px;font-size:14px;margin:0 0 8px">${head ? `<tr>${head}</tr>` : ""}${rows.join("")}</table>`;
  const heading = (text) => `<h2 style="font-size:17px;margin:22px 0 8px">${e(text)}</h2>`;
  const dash = (v) => (v ? e(v) : "–");

  const details = [
    ["Product", e(record.product || "–")],
    ["Dryer", e(record.dryer || "–") + (record.multiplier != null ? ` (multiplier ${fmtNum(record.multiplier)})` : "")],
    ["Target", record.target ? `${fmtNum(record.target)} kg (allowance ${fmtNum(record.allowance)} kg)` : "–"],
    ["Cartons", String(record.scans.length)],
    ["Started", e(fmtDateTime(record.startedAt))],
    ["Finished", e(fmtDateTime(record.finishedAt))],
  ];
  if (record.deviceName) details.push(["Device", e(record.deviceName)]);

  const groups = meEdTotals(record.scans);
  const breakdown = table(th("ME number") + th("ED number") + th("Cartons", true) + th("Weight (kg)", true), [
    ...groups.map((g) => `<tr>${td(dash(g.me))}${td(dash(g.ed))}${td(g.cartons, { right: true })}` +
      `${td(fmtKg(g.weight), { right: true })}</tr>`),
    `<tr>${td("Total", { bold: true })}${td("")}${td(record.scans.length, { right: true, bold: true })}` +
      `${td(fmtKg(record.total), { right: true, bold: true })}</tr>`,
  ]);

  const cartons = table(th("#", true) + th("Weight (kg)", true) + th("Time") + th("ME number") +
    th("ED number") + th("Barcode"), record.scans.map((s, i) =>
    `<tr>${td(i + 1, { right: true })}${td(fmtKg(s.weight), { right: true })}${td(e(fmtTime(s.at)))}` +
    `${td(dash(s.me))}${td(dash(s.ed))}${td(e(barcodeText(s)), { mono: Boolean(s.barcode) })}</tr>`));

  const removed = record.removed?.length ? heading("Removed during the batch (not counted)") +
    table(th("Weight (kg)", true) + th("Scanned") + th("Removed") + th("Barcode"), record.removed.map((s) =>
      `<tr>${td(fmtKg(s.weight), { right: true })}${td(e(fmtTime(s.at)))}${td(e(fmtTime(s.removedAt)))}` +
      `${td(e(barcodeText(s)), { mono: Boolean(s.barcode) })}</tr>`)) : "";

  return `<div style="font-family:'Segoe UI',Arial,sans-serif;font-size:14px;color:#1C2024;max-width:760px">` +
    `<div style="background:${bannerBg};color:${bannerFg};padding:14px 18px;border-radius:8px">` +
    `<div style="font-size:14px">${e(record.product || "No product")} in ${e(record.dryer || "no dryer")}</div>` +
    `<div style="font-size:28px;font-weight:700;line-height:1.3">${fmtKg(record.total)} kg` +
    (record.target ? `<span style="font-size:16px;font-weight:400"> of ${fmtNum(record.target)} kg</span>` : "") + `</div>` +
    `<div style="font-size:16px;font-weight:700;text-transform:uppercase">${e(status.text)}</div>` +
    `<div style="font-size:14px">${e(status.detail)}</div></div>` +
    heading("Batch details") +
    table("", details.map(([k, v]) => `<tr>${td(`<span style="color:#5C6570">${k}</span>`)}${td(v)}</tr>`)) +
    heading("Source breakdown") + breakdown +
    heading(`Cartons scanned (${record.scans.length})`) + cartons + removed +
    `<p style="color:#5C6570;font-size:12px;margin-top:20px">Attached: ${e(csvFilename(record, "summary"))} ` +
    `(every carton) and ${e(csvFilename(record, "breakdown"))} (totals for each ME/ED number). ` +
    `Sent by Pallet Scanner Lite.</p></div>`;
}

/** Local date and time as 2026-12-02 11:02:33, the same as the laptop's CSV. */
function stamp(iso) {
  const d = new Date(iso);
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

/** One CSV cell. Long numbers are written as ="..." so Excel keeps them as text instead
 *  of 1.23E+15 or dropping leading zeros (the same as report_csv.py on the laptops). */
function csvCell(value) {
  let text = String(value ?? "");
  if (/^\d+$/.test(text) && (text.length > 11 || (text.length > 1 && text.startsWith("0")))) {
    text = `="${text}"`;
  }
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** The batch details that start every CSV row, so files can be sorted, filtered or combined. */
function csvInfo(record) {
  const status = batchStatus(record.total, record.target, record.allowance);
  return [
    record.deviceName || "Android",
    record.product,
    record.dryer,
    record.target ? `${record.target} kg` : "",
    status.text,
    stamp(record.startedAt),
  ];
}
const CSV_INFO_HEADINGS = ["Station", "Product", "Dryer", "Target weight", "Status", "Batch started"];
const csvText = (rows) => rows.map((row) => row.map(csvCell).join(",")).join("\r\n") + "\r\n";

/** Scan Summary: one row per carton, the same columns as the laptop's CSV. */
function buildCsv(record) {
  const info = csvInfo(record);
  const rows = [[...CSV_INFO_HEADINGS, "Item", "ME Number", "ED Number", "Cartons", "Weight (kg)", "Scanned at"]];
  for (const s of record.scans) {
    rows.push([...info, s.barcode ? GS1.display(s.barcode) : "Manual entry", s.me || "", s.ed || "",
      1, s.weight.toFixed(2), stamp(s.at)]);
  }
  return csvText(rows);
}

/** Source Breakdown: one row per ME/ED combination. No overall total row, so files can be
 *  combined in Excel without counting anything twice (the overall total is in the email). */
function buildTotalsCsv(record) {
  const info = csvInfo(record);
  const rows = [[...CSV_INFO_HEADINGS, "ME Number", "ED Number", "Cartons", "Total weight (kg)"]];
  for (const g of meEdTotals(record.scans)) rows.push([...info, g.me, g.ed, g.cartons, g.weight.toFixed(2)]);
  return csvText(rows);
}

/** "Scan Summary Beef Bone 2026-12-11 09-48-42.csv" / "Source Breakdown …". The time is
 *  included so two batches of the same product on the same day don't overwrite each other.
 *  Only letters, numbers, spaces and . ( ) - are kept (the email script allows no others). */
function csvFilename(record, kind) {
  const title = kind === "breakdown" ? "Source Breakdown" : "Scan Summary";
  const product = (record.product || "No product").replace(/[^\w .()-]+/g, "-")
    .replace(/\s+/g, " ").trim().slice(0, 60) || "No product";
  const when = stamp(record.finishedAt).replace(/:/g, "-");
  return `${title} ${product} ${when}.csv`;
}

/** What's sent to the email script for one batch: one email, both CSVs attached. */
function emailPayload(record) {
  return {
    id: record.id,
    subject: emailSubject(record),
    body: emailBody(record),
    html: emailHtml(record),
    attachments: [
      { filename: csvFilename(record, "summary"), csv: buildCsv(record) },
      { filename: csvFilename(record, "breakdown"), csv: buildTotalsCsv(record) },
    ],
  };
}

/** Send one email through the service. Resolves to {ok} or {ok: false, offline?, error}. */
async function postToEmailService(payload) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), SEND_TIMEOUT_MS);
  try {
    // text/plain, not application/json: Apps Script can't answer the extra "preflight"
    // request browsers make before sending JSON to another site.
    const response = await fetch(EMAIL_SERVICE.url, {
      method: "POST",
      headers: { "Content-Type": "text/plain;charset=utf-8" },
      body: JSON.stringify({ key: EMAIL_SERVICE.key, ...payload }),
      signal: controller.signal,
    });
    try {
      return await response.json();
    } catch {
      return { ok: false, error: `the email service answered with an error (${response.status})` };
    }
  } catch {
    return { ok: false, offline: true };
  } finally {
    clearTimeout(timer);
  }
}

function sendProblem(result) {
  if (!emailReady()) return "Email isn't set up in this app yet (config.js).";
  if (result.offline) return "No network. It will be sent automatically when the device is back online.";
  if (result.error === "wrong-key") return "The email service refused it: the code in config.js doesn't match the script.";
  // The script from before version 1.5 only knows one attachment
  if (/Missing or too large CSV/.test(result.error || "")) {
    return "The email script needs updating to send both reports (see the README). The batch is kept and will be sent once it is.";
  }
  return `The email service had a problem (${result.error}). It will try again in a few minutes.`;
}

let sending = null;

/** Send every batch that's waiting, oldest first. Stops at the first failure.
 *  Resolves to null if all went, or the problem in plain English. */
function sendWaiting() {
  if (sending) return sending; // already sending: wait for that instead of sending twice
  sending = (async () => {
    const waiting = state.history.filter((r) => r.sendStatus === "waiting").reverse();
    let problem = waiting.length && !emailReady() ? sendProblem({}) : null;
    for (const record of problem ? [] : waiting) {
      // sentParts: from version 1.3/1.4, which sent two emails. If only one of those went,
      // the script remembers the batch id, so ask it to send this one anyway.
      const resend = Boolean(record.resend || record.sentParts?.length);
      const result = await postToEmailService({ ...emailPayload(record), resend });
      if (result.ok) {
        record.sendStatus = "sent";
        record.sentAt = nowIso();
        delete record.resend;
        delete record.sendError;
        delete record.sentParts;
      } else {
        problem = sendProblem(result);
        record.sendError = problem;
      }
      save(KEYS.history, state.history);
      if (problem) break;
    }
    updateWaitingCount();
    if (!$("history-screen").hidden && !dialogOpen()) renderHistory();
    return problem;
  })().finally(() => { sending = null; });
  return sending;
}

function updateWaitingCount() {
  const waiting = state.history.filter((r) => r.sendStatus === "waiting").length;
  $("history-button").textContent = waiting ? `History (${waiting} to send)` : "History";
  $("history-button").classList.toggle("warn", waiting > 0);
}

async function finishBatch() {
  if (!state.batch.scans.length) {
    showMessage("Scan some cartons before finishing the batch.");
    return;
  }
  const record = buildRecord();
  const status = batchStatus(record.total, record.target, record.allowance);
  const body = [summaryList(record), totalsTable(record)];
  const missing = record.scans.filter((s) => !s.me || !s.ed).length;
  if (missing) {
    body.push(el("p", { class: "warning-text" }, missing === record.scans.length
      ? "None of the cartons have both an ME and an ED number."
      : `${plural(missing, "carton")} ${missing === 1 ? "is" : "are"} missing an ME or ED number.`));
  }
  if (status.key === "under") body.push(el("p", { class: "warning-text" }, `This batch is under the target: ${status.detail}.`));
  if (status.key === "over") body.push(el("p", { class: "warning-text" }, `This batch is over the allowance: ${status.detail}`));
  if (status.key === "invalid") body.push(el("p", { class: "warning-text" }, "There's no target weight for this batch."));
  body.push(el("p", {}, emailReady()
    ? "The batch summary will be emailed automatically, with the Scan Summary and Source Breakdown attached."
    : "Email isn't set up in this app yet. The batch will be kept in History and emailed once it is."));

  const ok = await confirmAction("Finish this batch?", body, "Finish batch");
  if (!ok) return;

  // Saved before sending, so the batch is safe whatever happens to the email
  record.sendStatus = "waiting";
  state.history.unshift(record);
  state.history.length = Math.min(state.history.length, HISTORY_LIMIT);
  save(KEYS.history, state.history);
  if (record.product) {
    state.counts[record.product] = (state.counts[record.product] || 0) + 1;
    save(KEYS.counts, state.counts);
  }
  state.batch = newBatch();
  saveBatch();
  setRemoveMode(false, false);
  refreshDropdowns(false); // the product order may have changed
  renderBatch();
  updateWaitingCount();
  showMessage("Batch finished. Sending the summary…", false);

  await sendWaiting();
  if (record.sendStatus === "sent") showMessage("Batch finished and the summary was emailed.", false);
  else showMessage(`Batch finished and saved, but not emailed yet. ${record.sendError || ""}`, false);
}

// ------------------------------------------------------------------ history
function sendStatusText(record) {
  if (record.sendStatus === "sent") return `Emailed ${fmtDateTime(record.sentAt)}`;
  if (record.sendStatus === "waiting") return "Waiting to be emailed";
  return ""; // finished before automatic email was added
}

function renderHistory() {
  const items = state.history.map((record) => {
    const status = batchStatus(record.total, record.target, record.allowance);
    const waiting = record.sendStatus === "waiting";
    return el("li", { onclick: () => showRecord(record) },
      el("div", {},
        el("div", { class: "main" }, `${record.product || "No product"} · ${record.dryer || "no dryer"}`),
        el("div", { class: "sub" }, `${fmtDateTime(record.finishedAt)} · ${plural(record.scans.length, "carton")}`),
        el("div", { class: waiting ? "sub warn-text" : "sub" }, sendStatusText(record))),
      el("div", { class: "side" },
        el("div", {}, `${fmtKg(record.total)} kg`),
        el("span", { class: `chip ${status.key}` }, status.text)));
  });
  $("history-list").replaceChildren(...items);
  $("empty-history").hidden = items.length > 0;
}

async function showRecord(record) {
  const waiting = record.sendStatus === "waiting";
  const body = [summaryList(record), totalsTable(record)];
  const sent = sendStatusText(record);
  if (sent) body.push(el("p", { class: waiting ? "warn-text" : "hint" }, sent + "."));
  if (waiting && record.sendError) body.push(el("p", { class: "hint" }, record.sendError));
  const answer = await openDialog({
    title: fmtDateTime(record.finishedAt),
    body,
    buttons: [
      { label: "Close", value: null },
      { label: waiting ? "Send now" : "Email again", value: "email", primary: true, class: "primary" },
    ],
  });
  if (answer !== "email") return;
  if (!waiting) record.resend = true; // the script would otherwise skip a batch it has sent
  record.sendStatus = "waiting";
  save(KEYS.history, state.history);
  renderHistory();
  updateWaitingCount();
  const problem = await sendWaiting();
  await confirmAction(problem ? "Not emailed yet" : "Emailed",
    problem || "The batch summary was emailed.", "OK");
}

async function sendTestEmail() {
  if (!emailReady()) {
    await confirmAction("Email isn't set up", "Fill in the email service address in config.js first (see README).", "OK");
    return;
  }
  const button = $("test-email-button");
  button.disabled = true;
  button.textContent = "Sending…";
  const now = nowIso();
  const device = state.settings.deviceName || "Android";
  const result = await postToEmailService({
    id: "test-" + makeId(),
    subject: `Test from Pallet Scanner Lite (${device})`,
    body: `This is a test email from Pallet Scanner Lite on ${device}, sent ${fmtDateTime(now)}.\r\n` +
      "If you can read this, finished batches will be emailed. (Power Automate ignores this one: " +
      "its subject doesn't start with \"Batch:\".)",
    html: `<p>This is a test email from Pallet Scanner Lite on ${htmlEscape(device)}, sent ${htmlEscape(fmtDateTime(now))}.</p>` +
      "<p>If you can read this, finished batches will be emailed, with two CSV files attached like this one.</p>",
    attachments: [
      { filename: "Test 1.csv", csv: "Test,Sent at\r\nIt works," + stamp(now) + "\r\n" },
      { filename: "Test 2.csv", csv: "Test,Sent at\r\nIt works," + stamp(now) + "\r\n" },
    ],
  });
  button.disabled = false;
  button.textContent = "Send a test email";
  await confirmAction(result.ok ? "Test email sent" : "Test email not sent",
    result.ok ? "Check the inbox it goes to. It can take a minute to arrive." : sendProblem(result), "OK");
}

// ------------------------------------------------------------------ settings
function renderSettings() {
  const s = state.settings;
  const byName = (a, b) => a.name.localeCompare(b.name, "en-NZ", { sensitivity: "base", numeric: true });

  $("product-list").replaceChildren(...[...s.products].sort(byName).map((p) =>
    el("li", { onclick: () => editProduct(p.name) },
      el("span", { class: "main" }, p.name),
      el("span", { class: "side" }, `${fmtNum(p.weight)} kg`))));

  $("dryer-list").replaceChildren(...[...s.dryers].sort(byName).map((d) =>
    el("li", { onclick: () => editDryer(d.name) },
      el("div", {},
        el("div", { class: "main" }, d.name),
        el("div", { class: "sub" }, d.products.length ? `Only for ${d.products.join(", ")}` : "Any product")),
      el("span", { class: "side" }, `× ${fmtNum(d.multiplier)}`))));

  $("tolerance-input").value = s.overweightTolerance;
  $("email-status").textContent = emailReady()
    ? "Finished batches are emailed automatically, with two CSVs attached (Scan Summary and Source Breakdown). Who they go to is set in the email service (see README)."
    : "Not set up yet: the email service address needs filling in (config.js, see README). Batches are kept until it is.";
  $("device-input").value = s.deviceName || "";
  $("theme-select").value = s.theme;
  $("version-output").textContent = `Version ${APP_VERSION}. Settings and batches are saved on this device only.`;
}

function selectTab(name) {
  for (const tab of document.querySelectorAll(".tab")) {
    const on = tab.dataset.tab === name;
    tab.setAttribute("aria-selected", String(on));
    $(`tab-${tab.dataset.tab}`).hidden = !on;
  }
}

function settingsChanged() {
  saveSettings();
  renderSettings();
}

async function editProduct(name) {
  const s = state.settings;
  const product = name === null ? null : findProduct(name);
  const nameInput = el("input", { type: "text", value: product?.name || "", autocapitalize: "words" });
  const weightInput = el("input", { type: "number", inputmode: "decimal", min: "0", step: "any", value: product?.weight ?? "" });
  const buttons = [{ label: "Cancel", value: null }];
  if (product) buttons.unshift({ label: "Delete", value: "delete", class: "danger-outline" });
  buttons.push({ label: "Save", value: "save", primary: true, class: "primary", check: true });

  const answer = await openDialog({
    title: product ? `Change ${product.name}` : "Add product",
    body: [
      field("Product name", nameInput),
      field("Product weight (kg)", weightInput, "The target for a dryer with multiplier 1."),
    ],
    buttons,
    validate: () => {
      const newName = nameInput.value.trim();
      const weight = Number(weightInput.value);
      if (!newName) return "Type a product name.";
      if (s.products.some((p) => p !== product && sameName(p.name, newName))) return `There's already a product called ${newName}.`;
      if (!weightInput.value || !Number.isFinite(weight) || weight <= 0) return "Type a weight in kg, more than 0.";
      return null;
    },
  });

  if (answer === "save") {
    const newName = nameInput.value.trim();
    const weight = Number(weightInput.value);
    if (product) {
      if (newName !== product.name) renameProduct(product.name, newName);
      product.name = newName;
      product.weight = weight;
    } else {
      s.products.push({ name: newName, weight });
    }
    settingsChanged();
  } else if (answer === "delete") {
    const onlyFor = s.dryers.filter((d) => d.products.length === 1 && d.products[0] === product.name);
    const text = [`${product.name} will no longer be in the product list.`];
    if (onlyFor.length) {
      text.push(`${onlyFor.map((d) => d.name).join(", ")} ${onlyFor.length === 1 ? "is" : "are"} only used for ` +
        `${product.name}, so ${onlyFor.length === 1 ? "it" : "they"} will then be usable for any product.`);
    }
    if (await confirmAction(`Delete ${product.name}?`, text, "Delete", true)) {
      s.products = s.products.filter((p) => p !== product);
      for (const dryer of s.dryers) dryer.products = dryer.products.filter((n) => n !== product.name);
      settingsChanged();
    }
  }
}

/** Renaming keeps the dryer limits, the selection and the batch counts with the product. */
function renameProduct(oldName, newName) {
  const s = state.settings;
  for (const dryer of s.dryers) dryer.products = dryer.products.map((n) => (n === oldName ? newName : n));
  if (s.lastProduct === oldName) s.lastProduct = newName;
  if (state.counts[oldName]) {
    state.counts[newName] = (state.counts[newName] || 0) + state.counts[oldName];
    delete state.counts[oldName];
    save(KEYS.counts, state.counts);
  }
}

async function editDryer(name) {
  const s = state.settings;
  const dryer = name === null ? null : findDryer(name);
  const nameInput = el("input", { type: "text", value: dryer?.name || "", autocapitalize: "characters" });
  const multInput = el("input", { type: "number", inputmode: "decimal", min: "0", step: "any", value: dryer?.multiplier ?? 1 });
  // Products already ticked first, so they can be seen without scrolling
  const ticked = (p) => Boolean(dryer?.products.includes(p));
  const ticks = sortedProducts().sort((a, b) => ticked(b) - ticked(a) ||
    a.localeCompare(b, "en-NZ", { sensitivity: "base" })).map((p) => {
    const box = el("input", { type: "checkbox", value: p, checked: ticked(p) });
    return { box, row: el("label", {}, box, p) };
  });
  const buttons = [{ label: "Cancel", value: null }];
  if (dryer) buttons.unshift({ label: "Delete", value: "delete", class: "danger-outline" });
  buttons.push({ label: "Save", value: "save", primary: true, class: "primary", check: true });

  const answer = await openDialog({
    title: dryer ? `Change ${dryer.name}` : "Add dryer",
    body: [
      field("Dryer name", nameInput),
      field("Multiplier", multInput, "Target = product weight × this, e.g. 0.5 for a half-size dryer."),
      el("div", { class: "field" },
        el("span", {}, "Products made in this dryer"),
        el("small", { class: "hint" }, "Leave all unticked if it's used for any product."),
        el("div", { class: "check-list" }, ticks.map((t) => t.row))),
    ],
    buttons,
    validate: () => {
      const newName = nameInput.value.trim();
      const mult = Number(multInput.value);
      if (!newName) return "Type a dryer name.";
      if (s.dryers.some((d) => d !== dryer && sameName(d.name, newName))) return `There's already a dryer called ${newName}.`;
      if (!multInput.value || !Number.isFinite(mult) || mult <= 0) return "Type a multiplier more than 0, e.g. 1 or 0.5.";
      return null;
    },
  });

  if (answer === "save") {
    const values = {
      name: nameInput.value.trim(),
      multiplier: Number(multInput.value),
      products: ticks.filter((t) => t.box.checked).map((t) => t.box.value),
    };
    if (dryer) {
      if (s.lastDryer === dryer.name) s.lastDryer = values.name;
      Object.assign(dryer, values);
    } else {
      s.dryers.push(values);
    }
    settingsChanged();
  } else if (answer === "delete") {
    if (await confirmAction(`Delete ${dryer.name}?`, `${dryer.name} will no longer be in the dryer list.`, "Delete", true)) {
      s.dryers = s.dryers.filter((d) => d !== dryer);
      settingsChanged();
    }
  }
}

function setupGeneralSettings() {
  const s = state.settings;
  // Bigger squares are easier for the scanner to read off a screen
  $("setup-code-button").addEventListener("click", () => openDialog({
    title: "Zebra CS6080 setup code",
    body: [
      el("div", { class: "setup-code-big" }, document.querySelector("#setup-code-button svg").cloneNode(true)),
      el("p", { class: "hint" }, "Scan this with the CS6080. If it won't read, turn the screen brightness up " +
        "and hold the scanner a little further away."),
    ],
    buttons: [{ label: "Close", value: null, primary: true, class: "primary" }],
  }));
  const tolerance = $("tolerance-input");
  tolerance.addEventListener("input", () => {
    const value = Number(tolerance.value);
    const ok = tolerance.value !== "" && Number.isFinite(value) && value >= 0;
    tolerance.setCustomValidity(ok ? "" : "Type a number of kg, 0 or more.");
    tolerance.reportValidity();
    if (ok) { s.overweightTolerance = value; saveSettings(); }
  });

  $("test-email-button").addEventListener("click", sendTestEmail);

  $("device-input").addEventListener("input", (e) => { s.deviceName = e.target.value.trim(); saveSettings(); });
  $("theme-select").addEventListener("change", (e) => { s.theme = e.target.value; saveSettings(); applyTheme(); });
  $("general-form").addEventListener("submit", (e) => e.preventDefault());

  $("reset-button").addEventListener("click", async () => {
    const ok = await confirmAction("Reset settings?", [
      "This puts the products, dryers and overweight allowance back to how they were when the app was installed.",
      "Changes you've made to them will be lost. Batches and History are not affected.",
    ], "Reset settings", true);
    if (!ok) return;
    const fresh = clone(DEFAULT_SETTINGS);
    Object.assign(s, { products: fresh.products, dryers: fresh.dryers,
      overweightTolerance: fresh.overweightTolerance });
    settingsChanged();
  });
}

function applyTheme() {
  const theme = state.settings.theme === "light" ? "light" : "dark";
  document.documentElement.dataset.theme = theme;
  document.querySelector('meta[name="theme-color"]').content = theme === "light" ? "#FFFFFF" : "#2F3236";
}

// ------------------------------------------------------------------ camera
// Uses the browser's built-in barcode reader (BarcodeDetector, in Chrome on Android).
//
// The camera is much less reliable than a handheld scanner on long carton barcodes: it
// sometimes reads part of the barcode wrong, and it reads the same barcode many times a
// second. So a read only counts once it has been seen exactly the same several times
// (see makeCameraFilter), and only the part of the picture inside the box is read, so
// the label's other barcodes are left alone.

/**
 * Decides which camera reads to act on. `see(values, now)` takes the barcodes read in one
 * frame and returns the one to act on, or null.
 * - confirmReads: identical reads needed (within windowMs of each other). A misread
 *   hardly ever repeats exactly, so this stops wrong weights being added.
 * - Reads with a wrong check digit are dropped straight away.
 * - holdMs: a barcode already acted on is ignored while it stays in view (each sighting
 *   extends this), so it's counted once, not again before the camera is moved.
 * - pauseMs: nothing new is taken just after a beep, to give time to move to the next carton.
 */
function makeCameraFilter({ confirmReads = 3, windowMs = 1500, holdMs = 3000, pauseMs = 1200 } = {}) {
  const counts = new Map();  // value -> {count, lastAt}: reads not confirmed yet
  const handled = new Map(); // value -> last time seen, for barcodes already acted on
  let pausedUntil = 0;
  return {
    see(values, now) {
      let result = null;
      for (const value of new Set(values)) {
        if (handled.has(value) && now - handled.get(value) < holdMs) {
          handled.set(value, now);
          continue;
        }
        if (result || now < pausedUntil || !GS1.checkDigitsOk(value)) continue;
        const entry = counts.get(value);
        const count = entry && now - entry.lastAt < windowMs ? entry.count + 1 : 1;
        counts.set(value, { count, lastAt: now });
        if (count >= confirmReads) {
          result = value;
          handled.set(value, now);
          counts.clear();
          pausedUntil = now + pauseMs;
        }
      }
      for (const [value, at] of handled) if (now - at >= holdMs) handled.delete(value);
      for (const [value, entry] of counts) if (now - entry.lastAt >= windowMs) counts.delete(value);
      return result;
    },
  };
}

const camera = { stream: null, detector: null, timer: null, filter: null, canvas: null, resultTimer: null, zoom: null };
const cameraOpen = () => !$("camera").hidden;

async function openCamera() {
  let supported = false;
  try {
    supported = "BarcodeDetector" in window &&
      (await BarcodeDetector.getSupportedFormats()).includes("code_128");
  } catch { supported = false; }
  if (!supported) {
    await confirmAction("Camera scanning isn't available",
      "This device's web browser can't read barcodes with the camera. Use the barcode scanner, or update Chrome and try again.", "OK");
    return;
  }
  if (!navigator.mediaDevices?.getUserMedia) {
    await confirmAction("Camera scanning isn't available",
      "The camera can only be used when the app is opened from its https:// web address.", "OK");
    return;
  }
  try {
    camera.stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      // High resolution: carton barcodes are long and have thin bars
      video: { facingMode: { ideal: "environment" }, width: { ideal: 1920 }, height: { ideal: 1080 } },
    });
  } catch (err) {
    const blocked = err && (err.name === "NotAllowedError" || err.name === "SecurityError");
    await confirmAction("Couldn't start the camera", blocked
      ? "The app isn't allowed to use the camera. Allow camera access for this app (Android Settings > Apps, or the padlock in Chrome's address bar), then try again."
      : "The camera couldn't be started. Close any other app using it, then try again.", "OK");
    camera.stream = null;
    return;
  }
  camera.detector = new BarcodeDetector({ formats: ["code_128"] });
  camera.filter = makeCameraFilter();
  camera.canvas ||= document.createElement("canvas");
  const video = $("camera-video");
  video.srcObject = camera.stream;
  $("camera").hidden = false;
  showCameraResult(state.removeMode ? "Scan cartons to take them off the list." : "Point the camera at a carton barcode.", "");
  history.pushState({ view: "camera" }, "");
  try { await video.play(); } catch { /* starts once the video is ready */ }

  const track = camera.stream.getVideoTracks()[0];
  const caps = track?.getCapabilities?.() || {};
  // Keep refocusing as the camera moves between cartons (some phones default to fixed focus)
  if (caps.focusMode?.includes("continuous")) {
    track.applyConstraints({ advanced: [{ focusMode: "continuous" }] }).catch(() => {});
  }
  $("torch-button").hidden = !caps.torch;
  $("torch-button").textContent = "Light on";
  // Zoom lets the phone be held further back, where it can focus, with the barcode still
  // filling the box. Most phones can't focus closer than about 10 cm.
  camera.zoom = caps.zoom && caps.zoom.max >= 2 ? { min: caps.zoom.min || 1, level: caps.zoom.min || 1 } : null;
  $("zoom-button").hidden = !camera.zoom;
  $("zoom-button").textContent = "Zoom in";
  scanFrame();
}

/** The part of the video frame inside the on-screen box (plus a margin), in video pixels. */
function guideArea(video) {
  const vw = video.videoWidth, vh = video.videoHeight;
  const shown = video.getBoundingClientRect();
  const guide = $("camera-guide").getBoundingClientRect();
  if (!vw || !vh || !shown.width || !guide.width) return null;
  // The video is shown with object-fit: cover, so it's scaled up and its edges cut off
  const scale = Math.max(shown.width / vw, shown.height / vh);
  const offsetX = (shown.width - vw * scale) / 2;
  const offsetY = (shown.height - vh * scale) / 2;
  const marginX = guide.width * 0.05, marginY = guide.height * 0.25;
  const x = Math.max(0, (guide.left - shown.left - marginX - offsetX) / scale);
  const y = Math.max(0, (guide.top - shown.top - marginY - offsetY) / scale);
  const w = Math.min(vw - x, (guide.width + 2 * marginX) / scale);
  const h = Math.min(vh - y, (guide.height + 2 * marginY) / scale);
  return w > 10 && h > 10 ? { x, y, w, h } : null;
}

async function scanFrame() {
  if (!camera.stream) return;
  const video = $("camera-video");
  if (video.readyState >= 2) {
    try {
      let source = video;
      const area = guideArea(video);
      if (area) {
        const canvas = camera.canvas;
        canvas.width = Math.round(area.w);
        canvas.height = Math.round(area.h);
        canvas.getContext("2d").drawImage(video, area.x, area.y, area.w, area.h, 0, 0, canvas.width, canvas.height);
        source = canvas;
      }
      const codes = await camera.detector.detect(source);
      const value = camera.filter.see(codes.map((c) => c.rawValue).filter(Boolean), Date.now());
      if (value && camera.stream) {
        const result = handleBarcode(value, { quiet: true });
        if (result) {
          if (result.kind === "ok") feedback(true);
          showCameraResult(result.kind === "ok" ? `${result.text} Move to the next carton.` : result.text, result.kind);
        }
      }
    } catch { /* a frame that can't be read: try the next one */ }
  }
  if (camera.stream) camera.timer = setTimeout(scanFrame, 100);
}

function showCameraResult(text, kind) {
  const box = $("camera-result");
  box.textContent = text;
  box.className = "camera-result " + (kind === "ok" ? "ok" : kind === "error" ? "error" : "");
  const overlay = $("camera");
  overlay.classList.toggle("flash-ok", kind === "ok");
  overlay.classList.toggle("flash-error", kind === "error");
  clearTimeout(camera.resultTimer);
  if (kind) {
    camera.resultTimer = setTimeout(() => overlay.classList.remove("flash-ok", "flash-error"), 900);
  }
}

function stopCamera() {
  clearTimeout(camera.timer);
  camera.stream?.getTracks().forEach((t) => t.stop());
  camera.stream = null;
  $("camera-video").srcObject = null;
  $("camera").hidden = true;
  focusScan();
}

async function toggleTorch() {
  const track = camera.stream?.getVideoTracks()[0];
  if (!track) return;
  const on = $("torch-button").textContent === "Light on";
  try {
    await track.applyConstraints({ advanced: [{ torch: on }] });
    $("torch-button").textContent = on ? "Light off" : "Light on";
  } catch { $("torch-button").hidden = true; }
}

async function toggleZoom() {
  const track = camera.stream?.getVideoTracks()[0];
  if (!track || !camera.zoom) return;
  const zoomIn = camera.zoom.level === camera.zoom.min;
  const level = zoomIn ? 2 : camera.zoom.min;
  try {
    await track.applyConstraints({ advanced: [{ zoom: level }] });
    camera.zoom.level = level;
    $("zoom-button").textContent = zoomIn ? "Zoom out" : "Zoom in";
  } catch { $("zoom-button").hidden = true; }
}

// ------------------------------------------------------------------ start up
function setup() {
  applyTheme();

  const input = $("barcode-input");
  input.addEventListener("keydown", (e) => {
    // Scanners act as keyboards and press Enter after each barcode
    if (e.key === "Enter") {
      e.preventDefault();
      const value = input.value;
      input.value = "";
      handleBarcode(value);
    }
  });
  input.addEventListener("focus", updateReady);
  input.addEventListener("blur", updateReady);

  // If the scan box has lost focus (after tapping elsewhere), send scanner keystrokes to it
  // anyway, so a scan is never lost.
  document.addEventListener("keydown", (e) => {
    if ($("scan-screen").hidden || dialogOpen() || cameraOpen()) return;
    const target = e.target;
    if (target === input || target.matches?.("input, textarea, select")) return;
    if (e.key.length === 1 && !e.ctrlKey && !e.altKey && !e.metaKey) {
      e.preventDefault();
      input.focus({ preventScroll: true });
      input.value += e.key;
    } else if (e.key === "Enter" && input.value) {
      e.preventDefault();
      const value = input.value;
      input.value = "";
      handleBarcode(value);
    }
  });

  // ME/ED boxes: kept between batches (as on the laptops). Enter moves on, like the laptops.
  for (const [id, key, next] of [["me-input", "lastMe", "ed-input"], ["ed-input", "lastEd", null]]) {
    const box = $(id);
    let before = "";
    box.value = state.settings[key];
    box.addEventListener("focus", () => { before = box.value; });
    box.addEventListener("input", () => {
      state.settings[key] = box.value;
      saveSettings();
      renderRunningTotals();
    });
    box.addEventListener("keydown", (e) => {
      if (e.key !== "Enter") return;
      e.preventDefault();
      // A carton scanned while the cursor was still in this box: put the number back as
      // it was and add the carton instead
      const typed = box.value.startsWith(before) ? box.value.slice(before.length) : box.value;
      if (typed.length >= 16 && GS1.extractWeight(typed.trim()) !== null) {
        box.value = before;
        state.settings[key] = before;
        saveSettings();
        renderRunningTotals();
        focusScan();
        handleBarcode(typed);
        return;
      }
      before = box.value;
      if (next) $(next).focus();
      else focusScan();
    });
  }

  $("dryer-select").addEventListener("change", (e) => {
    state.settings.lastDryer = e.target.value;
    refreshDropdowns(true);
    focusScan();
  });
  $("product-select").addEventListener("change", (e) => {
    state.settings.lastProduct = e.target.value;
    saveSettings();
    renderReadout();
    focusScan();
  });

  $("camera-button").addEventListener("click", openCamera);
  $("camera-done").addEventListener("click", () => goBack());
  $("torch-button").addEventListener("click", toggleTorch);
  $("zoom-button").addEventListener("click", toggleZoom);
  $("manual-button").addEventListener("click", addWeightByHand);
  $("type-button").addEventListener("click", typeBarcode);
  $("remove-mode-button").addEventListener("click", () => setRemoveMode(!state.removeMode));
  $("clear-button").addEventListener("click", clearBatch);
  $("finish-button").addEventListener("click", finishBatch);
  $("settings-button").addEventListener("click", () => openView("settings"));
  $("history-button").addEventListener("click", () => openView("history"));
  $("back-button").addEventListener("click", goBack);
  for (const tab of document.querySelectorAll(".tab")) {
    tab.addEventListener("click", () => selectTab(tab.dataset.tab));
  }
  $("add-product-button").addEventListener("click", () => editProduct(null));
  $("add-dryer-button").addEventListener("click", () => editDryer(null));
  setupGeneralSettings();

  // Coming back to the app (e.g. after sending the email): ready to scan again
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") { focusScan(); sendWaiting(); }
    else if (cameraOpen()) goBack(); // don't leave the camera running in the background
  });

  window.addEventListener("error", (e) => {
    showMessage(`Something went wrong: ${e.message}. If it keeps happening, close the app and open it again.`);
  });

  history.replaceState(null, "");
  showScreen("scan");

  // Batches not emailed yet (no network when they were finished): keep trying
  updateWaitingCount();
  sendWaiting();
  window.addEventListener("online", () => sendWaiting());
  setInterval(() => {
    if (state.history.some((r) => r.sendStatus === "waiting")) sendWaiting();
  }, RETRY_EVERY_MS);

  // Ask Android not to clear the saved batches when space is low
  navigator.storage?.persist?.().catch(() => {});
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("sw.js").catch(() => { /* still works online */ });
  }
}

setup();
