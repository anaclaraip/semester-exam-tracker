/* Minimal browser test harness for Realm.
 *
 * Every test runs against the real app (../index.html) loaded in an iframe on
 * the same origin, so tests share its localStorage and IndexedDB. The runner
 * therefore refuses to start when this origin already holds Realm data,
 * unless ?force is in the URL: run the tests on a different port from the one
 * you use Realm on.
 *
 * Results are shown on the page and, when the page is served by
 * tests/serve.py, also POSTed to /result/<name> for command-line runs.
 */

const results = [];
const outEl = document.getElementById("out");
const frame = document.getElementById("app");
let W = null; // the app's window
let D = null; // the app's document
const appErrors = [];

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 15000, label = "condition") {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    try {
      const v = fn();
      if (v) return v;
    } catch (e) {}
    await wait(50);
  }
  throw new Error(`timed out waiting for ${label}`);
}
/* A global of the app (top-level let/const are not window properties). */
const G = (name) => W.eval(name);

function print(line, cls) {
  const span = document.createElement("span");
  if (cls) span.className = cls;
  span.textContent = line + "\n";
  outEl.appendChild(span);
}

class AssertionError extends Error {}
function check(cond, msg) {
  if (!cond) throw new AssertionError(msg);
}
function eq(a, b, msg) {
  if (JSON.stringify(a) !== JSON.stringify(b)) throw new AssertionError(`${msg}: expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`);
}

async function clearStorage() {
  localStorage.clear();
  sessionStorage.clear();
  await new Promise((resolve) => {
    const req = indexedDB.deleteDatabase("realm");
    req.onsuccess = req.onerror = req.onblocked = () => resolve();
  });
}

/* Loads the app with the given localStorage contents. */
async function loadApp(hash = "today", { seed = null, key = null } = {}) {
  if (W) frame.src = "about:blank";
  await wait(30);
  await clearStorage();
  if (seed) for (const [k, v] of Object.entries(seed)) localStorage.setItem(k, typeof v === "string" ? v : JSON.stringify(v));
  if (key) localStorage.setItem("realm.anthropicKey", key);
  await reloadApp(hash);
}
async function reloadApp(hash = "today") {
  frame.src = `../index.html?t=${Math.random()}#${hash}`;
  await new Promise((r) => (frame.onload = r));
  W = frame.contentWindow;
  D = W.document;
  W.addEventListener("error", (e) => appErrors.push(e.message));
  W.addEventListener("unhandledrejection", (e) => appErrors.push(String((e.reason && e.reason.message) || e.reason)));
  W.confirm = () => true;
  W.alert = () => {};
  await until(() => D.querySelector("#view") && D.querySelector("#view").children.length, 10000, "app render");
}
const $ = (sel) => D.querySelector(sel);
const $$ = (sel) => [...D.querySelectorAll(sel)];
function click(sel) {
  const el = typeof sel === "string" ? $(sel) : sel;
  if (!el) throw new AssertionError(`missing element ${sel}`);
  el.click();
  return el;
}
function setValue(el, value, event = "change") {
  el.value = value;
  el.dispatchEvent(new W.Event(event, { bubbles: true }));
}
function setChecked(el, checked) {
  el.checked = checked;
  el.dispatchEvent(new W.Event("change", { bubbles: true }));
}
const text = (el) => (el ? el.textContent.replace(/\s+/g, " ").trim() : "");
const saved = () => JSON.parse(localStorage.getItem("realmState"));

async function fixture(name, type) {
  const r = await fetch(`fixtures/${name}`);
  return new W.File([await r.blob()], name, { type });
}

function suite(name, tests) {
  return { name, tests };
}

async function runAll(suites) {
  const force = /[?&]force\b/.test(location.search);
  if (!force && (localStorage.getItem("realmState") || localStorage.getItem("examTrackerData"))) {
    document.getElementById("summary").textContent = "Not run: this address already holds Realm data. Serve the tests on another port (see tests/README.md) or add ?force to erase it.";
    return;
  }
  const only = new URLSearchParams(location.search).get("only");
  for (const s of suites) {
    print(`\n== ${s.name}`);
    for (const [name, fn] of Object.entries(s.tests)) {
      if (only && !name.includes(only)) continue;
      appErrors.length = 0;
      const t0 = performance.now();
      try {
        await fn();
        if (appErrors.length) throw new AssertionError(`app errors: ${appErrors.join(" | ")}`);
        results.push({ suite: s.name, name, ok: true });
        print(`  ok   ${name} (${Math.round(performance.now() - t0)} ms)`, "pass");
      } catch (err) {
        const toastText = D && D.getElementById("toast") ? D.getElementById("toast").textContent.trim() : "";
        if (toastText) err.message += ` [last message in the app: ${toastText}]`;
        if (appErrors.length) err.message += ` [app errors: ${appErrors.join(" | ")}]`;
        results.push({ suite: s.name, name, ok: false, error: err.message });
        print(`  FAIL ${name}: ${err.message}${err instanceof AssertionError ? "" : `\n${err.stack}`}`, "fail");
      }
      report(false);
    }
  }
  report(true);
}

function report(done) {
  const failed = results.filter((r) => !r.ok);
  document.getElementById("summary").textContent = `${done ? "Done" : "Running"}: ${results.length - failed.length} passed, ${failed.length} failed`;
  document.getElementById("summary").className = failed.length ? "fail" : "pass";
  const body = `${document.getElementById("summary").textContent}\n${outEl.textContent}`;
  fetch(`/result/${done ? "tests" : "tests-partial"}`, { method: "POST", body }).catch(() => {});
}
