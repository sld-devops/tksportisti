#!/usr/bin/env node
// Automatic phone-layout check. Stages a throwaway copy of the app with
// Supabase stubbed out (nothing touches the live project), opens each screen
// and dialog in narrow iframes (320/360/390/414 px - Chromium will not make a
// window that narrow, but a frame can be) and measures: things sticking out of
// the screen or out of their own card, clipped text, interactive elements that
// overlap each other, and tiny tap targets.
//
//   node tools/layout-check.mjs                 # every scenario, all widths
//   node tools/layout-check.mjs week dlg-log    # only these scenarios
//   node tools/layout-check.mjs --widths 360,390
//   node tools/layout-check.mjs dlg-log-interval --css "#logFormContent .log-actual-reps{width:260px!important}"   # proves a breakage is caught
//
// It cannot judge whether something LOOKS good, only whether it is measurably
// broken. Read the report, then look at the few screens it names.
import { execFileSync } from "node:child_process";
import { cpSync, readFileSync, writeFileSync, mkdirSync, rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const argv = process.argv.slice(2);
const wIdx = argv.indexOf("--widths");
const WIDTHS = wIdx > -1 ? argv[wIdx + 1].split(",").map(Number) : [320, 360, 390, 414];
const cIdx = argv.indexOf("--css"); // extra CSS appended to the staged copy, to try a rule or prove the check catches a breakage
const EXTRA_CSS = cIdx > -1 ? argv[cIdx + 1] : "";
const picked = argv.filter((a, i) => !a.startsWith("--") && argv[i - 1] !== "--widths" && argv[i - 1] !== "--css");

const SCENARIOS = [
  "week", "week-coach", "panels", "stats",
  "dlg-log-interval", "dlg-log-easy", "dlg-log-var", "dlg-selflog", "dlg-race", "dlg-raceresult",
  "dlg-record", "dlg-password", "dlg-selftest", "dlg-polartest", "dlg-lactate", "dlg-bulk", "dlg-email",
  "dlg-edit-plan", "login",
];
const todo = picked.length ? picked : SCENARIOS;

const stage = path.join(process.env.HOME, ".cache", `tksp-layout-${Date.now()}`);
mkdirSync(stage, { recursive: true });
for (const item of ["index.html", "styles.css", "db.js", "auth.js", "app.js", "panels", "images", "date-picker.js", "dialog-cards.js"]) {
  cpSync(path.join(REPO, item), path.join(stage, item), { recursive: true });
}

if (EXTRA_CSS) writeFileSync(path.join(stage, "styles.css"), readFileSync(path.join(stage, "styles.css"), "utf8") + "\n" + EXTRA_CSS);

const SUPABASE_STUB = `<script>
window.supabase = { createClient: () => ({
  auth: { getSession: async () => ({ data: { session: null }, error: null }),
    onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
    signInWithPassword: async () => ({ data: {}, error: null }), signOut: async () => ({ error: null }),
    updateUser: async () => ({ data: {}, error: null }) },
  from() { const b = {}; for (const m of ["select","in","gte","lte","eq","neq","or","order","insert","update","upsert","delete","range","single","limit","gt","lt","is","not","ilike","like"]) b[m] = () => b;
    b.then = (r) => r({ data: [], error: null }); return b; } }) };
</script>`;

// The probe runs inside each frame. It builds the scenario's screen, measures
// it and posts the findings up to the wrapper page.
const PROBE = String.raw`<script defer>
window.addEventListener("load", () => setTimeout(async () => {
  const scenario = location.hash.slice(1);
  const out = { scenario, width: innerWidth, issues: [] };
  const noAnim = document.createElement("style"); noAnim.textContent = "*,*::before,*::after{transition:none!important;animation:none!important}"; document.head.appendChild(noAnim);
  try {
    const iso = (d) => d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
    const mon = getMonday(new Date());
    const day = (n) => { const d = new Date(mon); d.setDate(d.getDate() + n); return iso(d); };
    const coach = scenario === "week-coach" || scenario === "dlg-edit-plan" || scenario === "dlg-bulk";
    document.getElementById("authView").hidden = scenario !== "login";
    document.getElementById("appView").hidden = scenario === "login";
    activeRole = coach ? "coach" : "athlete";
    currentUser = { id: coach ? "coach-1" : "ath-1" };
    currentProfile = { id: currentUser.id, role: activeRole, full_name: "Testa Sportists", username: "testa" };
    athletes = [{ id: "ath-1", role: "athlete", full_name: "Testa Sportists", hr_zones: [{ no: "120", lidz: "135" }, { no: "135", lidz: "150" }], max_hr: 190 }];
    athleteSelect.innerHTML = '<option value="ath-1">Testa Sportists</option>';
    athleteSelect.value = "ath-1";
    const P = (id, d, tod, title, details, extra) => Object.assign({ id, date: day(d), time_of_day: tod, title, details, athlete_id: "ath-1", coach_comment: "Pēc plāna, bez steigas", completed: null }, extra || {});
    plans = [
      P("p1", 0, "morning", "Intervāli (vienāda garuma)", "Iesildīšanās: 15min; 130-145\nDrill\nPamatdaļa: 10x500m (32-35s); caur 500m pa 5:00\nAtsildīšanās: 10min; 120-135"),
      P("p2", 0, "evening", "Lēnais skrējiens", "Pamatdaļa: 60min; 120-135; 5:30-6:00"),
      P("p3", 1, "afternoon", "Intervāli (dažāda garuma)", "Iesildīšanās: 15min; 130-145\nPamatdaļa: 6x400m(76-76s) caur 1.5 + 4x200m(32-33) caur 1.5 × 3; caur blokiem 3min\nAtsildīšanās: 10min"),
      P("p4", 2, "morning", "Tempa skrējiens", "Iesildīšanās: 15min\nPamatdaļa: 40min; 150-160; 4:00-4:10\nAtsildīšanās: 10min\n✓ Sacensību uzturs"),
      P("p5", 3, "evening", "VFS", "Koptreniņš"),
      P("p6", 4, "morning", "Garais skrējiens", "Pamatdaļa: 2h-2.5h; 125-145\n✓ Sacensību uzturs"),
      P("p7", 5, "morning", "Latvijas Kontūras skrējiens", "Pamatdaļa: paskriet/30min lēnām"),
    ];
    const lg = (id, planId, d, tod) => ({ id, plan_id: planId, athlete_id: "ath-1", date: day(d), activity_type: "run", feeling: FEELING_OPTIONS[5].label, notes: "Gāja labi, tikai beigās grūti paskrieties pa kalnu augšā", log_data: [{ section: "Pamatdaļa", duration: "60 min", pulse: "130", pace: "5:30", intervals: [], reps: [] }] });
    logEntries = [lg("l1", "p2", 0)];
    dayNotes = [{ id: "n1", athlete_id: "ath-1", date: day(6), is_rest_day: true, coach_comment: "Atpūties" }];
    races = [{ id: "r1", athlete_id: "ath-1", date: day(5), name: "Rīgas pusmaratons ar ļoti garu nosaukumu", distance: "21.1km", location: "Rīga" }];
    healthEntries = []; restrictions = [{ id: "x1", athlete_id: "ath-1", start_date: day(2), end_date: null, time_of_day: "evening", reason: "Darbs vēlu vakarā un citi pienākumi" }];
    weekStatuses = { "ath-1": [false, false, false, false] };
    weekBlockTypesByAthlete = { "ath-1": [null, null, null, null] };
    weeklySummary = { run_km: 42, run_min: 7.1166666, vfs_sfs_min: 2.75 };
    try { selectedYear = "all"; } catch (e) {}
    render();
    athleteSelect.value = "ath-1";
    renderAthleteDropdown(); renderCalendar();
    document.querySelectorAll("dialog[open]").forEach((d) => d.close());

    let root = document.body;
    const dlg = (id) => { const d = document.getElementById(id); d.showModal(); root = d; return d; };
    if (scenario === "panels") {
      document.querySelectorAll(".planner-panel .collapsible, .stats-collapsible").forEach((p) => p.classList.remove("collapsed"));
      for (const f of [() => startRestrictionEdit(null), () => startHealthEdit(null), () => startLabTestEdit(null), () => startRuffierTestEdit(null)]) { try { f(); } catch (e) {} }
      const dr = document.querySelector(".planner-panel"); if (dr) dr.classList.add("open");
      root = dr || document.body;
    } else if (scenario === "stats") {
      document.querySelectorAll(".stats-collapsible").forEach((p) => p.classList.remove("collapsed"));
      root = document.getElementById("statsCollapsible") || document.body;
    } else if (scenario === "dlg-log-interval") { openPlanLogDialog("p1"); root = logDialog;
    } else if (scenario === "dlg-log-easy") { openPlanLogDialog("p2"); root = logDialog;
    } else if (scenario === "dlg-log-var") { openPlanLogDialog("p3"); root = logDialog;
    } else if (scenario === "dlg-selflog") { try { startSelfLogEdit(day(1), null); } catch (e) { out.issues.push({ kind: "setup", what: "selflog " + e.message }); }
    } else if (scenario === "dlg-race") { try { openRaceDialog(null); } catch (e) { dlg("raceDialog"); } root = document.getElementById("raceDialog");
    } else if (scenario === "dlg-raceresult") { try { openRaceResultDialog("r1"); } catch (e) { dlg("raceResultDialog"); } root = document.getElementById("raceResultDialog");
    } else if (scenario === "dlg-record") { try { openRecordDialog(null); } catch (e) { dlg("recordDialog"); } root = document.getElementById("recordDialog");
    } else if (scenario === "dlg-password") { dlg("changePasswordDialog");
    } else if (scenario === "dlg-selftest") { try { openSelfTestDialog(null); } catch (e) { dlg("selfTestDialog"); } root = document.getElementById("selfTestDialog");
    } else if (scenario === "dlg-polartest") { try { openPolarTestDialog(null); } catch (e) { dlg("polarTestDialog"); } root = document.getElementById("polarTestDialog");
    } else if (scenario === "dlg-lactate") { try { openLactateTestDialog(null); } catch (e) { dlg("lactateTestDialog"); } root = document.getElementById("lactateTestDialog");
    } else if (scenario === "dlg-bulk") { try { openBulkApplyDialog(); } catch (e) { dlg("bulkApplyDialog"); } root = document.getElementById("bulkApplyDialog");
    } else if (scenario === "dlg-email") { dlg("notifyEmailDialog");
    } else if (scenario === "dlg-edit-plan") { dlg("editPlanDialog");
    } else if (scenario === "login") { root = document.getElementById("authView"); }
    await new Promise((r) => setTimeout(r, 400));

    // ---- measuring -------------------------------------------------------
    const vw = document.documentElement.clientWidth;
    const desc = (el) => {
      const t = (el.innerText || el.value || el.placeholder || "").trim().replace(/\s+/g, " ").slice(0, 28);
      const cls = (el.className && typeof el.className === "string" ? "." + el.className.trim().split(/\s+/).slice(0, 2).join(".") : "");
      return el.tagName.toLowerCase() + (el.id ? "#" + el.id : "") + cls + (t ? ' "' + t + '"' : "");
    };
    const shown = (el) => {
      if (!el.getClientRects().length) return false;
      for (let e = el; e && e !== document.documentElement; e = e.parentElement) {
        const cs = getComputedStyle(e);
        if (cs.visibility === "hidden" || cs.display === "none" || e.hidden) return false;
      }
      return true;
    };
    // Inside a box that scrolls sideways on purpose, sticking out is fine.
    // A closed phone drawer sits off to the left on purpose.
    const inClosedDrawer = (el) => !!el.closest(".planner-panel:not(.open)") && innerWidth <= 1040;
    // Content of a collapsed panel is laid out but clipped away.
    const inCollapsed = (el) => { const c = el.closest(".collapsed"); return !!c && !el.closest(".panel-header, .stats-header, .training-bar-header, .collapse-toggle"); };
    const inSideScroller = (el) => {
      if (inClosedDrawer(el) || inCollapsed(el)) return el;
      for (let e = el.parentElement; e && e !== document.body; e = e.parentElement) {
        if (e.matches("dialog, dialog form")) continue; // a dialog scrolling sideways is a fault, not a feature
        const ox = getComputedStyle(e).overflowX;
        if ((ox === "auto" || ox === "scroll") && e.scrollWidth > e.clientWidth + 1) return e;
      }
      return null;
    };
    const all = [...root.querySelectorAll("*")].filter((e) => !["SCRIPT", "STYLE", "OPTION", "PATH", "SVG", "LINE", "CIRCLE", "G", "TEXT", "RECT", "POLYLINE", "DEFS"].includes(e.tagName.toUpperCase()) && !(e instanceof SVGElement) && shown(e));
    const seen = new Set(); const flagged = new Map();
    // Only the outermost offender is reported: when a whole card sticks out,
    // every field inside it does too, and listing them all buries the cause.
    const add = (kind, el, detail) => {
      const k = kind + desc(el); if (seen.has(k)) return;
      const list = flagged.get(kind) || []; flagged.set(kind, list);
      if (list.some((a) => a.contains(el) && a !== el) && ["sticks-out", "sticks-out-left", "text-off-screen", "out-of-parent"].includes(kind)) return;
      list.push(el); seen.add(k); out.issues.push({ kind, what: desc(el), detail });
    };
    const scope = root === document.body ? document.body : root;
    const scopeRect = scope.getBoundingClientRect();
    const rightLimit = (root.tagName === "DIALOG" ? scopeRect.right : vw) + 1;
    for (const el of all) {
      const r = el.getBoundingClientRect();
      if (!r.width || !r.height) continue;
      if (inSideScroller(el)) continue;
      if (r.right > rightLimit && r.left < rightLimit + 400) add("sticks-out", el, Math.round(r.right - rightLimit) + "px past the edge");
      else if (r.left < -1) add("sticks-out-left", el, Math.round(-r.left) + "px past the left edge");
      // out of its own parent box
      const p = el.parentElement;
      if (p && p !== document.body && shown(p)) {
        const pr = p.getBoundingClientRect(); const cs = getComputedStyle(p);
        const clips = cs.overflowX !== "visible";
        if (r.right > pr.right + 2 && !clips && cs.display !== "contents" && cs.position !== "absolute" && getComputedStyle(el).position !== "absolute" && ["INPUT", "BUTTON", "SELECT", "TEXTAREA", "LABEL", "IMG"].includes(el.tagName))
          add("out-of-parent", el, Math.round(r.right - pr.right) + "px past " + desc(p));
      }
      const cs = getComputedStyle(el);
      if ((cs.overflowX === "hidden" || cs.overflowX === "clip") && el.scrollWidth > el.clientWidth + 2 && cs.textOverflow !== "ellipsis" && el.children.length === 0 && el.tagName !== "INPUT")
        add("text-clipped", el, "needs " + el.scrollWidth + "px, has " + el.clientWidth + "px");
      if (el.tagName === "INPUT" && el.type !== "checkbox" && el.type !== "radio" && el.type !== "hidden" && el.value && el.scrollWidth > el.clientWidth + 2)
        add("value-clipped", el, "value needs " + el.scrollWidth + "px, box has " + el.clientWidth + "px");
    }
    // text drawn outside its own box
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let n; (n = walker.nextNode()); ) {
      if (!n.nodeValue.trim()) continue;
      const el = n.parentElement; if (!el || !shown(el) || inSideScroller(el) || el instanceof SVGElement) continue;
      const rg = document.createRange(); rg.selectNodeContents(n); const tr = rg.getBoundingClientRect();
      if (!tr.width) continue;
      const lim = el.getBoundingClientRect().right + 2;
      const cs = getComputedStyle(el);
      if (tr.right > lim && cs.overflowX === "visible" && cs.whiteSpace !== "nowrap") add("text-spills", el, Math.round(tr.right - lim) + "px past its box");
      if (tr.right > rightLimit) add("text-off-screen", el, Math.round(tr.right - rightLimit) + "px past the edge");
    }
    // overlapping controls + small tap targets
    const ctl = all.filter((e) => ["BUTTON", "INPUT", "SELECT", "TEXTAREA", "A"].includes(e.tagName) && e.type !== "hidden" && !(e.type === "checkbox" || e.type === "radio") && !inSideScroller(e));
    for (let i = 0; i < ctl.length; i++) {
      const a = ctl[i], ra = a.getBoundingClientRect();
      if (ra.width && ra.height && (ra.height < 26 || ra.width < 26) && a.tagName === "BUTTON" && !a.classList.contains("int-step-btn") && !a.closest(".dp-popup"))
        add("small-tap-target", a, Math.round(ra.width) + "x" + Math.round(ra.height) + "px");
      for (let j = i + 1; j < ctl.length; j++) {
        const b = ctl[j]; if (a.contains(b) || b.contains(a)) continue;
        if (a.closest(".int-step-wrap") && a.closest(".int-step-wrap") === b.closest(".int-step-wrap")) continue;
        // The eye button sits inside its password box on purpose.
        if (a.classList.contains("pw-toggle") || b.classList.contains("pw-toggle")) continue;
        const rb = b.getBoundingClientRect(); if (!rb.width || !rb.height) continue;
        const w = Math.min(ra.right, rb.right) - Math.max(ra.left, rb.left), h = Math.min(ra.bottom, rb.bottom) - Math.max(ra.top, rb.top);
        if (w > 3 && h > 3) add("overlap", a, "with " + desc(b) + " (" + Math.round(w) + "x" + Math.round(h) + "px)");
      }
    }
    out.docOverflow = Math.max(0, document.documentElement.scrollWidth - vw);
  } catch (e) { out.issues.push({ kind: "probe-error", what: String(e.stack || e).slice(0, 300) }); }
  parent.postMessage(JSON.stringify(out), "*");
}, 300));
</script>`;

let html = readFileSync(path.join(stage, "index.html"), "utf8");
html = html.replace(/<script src="https:\/\/cdn\.jsdelivr\.net\/npm\/@supabase\/supabase-js@2"[^>]*><\/script>/, SUPABASE_STUB);
html = html.replace("</body>", `${PROBE}\n</body>`);
writeFileSync(path.join(stage, "app.html"), html);

function findChromium() {
  for (const b of ["chromium-browser", "chromium", "google-chrome", "google-chrome-stable"]) {
    try { execFileSync("which", [b], { stdio: "pipe" }); return b; } catch { /* next */ }
  }
  throw new Error("No chromium binary found");
}
const chromium = findChromium();

const report = {};
for (const sc of todo) {
  const frames = WIDTHS.map((w) => `<iframe src="app.html#${sc}" width="${w}" height="900" style="border:1px solid #888"></iframe>`).join("");
  writeFileSync(path.join(stage, `wrap-${sc}.html`), `<!doctype html><body>${frames}<pre id="result"></pre>
<script>const got=[];addEventListener("message",e=>{try{got.push(JSON.parse(e.data))}catch(x){}document.getElementById("result").textContent=JSON.stringify(got)});</script></body>`);
  let dom = "";
  try {
    dom = execFileSync(chromium, ["--headless", "--no-sandbox", "--disable-gpu", "--allow-file-access-from-files", "--virtual-time-budget=6000", "--window-size=1900,1000", "--dump-dom", `file://${path.join(stage, `wrap-${sc}.html`)}`], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], maxBuffer: 1024 * 1024 * 50 });
  } catch (e) { dom = e.stdout || ""; }
  const m = dom.match(/<pre id="result">([\s\S]*?)<\/pre>/);
  let res = [];
  if (m) { try { res = JSON.parse(m[1].replace(/&quot;/g, '"').replace(/&gt;/g, ">").replace(/&lt;/g, "<").replace(/&amp;/g, "&")); } catch { /* ignore */ } }
  report[sc] = res;
}

let total = 0;
for (const sc of todo) {
  const res = report[sc];
  console.log(`\n=== ${sc} ===`);
  if (!res.length) { console.log("  (no result - the page did not report back)"); continue; }
  const grouped = new Map();
  for (const r of res) {
    if (r.docOverflow > 1) { const k = "page-wider-than-screen|the whole page"; (grouped.get(k) || grouped.set(k, { widths: [], detail: r.docOverflow + "px" }).get(k)).widths.push(r.width); }
    for (const i of r.issues) {
      const k = i.kind + "|" + i.what;
      (grouped.get(k) || grouped.set(k, { widths: [], detail: i.detail }).get(k)).widths.push(r.width);
    }
  }
  if (!grouped.size) console.log("  OK at " + res.map((r) => r.width).sort((a, b) => a - b).join(", ") + " px");
  for (const [k, v] of grouped) {
    const [kind, what] = k.split("|");
    total++;
    console.log(`  ${kind.padEnd(18)} ${what}  [${v.widths.sort((a, b) => a - b).join("/")}px] ${v.detail || ""}`);
  }
}
console.log(`\n${total} finding(s).`);
rmSync(stage, { recursive: true, force: true });
