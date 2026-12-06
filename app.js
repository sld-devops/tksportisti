// #region Global state and DOM element references
// The top of this file holds all the "global" variables - values that
// functions everywhere else in the file read and change. There are no
// classes/objects like Python OOP - just shared variables. `let` means the
// value can be reassigned later (like a normal Python variable); `const`
// means the variable "box" itself is never reassigned to a different value
// (but if it's an array or object, its *contents* can still change - e.g.
// .push() on an array).
const days = [
  "Pirmdiena", "Otrdiena", "Trešdiena", "Ceturtdiena",
  "Piektdiena", "Sestdiena", "Svētdiena",
];

let selectedTemplateId = null;
// "Most used trainings" list: null until the coach first opens that dropdown.
let frequentTrainings = null;
let frequentLoading = false;
let selectedFrequentKey = null;
let frequentVisible = [];
let activeRole = "athlete";
// "desktop" = horizontal layout (days side by side), "mobile" = vertical layout (days stacked).
// Week view only — the month view is always a 7-column grid, so it has no such choice.
let calendarMode = localStorage.getItem("calendarMode") || (window.matchMedia("(max-width: 1040px)").matches ? "mobile" : "desktop");

// check for existing session on load
//
// (async () => { ... })() is an "immediately invoked function": `() => {...}`
// is an arrow function - a shorter way to write a function, roughly like a
// Python `lambda`, except a `{}` block can hold several lines instead of just
// one expression. `async` in front means the function is allowed to use
// `await` inside it - "wait until this step (e.g. a request to the server)
// finishes, then continue to the next line", similar to Python's
// `async def` + `await`. The trailing `(...)()` calls this function once,
// immediately, as soon as the file loads.
(async () => {
  const { data } = await supabase.auth.getSession();
  // `const { data } = ...` is "destructuring" - it takes just the `data`
  // field out of the response object right away. `data?.session` ("optional
  // chaining") means "if `data` is null/undefined, don't look any further,
  // return undefined" - it guards against an error from trying to read
  // `.session` off null.
  if (data?.session) {
    currentUser = data.session.user;
    currentProfile = await getProfile(currentUser.id);
    if (!currentProfile) {
      await supabase.auth.signOut();
      currentUser = null;
      showAuth();
      const authErrorEl = document.getElementById("authError");
      authErrorEl.textContent = "Profils neeksistē. Sazinies ar administratoru.";
      authErrorEl.hidden = false;
      return;
    }
    await initApp();
    showApp();
  } else {
    showAuth();
  }
})();

// Click outside any <dialog> (on its ::backdrop) closes it, app-wide.
//
// `document.querySelectorAll(...)` finds every element matching the given
// CSS selector (here - every <dialog> tag) and returns them as a list.
// `.forEach((dialog) => {...})` runs the given function for each element
// found, in turn - like Python's `for dialog in dialogs:`.
// `.addEventListener("click", (e) => {...})` attaches a function that runs
// every time the user clicks on this element; `e` is the event object
// carrying information about the click (including `e.target` - what was
// actually clicked on).
//
// A stray click must not throw away something half-filled, so a dialog in which
// anything was changed asks first. `data-dirty` marks that; it is cleared when
// the dialog closes (saving closes it directly and asks nothing).
const keepDialogTyping = (dialog) => dialog.dataset.dirty === "1" && !confirm("Aizvērt bez saglabāšanas? Ierakstītais pazudīs.");
// Buttons that change a dialog's contents without any input/change event.
const DIALOG_EDIT_BUTTONS = ".icon-btn, #epVarAddSegment, .var-seg-remove, #ltAddStepBtn, .lt-remove-step, #bulkApplySelectAllBtn";

document.querySelectorAll("dialog").forEach((dialog) => {
  const markDirty = () => { dialog.dataset.dirty = "1"; };
  // Capture phase: also sees events dispatched without bubbling, and runs
  // before a remove button takes itself out of the page.
  dialog.addEventListener("input", markDirty, true);
  dialog.addEventListener("change", markDirty, true);
  dialog.addEventListener("click", (e) => { if (e.target.closest(DIALOG_EDIT_BUTTONS)) markDirty(); }, true);
  dialog.addEventListener("close", () => { delete dialog.dataset.dirty; });
  dialog.addEventListener("click", (e) => {
    if (e.target !== dialog || keepDialogTyping(dialog)) return;
    dialog.close();
  });
});

// The variables that follow are the app's "memory" - which view is active,
// which week/month is on screen, and the local cache of the training/plan
// list (data from Supabase that the app keeps here so it doesn't have to
// reload from the server after every action - see CLAUDE.md "Data flow
// pattern").
const MIN_WEEK_START = new Date(2026, 5, 1);
let currentWeekStart = getMonday(new Date());
let viewMode = "week";
const TOD_ORDER = { morning: 0, afternoon: 1, evening: 2 };
let athletes = [];
let templates = [];
let plans = [];
let allPlans = [];
let logEntries = [];
let allLogEntries = [];
let dayNotes = [];
let loadGen = 0;
let weeklySummary = null;
let currentMonthDate = new Date();
let monthPlans = [];
let monthLogEntries = [];
let monthDayNotes = [];
let monthSubMode = "plan";
let weekBlockTypes = [];
let weeklyReviews = [];

let athleteHealthSet = new Set();
let athleteNotCompletedSet = new Set();
let athleteDiarySet = new Set();
// Athletes with a "Jautājums trenerim" still waiting for the coach's answer.
let athleteQuestionSet = new Set();

async function refreshAthleteQuestionSet() {
  try {
    athleteQuestionSet = new Set(await getOpenQuestionAthleteIds());
  } catch (e) {
    athleteQuestionSet = new Set();
  }
}

// Which athletes have a diary entry the coach has not read yet. "Read" is the
// same per-browser record the Diary panel's red counter already uses
// (readDiaryEntryIds / isEntryRead in panels/diary.js), so the icon and the
// counter always agree and nothing new is stored in the database.
async function refreshAthleteDiarySet() {
  try {
    const rows = await getAllDiaryEntryIds();
    athleteDiarySet = new Set(
      rows.filter(e => !isEntryRead(e.athlete_id, e.id)).map(e => e.athlete_id)
    );
  } catch (e) {
    athleteDiarySet = new Set();
  }
}

async function refreshAthleteNotCompletedSet() {
  try {
    const ids = await getNotCompletedAthleteIds();
    athleteNotCompletedSet = new Set(ids);
  } catch (e) {
    athleteNotCompletedSet = new Set();
  }
}

async function refreshAthleteHealthSet() {
  try {
    const allHealth = await getAthleteHealthCounts();
    const todayStr = formatDateISO(new Date());
    athleteHealthSet = new Set(
      allHealth
        .filter(e => e.start_date <= todayStr && todayStr <= (e.end_date || e.start_date))
        .map(e => e.athlete_id)
    );
  } catch (e) {
    athleteHealthSet = new Set();
  }
}

let weekStatuses = {};
let weekBlockTypesByAthlete = {};
let weekFilledByAthlete = {};
let panelCollapsed = localStorage.getItem("panelCollapsed") === "true";

if (panelCollapsed) document.querySelector(".app-body")?.classList.add("panel-collapsed");

function updateMenuBtnArrow() {
  const btn = document.getElementById("mobileMenuBtn");
  if (!btn) return;
  const panelOpen =
    window.innerWidth > 1040
      ? !panelCollapsed
      : (document.querySelector(".planner-panel")?.classList.contains("open") ?? false);
  btn.classList.toggle("menu-btn-collapsed", !panelOpen);
}
updateMenuBtnArrow();
window.addEventListener("resize", updateMenuBtnArrow);

// From here down to the getMonday() function - one-time references to HTML
// elements from index.html (by their `id`), so later code can write
// `mainDuration.value` etc. for short, instead of looking up the element
// fresh every time. `document.getElementById("x")` returns the element
// whose HTML has `id="x"`.
const athleteSelect = document.getElementById("athleteSelect");
const athleteSelectorPanel = document.getElementById("athleteSelectorPanel");
const calendarGrid = document.getElementById("calendarGrid");
const cooldownDuration = document.getElementById("cooldownDuration");
const cooldownPulse = document.getElementById("cooldownPulse");
const cooldownFields = document.getElementById("cooldownFields");
const cooldownToggleRow = document.getElementById("cooldownToggleRow");
const customFreeText = document.getElementById("customFreeText");
const customPreview = document.getElementById("customPreview");
const customType = document.getElementById("customType");
const drillsRow = document.getElementById("drillsRow");
const editPlanDialog = document.getElementById("editPlanDialog");
const freeTextRow = document.getElementById("freeTextRow");
const includeCooldown = document.getElementById("includeCooldown");
const includeDrills = document.getElementById("includeDrills");
const includeWarmup = document.getElementById("includeWarmup");
const intervalFields = document.getElementById("intervalFields");
const intervalLength = document.getElementById("intervalLength");
const intervalPace = document.getElementById("intervalPace");
const mainAdditional = document.getElementById("mainAdditional");
const mainDrills = document.getElementById("mainDrills");
const includeStrides = document.getElementById("includeStrides");
const stridesDetail = document.getElementById("stridesDetail");
const includePlyo = document.getElementById("includePlyo");
const mainDuration = document.getElementById("mainDuration");
const mainExtraSection = document.getElementById("mainExtraSection");
const mainFields = document.getElementById("mainFields");
const mainPulse = document.getElementById("mainPulse");
const tempoPace = document.getElementById("tempoPace");
const repeatCount = document.getElementById("repeatCount");
const restDuration = document.getElementById("restDuration");
const varIntervalFields = document.getElementById("varIntervalFields");
const varSegmentList = document.getElementById("varSegmentList");
const varLaps = document.getElementById("varLaps");
const varRestBetweenLaps = document.getElementById("varRestBetweenLaps");
const trainingBar = document.getElementById("trainingBar");
const warmupDuration = document.getElementById("warmupDuration");
const warmupFields = document.getElementById("warmupFields");
const warmupPulse = document.getElementById("warmupPulse");
const warmupAdditional = document.getElementById("warmupAdditional");
const cooldownAdditional = document.getElementById("cooldownAdditional");
const warmupToggleRow = document.getElementById("warmupToggleRow");
const weekLabel = document.getElementById("weekLabel");
const weekPrev = document.getElementById("weekPrev");
const weekNext = document.getElementById("weekNext");
const weekCurrent = document.getElementById("weekCurrent");
const profileCoachSection = document.getElementById("profileCoachSection");
const raceNutrition = document.getElementById("raceNutrition");
const raceNutritionRow = document.getElementById("raceNutritionRow");
const spikes = document.getElementById("spikes");
const spikesRow = document.getElementById("spikesRow");
const raceShoes = document.getElementById("raceShoes");
const raceShoesRow = document.getElementById("raceShoesRow");
// #endregion

// #region Date and formatting helper functions
// Small, reusable functions for date arithmetic and writing text out in a
// consistent format (e.g. "2026-08-14" or "14.8.2026."). Called from almost
// everywhere else in the file.

// Returns the Monday of the same week as the given date.
function getMonday(date) {
  const d = new Date(date);
  // (d.getDay() + 6) % 7 converts JS's weekday numbering (0=Sunday) into
  // "how many days back to Monday" (0=Monday ... 6=Sunday).
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  d.setHours(0, 0, 0, 0);
  return d;
}

function getWeekStartFromStr(dateStr) {
  // "2026-08-14".split("-") -> ["2026","08","14"]; .map(Number) runs the given
  // function over each array element - like Python's `list(map(int, parts))`.
  const parts = dateStr.split("-").map(Number);
  const d = new Date(parts[0], parts[1] - 1, parts[2]);
  const mon = getMonday(d);
  return formatDateISO(mon);
}

function formatDateISO(d) {
  const y = d.getFullYear();
  // A template string (with ` ` backticks, not ' or ") lets variables be
  // inserted into the middle of text with ${...} - like Python's f-string
  // `f"{y}-{m}"`. .padStart(2, "0") pads a number with a leading "0" up to
  // 2 characters (e.g. "8" -> "08") - like Python's `str(x).zfill(2)`.
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function addDays(date, n) {
  const d = new Date(date);
  d.setDate(d.getDate() + n);
  return d;
}

function calcPace(timeStr, distanceStr) {
  if (!timeStr || !distanceStr) return "";
  const totalSec = parseTimeToSec(timeStr);
  if (!totalSec) return "";
  let distKm = 0;
  if (distanceStr.includes("jūdze") || distanceStr.includes("mile")) distKm = 1.609;
  else distKm = parseFloat(distanceStr) || 0;
  if (!distKm) return "";
  const paceSec = totalSec / distKm;
  const min = Math.floor(paceSec / 60);
  const sec = Math.round(paceSec % 60);
  return `${min}:${String(sec).padStart(2, "0")}/km`;
}

function capitalize(str) {
  if (!str) return "";
  return str.charAt(0).toUpperCase() + str.slice(1);
}

function formatDateLV(dateStr) {
  if (!dateStr) return "";
  const d = new Date(dateStr + "T00:00:00");
  return `${d.getDate()}.${d.getMonth() + 1}.${d.getFullYear()}.`;
}

function formatShortDate(dateStr) {
  if (!dateStr) return "";
  const d = new Date(dateStr + "T00:00:00");
  return `${String(d.getDate()).padStart(2, "0")}.${String(d.getMonth() + 1).padStart(2, "0")}`;
}

function parseTimeToSec(timeStr) {
  if (!timeStr) return 0;
  const parts = timeStr.split(":").map(Number);
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  return 0;
}

// The weekly-figures time boxes are in HOURS. Accepts what an athlete naturally
// types: 1h30m, 1h30, 2h, 1:30, 0h45m, and minutes on their own - 45min, 45m,
// 45', 45 minūtes (was read as 45 hours before 2026-11-10). A bare number is
// hours ("10.5", "10,5"), because that is what the box is labelled with.
function parseHoursMinutesInput(str) {
  const v = (str || "").trim().toLowerCase().replace(/\s+/g, "").replace(",", ".");
  if (!v) return 0;
  const NUM = "(\\d+(?:\\.\\d+)?)";
  const MIN_WORD = "(?:minūtes|minūte|minutes|minute|mins|min|m|'|′)";
  let m = v.match(new RegExp(`^${NUM}h(?:${NUM}${MIN_WORD}?)?$`));
  if (m) return parseFloat(m[1]) + (m[2] ? parseFloat(m[2]) / 60 : 0);
  m = v.match(/^(\d+):(\d{1,2})$/);
  if (m) return parseInt(m[1]) + parseInt(m[2]) / 60;
  m = v.match(new RegExp(`^${NUM}${MIN_WORD}$`));
  if (m) return parseFloat(m[1]) / 60;
  return parseFloat(v) || 0;
}
// #endregion

// #region Building and reading the training "details" text
// This is the most delicate piece of code in the file (see also CLAUDE.md
// "A training's `details` string is positional - treat it as a record, not
// prose"). Each training (plan or template) is stored in the database not as
// separate fields, but as ONE long text with lines ("Iesildīšanās: 15min;
// 120-130", "Pamatdaļa: 6x400m (76-78s); caur 2min" etc.), where the fields
// on each line are separated by ";" in a FIXED ORDER. The functions here
// build that text from the builder's input boxes (formatPart,
// getGeneratedTraining) and later split it back apart into the boxes again
// (splitDetailFields, parsePlanToForm, loadTemplateToForm further down the
// file). If a field is dropped in the middle, every field after it "shifts"
// and ends up in the wrong box - so an empty field must be left as empty
// ("; ;"), not skipped entirely.

function formatPart(label, duration, pulse, pace, additional) {
  const dur = duration.trim();
  if (!dur) return "";
  const pulseStr = pulse.trim();
  const paceStr = pace ? pace.trim() : "";
  const additionalStr = additional ? additional.trim() : "";
  let result = `${label}: ${dur}`;
  if (pulseStr) result += `; ${pulseStr}`;
  if (paceStr) result += `; ${paceStr}`;
  if (additionalStr) result += `; ${additionalStr}`;
  return result;
}

function getDrillsPart() {
  return includeDrills.checked ? "Drill" : "";
}

// "Kāpinājumi" — strides after an easy or medium run. A line of its own
// in the details text, written either bare or with a small detail after a
// colon ("Kāpinājumi: 6x100m"). Offered for the easy and medium run
// types only. Everything that reads or writes this line goes through these
// four helpers, so the exact wording lives in one place.
const STRIDES_LABEL = "Kāpinājumi";
// The first version wrote "Kāpinājumi beigās"; still recognised, so nothing
// written in that wording is ever left unread.
const STRIDES_LABEL_OLD = "Kāpinājumi beigās";
// "Sacensību uzturs" belongs to the hard sessions only: both interval kinds,
// long runs, tempo runs and "Cita veida treniņš" (owner's call 2026-11-15). A row that already has
// the box ticked stays visible whatever the type, so a saved plan that carries
// the line from before can still be unticked rather than losing it silently.
function supportsRaceNutrition(type) {
  return isIntervalType(type) || type === "Garais skrējiens" || type === "Tempa skrējiens" || isFreeTextType(type);
}

// Warm-up / cool-down: every type except VFS/SFS/Velo has a tick box beside the
// heading and its fields show only while it is ticked. Both interval kinds, tempo
// and trail runs start ticked (can be unticked); the others start unticked
// (owner, 2026-11-28).
function warmCoolAlwaysShown(type) {
  return type === SAME_INTERVAL_TYPE || type === "Intervāli" || type === VAR_INTERVAL_TYPE
    || type === "Tempa skrējiens" || type === TRAIL_TYPE;
}

function supportsStrides(type) {
  return type === "Atjaunojošais/lēnais skrējiens" || type === "Vidējas intensitātes skrējiens";
}
function isStridesLine(line) {
  return typeof line === "string"
    && [STRIDES_LABEL, STRIDES_LABEL_OLD].some((l) => line === l || line.startsWith(l + ":"));
}
function buildStridesLine(checked, detail) {
  if (!checked) return "";
  const d = (detail || "").trim();
  return d ? `${STRIDES_LABEL}: ${d}` : STRIDES_LABEL;
}
// "Pliometrija" — a bare tick-box line under "Kāpinājumi", same two types.
const PLYO_LABEL = "Pliometrija";
function isPlyoLine(line) {
  return typeof line === "string" && line.trim() === PLYO_LABEL;
}
function stridesDetailOf(line) {
  const i = line.indexOf(":");
  return i === -1 ? "" : line.slice(i + 1).trim();
}

// Collects the "Izveidot jaunu treniņu" builder's input boxes into one
// "details" text (see the explanation above). Returns an object
// { title, details, ... } - `{ a, b }` here is an "object literal", roughly
// like a Python `dict`, except the keys are written without quotes and read
// with a dot (`obj.title`, not `obj["title"]`).
// Training types whose whole session is one line, "<Type>: duration; pulse" -
// Velo and Eliptiskais (the elliptical trainer). They have no warm-up, cool-down
// or drills, and the main line carries the type's own name instead of
// "Pamatdaļa:". Adding another such type means adding it here, to
// TEMPLATE_GROUPS, to the two type <select>s in index.html and to badgeForTitle.
const CARDIO_LINE_TYPES = ["Velo", "Eliptiskais"];
const isCardioLineType = (t) => CARDIO_LINE_TYPES.includes(t);
// "Velo: 1h; 130-140" -> the label, or "" for any other line.
const cardioLineLabel = (line) => CARDIO_LINE_TYPES.find((t) => (line || "").startsWith(t + ":")) || "";
const CARDIO_LABEL_RE = new RegExp("^(?:Pamatdaļa|" + CARDIO_LINE_TYPES.join("|") + "):\\s*");

// "Cita veida treniņš" used to fall back to that generic title when the name box
// was left empty, so the coach typed the real name ("Latvijas Kontūras
// skrējiens") into the comment instead. The name is now required: nothing is
// added, saved or applied until it is filled in. Returns true when it is fine.
function requireOtherRunName(typeValue, nameInput) {
  if (typeValue !== OTHER_RUN_TYPE || !nameInput || nameInput.value.trim()) return true;
  nameInput.classList.add("needs-value");
  nameInput.focus();
  alert("Ieraksti treniņa nosaukumu, piemēram, „Latvijas Kontūras skrējiens”. Komentārs ir piezīmēm, nevis nosaukumam.");
  return false;
}
document.addEventListener("input", (e) => {
  if (e.target.matches?.("#customName, #epCustomName")) e.target.classList.remove("needs-value");
});

function getGeneratedTraining() {
  const type = customType.value;

  if (isFreeTextType(type)) {
    const warmup = formatPart("Iesildīšanās", warmupDuration.value, warmupPulse.value, null, warmupAdditional.value);
    const drills = getDrillsPart();
    const cooldown = formatPart("Atsildīšanās", cooldownDuration.value, cooldownPulse.value, null, cooldownAdditional.value);
    // [a, b].filter(Boolean) drops every "empty" element (empty text, null,
    // undefined) - a short way to write Python's `[x for x in [a,b] if x]`.
    const lines = [warmup, drills].filter(Boolean);
    const mainText = customFreeText.value.trim();
    if (mainText) lines.push(`Pamatdaļa: ${mainText}`);
    if (mainDrills.checked) lines.push("Drill");
    const mainAdditionalText = mainAdditional.value.trim();
    if (mainAdditionalText) lines.push(`Papildus uzdevums: ${mainAdditionalText}`);
    if (cooldown) lines.push(cooldown);
    const otherFootwear = [];
    if (spikes.checked) otherFootwear.push("Naglenes");
    if (raceShoes.checked) otherFootwear.push("Sacensību apavi");
    if (otherFootwear.length) lines.push(`✓ ${otherFootwear.join(", ")}`);
    if (raceNutrition.checked) lines.push("✓ Sacensību uzturs");
    const title = type === TRAIL_TYPE ? TRAIL_TYPE : (customName.value.trim() || OTHER_RUN_TYPE);
    const customIcon = type === TRAIL_TYPE ? "" : getSelectedIcon("customIconPicker");
    return { title, details: lines.join("\n"), custom_icon: customIcon };
  }

  const isEasyOrLong = type === "Atjaunojošais/lēnais skrējiens" || type === "Garais skrējiens" || type === "Vidējas intensitātes skrējiens";
  const isSimple = type === "VFS" || type === "SFS";
  const isVelo = isCardioLineType(type);

  const warmup = isEasyOrLong
    ? formatPart("Iesildīšanās", warmupDuration.value, warmupPulse.value, null, warmupAdditional.value)
    : (isSimple || isVelo) ? "" : formatPart("Iesildīšanās", warmupDuration.value, warmupPulse.value, null, warmupAdditional.value);
  const drills = (isEasyOrLong || isSimple || isVelo) ? "" : getDrillsPart();
  const cooldown = isEasyOrLong
    ? formatPart("Atsildīšanās", cooldownDuration.value, cooldownPulse.value, null, cooldownAdditional.value)
    : (isSimple || isVelo) ? "" : formatPart("Atsildīšanās", cooldownDuration.value, cooldownPulse.value, null, cooldownAdditional.value);
  const lines = [warmup, drills].filter(Boolean);

  if (type === VAR_INTERVAL_TYPE) {
    const main = buildVarIntervalMain(varSegmentList, varLaps, varRestBetweenLaps);
    if (main) lines.push(main);
  } else if (isIntervalType(type)) {
    const count = repeatCount.value.trim();
    const len = intervalLength.value.trim();
    const pace = intervalPace.value.trim();
    const rest = restDuration.value.trim();
    let main = "Pamatdaļa: ";
    if (count && len) main += `${count}x${len}`;
    if (pace) main += ` (${pace.trim()})`;
    if (rest) main += `; caur ${rest}`;
    lines.push(main);
  } else {
    const mainLabel = isVelo ? type : "Pamatdaļa";
    let main = "";
    if (isSimple) {
      main = mainDuration.value.trim() ? `${mainLabel}: ${mainDuration.value.trim()}` : "";
    } else if (isVelo) {
      main = formatPart(mainLabel, mainDuration.value, mainPulse.value);
    } else {
      main = formatPart(mainLabel, mainDuration.value, mainPulse.value, tempoPace.value);
    }
    if (main) lines.push(main);
  }

  if (supportsStrides(type)) {
    const strides = buildStridesLine(includeStrides.checked, stridesDetail.value);
    if (strides) lines.push(strides);
    if (includePlyo.checked) lines.push(PLYO_LABEL);
  }

  const footwearParts = [];
  if (spikes.checked && isIntervalType(type)) footwearParts.push("Naglenes");
  if (raceShoes.checked && (isIntervalType(type) || type === "Tempa skrējiens")) footwearParts.push("Sacensību apavi");
  if (footwearParts.length) lines.push(`✓ ${footwearParts.join(", ")}`);

  // Grouped with the main part/footwear, not trailing after cooldown - the
  // owner's call 2026-09-05, reads more naturally next to what it applies to.
  if (raceNutrition.checked) lines.push("✓ Sacensību uzturs");

  if (cooldown) lines.push(cooldown);

  const koptreniņš = isSimple && document.getElementById("includeKoptreniņš")?.checked;
  const title = koptreniņš ? `${type} Koptreniņš` : type;
  return { title, details: lines.join("\n") };
}

function epFormatPart(label, durId, pulseId, paceId, additionalId) {
  const getVal = id => document.getElementById(id).value.trim();
  const dur = getVal(durId);
  if (!dur) return "";
  const pulseStr = getVal(pulseId);
  const paceStr = paceId ? getVal(paceId) : "";
  const additionalStr = additionalId ? getVal(additionalId) : "";
  let result = `${label}: ${dur}`;
  if (pulseStr) result += `; ${pulseStr}`;
  if (paceStr) result += `; ${paceStr}`;
  if (additionalStr) result += `; ${additionalStr}`;
  return result;
}

function getEditPlanTraining() {
  const type = document.getElementById("epType").value;

  if (isFreeTextType(type)) {
    const getVal = id => document.getElementById(id).value.trim();
    const getBool = id => document.getElementById(id).checked;

    const warmup = epFormatPart("Iesildīšanās", "epWarmupDuration", "epWarmupPulse", null, "epWarmupAdditional");
    const drills = getBool("epIncludeDrills") ? "Drill" : "";
    const cooldown = epFormatPart("Atsildīšanās", "epCooldownDuration", "epCooldownPulse", null, "epCooldownAdditional");
    const lines = [warmup, drills].filter(Boolean);
    const mainText = getVal("epFreeText");
    if (mainText) lines.push(`Pamatdaļa: ${mainText}`);
    if (getBool("epMainDrills")) lines.push("Drill");
    const mainAdditionalText = getVal("epMainAdditional");
    if (mainAdditionalText) lines.push(`Papildus uzdevums: ${mainAdditionalText}`);
    if (cooldown) lines.push(cooldown);
    const otherFootwear = [];
    if (getBool("epSpikes")) otherFootwear.push("Naglenes");
    if (getBool("epRaceShoes")) otherFootwear.push("Sacensību apavi");
    if (otherFootwear.length) lines.push(`✓ ${otherFootwear.join(", ")}`);
    if (getBool("epRaceNutrition")) lines.push("✓ Sacensību uzturs");
    const title = type === TRAIL_TYPE ? TRAIL_TYPE : (getVal("epCustomName") || OTHER_RUN_TYPE);
    const customIcon = type === TRAIL_TYPE ? "" : getSelectedIcon("epIconPicker");
    return { title, details: lines.join("\n"), custom_icon: customIcon };
  }

  const isEasyOrLong = type === "Atjaunojošais/lēnais skrējiens" || type === "Garais skrējiens" || type === "Vidējas intensitātes skrējiens";
  const isSimple = type === "VFS" || type === "SFS";
  const isVelo = isCardioLineType(type);

  const getVal = id => document.getElementById(id).value.trim();
  const getBool = id => document.getElementById(id).checked;

  const warmup = isEasyOrLong
    ? epFormatPart("Iesildīšanās", "epWarmupDuration", "epWarmupPulse", null, "epWarmupAdditional")
    : (isSimple || isVelo) ? "" : epFormatPart("Iesildīšanās", "epWarmupDuration", "epWarmupPulse", null, "epWarmupAdditional");
  const drills = (isEasyOrLong || isSimple || isVelo) ? "" : (getBool("epIncludeDrills") ? "Drill" : "");
  const cooldown = isEasyOrLong
    ? epFormatPart("Atsildīšanās", "epCooldownDuration", "epCooldownPulse", null, "epCooldownAdditional")
    : (isSimple || isVelo) ? "" : epFormatPart("Atsildīšanās", "epCooldownDuration", "epCooldownPulse", null, "epCooldownAdditional");
  const lines = [warmup, drills].filter(Boolean);

  if (type === VAR_INTERVAL_TYPE) {
    const main = buildVarIntervalMain(
      document.getElementById("epVarSegmentList"),
      document.getElementById("epVarLaps"),
      document.getElementById("epVarRestBetweenLaps")
    );
    if (main) lines.push(main);
  } else if (isIntervalType(type)) {
    const count = getVal("epRepeatCount");
    const len = getVal("epIntervalLength");
    const pace = getVal("epIntervalPace");
    const rest = getVal("epRestDuration");
    let main = "Pamatdaļa: ";
    if (count && len) main += `${count}x${len}`;
    if (pace) main += ` (${pace.trim()})`;
    if (rest) main += `; caur ${rest}`;
    lines.push(main);
  } else {
    const mainLabel = isVelo ? type : "Pamatdaļa";
    let main = "";
    if (isSimple) {
      main = getVal("epMainDuration") ? `${mainLabel}: ${getVal("epMainDuration")}` : "";
    } else if (isVelo) {
      main = epFormatPart(mainLabel, "epMainDuration", "epMainPulse");
    } else {
      main = epFormatPart(mainLabel, "epMainDuration", "epMainPulse", "epTempoPace");
    }
    if (main) lines.push(main);
  }

  if (supportsStrides(type)) {
    const strides = buildStridesLine(getBool("epIncludeStrides"), getVal("epStridesDetail"));
    if (strides) lines.push(strides);
    if (getBool("epIncludePlyo")) lines.push(PLYO_LABEL);
  }

  const footwearParts = [];
  if (getBool("epSpikes") && isIntervalType(type)) footwearParts.push("Naglenes");
  if (getBool("epRaceShoes") && (isIntervalType(type) || type === "Tempa skrējiens")) footwearParts.push("Sacensību apavi");
  if (footwearParts.length) lines.push(`✓ ${footwearParts.join(", ")}`);

  // Same order as getGeneratedTraining(): grouped with the main part/footwear,
  // before cooldown, not trailing after it.
  if (getBool("epRaceNutrition")) lines.push("✓ Sacensību uzturs");

  if (cooldown) lines.push(cooldown);

  const koptreniņš = isSimple && document.getElementById("epIncludeKoptreniņš")?.checked;
  const title = koptreniņš ? `${type} Koptreniņš` : type;
  return { title, details: lines.join("\n") };
}

const VAR_INTERVAL_TYPE = "Intervāli (dažāda garuma/ilguma)";
const SAME_INTERVAL_TYPE = "Intervāli (vienāda garuma/ilguma)";
const OTHER_RUN_TYPE = "Cita veida treniņš";
// Trail / mountain run: the same free-text form as "Cita veida treniņš" (tasks of
// any pace and length written as text) but with a fixed title and icon, so it
// needs no Nosaukums box and is its own row in the template lists.
const TRAIL_TYPE = "Taku/kalnu skrējiens";
function isFreeTextType(type) {
  return type === OTHER_RUN_TYPE || type === TRAIL_TYPE;
}
// Old name: trainings and templates saved under it still belong to the same group.
const OTHER_RUN_LEGACY_TYPE = "Cita veida skrējiens";

function isIntervalType(type) {
  return type === "Intervāli" || type === SAME_INTERVAL_TYPE || type === VAR_INTERVAL_TYPE;
}

function displayTitle(name) {
  // "Atjaunojošais/lēnais" reads as "un", but the trail run's slash stays a slash.
  if (name === TRAIL_TYPE) return name;
  return name ? name.replace(/\s*\(.*?\)\s*$/, "").replace(/\//g, " un ") : "";
}

// This is the first place the technique the app uses hundreds of times
// shows up: build a chunk of HTML as plain text (a template string with
// ${} slots) and write it into `.innerHTML =` - the browser turns it into
// real elements on its own. There is no template/component system (no
// React/Vue) - every time the data changes, the matching render*() function
// rewrites the HTML text completely from scratch and drops it into the
// page. When HTML has to be built from an array (e.g. one row per athlete),
// you'll usually see
// `array.map(x => \`<div>${x}</div>\`).join("")` - .map() returns an HTML
// chunk for each element (like a Python list comprehension), .join("")
// glues them all into one text.
function createVarSegmentRow(container, lengthVal, paceVal, restVal, repsVal) {
  const row = document.createElement("div");
  row.className = "var-segment-row";
  row.style.marginBottom = "6px";
  row.innerHTML = `
    <label>Garums/ilgums <input class="var-seg-length" type="text" value="${lengthVal || ""}" /></label>
    <label>Temps <input class="var-seg-pace" type="text" value="${paceVal || ""}" /></label>
    <label>Atpūta <input class="var-seg-rest" type="text" value="${restVal || ""}" /></label>
    <label>Reizes <input class="var-seg-reps" type="number" min="1" value="${repsVal || "1"}" style="width:60px" /></label>
    <button class="var-seg-remove" type="button">×</button>`;
  row.querySelector(".var-seg-remove").addEventListener("click", () => row.remove());
  container.appendChild(row);
}

function addVarSegmentRow(container) {
  createVarSegmentRow(container, "", "", "", "");
}

function clearVarSegments(container) {
  container.innerHTML = "";
}

function getVarSegmentData(container) {
  const rows = container.querySelectorAll(".var-segment-row");
  const segments = [];
  rows.forEach(row => {
    const length = row.querySelector(".var-seg-length")?.value.trim();
    const pace = row.querySelector(".var-seg-pace")?.value.trim();
    const rest = row.querySelector(".var-seg-rest")?.value.trim();
    const reps = parseInt(row.querySelector(".var-seg-reps")?.value) || 1;
    if (length) segments.push({ length, pace, rest, reps });
  });
  return segments;
}

// A written length is sometimes typed with a space before its unit ("1 km",
// "3 min") - every regex below that reads a segment's length expects it
// glued together the way the app itself always writes it ("1km"), so that
// one space is closed up before parsing. Same digit-then-unit pattern
// normalizeTrainingDetails() already uses for the "Biežāk lietotie" table,
// but this is analysis-only - nothing stored or shown to the coach changes.
function closeLengthUnitGap(s) {
  return (s || "").replace(/(\d)\s+(min|km|sek|h|s|m)(?![\p{L}\d])/gu, "$1$2");
}

// A rep written as a duration ("3min") rather than a distance ("400m") is
// already run for a fixed time, so there is nothing to log a finishing time
// against - the box for it collects the athlete's own pace instead (e.g.
// "3:50"), compared directly against the planned pace with no distance
// conversion. The box needs a hint saying so, since it otherwise looks
// identical to a distance rep's elapsed-time box.
function isDurationLength(lengthStr) {
  return !parseDistanceMeters(lengthStr) && !!parseDurationSeconds(closeLengthUnitGap(lengthStr));
}

function isVarIntervalLine(line) {
  const mainIdx = line.indexOf("Pamatdaļa:");
  if (mainIdx === -1) return false;
  const after = closeLengthUnitGap(line.slice(mainIdx + "Pamatdaļa:".length));
  const m = after.match(/\S+\([^)]+\)/);
  return m && after.indexOf(" + ", m.index) !== -1;
}

function parseVarIntervalPaceBounds(line) {
  const bounds = {};
  const segments = closeLengthUnitGap(line).split(" + ");
  let segIdx = 0;
  segments.forEach((seg) => {
    const m = seg.match(/(?:(?:\d+-)?(\d+)x)?(\S+?)\(([^)]+)\)/);
    if (!m) return;
    const reps = parseInt(m[1]) || 1;
    const segBounds = parsePaceBounds(m[3].trim(), parseDistanceMeters(m[2]));
    if (!segBounds) return;
    for (let r = 0; r < reps; r++) {
      segIdx++;
      bounds[`seg${segIdx}`] = segBounds;
    }
  });
  return bounds;
}

function parseSegmentsFromVarLine(line) {
  const mainIdx = line.indexOf("Pamatdaļa:");
  if (mainIdx === -1) return { segments: [], laps: 1, restBetween: "" };
  let after = line.slice(mainIdx + "Pamatdaļa:".length).trim();

  let restBetween = "";
  const restMatch = after.match(/;\s*caur blokiem\s+(.+)/);
  if (restMatch) {
    restBetween = restMatch[1].trim();
    after = after.slice(0, restMatch.index).trim();
  }

  let laps = 1;
  const lapsMatch = after.match(/×\s*(\d+)\s*$/);
  if (lapsMatch) {
    laps = parseInt(lapsMatch[1]);
    after = after.replace(/×\s*\d+\s*$/, "").trim();
  }

  const parts = after.split(" + ").map(s => s.trim()).filter(Boolean);

  // reps and laps are two different things and both are honoured:
  // "6x400m + 4x200m × 3" is six 400s and four 200s, the whole block three
  // times over. reps is what the segment's own "Nx" says (1 without one) and
  // laps is the "× N" at the end. Reps used to be overwritten with the lap
  // count on an ungrouped line, which turned "400m + 200m × 3"
  // (400,200,400,200,400,200) into "3x400m + 3x200m" (400,400,400,200,200,200)
  // as soon as the coach reopened and saved it - a different session.
  // Reps can also be written as a range ("10-12x300m") - the coach's real
  // answer once the athlete gets to pick how many they manage; always read
  // as the upper number, same as the plain (non-Var) interval regexes.
  // The length itself is matched as digits-plus-unit rather than a bare \S+
  // so a space before the unit ("1 km", "3 min") is still captured as part
  // of the length instead of breaking the match on the "(" that follows -
  // unlike closeLengthUnitGap() elsewhere, this keeps the space so seg.length
  // still displays exactly as the coach typed it.
  const segRegex = /^(?:(?:\d+-)?(\d+)x)?(\d+(?:[.,]\d+)?\s?(?:km|m|min|minūtes|sek|sec|s|h)?)\(([^)]+)\)(?:\s*caur\s+(.+))?$/;
  const segments = parts.map(p => {
    const m = p.match(segRegex);
    if (m) {
      return {
        length: m[2].trim(),
        pace: m[3].trim(),
        rest: (m[4] || "").trim(),
        reps: parseInt(m[1]) || 1
      };
    }
    return { length: p, pace: "", rest: "", reps: 1 };
  });

  return { segments, laps, restBetween };
}

function buildVarIntervalMain(segmentListEl, lapsEl, restEl) {
  const segments = getVarSegmentData(segmentListEl);
  if (!segments.length) return "";
  // "Nx" is written only where it says something - a block of segments each
  // run once keeps its bare lengths, the way it always did.
  const anyMultiRep = segments.some(s => s.reps > 1);
  const parts = segments.map(s => {
    let p = anyMultiRep ? `${s.reps}x${s.length}` : s.length;
    if (s.pace) p += `(${s.pace})`;
    if (s.rest) p += ` caur ${s.rest}`;
    return p;
  });
  let main = "Pamatdaļa: " + parts.join(" + ");
  // The lap count rides alongside the per-segment reps now, instead of being
  // dropped whenever any segment had more than one rep.
  const laps = parseInt(lapsEl.value.trim()) || 1;
  if (laps > 1) main += ` × ${laps}`;
  const rest = restEl.value.trim();
  if (rest) main += `; caur blokiem ${rest}`;
  return main;
}

function parseVarIntervalMain(mainText, segmentListEl, lapsEl, restEl) {
  clearVarSegments(segmentListEl);
  const result = parseSegmentsFromVarLine(mainText);
  result.segments.forEach(s => createVarSegmentRow(segmentListEl, s.length, s.pace, s.rest, s.reps));
  if (!segmentListEl.children.length) {
    createVarSegmentRow(segmentListEl, "", "", "", "");
  }
  lapsEl.value = String(result.laps);
  if (result.restBetween) restEl.value = result.restBetween;
}
// #endregion

// #region Week/month range helper functions
function getSelectedAthleteId() {
  return athleteSelect.value;
}

// "Saglabāt jaunu tikai šim sportistam" names the athlete instead of saying
// "šim sportistam" (this athlete) - clearer when the coach has several
// athletes' calendars open across tabs/sessions. Falls back to the generic
// wording when no athlete is selected (mirrors the training bar's own
// behaviour, which stays usable without a selection).
function updateSaveTemplateForAthleteLabel() {
  const keyword = document.querySelector("#saveTemplateForAthleteBtn .btn-keyword");
  if (!keyword) return;
  const athlete = athletes.find(a => a.id === getSelectedAthleteId());
  keyword.textContent = athlete ? athlete.full_name : "šim sportistam";
  // The template dropdown beside it names the athlete too.
  const dropLabel = document.getElementById("athleteTemplatesLabel");
  if (dropLabel) dropLabel.textContent = athlete ? `Tikai ${athlete.full_name} sagataves` : "Tikai šī sportista sagataves";
}

function getWeekLabel(date) {
  const monday = getMonday(date);
  const sunday = addDays(monday, 6);
  const formatter = new Intl.DateTimeFormat("lv-LV", { day: "numeric", month: "long" });
  return `${formatter.format(monday)} - ${formatter.format(sunday)}`;
}

function weekRangeShort(date) {
  const monday = getMonday(date);
  const sunday = addDays(monday, 6);
  const f = (d) => `${d.getDate()}.${d.getMonth() + 1}.`;
  return `${f(monday)}-${f(sunday)}`;
}

function getWeekEnd(weekStart) {
  return addDays(weekStart, 6);
}

function getMonthStart(date) {
  return new Date(date.getFullYear(), date.getMonth(), 1);
}

function getMonthEnd(date) {
  return new Date(date.getFullYear(), date.getMonth() + 1, 0);
}

// The month view always draws whole Monday-Sunday weeks, so the first and last
// row can reach into the neighbouring months. Data has to be fetched for that
// wider range, not just the calendar month, or those days render empty.
function getMonthGridStart(date) {
  const d = getMonthStart(date);
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  return d;
}

function getMonthGridEnd(date) {
  const d = getMonthEnd(date);
  d.setDate(d.getDate() + ((7 - d.getDay()) % 7));
  return d;
}

const monthNamesLV = [
  "Janvāris", "Februāris", "Marts", "Aprīlis", "Maijs", "Jūnijs",
  "Jūlijs", "Augusts", "Septembris", "Oktobris", "Novembris", "Decembris",
];

function getMonthNameLV(date) {
  return monthNamesLV[date.getMonth()] + " " + date.getFullYear();
}
// #endregion

// #region Loading data from Supabase
// The functions here fetch data from Supabase (see db.js) and write it into
// the global variables from the top of the file (`plans`, `templates`,
// etc.) - see CLAUDE.md "Data flow pattern". `async function` + `await`
// means the function is allowed to "pause" and wait for the network
// response without freezing the whole page; `try { ... } catch (e) { ... }`
// is like Python's `try/except` - if the request fails, the `catch` block
// decides what happens instead (here - an empty list), so the page doesn't
// break.
async function loadAllData() {
  const athleteId = getSelectedAthleteId();
  if (!athleteId) return;

  await loadNonTemplateData();
}

// "Nedēļas plāns gatavs" email: when an athlete's week first fills in
// completely (the cross appears in that week's box in the athlete dropdown),
// the athlete gets one email. State, same "seen ID set in localStorage"
// pattern as the notification badges (CLAUDE.md):
//   - notifiedFullWeeks   : Set of "<athleteId>|<weekStartISO>" already emailed
//                           (or seeded), persisted per browser.
//   - weekStatusSeenAthletes : in-memory, this session only. The FIRST time
//                           this session computes an athlete's weeks, every
//                           already-complete week is seeded silently (no
//                           email) - that first pass is the baseline, not a
//                           change. Works whichever way round the login
//                           calls refreshWeekStatuses (all athletes / one).
let notifiedFullWeeks = new Set();
const weekStatusSeenAthletes = new Set();
try {
  const raw = localStorage.getItem("notifiedFullWeeks");
  if (raw) {
    const cutoff = formatDateISO(addDays(getMonday(new Date()), -28));
    notifiedFullWeeks = new Set(
      JSON.parse(raw).filter((k) => (k.split("|")[1] || "") >= cutoff),
    );
  }
} catch (e) { /* private mode / bad JSON - start empty */ }

function persistNotifiedFullWeeks() {
  try {
    localStorage.setItem("notifiedFullWeeks", JSON.stringify([...notifiedFullWeeks]));
  } catch (e) { /* ignore */ }
}

// The four boxes next to each athlete's name: this week and the next three.
// (It used to start at *next* Monday, so the week the coach is actually looking
// at was never one of the four.)
async function refreshWeekStatuses(athleteIds) {
  if (!athleteIds) {
    athleteIds = athletes.filter(a => a.role !== "coach").map(a => a.id);
  }
  if (!athleteIds.length) return;
  const startStr = formatDateISO(getMonday(new Date()));
  // Promise.all([...]) runs several `await`s CONCURRENTLY instead of one
  // after another (faster, since both are independent network requests),
  // and waits until both finish; `const [a, b] = [...]` is array
  // destructuring - it takes the results in order.
  const [statuses, blockTypes, filled] = await Promise.all([
    getWeekStatuses(athleteIds, startStr),
    getWeekBlockTypesForAthletes(athleteIds, startStr),
    getWeekFilledStatuses(athleteIds, startStr).catch(() => ({})),
  ]);
  // Merged, never replaced: selecting an athlete refreshes that one athlete
  // (loadNonTemplateData passes a single id), and a plain assignment there threw
  // away everyone else's boxes — the whole list then rendered as empty red
  // squares until the ↻ button was pressed.
  Object.assign(weekStatuses, statuses);
  Object.assign(weekBlockTypesByAthlete, blockTypes);
  Object.assign(weekFilledByAthlete, filled);
  maybeNotifyFullWeeks(statuses);
  renderAthleteDropdown();
}

// For every athlete/week that is now fully planned (cross shown) and hasn't
// been emailed about yet, send the athlete a "Nedēļas plāns gatavs" email.
// The first time this session sees a given athlete, its already-complete
// weeks are only recorded (seeded), never emailed - that pass is the
// baseline. See the notifiedFullWeeks / weekStatusSeenAthletes note above.
function maybeNotifyFullWeeks(statuses) {
  if (!isCoach()) return;
  const monday = getMonday(new Date());
  let changed = false;
  Object.entries(statuses).forEach(([athleteId, weeks]) => {
    const seedOnly = !weekStatusSeenAthletes.has(athleteId);
    weekStatusSeenAthletes.add(athleteId);
    (weeks || []).forEach((full, w) => {
      const start = addDays(monday, w * 7);
      const key = `${athleteId}|${formatDateISO(start)}`;
      if (!full) {
        // Week fell back to not-full while its email was still waiting in the
        // athlete's digest (e.g. the coach deleted the plan that had completed
        // it) - take it out and let it re-notify if it fills again.
        if (cancelWeekReadyNotification(athleteId, key)) {
          notifiedFullWeeks.delete(key);
          changed = true;
        }
        return;
      }
      if (notifiedFullWeeks.has(key)) return;
      notifiedFullWeeks.add(key);
      changed = true;
      if (seedOnly) return;
      const end = addDays(start, 6);
      const range = `${start.getDate()}.${start.getMonth() + 1}.–${end.getDate()}.${end.getMonth() + 1}.`;
      queueWeekReadyNotification(athleteId, key, range);
    });
  });
  if (changed) persistNotifiedFullWeeks();
}

// "Sportists ir aizpildījis nedēļu": once an athlete has dealt with every training in
// a week - an execution logged, or "Neizpildīts treniņš" ticked - the coach gets one
// e-mail, so a Sunday review does not have to wait for or hunt down the athlete.
// Only for a week that is fully planned (the cross beside the athlete's name), so a
// half-planned week can never count as finished. Sent from the athlete's browser at
// the moment of the last save; remembered per browser (the owner cannot add a column),
// so it goes out once per week per device. Nothing here knows about Strava.
let notifiedWeekDone = new Set();
try {
  const raw = localStorage.getItem("notifiedWeekDone");
  if (raw) notifiedWeekDone = new Set(JSON.parse(raw).slice(-60));
} catch (e) { /* start empty */ }

async function maybeNotifyWeekDone(athleteId, dateStr) {
  try {
    if (isCoach() || !athleteId || !dateStr) return;
    const monday = getMonday(new Date(dateStr + "T00:00:00"));
    const startStr = formatDateISO(monday);
    const key = `${athleteId}|${startStr}`;
    if (notifiedWeekDone.has(key)) return;
    const statuses = await getWeekStatuses([athleteId], startStr);
    if (!statuses[athleteId]?.[0]) return; // week not fully planned
    const weekPlans = await getPlans(athleteId, startStr, formatDateISO(addDays(monday, 6)));
    if (!weekPlans.length) return;
    const logged = await getPlanIdsWithLogs(weekPlans.map((p) => p.id));
    if (!weekPlans.every((p) => p.completed === false || logged.has(p.id))) return;
    notifiedWeekDone.add(key);
    try { localStorage.setItem("notifiedWeekDone", JSON.stringify([...notifiedWeekDone])); } catch (e) { /* ignore */ }
    const end = addDays(monday, 6);
    const range = `${monday.getDate()}.${monday.getMonth() + 1}.–${end.getDate()}.${end.getMonth() + 1}.`;
    const who = currentProfile?.full_name || "Sportists";
    queueNotificationEmail("week-done:" + key, {
      target: "coach",
      subject: `Nedēļa aizpildīta: ${who} (${range})`,
      message: `${who} ir aizpildījis visus nedēļas ${range} treniņus.\n\nAtver lietotni: ${NOTIFY_APP_URL}`,
    });
  } catch (e) {
    console.error("week-done notification failed", e);
  }
}

// Awaits a promise and returns `fallback` if it fails, so one failed query never
// stops the rest. TOP LEVEL on purpose: it used to be declared inside
// loadNonTemplateData(), so applyYearFilter() and loadWeekOverviewPlanData()
// called a function that did not exist in their scope - the year switch then
// threw before redrawing anything and the sidebar lists kept the old year.
async function safeGet(promise, fallback) {
  try { return await promise; } catch (e) { return fallback; }
}

async function loadNonTemplateData() {
  const athleteId = getSelectedAthleteId();
  if (!athleteId) return;

  showLoading();

  const weekStart = currentWeekStart;
  const weekEnd = getWeekEnd(weekStart);
  const weekStartStr = formatDateISO(weekStart);
  const weekEndStr = formatDateISO(weekEnd);

  const [
    plansRes,
    racesRes,
    logEntriesRes,
    recordsRes,
    weeklyTrendRes,
    monthlyTrendRes,
    dayNotesRes,
    weeklySummaryRes,
    restrictionsRes,
    weekBlockTypesRes,
    weeklyReviewsRes,
    diaryEntriesRes,
    selfTestsRes,
    polarTestsRes,
    healthEntriesRes,
    labTestsRes,
    ruffierTestsRes,
    lactateTestsRes,
    allPlansRes,
    allLogEntriesRes,
  ] = await Promise.all([
    safeGet(getPlans(athleteId, weekStartStr, weekEndStr), []),
    safeGet(getRacesForWeek(athleteId, weekStartStr, weekEndStr), []),
    safeGet(getLogEntries(athleteId, weekStartStr, weekEndStr), []),
    safeGet(getRecords(athleteId), []),
    safeGet(loadWeeklyTrend(athleteId), []),
    safeGet(loadMonthlyTrend(athleteId), []),
    safeGet(getDayNotes(athleteId, weekStartStr, weekEndStr), []),
    safeGet(getWeeklySummary(athleteId, weekStartStr), null),
    safeGet(getRestrictions(athleteId), []),
    safeGet(getWeekBlockTypes(athleteId), []),
    safeGet(getWeeklyReviewsForAthlete(athleteId), []),
    safeGet(getDiaryEntries(athleteId), []),
    safeGet(getSelfTests(athleteId), []),
    safeGet(getPolarTests(athleteId), []),
    safeGet(getHealthEntries(athleteId), []),
    safeGet(getLabTests(athleteId), []),
    safeGet(getRuffierTests(athleteId), []),
    safeGet(getLactateTests(athleteId), []),
    safeGet(getAllPlans(athleteId), []),
    safeGet(getAllLogEntries(athleteId), []),
  ]);

  plans = plansRes;
  races = racesRes;
  logEntries = logEntriesRes;
  records = recordsRes;
  weeklyTrend = weeklyTrendRes;
  monthlyTrend = monthlyTrendRes;
  dayNotes = dayNotesRes;
  weeklySummary = weeklySummaryRes;
  restrictions = restrictionsRes;
  weekBlockTypes = weekBlockTypesRes;
  weeklyReviews = weeklyReviewsRes;
  diaryEntries = diaryEntriesRes;
  selfTests = selfTestsRes;
  polarTests = polarTestsRes;
  healthEntries = healthEntriesRes;
  labTests = labTestsRes;
  ruffierTests = ruffierTestsRes;
  lactateTests = lactateTestsRes;
  allPlans = allPlansRes;
  allLogEntries = allLogEntriesRes;

  await safeGet(refreshAthleteHealthSet(), undefined);
  // "The coach has seen it" — so only the coach may clear the ! next to a name.
  // This used to run for the athlete too, which meant an athlete who ticked
  // "Neizpildīts treniņš" wiped their own warning the next time they opened
  // their calendar, before the coach ever saw it.
  if (activeRole === "coach") {
    await safeGet(acknowledgeNotCompletedPlans(athleteId), undefined);
  }
  await safeGet(refreshAthleteNotCompletedSet(), undefined);
  // Coach only — the 📒 lives in the athlete dropdown, which the athlete's own
  // view never renders, so this would be a query with nowhere to show.
  if (activeRole === "coach") {
    await safeGet(refreshAthleteDiarySet(), undefined);
    await safeGet(refreshAthleteQuestionSet(), undefined);
  }

  if (logEntries.length && (!weeklySummary || (!weeklySummary.run_km && !weeklySummary.run_min && !weeklySummary.vfs_sfs_min && !weeklySummary.velo_min && !weeklySummary.elipt_min))) {
    const autoRunKm = logEntries.reduce((s, e) => s + (e.distance_km || 0), 0);
    const autoTotalMin = logEntries.reduce((s, e) => s + (e.duration_min || 0), 0);
    const autoGymMin = logEntries.filter(e => e.activity_type === "gym").reduce((s, e) => s + (e.duration_min || 0), 0);
    const autoBikeMin = logEntries.filter(e => e.activity_type === "bike").reduce((s, e) => s + (e.duration_min || 0), 0);
    try {
      await upsertWeeklySummary({
        athlete_id: athleteId,
        week_start: weekStartStr,
        run_km: autoRunKm,
        run_min: autoTotalMin / 60,
        vfs_sfs_min: autoGymMin / 60,
        velo_min: autoBikeMin / 60,
        coach_comment: weeklySummary?.coach_comment || "",
        athlete_comment: weeklySummary?.athlete_comment || "",
      });
      weeklySummary = await getWeeklySummary(athleteId, weekStartStr);
    } catch (e) {
    console.error(e);
  }
  }

  if (viewMode === "month") {
    const ms = formatDateISO(getMonthGridStart(currentMonthDate));
    const me = formatDateISO(getMonthGridEnd(currentMonthDate));
    const [mp, mr, ml, md] = await Promise.all([
      safeGet(getPlans(athleteId, ms, me), []),
      safeGet(getRacesForWeek(athleteId, ms, me), []),
      safeGet(getLogEntries(athleteId, ms, me), []),
      safeGet(getDayNotes(athleteId, ms, me), []),
    ]);
    monthPlans = mp;
    monthRaces = mr;
    monthLogEntries = ml;
    monthDayNotes = md;
  }

  await refreshWeekStatuses([athleteId]);
  render();
  refreshRaceCalendar();
  hideLoading();
}

function showLoading() {
  document.getElementById("loadingOverlay").hidden = false;
}

function hideLoading() {
  document.getElementById("loadingOverlay").hidden = true;
}

async function initApp() {
  try {
    activeRole = currentProfile?.role || "athlete";
    athleteSelectorPanel.hidden = activeRole !== "coach";
    athletes = activeRole === "coach" ? await getAthletes() : [currentProfile];


    if (activeRole === "athlete") {
      athleteSelect.value = currentUser.id;
    }

    renderAthleteDropdown();
    render();

    try {
      templates = await getTemplates(null);
    } catch (e) {
      templates = [];
    }

    await loadAllData();
    if (activeRole === "athlete") scrollToToday();
    // The three name badges are cross-athlete, so they must not wait for an
    // athlete to be selected — loadNonTemplateData (which also refreshes them)
    // returns immediately while the dropdown still says "Izvēlies sportistu...".
    if (activeRole === "coach") {
      await Promise.all([
        refreshAthleteHealthSet(),
        refreshAthleteNotCompletedSet(),
        refreshAthleteDiarySet(),
        refreshAthleteQuestionSet(),
      ]);
      await refreshWeekStatuses();
    }
  } catch (e) {
    console.error("initApp error:", e);
  }
}

// Athlete on a phone: once, right after opening the portal, bring today's day
// into view (it sits under the header, week controls and comments otherwise).
// Only here, never on a later redraw, so the page does not jump while reading.
function scrollToToday() {
  if (window.innerWidth > 1040) return;
  // A short wait, so the week just drawn has its final height.
  setTimeout(() => {
    document.querySelector("#calendarGrid .day-column.today")?.scrollIntoView({ block: "start", inline: "start" });
  }, 150);
}

window.initApp = initApp;
// #endregion

// #region Athlete list, templates, and "Biežāk lietotie"
// renderAthleteDropdown draws the athlete dropdown in the sidebar
// (including the four week squares and the ⚕/!/📒 icons next to the name);
// renderTemplates and renderFrequentTable draw the templates and "Biežāk
// lietotie" lists that the coach can click to load into the training
// builder.
// Remembers which week boxes were already finished at the last draw, so the cross
// is "drawn in" only when a box goes from unfinished to finished while the coach
// is looking, never on the first load (no earlier value = nothing to animate).
const lastWeekDone = {};
const nextWeekDone = {};
let weekDoneCommitQueued = false;

// The order athletes are listed in, everywhere a coach picks one: as loaded
// (by name), with the test account last.
function athletesInListOrder() {
  return athletes.filter((a) => a.full_name !== TEST_ATHLETE_NAME)
    .concat(athletes.filter((a) => a.full_name === TEST_ATHLETE_NAME));
}

function renderAthleteDropdown() {
  const trigger = document.getElementById("dropdownTrigger");
  const list = document.getElementById("dropdownList");
  const selected = document.getElementById("dropdownSelected");

  // Preserve current selection before repopulating options
  const currentValue = athleteSelect.value;

  // Populate hidden select for ALL roles so .value persists
  athleteSelect.innerHTML = athletes.map(a => `<option value="${a.id}"></option>`).join("");

  // Restore selection after repopulating
  if (currentValue) {
    athleteSelect.value = currentValue;
  } else if (activeRole === "coach") {
    // Populating a <select> with no option marked "selected" makes the browser
    // default to the first option — undo that so "nothing selected yet" persists.
    athleteSelect.selectedIndex = -1;
  }

  if (!athleteSelect.value && activeRole === "athlete" && currentUser) {
    athleteSelect.value = currentUser.id;
  }

  if (activeRole !== "coach" || !athletes.length) {
    if (trigger) trigger.hidden = true;
    if (list) list.innerHTML = "";
    return;
  }
  if (trigger) trigger.hidden = false;
  if (!trigger || !list || !selected) return;

  // One box per week: this week and the next three.
  //   - the tick appears only when the whole week is covered (a training, a
  //     marked rest day or a race on all seven days) — getWeekStatuses decides;
  //   - the frame takes the week block type's colour as soon as the type is set,
  //     whether or not the week is finished (owner's call 2026-08-05), and the
  //     tick is drawn in that same colour;
  //   - a week with no type is red until it is finished, then green.
  function weekIndicators(athleteId) {
    const statuses = weekStatuses[athleteId];
    if (!statuses) return '<span class="week-slot week-slot-no-plans"></span><span class="week-slot week-slot-no-plans"></span><span class="week-slot week-slot-no-plans"></span><span class="week-slot week-slot-no-plans"></span>';
    const blockTypes = weekBlockTypesByAthlete[athleteId] || [];
    return statuses
      .map((full, i) => {
        const blockType = blockTypes[i];
        const classes = ["week-slot"];
        if (full) classes.push("week-slot-done");
        // The athlete has dealt with every training of a fully planned week: only the cross turns green.
        const filled = full && !!weekFilledByAthlete[athleteId]?.[i];
        if (filled) classes.push("week-slot-filled");
        const doneKey = `${athleteId}:${i}`;
        if (full && lastWeekDone[doneKey] === false) classes.push("week-slot-just-done");
        nextWeekDone[doneKey] = !!full;
        if (!weekDoneCommitQueued) {
          weekDoneCommitQueued = true;
          setTimeout(() => {
            Object.assign(lastWeekDone, nextWeekDone);
            weekDoneCommitQueued = false;
          }, 0);
        }
        if (blockType) classes.push(`week-slot-type-${blockType}`);
        // The red "nothing planned yet" frame is only for a week the coach has
        // not marked in any way — a typed week shows its own colour instead.
        else if (!full) classes.push("week-slot-no-plans");
        // The box is empty; a finished week's cross is drawn by CSS off
        // .week-slot-done, so it takes the block type's colour by itself.
        return `<span class="${classes.join(" ")}"${filled ? ' title="Sportists ir aizpildījis nedēļu"' : ""}></span>`;
      })
      .join("");
  }

  if (athleteSelect.value) {
    const selectedAthlete = athletes.find((a) => a.id === athleteSelect.value);
    if (selectedAthlete) {
      const selectedHealthBadge = athleteHealthSet.has(selectedAthlete.id) ? '<span class="health-dropdown-badge">⚕</span> ' : "";
      const selectedNotCompletedBadge = athleteNotCompletedSet.has(selectedAthlete.id) ? '<span class="not-completed-icon">!</span> ' : "";
      const selectedDiaryBadge = athleteDiarySet.has(selectedAthlete.id) ? '<span class="diary-dropdown-badge" title="Jauns dienasgrāmatas ieraksts">📒</span> ' : "";
      selected.innerHTML = `<span class="athlete-name">${selectedHealthBadge}${selectedNotCompletedBadge}${selectedDiaryBadge}${athleteQuestionSet.has(selectedAthlete.id) ? '<span class="question-dropdown-badge" title="Jautājums gaida atbildi">❓</span> ' : ""}${selectedAthlete.full_name}</span><span class="athlete-indicators">${weekIndicators(selectedAthlete.id)}</span>`;
    } else {
      selected.innerHTML = "";
    }
  } else {
    selected.innerHTML = "Izvēlies sportistu...";
  }

  // Header row above the four week boxes: each week's Monday date, so the coach
  // can tell at a glance which column is which week. Same 0/7/14/21-day walk
  // from this Monday that getWeekStatuses()/getWeekBlockTypesForAthletes() use.
  const weekColBase = getMonday(new Date());
  const weekColLabels = [0, 7, 14, 21].map((o) => {
    const d = addDays(weekColBase, o);
    return `<span>${d.getDate()}.</span><span>${d.getMonth() + 1}.</span>`;
  });
  const weekHeader = `<div class="athlete-week-header"><span class="athlete-name"></span>` +
    `<span class="athlete-indicators">` +
    weekColLabels.map((l, i) => `<span class="week-col-label${i === 0 ? " is-this-week" : ""}">${l}</span>`).join("") +
    `</span></div>`;

  // The test account always sits last, under a thin line after the real athletes.
  const listAthletes = athletesInListOrder();
  const firstTestIdx = listAthletes.findIndex((a) => a.full_name === TEST_ATHLETE_NAME);

  list.innerHTML = weekHeader + listAthletes
    .map((a, idx) => {
      const isSelected = a.id === athleteSelect.value;
      const healthBadge = athleteHealthSet.has(a.id) ? '<span class="health-dropdown-badge">⚕</span> ' : "";
      const notCompletedBadge = athleteNotCompletedSet.has(a.id) ? '<span class="not-completed-icon">!</span> ' : "";
      const diaryBadge = athleteDiarySet.has(a.id) ? '<span class="diary-dropdown-badge" title="Jauns dienasgrāmatas ieraksts">📒</span> ' : "";
      const testSep = idx === firstTestIdx && idx > 0 ? " athlete-row-test-first" : "";
      return `<div class="athlete-row ${isSelected ? "selected" : ""}${testSep}" data-athlete-id="${a.id}">
        <span class="athlete-name">${healthBadge}${notCompletedBadge}${diaryBadge}${athleteQuestionSet.has(a.id) ? '<span class="question-dropdown-badge" title="Jautājums gaida atbildi">❓</span> ' : ""}${a.full_name}</span>
        <span class="athlete-indicators">${weekIndicators(a.id)}</span>
      </div>`;
    })
    .join("");
}

// One group per training type — deliberately not lumped together (the three
// easy/medium/long runs used to share one group, and the two interval kinds
// another), so a list of templates or of most-used trainings never mixes two
// kinds of session under one heading.
// "Intervāli" without a suffix is the legacy type name, kept so older rows
// still land in the equal-length group.
const TEMPLATE_GROUPS = [
  { key: "easy", label: "Atjaunojošie/lēnie skrējieni", types: ["Atjaunojošais/lēnais skrējiens"] },
  { key: "medium", label: "Vidējas intensitātes skrējieni", types: ["Vidējas intensitātes skrējiens"] },
  { key: "long", label: "Garie skrējieni", types: ["Garais skrējiens"] },
  { key: "intervals_same", label: "Intervāli (vienāda garuma/ilguma)", types: [SAME_INTERVAL_TYPE, "Intervāli"] },
  { key: "intervals_var", label: "Intervāli (dažāda garuma/ilguma)", types: [VAR_INTERVAL_TYPE] },
  { key: "tempo", label: "Tempa skrējieni", types: ["Tempa skrējiens"] },
  { key: "trail", label: "Taku/kalnu skrējieni", types: [TRAIL_TYPE] },
  { key: "other", label: "Citi skrējieni", types: [OTHER_RUN_TYPE, OTHER_RUN_LEGACY_TYPE] },
  { key: "vfs_sfs", label: "VFS/SFS", types: ["VFS", "SFS"] },
  { key: "velo", label: "Velo/Eliptiskais", types: ["Velo", "Eliptiskais"] },
];

// The most-used table is every group but VFS/SFS, which is excluded from it
// entirely and not even counted. In the template dropdowns Velo and Eliptiskais
// are one group, but here (owner's call 2026-11-15) each has its own row, the
// last two, below "Citi skrējieni".
const FREQUENT_GROUPS = TEMPLATE_GROUPS.filter((g) => g.key !== "vfs_sfs" && g.key !== "velo").concat([
  { key: "velo_only", label: "Velo", types: ["Velo"] },
  { key: "eliptiskais_only", label: "Eliptiskais", types: ["Eliptiskais"] },
]);

function renderTemplates() {
  const athleteId = getSelectedAthleteId();
  const allTemplates = templates.filter(t => !t.athlete_id);
  const athleteTemplates = templates.filter(t => t.athlete_id === athleteId);

  renderTemplateDropdown("allTemplatesDropdown", allTemplates);
  renderTemplateDropdown("athleteTemplatesDropdown", athleteTemplates);
}

function renderTemplateDropdown(containerId, templatesList) {
  const container = document.getElementById(containerId);
  if (!container) return;
  const listEl = container.querySelector(".template-dropdown-list");
  const selectedEl = container.querySelector(".dropdown-selected");

  const groups = [];
  for (const group of TEMPLATE_GROUPS) {
    const groupTemplates = templatesList.filter(t => group.types.includes(t.name));
    if (groupTemplates.length > 0) {
      groups.push({ ...group, templates: groupTemplates });
    }
  }

  listEl.innerHTML = groups.map(group => `
    <div class="template-dropdown-group">
      <div class="template-dropdown-group-title">${group.label}</div>
      ${group.templates.map(t => {
        const details = t.details ? formatDetailsForCard(t.details).replace(/\n/g, ' | ') : '';
        const isSelected = selectedTemplateId === t.id;
        return `<div class="template-dropdown-item ${isSelected ? 'selected' : ''}" data-template-id="${t.id}">
          <div class="template-dropdown-item-name">${t.name}</div>
          ${details ? `<div class="template-dropdown-item-details">${details}</div>` : ''}
        </div>`;
      }).join('')}
    </div>
  `).join('');

  const selected = templatesList.find(t => t.id === selectedTemplateId);
  if (selected) {
    selectedEl.textContent = selected.name;
  } else {
    selectedEl.textContent = "Izvēlies sagatavi...";
  }
}

// ---- "Biežāk lietotie" — most used trainings across every athlete ----

const FREQUENT_MONTHS = 4;
const FREQUENT_PER_GROUP = 5;

// True for a written value that is only a number/time, i.e. a pace or a pulse:
// "130-140", "4:30", "4:30/km", "1:20-1:25", "90s". Anything containing real
// words ("caur 2min", "ar Drills") is content and must survive normalisation.
function isPaceOrPulseToken(str) {
  const s = (str || "").trim();
  if (!s) return false;
  return /^[\d:.,\s-]+$/.test(s)
    || /^[\d:.,\s-]+\/\s*[^\s/]+$/.test(s)
    || /^[\d:.,\s-]+(s|sek|min|km)$/i.test(s);
}

// Strips everything athlete-specific (pace, pulse) out of a training, so that
// the same session prescribed to a fast and a slow athlete counts as one.
// Positions are preserved — a dropped middle field becomes an empty slot rather
// than shifting the field after it, because loadTemplateToForm() reads
// "Iesildīšanās: <duration>; <pulse>; <extra>" positionally.
function normalizeTrainingDetails(details) {
  const FIELD_LINES = ["Iesildīšanās", "Atsildīšanās", "Pamatdaļa", ...CARDIO_LINE_TYPES];
  return (details || "")
    .split("\n")
    .map((raw) => {
      // Interval pace sits in brackets: "6x400m (1:20-1:25); caur 2min".
      // Only brackets holding a bare number are a pace — leave prose alone.
      let line = raw.trim().replace(/\s*\(([^)]*)\)/g, (m, inner) =>
        isPaceOrPulseToken(inner) ? "" : m);
      const colon = line.indexOf(":");
      const label = colon === -1 ? "" : line.slice(0, colon).trim();
      if (FIELD_LINES.includes(label)) {
        const parts = line.slice(colon + 1).split(";").map((p) => p.trim());
        const kept = parts.map((p, i) => (i === 0 || !isPaceOrPulseToken(p) ? p : ""));
        while (kept.length && !kept[kept.length - 1]) kept.pop();
        line = `${label}: ${kept.join("; ")}`;
      }
      // The coach writes the same duration several ways — "60 min", "60min",
      // "75'", "5 minūtes" — and without this each spelling became its own
      // entry in the table with the count split between them. Every way of
      // writing minutes is rewritten to "min" with no space, and that tight
      // form is what the table shows and what gets loaded back into the
      // builder.
      // Note "m" is metres, never minutes ("400m"), so it is only ever
      // space-closed, never rewritten.
      return line
        .replace(/(\d)\s*(?:['′]|min\.|minūt\p{L}*)/gu, "$1min")
        .replace(/(\d)\s+(min|km|sek|h|s|m)(?![\p{L}\d])/gu, "$1$2")
        .replace(/\s+/g, " ")
        .trim();
    })
    .filter(Boolean)
    .join("\n");
}

// Returns ready HTML, like the template dropdown's own details line. Dropped
// fields leave "…; ; …" behind, which parses correctly but reads badly, so the
// empty slots are tidied away for display only.
function frequentDetailsForDisplay(details) {
  const cleaned = (details || "")
    .replace(/;\s*(?=;)/g, "")
    .replace(/;\s*$/gm, "");
  // One span per part (Iesildīšanās / Pamatdaļa / Atsildīšanās) rather than one
  // run of text joined by "|", so the phone layout can put each on its own line
  // in CSS. Side by side, the three parts make the column as wide as their sum
  // and the whole table has to be dragged sideways to be read.
  return formatDetailsForCard(escapeHtml(cleaned))
    .split("\n")
    .map((line) => `<span class="frequent-cell-line">${line}</span>`)
    .join("");
}

function frequentGroupKey(title) {
  const base = (title || "").replace(/\s*Koptreniņš\s*$/, "").trim();
  const group = FREQUENT_GROUPS.find((g) => g.types.includes(base)) || TEMPLATE_GROUPS.find((g) => g.types.includes(base));
  // No group at all means a coach-written name ("Fartleks") — that is what
  // "Citi skrējieni" is for. VFS/SFS does match a group, just not one this
  // table covers, and those are dropped rather than swept into "Citi".
  if (!group) return "other";
  return FREQUENT_GROUPS.some((g) => g.key === group.key) ? group.key : null;
}

// One pass over every athlete's recent plans -> per group, the most used
// trainings, most used first.
function buildFrequentTrainings(rows) {
  const counts = new Map();
  for (const row of rows) {
    const title = (row.title || "").trim();
    const details = normalizeTrainingDetails(row.details);
    if (!title || !details) continue;
    const group = frequentGroupKey(title);
    if (group === null) continue;
    const key = `${title}\u0000${details}`;
    const entry = counts.get(key);
    if (entry) {
      entry.count += 1;
    } else {
      counts.set(key, { key, title, details, count: 1, group });
    }
  }
  const byGroup = {};
  for (const entry of counts.values()) {
    (byGroup[entry.group] = byGroup[entry.group] || []).push(entry);
  }
  for (const key of Object.keys(byGroup)) {
    byGroup[key].sort((a, b) => b.count - a.count || a.title.localeCompare(b.title));
    byGroup[key] = byGroup[key].slice(0, FREQUENT_PER_GROUP);
  }
  return byGroup;
}

async function loadFrequentTrainings() {
  if (frequentTrainings || frequentLoading) return;
  frequentLoading = true;
  renderFrequentTable();
  try {
    const since = new Date();
    since.setMonth(since.getMonth() - FREQUENT_MONTHS);
    const athleteIds = athletes.map((a) => a.id);
    const rows = await getPlanTitlesSince(athleteIds, formatDateISO(since));
    frequentTrainings = buildFrequentTrainings(rows);
  } catch (e) {
    console.error(e);
    frequentTrainings = {};
  }
  frequentLoading = false;
  renderFrequentTable();
}

function renderFrequentTable() {
  const panel = document.getElementById("frequentPanel");
  if (!panel) return;
  panel.hidden = activeRole !== "coach";
  if (panel.hidden) return;

  const tableEl = document.getElementById("frequentTable");
  frequentVisible = [];

  if (frequentLoading) {
    tableEl.innerHTML = '<p class="frequent-empty">Ielādē...</p>';
    return;
  }
  if (!frequentTrainings) {
    tableEl.innerHTML = "";
    return;
  }
  if (!Object.values(frequentTrainings).some((items) => items.length)) {
    tableEl.innerHTML = `<p class="frequent-empty">Pēdējos ${FREQUENT_MONTHS} mēnešos nav ieplānotu treniņu.</p>`;
    return;
  }

  // One row per training type, always all of them — an empty row still says
  // "nothing used here recently", which is itself worth seeing at a glance.
  // Cells are addressed by their position in frequentVisible, not by their key:
  // the key is a whole multi-line training, and a newline does not survive a
  // round trip through an HTML attribute.
  tableEl.innerHTML = `
    <div class="frequent-grid">
      ${FREQUENT_GROUPS.map((group) => {
        const items = frequentTrainings[group.key] || [];
        const cells = items.map((item) => {
          const idx = frequentVisible.push(item) - 1;
          return `
            <button type="button" class="frequent-cell${selectedFrequentKey === item.key ? " selected" : ""}" data-frequent-idx="${idx}">
              <span class="frequent-cell-count">${item.count}x</span>
              <span class="frequent-cell-details">${frequentDetailsForDisplay(item.details)}</span>
            </button>`;
        }).join("");
        const blanks = Array.from({ length: FREQUENT_PER_GROUP - items.length },
          () => '<span class="frequent-cell frequent-cell-blank"></span>').join("");
        return `
          <div class="frequent-row-label">${escapeHtml(group.label)}</div>
          ${cells}${blanks}`;
      }).join("")}
    </div>
  `;
}

// The training builder can be filled from three places — the two template
// dropdowns and this table. Picking one has to visibly release the others, or
// the form's contents look like they came from whichever label was left
// standing. "type" is the fourth case: picking a training type starts an empty
// one, so it releases both of the others.
function clearOtherSourceSelections(picked) {
  if (picked !== "frequent" && selectedFrequentKey) {
    selectedFrequentKey = null;
    renderFrequentTable();
  }
  if (picked === "frequent" || picked === "type") {
    selectedTemplateId = null;
    ["allTemplatesDropdown", "athleteTemplatesDropdown"].forEach((id) => {
      const el = document.getElementById(id);
      if (!el) return;
      el.classList.remove("open");
      el.querySelector(".dropdown-selected").textContent = "Izvēlies sagatavi...";
      el.querySelectorAll(".template-dropdown-item").forEach((i) => i.classList.remove("selected"));
    });
    // These two belong to the released template; render() sets them from
    // selectedTemplateId, but it does not run on this path.
    document.getElementById("updateTemplateBtn").hidden = true;
    document.getElementById("deleteTemplateBtn").hidden = true;
  }
}

// The same corner icon the calendar cards use, so the preview already shows
// what the saved training will look like: the hand-picked icon if there is one,
// otherwise the automatic one derived from the title.
function previewBadgeHtml(training) {
  return `<span class="plan-type-badge">${training.custom_icon || badgeForTitle(training.title)}</span>`;
}

function renderCustomPreview() {
  const training = getGeneratedTraining();
  customPreview.innerHTML = `${previewBadgeHtml(training)}<strong>${displayTitle(training.title)}</strong><span>${formatDetailsForCard(training.details, "preview").replace(/\n/g, "<br>")}</span>`;
}

function renderSourcePicker() {
  renderCustomBuilder();
  renderCustomPreview();
}

function renderCustomBuilder() {
  const type = customType.value;
  const customTypeTrigger = document.querySelector("#customTypeDropdown .dropdown-selected");
  if (customTypeTrigger) {
    const selectedOption = customType.options[customType.selectedIndex];
    const optionText = selectedOption?.textContent || "Izvēlies treniņa tipu";
    // Once an icon has been picked, the trigger shows that icon instead of the
    // type's default one, so the choice is visible without opening anything.
    // The list itself keeps the default - there the icon labels the type.
    const pickedIcon = getSelectedIcon("customIconPicker");
    if (!pickedIcon && selectedOption?.dataset.iconImg) {
      // A type whose icon is a drawn image (Eliptiskais) - text alone would lose it.
      customTypeTrigger.innerHTML = `<span>${ELIPTISKAIS_ICON_HTML} ${escapeHtml(optionText)}</span>`;
    } else {
      customTypeTrigger.textContent = pickedIcon ? pickedIcon + " " + type : optionText;
    }
  }
  document.querySelectorAll("#customTypeDropdown .type-dropdown-item").forEach((item) => {
    item.classList.toggle("selected", item.dataset.value === type);
  });
  if (!type) {
    intervalFields.hidden = true;
    mainFields.hidden = true;
    freeTextRow.hidden = true;
    mainExtraSection.hidden = true;
    drillsRow.hidden = true;
    warmupToggleRow.hidden = true;
    cooldownToggleRow.hidden = true;
    document.getElementById("warmupSection").hidden = true;
    document.getElementById("cooldownSection").hidden = true;
    warmupFields.hidden = true;
    cooldownFields.hidden = true;
    document.getElementById("warmupAdditionalRow").hidden = true;
    document.getElementById("cooldownAdditionalRow").hidden = true;
    const ktr = document.getElementById("koptreniņšRow");
    if (ktr) ktr.hidden = true;
    document.getElementById("customIconPicker").hidden = true;
    setSelectedIcon("customIconPicker", "");
    raceNutritionRow.hidden = true;
    raceNutrition.checked = false;
    spikesRow.hidden = true;
    spikes.checked = false;
    raceShoesRow.hidden = true;
    raceShoes.checked = false;
    document.querySelector(".preview-compact").hidden = true;
    document.querySelector(".main-content-column").hidden = true;
    document.getElementById("saveTemplateOnlyBtn").hidden = true;
    document.getElementById("saveTemplateForAthleteBtn").hidden = true;
    document.getElementById("updateTemplateBtn").hidden = true;
    document.getElementById("deleteTemplateBtn").hidden = true;
    return;
  }
  document.querySelector(".preview-compact").hidden = false;
  document.querySelector(".main-content-column").hidden = false;
  document.getElementById("saveTemplateOnlyBtn").hidden = false;
  document.getElementById("saveTemplateForAthleteBtn").hidden = false;
  const isEasyOrLong = type === "Atjaunojošais/lēnais skrējiens" || type === "Garais skrējiens" || type === "Vidējas intensitātes skrējiens";
  const isSimple = type === "VFS" || type === "SFS";
  const isVelo = isCardioLineType(type);
  const isOtherRun = type === OTHER_RUN_TYPE;
  const isFree = isFreeTextType(type); // "Cita veida treniņš" and "Taku/kalnu skrējiens" share the free-text form
  const isSameInterval = type === SAME_INTERVAL_TYPE || type === "Intervāli";
  const isVarInterval = type === VAR_INTERVAL_TYPE;
  const isInterval = isSameInterval || isVarInterval;

  intervalFields.hidden = !isSameInterval;
  varIntervalFields.hidden = !isVarInterval;
  mainFields.hidden = isInterval || isFree;
  freeTextRow.hidden = !isFree;
  document.getElementById("customIconPicker").hidden = !isOtherRun;
  if (!isOtherRun) setSelectedIcon("customIconPicker", "");
  drillsRow.hidden = isEasyOrLong || isSimple || isVelo;
  mainExtraSection.hidden = !isFree;
  // No Drills in the main part (owner, 2026-11-15) - the box is offered only when an older
  // plan already carries the line, so it can still be unticked.
  document.getElementById("mainDrillsRow").hidden = !mainDrills.checked;

  const koptreniņšRow = document.getElementById("koptreniņšRow");
  if (koptreniņšRow) koptreniņšRow.hidden = !isSimple;

  const stridesAllowed = supportsStrides(type);
  document.getElementById("stridesRow").hidden = !stridesAllowed;
  if (!stridesAllowed) { includeStrides.checked = false; stridesDetail.value = ""; includePlyo.checked = false; }
  document.getElementById("stridesDetailRow").hidden = !includeStrides.checked;

  raceNutritionRow.hidden = !(supportsRaceNutrition(type) || raceNutrition.checked);
  const isTempo = type === "Tempa skrējiens";
  // "Cita veida treniņš" offers both too (2026-11-15).
  // Spikes: never on a trail / mountain run (owner's call).
  const spikesAllowed = isInterval || (isFree && type !== TRAIL_TYPE);
  spikesRow.hidden = !spikesAllowed;
  if (!spikesAllowed) spikes.checked = false;
  raceShoesRow.hidden = !(isInterval || isTempo || isFree);
  if (!(isInterval || isTempo || isFree)) raceShoes.checked = false;

  if (isVarInterval) {
    if (!varSegmentList.children.length) addVarSegmentRow(varSegmentList);
  } else {
    clearVarSegments(varSegmentList);
  }

  document.getElementById("customNameRow").hidden = !isOtherRun;

  const noWarmCool = isSimple || isVelo;
  warmupToggleRow.hidden = noWarmCool;
  cooldownToggleRow.hidden = noWarmCool;
  const warmupOpen = !noWarmCool && includeWarmup.checked;
  const cooldownOpen = !noWarmCool && includeCooldown.checked;
  // A closed part is emptied, so nothing typed earlier slips into the training.
  if (!warmupOpen) {
    warmupDuration.value = ""; warmupPulse.value = "";
    document.getElementById("warmupAdditional").value = "";
    includeDrills.checked = false;
  }
  if (!cooldownOpen) {
    cooldownDuration.value = ""; cooldownPulse.value = "";
    document.getElementById("cooldownAdditional").value = "";
  }
  document.getElementById("warmupSection").hidden = noWarmCool;
  document.getElementById("cooldownSection").hidden = noWarmCool;
  warmupFields.hidden = !warmupOpen;
  cooldownFields.hidden = !cooldownOpen;
  document.getElementById("warmupAdditionalRow").hidden = !warmupOpen;
  document.getElementById("cooldownAdditionalRow").hidden = !cooldownOpen;
  drillsRow.hidden = isEasyOrLong || noWarmCool || !warmupOpen;

  const mainPulseLabel = document.getElementById("mainPulseLabel");
  const mainPaceLabel = document.getElementById("mainPaceLabel");

  if (isSimple) {
    if (mainPulseLabel) mainPulseLabel.hidden = true;
  } else {
    if (mainPulseLabel) mainPulseLabel.hidden = false;
  }

  if (isSimple || isVelo) {
    if (mainPaceLabel) mainPaceLabel.hidden = true;
  } else {
    if (mainPaceLabel) mainPaceLabel.hidden = false;
  }

  const mainSectionLabel = document.getElementById("mainSectionLabel");
  if (isVelo && mainSectionLabel) {
    mainSectionLabel.textContent = type;
  } else if (mainSectionLabel) {
    mainSectionLabel.textContent = "Pamatdaļa";
  }
}

function renderEditPlanBuilder() {
  const type = document.getElementById("epType").value;
  syncEpTypeDropdown();
  const isEasyOrLong = type === "Atjaunojošais/lēnais skrējiens" || type === "Garais skrējiens" || type === "Vidējas intensitātes skrējiens";
  const isSimple = type === "VFS" || type === "SFS";
  const isVelo = isCardioLineType(type);
  const isOtherRun = type === OTHER_RUN_TYPE;
  const isFree = isFreeTextType(type); // "Cita veida treniņš" and "Taku/kalnu skrējiens" share the free-text form
  const isSameInterval = type === SAME_INTERVAL_TYPE || type === "Intervāli";
  const isVarInterval = type === VAR_INTERVAL_TYPE;
  const isInterval = isSameInterval || isVarInterval;

  document.getElementById("epIntervalFields").hidden = !isSameInterval;
  document.getElementById("epVarIntervalFields").hidden = !isVarInterval;
  document.getElementById("epMainFields").hidden = isInterval || isFree;
  document.getElementById("epFreeTextRow").hidden = !isFree;
  document.getElementById("epIconPicker").hidden = !isOtherRun;
  if (!isOtherRun) setSelectedIcon("epIconPicker", "");
  document.getElementById("epDrillsRow").hidden = isEasyOrLong || isSimple || isVelo;
  document.getElementById("epMainExtraSection").hidden = !isFree;
  document.getElementById("epMainDrillsRow").hidden = !document.getElementById("epMainDrills").checked;

  const epKoptreniņšRow = document.getElementById("epKoptreniņšRow");
  if (epKoptreniņšRow) epKoptreniņšRow.hidden = !isSimple;

  const epStridesAllowed = supportsStrides(type);
  document.getElementById("epStridesRow").hidden = !epStridesAllowed;
  if (!epStridesAllowed) {
    document.getElementById("epIncludeStrides").checked = false;
    document.getElementById("epStridesDetail").value = "";
    document.getElementById("epIncludePlyo").checked = false;
  }
  document.getElementById("epStridesDetailRow").hidden = !document.getElementById("epIncludeStrides").checked;

  const epIsTempo = type === "Tempa skrējiens";
  document.getElementById("epRaceNutritionRow").hidden =
    !(supportsRaceNutrition(type) || document.getElementById("epRaceNutrition").checked);
  const epSpikesAllowed = isInterval || (isFree && type !== TRAIL_TYPE);
  document.getElementById("epSpikesRow").hidden = !epSpikesAllowed;
  if (!epSpikesAllowed) document.getElementById("epSpikes").checked = false;
  document.getElementById("epRaceShoesRow").hidden = !(isInterval || epIsTempo || isFree);
  if (!(isInterval || epIsTempo || isFree)) document.getElementById("epRaceShoes").checked = false;

  if (isVarInterval) {
    if (!document.getElementById("epVarSegmentList").children.length) addVarSegmentRow(document.getElementById("epVarSegmentList"));
  } else {
    clearVarSegments(document.getElementById("epVarSegmentList"));
  }

  document.getElementById("epCustomNameRow").hidden = !isOtherRun;

  const epNoWarmCool = isSimple || isVelo;
  document.getElementById("epWarmupToggleRow").hidden = epNoWarmCool;
  document.getElementById("epCooldownToggleRow").hidden = epNoWarmCool;
  const epWarmupOpen = !epNoWarmCool && document.getElementById("epIncludeWarmup").checked;
  const epCooldownOpen = !epNoWarmCool && document.getElementById("epIncludeCooldown").checked;
  if (!epWarmupOpen) {
    ["epWarmupDuration", "epWarmupPulse", "epWarmupAdditional"].forEach((id) => { document.getElementById(id).value = ""; });
    document.getElementById("epIncludeDrills").checked = false;
  }
  if (!epCooldownOpen) {
    ["epCooldownDuration", "epCooldownPulse", "epCooldownAdditional"].forEach((id) => { document.getElementById(id).value = ""; });
  }
  document.getElementById("epWarmupSection").hidden = epNoWarmCool;
  document.getElementById("epCooldownSection").hidden = epNoWarmCool;
  document.getElementById("epWarmupFields").hidden = !epWarmupOpen;
  document.getElementById("epCooldownFields").hidden = !epCooldownOpen;
  document.getElementById("epWarmupAdditionalRow").hidden = !epWarmupOpen;
  document.getElementById("epCooldownAdditionalRow").hidden = !epCooldownOpen;
  document.getElementById("epDrillsRow").hidden = isEasyOrLong || epNoWarmCool || !epWarmupOpen;

  const mainPulseLabel = document.getElementById("epMainPulseLabel");
  if (isSimple) {
    if (mainPulseLabel) mainPulseLabel.hidden = true;
  } else {
    if (mainPulseLabel) mainPulseLabel.hidden = false;
  }
  // Same as the builder: no pace box for VFS/SFS or the one-line Velo types.
  const epPaceLabel = document.getElementById("epMainPaceLabel");
  if (epPaceLabel) epPaceLabel.hidden = isSimple || isVelo;

  const mainSectionLabel = document.getElementById("epMainSectionLabel");
  if (isVelo && mainSectionLabel) {
    mainSectionLabel.textContent = type;
  } else if (mainSectionLabel) {
    mainSectionLabel.textContent = "Pamatdaļa";
  }

  renderEditPlanPreview();
}

function renderEditPlanPreview() {
  const training = getEditPlanTraining();
  const preview = document.getElementById("epPreview");
  preview.innerHTML = `${previewBadgeHtml(training)}<strong>${displayTitle(training.title)}</strong><span>${formatDetailsForCard(training.details, "preview").replace(/\n/g, "<br>")}</span>`;
}
// #endregion

// A footwear line is written as "✓ Naglenes"/"✓ Sacensību apavi"/"✓ Naglenes,
// Sacensību apavi" (2026-09-12 - the "Apavi:" label was dropped and the marker
// changed from "•" to "✓", matching the nutrition line's own "✓ Sacensību
// uzturu"). Older saved plans still carry the old "Apavi:"/"• Apavi:" label,
// so both forms are recognised here - this is the one place that should know
// either shape.
function isFootwearDetailLine(line) {
  return line.startsWith("Apavi:") || line.startsWith("• Apavi:")
    || ((line.startsWith("✓ ") || line.startsWith("• ")) && (line.includes("Naglenes") || line.includes("Sacensību apavi")));
}
function extractFootwearText(line) {
  return line.replace(/^[✓•]\s*/, "").replace(/^Apavi:\s*/, "");
}
// Same idea for the nutrition line: "✓ Sacensību uzturs" now, "•
// Izmantot sacensību uzturu" (or the older label-less "Sacensību uzturs")
// in plans saved before 2026-09-12.
function isRaceNutritionLine(line) {
  return line === "Sacensību uzturs" || line === "• Izmantot sacensību uzturu" || line === "✓ Sacensību uzturs";
}

// #region Reading the training "details" text back into the form (editing, templates)
// This is the flip side of what getGeneratedTraining() does further up the
// file - there the boxes were assembled into ONE text, here that text is
// SPLIT back apart into boxes again (e.g. when opening "Rediģēt treniņu" or
// loading a template). Fields must be read in EXACTLY THE SAME ORDER they
// were written, or values end up in the wrong boxes - see the fuller
// explanation at the "TRAINING DETAILS TEXT BUILDING" region above in the
// file.

// "Iesildīšanās: 15min; 130-145; ar Drills" -> ["15min", "130-145", "ar Drills"].
// The fields are positional, so an empty slot must stay an empty slot.
function splitDetailFields(line) {
  const idx = line.indexOf(":");
  if (idx === -1) return [];
  return line.slice(idx + 1).split(";").map((p) => p.trim());
}

function parsePlanToForm(plan) {
  const knownTypes = ["Atjaunojošais/lēnais skrējiens", "Vidējas intensitātes skrējiens", "Garais skrējiens", "Intervāli", SAME_INTERVAL_TYPE, VAR_INTERVAL_TYPE, "Tempa skrējiens", TRAIL_TYPE, OTHER_RUN_TYPE, "VFS", "SFS", "Velo", "Eliptiskais", "Cits"];
  const isKnownType = knownTypes.includes(plan.title);
  const resolvedType = isKnownType ? plan.title : OTHER_RUN_TYPE;

  document.getElementById("epType").value = resolvedType;
  document.getElementById("epCustomName").value = isKnownType ? "" : plan.title;
  // Every field starts empty and is then filled from the plan itself. These
  // used to be seeded with example values ("45 min", "4:15/km", ...), so any
  // field the plan did not mention kept the example - and saving wrote it into
  // the plan. The dialog must show exactly what the training says, nothing more.
  document.getElementById("epWarmupDuration").value = "";
  document.getElementById("epWarmupPulse").value = "";
  document.getElementById("epIncludeWarmup").checked = false;
  document.getElementById("epIncludeCooldown").checked = false;
  document.getElementById("epIncludeDrills").checked = false;
  document.getElementById("epMainAdditional").value = "";
  document.getElementById("epMainDrills").checked = false;
  document.getElementById("epIncludeStrides").checked = false;
  document.getElementById("epStridesDetail").value = "";
  document.getElementById("epIncludePlyo").checked = false;
  document.getElementById("epCooldownDuration").value = "";
  document.getElementById("epCooldownPulse").value = "";
  document.getElementById("epIntervalLength").value = "";
  document.getElementById("epRepeatCount").value = "";
  document.getElementById("epIntervalPace").value = "";
  document.getElementById("epRestDuration").value = "";
  document.getElementById("epMainDuration").value = "";
  document.getElementById("epMainPulse").value = "";
  document.getElementById("epTempoPace").value = "";
  document.getElementById("epFreeText").value = "";
  document.getElementById("epWarmupAdditional").value = "";
  document.getElementById("epCooldownAdditional").value = "";
  document.getElementById("epIncludeWarmup").checked = false;
  document.getElementById("epIncludeCooldown").checked = false;
  document.getElementById("epIncludeDrills").checked = false;
  document.getElementById("epRaceNutrition").checked = false;
  document.getElementById("epSpikes").checked = false;
  document.getElementById("epRaceShoes").checked = false;

  const details = plan.details || "";
  const lines = details.split("\n").filter(Boolean);
  let epMainSeen = false;

  for (const line of lines) {
    if (line.startsWith("Iesildīšanās:")) {
      document.getElementById("epIncludeWarmup").checked = true;
      const parts = splitDetailFields(line);
      document.getElementById("epWarmupDuration").value = parts[0] || "";
      document.getElementById("epWarmupPulse").value = parts[1] || "";
      document.getElementById("epWarmupAdditional").value = parts[2] || "";
    } else if (line.startsWith("Atsildīšanās:")) {
      document.getElementById("epIncludeCooldown").checked = true;
      const parts = splitDetailFields(line);
      document.getElementById("epCooldownDuration").value = parts[0] || "";
      document.getElementById("epCooldownPulse").value = parts[1] || "";
      document.getElementById("epCooldownAdditional").value = parts[2] || "";
    } else if (line === "Drill") {
      if (epMainSeen) {
        document.getElementById("epMainDrills").checked = true;
      } else {
        document.getElementById("epIncludeDrills").checked = true;
      }
    } else if (isPlyoLine(line)) {
      document.getElementById("epIncludePlyo").checked = true;
    } else if (isStridesLine(line)) {
      document.getElementById("epIncludeStrides").checked = true;
      document.getElementById("epStridesDetail").value = stridesDetailOf(line);
    } else if (isRaceNutritionLine(line)) {
      document.getElementById("epRaceNutrition").checked = true;
    } else if (isFootwearDetailLine(line)) {
      const footwearText = extractFootwearText(line);
      document.getElementById("epSpikes").checked = footwearText.includes("Naglenes");
      document.getElementById("epRaceShoes").checked = footwearText.includes("Sacensību apavi");
    } else if (line.startsWith("Papildus uzdevums:")) {
      document.getElementById("epMainAdditional").value = line.slice("Papildus uzdevums:".length).trim();
    } else if (line.startsWith("Pamatdaļa:") || cardioLineLabel(line)) {
      epMainSeen = true;
      const cardioLabel = cardioLineLabel(line);
      const mainContent = line.replace(CARDIO_LABEL_RE, "");
      if (cardioLabel) document.getElementById("epType").value = cardioLabel;
      if (mainContent) {
        if (isFreeTextType(resolvedType)) {
          document.getElementById("epFreeText").value = mainContent;
        } else {
          const isVar = plan.title === VAR_INTERVAL_TYPE && isVarIntervalLine(line);
          if (isVar) {
            parseVarIntervalMain(line,
              document.getElementById("epVarSegmentList"),
              document.getElementById("epVarLaps"),
              document.getElementById("epVarRestBetweenLaps")
            );
          } else if (/^(?:\d+-)?(\d+)x([^\s;()]+)/.test(mainContent) && isIntervalType(plan.title)) {
            // Same length matcher as loadTemplateToForm: (\S+) used to swallow
            // the ";" and load "400m;" as the length.
            const intervalMatch = mainContent.match(/^(?:\d+-)?(\d+)x([^\s;()]+)/);
            document.getElementById("epRepeatCount").value = intervalMatch[1];
            document.getElementById("epIntervalLength").value = intervalMatch[2];
            const paceMatch = mainContent.match(/\(([^)]+)\)/);
            document.getElementById("epIntervalPace").value = paceMatch ? paceMatch[1].trim() : "";
            const restMatch = mainContent.match(/caur\s+(.+)/);
            document.getElementById("epRestDuration").value = restMatch ? restMatch[1].trim() : "";
          } else {
            // "duration; pulse; pace", read by position - never sniffed with
            // regexes, or a missing middle field shifts the rest along.
            const parts = mainContent.split(";").map((p) => p.trim());
            document.getElementById("epMainDuration").value = parts[0] || "";
            document.getElementById("epMainPulse").value = parts[1] || "";
            document.getElementById("epTempoPace").value = parts[2] || "";
          }
        }
      }
    }
  }
  renderEditPlanBuilder();
  setSelectedIcon("epIconPicker", plan.custom_icon || "");
  // The builder above already drew the preview, but the icon lands only now,
  // and the preview shows it - so it has to be redrawn once more.
  renderEditPlanPreview();
}

// Empties every field in the training builder. Picking a type from the
// "Izveidot jaunu treniņu" dropdown means "I am starting a new one", so nothing
// of the previous training may be left behind; loadTemplateToForm() runs it too
// before filling the form from a template.
function clearCustomBuilderFields() {
  const setVal = (id, val) => {
    const el = document.getElementById(id);
    if (el) el.value = val;
  };
  const setChecked = (id, val) => {
    const el = document.getElementById(id);
    if (el) el.checked = val;
  };

  clearVarSegments(varSegmentList);
  setChecked("includeWarmup", false);
  setChecked("includeCooldown", false);
  setChecked("includeDrills", false);
  setChecked("mainDrills", false);
  setChecked("includeStrides", false);
  setVal("stridesDetail", "");
  setChecked("includePlyo", false);
  setChecked("includeKoptreniņš", false);
  setChecked("raceNutrition", false);
  setChecked("spikes", false);
  setChecked("raceShoes", false);
  setVal("customName", "");
  setVal("warmupDuration", "");
  setVal("warmupPulse", "");
  setVal("warmupAdditional", "");
  setVal("cooldownDuration", "");
  setVal("cooldownPulse", "");
  setVal("cooldownAdditional", "");
  setVal("mainDuration", "");
  setVal("mainPulse", "");
  setVal("tempoPace", "");
  setVal("intervalLength", "");
  setVal("repeatCount", "");
  setVal("intervalPace", "");
  setVal("restDuration", "");
  setVal("customFreeText", "");
  setVal("mainAdditional", "");
  setVal("varLaps", "");
  setVal("varRestBetweenLaps", "");
  setSelectedIcon("customIconPicker", "");
}

function loadTemplateToForm(template) {
  const name = template.name || "";
  const details = template.details || "";

  function setVal(id, val) {
    const el = document.getElementById(id);
    if (el) el.value = val;
  }
  function setChecked(id, val) {
    const el = document.getElementById(id);
    if (el) el.checked = val;
  }

  clearCustomBuilderFields();

  const knownTypes = ["Atjaunojošais/lēnais skrējiens", "Vidējas intensitātes skrējiens", "Garais skrējiens", "Intervāli", SAME_INTERVAL_TYPE, VAR_INTERVAL_TYPE, "Tempa skrējiens", TRAIL_TYPE, OTHER_RUN_TYPE, "VFS", "SFS", "Velo", "Eliptiskais", "Cits"];
  const isKnownType = knownTypes.includes(name);
  let type = name;
  if (!isKnownType) type = OTHER_RUN_TYPE;
  if (name === "Intervālu treniņš") type = "Intervāli";
  setVal("customType", type);
  setVal("customName", isKnownType ? "" : name);

  const lines = details.split("\n").map(l => l.trim()).filter(Boolean);

  function parseLine(line) {
    const colonIdx = line.indexOf(":");
    if (colonIdx === -1) return { label: line, rest: line };
    return { label: line.slice(0, colonIdx).trim(), rest: line.slice(colonIdx + 1).trim() };
  }

  let hasDrills = false;
  let hasMainDrills = false;
  let hasWarmup = false;
  let hasCooldown = false;
  let mainSeen = false;

  for (const line of lines) {
    const parsed = parseLine(line);
    const label = parsed.label;
    const rest = parsed.rest;

    if (label === "Iesildīšanās") {
      hasWarmup = true;
      const parts = rest.split(";").map(s => s.trim());
      setVal("warmupDuration", parts[0] || "");
      if (parts[1]) setVal("warmupPulse", parts[1]);
      if (parts[2]) setVal("warmupAdditional", parts[2]);
    } else if (label === "Atsildīšanās") {
      hasCooldown = true;
      const parts = rest.split(";").map(s => s.trim());
      setVal("cooldownDuration", parts[0] || "");
      if (parts[1]) setVal("cooldownPulse", parts[1]);
      if (parts[2]) setVal("cooldownAdditional", parts[2]);
    } else if (line === "Drill") {
      if (mainSeen) {
        hasMainDrills = true;
      } else {
        hasDrills = true;
      }
    } else if (isPlyoLine(line)) {
      setChecked("includePlyo", true);
    } else if (isStridesLine(line)) {
      setChecked("includeStrides", true);
      setVal("stridesDetail", stridesDetailOf(line));
    } else if (isRaceNutritionLine(line)) {
      setChecked("raceNutrition", true);
    } else if (isFootwearDetailLine(line)) {
      const footwearText = extractFootwearText(line);
      setChecked("spikes", footwearText.includes("Naglenes"));
      setChecked("raceShoes", footwearText.includes("Sacensību apavi"));
    } else if (label === "Papildus uzdevums") {
      setVal("mainAdditional", rest);
    } else if (label === "Pamatdaļa" || isCardioLineType(label)) {
      mainSeen = true;
      if (type === VAR_INTERVAL_TYPE && isVarIntervalLine(line)) {
        parseVarIntervalMain(line, varSegmentList, varLaps, varRestBetweenLaps);
      } else if (isFreeTextType(type)) {
        setVal("customFreeText", rest);
      } else {
        // Stop the length at ";" / "(" — with no pace written, "6x400m; caur 2min"
        // used to load the length as "400m;" (\S+ ran straight through the ";").
        const intervalMatch = rest.match(/(?:\d+-)?(\d+)x([^\s;()]+)/);
        if (intervalMatch) {
          setVal("repeatCount", intervalMatch[1]);
          setVal("intervalLength", intervalMatch[2]);
          const paceMatch = rest.match(/\(([^)]+)\)/);
          if (paceMatch) setVal("intervalPace", paceMatch[1].trim());
          const restMatch = rest.match(/caur\s+(.+)$/);
          if (restMatch) setVal("restDuration", restMatch[1]);
        } else {
          // formatPart() writes this line as "duration; pulse; pace", so read
          // the fields back by position — the same way the warmup and cooldown
          // lines above are read. Sniffing the text with regexes instead lost
          // every duration that was not minutes ("10 km", "2h", "20-26km",
          // "Koptrenins"), and read "90-120 min" as a pulse range with no
          // duration at all.
          const parts = rest.split(";").map((p) => p.trim());
          setVal("mainDuration", parts[0] || "");
          if (parts[1]) setVal("mainPulse", parts[1]);
          if (parts[2]) setVal("tempoPace", parts[2]);
        }
      }
    }
  }

  setChecked("includeDrills", hasDrills);
  setChecked("mainDrills", hasMainDrills);
  setChecked("includeWarmup", hasWarmup);
  setChecked("includeCooldown", hasCooldown);
  if (name.includes("Koptreniņš")) setChecked("includeKoptreniņš", true);

  renderCustomBuilder();
  renderCustomPreview();
}
// #endregion

// #region Building training/log cards (calendar cell content)
// Functions that build/render the card for ONE specific training or log
// entry in the calendar - title, icon, main-part description, interval
// times. renderCalendar (further down) calls these functions for every
// day/card.
function todLabel(tod) {
  return { morning: "Rīts", afternoon: "Pusdiena", evening: "Vakars" }[tod] || tod;
}

// The part of the day the athlete actually did a planned training in, when it
// was not the one the coach planned. It lives on the log's section objects
// (log_data[].tod) - no new column, so no migration - and every reader that
// ignores unknown fields is unaffected. Same three values as plans.time_of_day.
// A training with no fields to fill in (free text such as "Latvijas Kontūras
// skrējiens") has no section to hang `tod` on, so the dialog stores a bare
// { section: "_tod", tod } entry instead. Sections starting with "_" are
// bookkeeping, never shown - every place that draws log lines goes through this.
function logSectionEntries(data) {
  return (data || []).filter((e) => e && !String(e.section || "").startsWith("_"));
}

function loggedTod(log) {
  return (log?.log_data || []).find((e) => e && e.tod)?.tod || "";
}

// "Izpildīts: Vakars" on the execution box - only when it differs from the
// plan, so an execution done as planned shows nothing extra.
function loggedTodNoteHtml(log, plan) {
  const tod = loggedTod(log);
  if (!tod || tod === plan?.time_of_day) return "";
  return `<div class="log-tod-note">Izpildīts: <span class="tod-badge tod-${tod}">${todLabel(tod)}</span></div>`;
}

// "Jautājums trenerim": the athlete ticks it on a record (stored as a bare
// { section: "_q" } bookkeeping entry in log_data, or `q: true` on the self-log
// object - no new column). The coach's one-line answer goes into the coach
// comment that already exists (plans.coach_comment for a plan, day_notes for a
// day or a self-log) as a line starting with ANSWER_PREFIX; "answered" simply
// means such a line exists. The athlete reads it where the coach comment is
// already shown, and gets an e-mail.
const ANSWER_PREFIX = "\u21a9 ";

function loggedQuestion(log) {
  return (log?.log_data || []).some((e) => e && (e.q || e.section === "_q"));
}

function questionCoachText(log) {
  if (log?.plan_id) return plans.find((p) => p.id === log.plan_id)?.coach_comment || "";
  return dayNotes.find((n) => n.date === log?.date)?.coach_comment || "";
}

function questionAnswered(log) {
  return questionCoachText(log).split("\n").some((l) => l.startsWith(ANSWER_PREFIX));
}

// The coach comment holds the coach's own text plus the answer lines (ANSWER_PREFIX).
// The answers are shown with the question (questionBlockHtml), never in the comment
// boxes, and are put back whenever a comment is saved.
function plainComment(text) {
  return String(text || "").split("\n").filter((l) => !l.startsWith(ANSWER_PREFIX)).join("\n").replace(/\s+$/, "");
}

function answerTexts(text) {
  return String(text || "").split("\n").filter((l) => l.startsWith(ANSWER_PREFIX)).map((l) => l.slice(ANSWER_PREFIX.length));
}

function keepAnswers(newText, storedText) {
  const base = String(newText || "").trim();
  const kept = String(storedText || "").split("\n").filter((l) => l.startsWith(ANSWER_PREFIX));
  return kept.length ? (base ? base + "\n" : "") + kept.join("\n") : base;
}

// The coach's own comment on an execution lives in that execution's row:
// log_data gets a { section: "_coach", text } bookkeeping entry (no new column;
// the "_" prefix keeps every reader that walks log_data away from it). An athlete
// re-saving the execution carries it over (see saveLogBtn).
function loggedCoachNote(log) {
  return (log?.log_data || []).find((e) => e && e.section === "_coach")?.text || "";
}

function execCoachNoteHtml(log) {
  const note = loggedCoachNote(log);
  if (activeRole === "coach") {
    return `<textarea class="inline-comment exec-coach-comment" rows="1" data-exec-comment="${log.id}" placeholder="Trenera komentārs...">${escapeHtml(note)}</textarea>`;
  }
  return note ? `<div class="log-notes">${escapeHtml(note)}</div>` : "";
}

// The link to one Strava activity, pasted by the athlete (Strava's rules rule out
// fetching it automatically). Stored as a { section: "_strava", url } bookkeeping
// entry in log_data, or `strava` on the self-log object - no new column.
// "Share" in the Strava app copies a sentence with the link in it, so the link is
// picked out of the text; only real Strava addresses are ever accepted.
function stravaUrlFrom(text) {
  for (const word of String(text || "").split(/\s+/)) {
    const candidate = word.replace(/^[("']+|[)"'.,;!]+$/g, "");
    if (!/strava/i.test(candidate)) continue;
    try {
      const url = new URL(/^https?:\/\//i.test(candidate) ? candidate : "https://" + candidate);
      const host = url.hostname.toLowerCase();
      if ((host === "strava.com" || host.endsWith(".strava.com") || host === "strava.app.link") && url.pathname !== "/") {
        url.protocol = "https:";
        return url.href;
      }
    } catch (e) { /* not an address - try the next word */ }
  }
  return "";
}

const STRAVA_BAD_LINK_MSG = "Šī nav Strava saite. Iekopē saiti no Strava (Share → Copy link) vai atstāj lauciņu tukšu.";

function loggedStrava(log) {
  const entry = (log?.log_data || []).find((e) => e && (e.strava || e.section === "_strava"));
  return stravaUrlFrom(entry?.strava || entry?.url || "");
}

function stravaIconHtml(log) {
  const url = loggedStrava(log);
  if (!url) return "";
  return `<a class="strava-link" href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer" draggable="false" title="Atvērt Strava aktivitāti" aria-label="Atvērt Strava aktivitāti"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M10 2 3.5 15h4L10 10l2.5 5h4z"/><path class="strava-low" d="m16.5 15-2 3.9-2-3.9H9.6L14.5 23l4.9-8z"/></svg></a>`;
}

function logStravaFieldHtml(url) {
  return `<label class="field-label log-strava-row">Strava aktivitātes saite (nav obligāta)<input type="text" id="logStrava" inputmode="url" autocomplete="off" value="${escapeHtml(url || "")}" /></label>`;
}

function logQuestionCheckboxHtml(checked) {
  return `<label class="checkbox-row log-question-row"><input type="checkbox" id="logQuestion" ${checked ? "checked" : ""} /> \u2753 Jautājums trenerim</label>`;
}

// The tag under the athlete's note (both roles) and, for the coach while it is
// still unanswered, the one-line reply box.
function questionBlockHtml(log) {
  if (!loggedQuestion(log)) return "";
  const answered = questionAnswered(log);
  const answers = answered ? answerTexts(questionCoachText(log)) : [];
  const tag = answered
    ? `<div class="question-tag is-answered"><div>\u2714 Atbildēts</div>${activeRole === "coach"
      ? `<input class="question-answer-input" data-question-edit="${log.id}" data-original="${escapeHtml(answers.join(" / "))}" type="text" maxlength="300" value="${escapeHtml(answers.join(" / "))}" title="Spied, lai labotu atbildi" />`
      : answers.map((t) => `<div class="question-answer-text">${escapeHtml(t)}</div>`).join("")}</div>`
    : `<div class="question-tag is-pending"><div>? Neatbildēts</div>${activeRole === "coach"
      ? `<input class="question-answer-input" data-question-input="${log.id}" type="text" placeholder="Īsa atbilde..." maxlength="300" />`
      : ""}</div>`;
  return tag;
}

const LOG_TOD_OPTIONS = [
  { value: "morning", label: "🌄 Rīts" },
  { value: "afternoon", label: "☀️ Pusdiena" },
  { value: "evening", label: "🌇 Vakars" },
];

function logTodPickerHtml(selected) {
  const opts = LOG_TOD_OPTIONS.map((t) => `
    <label class="tod-radio-label tod-${t.value}">
      <input type="radio" name="logTod" value="${t.value}" ${t.value === selected ? "checked" : ""} /> ${t.label}
    </label>`).join("");
  return `<div class="log-tod-picker"><div class="comment-label">Kurā dienas daļā izpildīji?</div><div class="tod-radio-group">${opts}</div></div>`;
}

function extractMainPart(details) {
  if (!details) return "";
  const lines = details.split("\n").map(l => l.trim()).filter(Boolean);
  const main = lines.filter(l => l.includes("Pamatdaļa") || cardioLineLabel(l));
  return main.length ? main[0] : lines[0] || "";
}

// How the plan groups its intervals, e.g. 6x400m + 4x200m -> [6, 4]. Used to
// break the executed times into the same blocks and average each one on its
// own; a plain 6x400m is a single block of 6.
function getPlannedIntervalBlocks(planDetails) {
  if (!planDetails) return [];
  for (const line of planDetails.split("\n")) {
    if (!line.includes("Pamatdaļa:")) continue;
    if (isVarIntervalLine(line)) {
      const result = parseSegmentsFromVarLine(line);
      // With laps the whole pattern comes round again, so 6x400m + 4x200m x 2
      // is run as 6, 4, 6, 4 - four blocks, not two.
      const pattern = result.segments.map((seg) => seg.reps);
      const blocks = [];
      for (let lap = 0; lap < Math.max(1, result.laps); lap++) blocks.push(...pattern);
      return blocks;
    }
    const m = line.match(/Pamatdaļa:\s*(?:\d+-)?(\d+)x(\S+)/);
    if (m) return [parseInt(m[1])];
  }
  return [];
}

// Parallel to getPlannedIntervalBlocks: the segment length for each of the
// same blocks (6x400m + 4x200m -> ["400m", "200m"]), used to label a logged
// "No"/"Līdz" range with what it actually represents ("7x400m ...").
function getPlannedIntervalLengths(planDetails) {
  if (!planDetails) return [];
  for (const line of planDetails.split("\n")) {
    if (!line.includes("Pamatdaļa:")) continue;
    if (isVarIntervalLine(line)) {
      const result = parseSegmentsFromVarLine(line);
      const pattern = result.segments.map((seg) => seg.length);
      const lengths = [];
      for (let lap = 0; lap < Math.max(1, result.laps); lap++) lengths.push(...pattern);
      return lengths;
    }
    const m = closeLengthUnitGap(line).match(/(\d+)x([^\s;()]+)/);
    if (m) return [m[2]];
  }
  return [];
}

// The athlete writes either bare seconds ("72.5") or mm:ss ("5:30"), so the
// average comes back in whichever style was used. One value is not an
// average, so a lone interval gets nothing.
function averageIntervalTime(paceStrings) {
  const seconds = [];
  let anyClock = false;
  paceStrings.forEach((raw) => {
    const s = String(raw || "").trim();
    if (/^\d+:\d+(?:\.\d+)?$/.test(s)) anyClock = true;
    const p = parseAthleteInput(s);
    if (p) seconds.push(p.m * 60 + p.s);
  });
  if (seconds.length < 2) return "";
  const avg = seconds.reduce((a, b) => a + b, 0) / seconds.length;
  if (anyClock) return formatClockSeconds(avg);
  return String(Math.round(avg * 10) / 10);
}

// Filters out empty logged intervals while keeping any saved "Reizes" counts
// lined up with the values that survive - `intervals` and `reps` are saved
// as two same-length, same-order arrays (see saveLogBtn), but only
// `intervals` is ever filtered for display.
function zipDoneIntervals(intervals, reps) {
  const done = [];
  const doneReps = [];
  (intervals || []).forEach((v, i) => {
    if (!v) return;
    done.push(v);
    doneReps.push(reps ? reps[i] : "");
  });
  return { done, doneReps };
}

// Builds the "76.5, 77.5, ... (vid. 74.6) + 31.5, 33.1, ... (vid. 32.3)" line:
// each planned block on its own, joined with " + ", extras beyond the plan
// appended the way they always were.
function buildIntervalDisplayHtml(done, paceBoundsMap, section, plannedIntervalCount, planDetails, doneReps) {
  const sizes = getPlannedIntervalBlocks(planDetails);

  // paceBoundsMap's "segN" keys are numbered per planned REP (see
  // parseVarIntervalPaceBounds - a block of 8 reps takes up seg1..seg8), but
  // a block logged as one collapsed "No-Līdz" range takes up only ONE `done`
  // slot for its whole planned rep count. Once an earlier block is logged
  // that way, `done`'s own index no longer lines up with the "segN" it
  // should be coloured against - e.g. a 8x1km block logged as a single range
  // leaves the following 2x200m block's value at done[1], which naively
  // reads as "seg2" (still part of the 1km block) instead of "seg9" (the
  // 200m target). Walk the planned blocks the same way the grouping loop
  // below does, and remember which absolute rep number each done[i] should
  // look its bounds up under.
  const isRangeValueStr = (v) => {
    const spaceIdx = v.indexOf(' ');
    const paceStr = spaceIdx > -1 && spaceIdx < v.length - 1 ? v.substring(spaceIdx + 1).trim() : v;
    const distStr = spaceIdx > -1 && spaceIdx < v.length - 1 ? v.substring(0, spaceIdx) : '';
    return !distStr && /^[^\s-]+-[^\s-]+$/.test(paceStr);
  };
  const segNumForIndex = [];
  {
    let repNum = 1;
    let di = 0;
    sizes.forEach((size) => {
      if (di >= done.length) return;
      if (isRangeValueStr(done[di])) {
        segNumForIndex[di] = repNum;
        di += 1;
      } else {
        const take = Math.min(size, done.length - di);
        for (let k = 0; k < take; k++) segNumForIndex[di + k] = repNum + k;
        di += take;
      }
      repNum += size;
    });
  }

  const colored = [];
  const paces = [];
  const isRange = [];
  done.forEach((v, i) => {
    const spaceIdx = v.indexOf(' ');
    const paceStr = spaceIdx > -1 && spaceIdx < v.length - 1 ? v.substring(spaceIdx + 1).trim() : v;
    const distStr = spaceIdx > -1 && spaceIdx < v.length - 1 ? v.substring(0, spaceIdx) : '';
    const segKey = segNumForIndex[i] != null ? `seg${segNumForIndex[i]}` : `seg${i + 1}`;
    const segBounds = paceBoundsMap?.[segKey] || paceBoundsMap?.[section];

    // A block logged as "No"/"Līdz" is saved as one "<no>-<lidz>" value - no
    // space (that's the older extra-row shape), but a dash, which a single
    // logged time never contains. Each half is coloured on its own, same as
    // an individual rep would be.
    const rangeMatch = !distStr && paceStr.match(/^([^\s-]+)-([^\s-]+)$/);
    if (rangeMatch) {
      const fromP = parseAthleteInput(rangeMatch[1]);
      const toP = parseAthleteInput(rangeMatch[2]);
      const fromC = fromP ? getPaceColor(fromP, segBounds) : "";
      const toC = toP ? getPaceColor(toP, segBounds) : "";
      const fromHtml = fromC ? `<span class="pace-text-${fromC}">${rangeMatch[1]}</span>` : rangeMatch[1];
      const toHtml = toC ? `<span class="pace-text-${toC}">${rangeMatch[2]}</span>` : rangeMatch[2];
      colored.push(`${fromHtml} – ${toHtml}`);
      paces.push("");
      isRange.push(true);
      return;
    }

    const p = parseAthleteInput(paceStr);
    const c = p ? getPaceColor(p, segBounds) : "";
    const coloredPace = c ? `<span class="pace-text-${c}">${paceStr}</span>` : paceStr;
    colored.push(distStr ? distStr + ' ' + coloredPace : coloredPace);
    paces.push(paceStr);
    isRange.push(false);
  });

  const hasPlan = !!(paceBoundsMap && Object.keys(paceBoundsMap).length);
  const plannedCount = hasPlan && plannedIntervalCount > 0
    ? Math.min(done.length, plannedIntervalCount)
    : done.length;

  const lengths = getPlannedIntervalLengths(planDetails);
  const blockPart = (from, to, blockIdx) => {
    // A range already IS the block's summary - nothing to list or average.
    // Label it with how many reps it actually represents (what the athlete
    // typed in "Reizes", or the planned count when nothing was saved for it,
    // e.g. an older log) and the segment's length, so "3:49 - 3:53" reads as
    // "7x1km 3:49 - 3:53" instead of looking like a single unrepeated rep.
    if (isRange[from]) {
      const repsVal = (doneReps && doneReps[from]) || (blockIdx != null && sizes[blockIdx] != null ? sizes[blockIdx] : "");
      const lengthVal = blockIdx != null ? lengths[blockIdx] : "";
      const prefix = repsVal && lengthVal ? `${escapeHtml(String(repsVal))}x${escapeHtml(lengthVal)} ` : "";
      return prefix + colored[from];
    }
    const avg = averageIntervalTime(paces.slice(from, to));
    return colored.slice(from, to).join(", ")
      + (avg ? ` <span class="interval-avg">(vid. ${avg})</span>` : "");
  };

  const parts = [];
  let idx = 0;
  sizes.forEach((size, blockIdx) => {
    if (idx >= plannedCount) return;
    // A range block collapses the plan's whole rep count into the one value
    // that was actually saved for it.
    const take = isRange[idx] ? 1 : Math.min(size, plannedCount - idx);
    parts.push(blockPart(idx, idx + take, blockIdx));
    idx += take;
  });
  // No plan to group by, or the plan's blocks ran out before the times did.
  if (idx < plannedCount) parts.push(blockPart(idx, plannedCount));

  let display = parts.join(" + ");
  if (done.length > plannedCount) {
    display += " + " + colored.slice(plannedCount).join(" + ");
  }
  return display;
}

// A saved "Temps" value is either one reading ("5:05") or
// a written "no-lidz" range ("5:00-5:10", the same dash convention as target
// paces and interval blocks) - parseAthleteInput can't read the dash, so a
// range would otherwise render as plain uncoloured text. Each half is
// coloured on its own, matching how the two input boxes are coloured live.
function colorPaceValue(str, bounds) {
  if (!str) return "";
  const rangeMatch = str.match(/^([^\s-]+)-([^\s-]+)$/);
  if (rangeMatch) {
    const fromP = parseAthleteInput(rangeMatch[1]);
    const toP = parseAthleteInput(rangeMatch[2]);
    const fromC = fromP && bounds ? getPaceColor(fromP, bounds) : "";
    const toC = toP && bounds ? getPaceColor(toP, bounds) : "";
    const fromHtml = fromC ? `<span class="pace-text-${fromC}">${rangeMatch[1]}</span>` : rangeMatch[1];
    const toHtml = toC ? `<span class="pace-text-${toC}">${rangeMatch[2]}</span>` : rangeMatch[2];
    return `${fromHtml} – ${toHtml}`;
  }
  const p = parseAthleteInput(str);
  const c = p && bounds ? getPaceColor(p, bounds) : "";
  return c ? `<span class="pace-text-${c}">${str}</span>` : str;
}

function extractLogMainPartHtml(logData, paceBoundsMap, plannedIntervalCount, planDetails) {
  const entries = logSectionEntries(logData);
  const main = entries.find(e => e.section === "Pamatdaļa") || entries[0];
  if (!main) return "";
  if (main.intervals && main.intervals.length) {
    const { done, doneReps } = zipDoneIntervals(main.intervals, main.reps);
    return buildIntervalDisplayHtml(done, paceBoundsMap, main.section, plannedIntervalCount, planDetails, doneReps);
  }
  // The pulse is shown exactly as the athlete typed it (no "vid." added, owner 2026-11-29).
  const rawPulse = main.pulse || "";
  const bounds = paceBoundsMap?.[main.section];
  const paceHtml = main.pace ? colorPaceValue(main.pace, bounds) : "";
  return [main.duration, rawPulse, paceHtml].filter(Boolean).join("; ");
}

// calendarMode: undefined = unchanged (sagatavju izvēlne, "Biežāk lietotie",
// abu dialogu priekšskatījumi - "Pamatdaļa:" paliek redzams). "week"/"month" -
// kalendāra kartītes, kur vārds "Pamatdaļa:" tiek noņemts; "week" papildus
// pievieno apakšsvītras klasi.
// Calendar-only shorthand for the warmup/cooldown labels - the coach still
// sees "Iesildīšanās"/"Atsildīšanās" everywhere in the training builder and
// its previews (any caller that doesn't pass calendarMode); only the actual
// week/month calendar cards below show "IES:"/"ATS:" instead.
const CALENDAR_SECTION_LABELS = { "Iesildīšanās": "IES", "Atsildīšanās": "ATS" };

// Calendar-only: shows a duration/length value as just a number and a tick
// mark - ' for minutes, '' for hours - however the coach actually typed it
// ("20 min", "20min.", "20 minūtes", "20'" all become "20'"). A bare number
// becomes minutes only when assumeMinutesIfBare is true (the warmup/cooldown/
// main-part duration field); for an interval length a bare number means
// metres instead (matching parseDistanceMeters() in panels/interval-history.js),
// so it is left alone there. Anything else unrecognized - a distance like
// "10km"/"400m", or free text like "Koptrenins" - is returned unchanged,
// same "leave it alone if unsure" rule every other text-guessing function in
// this file already follows.
function formatDurationTick(raw, assumeMinutesIfBare) {
  const str = (raw || "").trim();
  if (!str) return str;
  let m = str.match(/^(\d+(?:[.,]\d+)?)\s*(?:h|stundas?|stund\.)$/iu);
  if (m) return `${m[1].replace(",", ".")}''`;
  m = str.match(/^(\d+(?:[.,]\d+)?)\s*(?:min\.?|minūtes?|['′])$/iu);
  if (m) return `${m[1].replace(",", ".")}'`;
  m = str.match(/^(\d+(?:[.,]\d+)?)$/);
  if (m && assumeMinutesIfBare) return `${m[1].replace(",", ".")}'`;
  return str;
}

// Splits "<first field>; <everything else>" so only the first field gets
// tick-formatted - "rest" (semicolon included) is returned exactly as
// written, never touched.
function splitFirstFieldForTick(afterLabel) {
  const semi = afterLabel.indexOf(";");
  if (semi === -1) return { first: afterLabel.trim(), rest: "" };
  return { first: afterLabel.slice(0, semi).trim(), rest: afterLabel.slice(semi) };
}

function formatDetailsForCard(details, calendarMode) {
  if (!details) return "";
  const lines = details.split("\n");
  // Merge the raw text first (Drill folds onto whatever line came before it),
  // then decide bold-vs-secondary per finished line - so a Drill folded onto
  // a non-Pamatdaļa line still ends up inside that line's smaller-text span,
  // not sitting after it at full size.
  const merged = [];
  for (const line of lines) {
    if (line.trim() === "Drill") {
      if (merged.length > 0) {
        merged[merged.length - 1] += " + Drill";
      }
    } else {
      merged.push(line);
    }
  }
  const result = merged.map((line) => {
    // In the calendar a Velo line is the main line too (bold, label dropped, so
    // the card reads "Velo" / "1h; 130-140"). Previews and template lists keep
    // the label, as they always did. "preview" (the builder's and the edit
    // dialog's preview) is the card's reading of a Velo/Eliptiskais line - title
    // bold, details below, label dropped - without the card's section relabelling.
    const isMainLine = line.startsWith("Pamatdaļa:") || (calendarMode && cardioLineLabel(line));
    if (!isMainLine) {
      let relabeled = line;
      if (calendarMode && calendarMode !== "preview") {
        const m = line.match(/^(Iesildīšanās|Atsildīšanās):(.*)$/su);
        if (m) {
          const { first, rest } = splitFirstFieldForTick(m[2]);
          relabeled = `${CALENDAR_SECTION_LABELS[m[1]]}: ${formatDurationTick(first, true)}${rest}`;
        }
      }
      // Strides / plyometrics read as add-ons: "+ Kāpinājumi", "+" in bold.
      if (isStridesLine(line) || isPlyoLine(line)) {
        return `<span class="task-secondary"><strong>+</strong> ${relabeled}</span>`;
      }
      return `<span class="task-secondary">${relabeled}</span>`;
    }
    const text = calendarMode ? line.replace(CARDIO_LABEL_RE, "") : line;
    const cls = calendarMode === "week" ? ' class="plan-main-line"' : "";
    return `<strong${cls}>${text}</strong>`;
  });
  return result.join("\n");
}

// There is no elliptical-trainer emoji, so this type's icon is a drawn image
// (images/eliptiskais.png), sized like an emoji by .type-icon. Because the
// result is markup rather than a character, never store badgeForTitle()'s
// return value in the database (see panels/self-log.js) - store emoji only.
const ELIPTISKAIS_ICON_HTML = '<img class="type-icon" src="images/eliptiskais.png" alt="" width="16" height="16">';

function badgeForTitle(title) {
  const t = (title || "").toLowerCase();
  if (t.includes("vieglais") || t.includes("atjaunojošais") || t.includes("lēnais")) return "🐢";
  if (t.includes("vidējas intensitātes")) return "🛳️";
  if (t.includes("garais")) return "⌛";
  if (t.includes("intervāli")) return "⚡";
  if (t.includes("tempa")) return "📈";
  if (t.includes("taku/kalnu")) return "🌲";
  if (t.includes("vfs") || t.includes("sfs")) return "💪";
  if (t.includes("velo")) return "🚴";
  if (t.includes("eliptiskais")) return ELIPTISKAIS_ICON_HTML;
  return "🎲";
}

function getSelectedIcon(pickerId) {
  const sel = document.querySelector(`#${pickerId} .icon-btn.selected`);
  return sel ? sel.dataset.icon : "";
}

function setSelectedIcon(pickerId, icon) {
  document.querySelectorAll(`#${pickerId} .icon-btn`).forEach(btn => {
    btn.classList.toggle("selected", btn.dataset.icon === icon);
  });
}

document.addEventListener("click", (e) => {
  const btn = e.target.closest(".icon-btn");
  if (!btn) return;
  const picker = btn.closest(".icon-picker");
  if (!picker) return;
  picker.querySelectorAll(".icon-btn").forEach(b => b.classList.remove("selected"));
  btn.classList.add("selected");
  // Clicking an icon fires no input/change event, so the preview (and the
  // builder's dropdown label) has to be redrawn by hand here.
  if (picker.id === "customIconPicker") renderSourcePicker();
  else if (picker.id === "epIconPicker") renderEditPlanPreview();
});

// showPlannedPrefix puts the planned task ("6x400m + 4x200m") above the
// executed times; only the month-view detail asks for it. planDetails is
// passed everywhere, because block-by-block averaging needs it regardless.
// calendarMode: undefined = unchanged (interval-history panel - keeps the
// "Pamatdaļa" label, no underline). "week"/"month" = calendar cards, where
// the label is dropped; "week" additionally gets the underline class.
function renderLogEntryLines(data, paceBoundsMap, plannedIntervalCount, planDetails, showPlannedPrefix, calendarMode) {
  const plannedMainPart = showPlannedPrefix && planDetails ? getPlannedMainPartSummary(planDetails) : "";
  const stripLabel = calendarMode === "week" || calendarMode === "month";
  return logSectionEntries(data).map(entry => {
    let line = `<div class="log-line">`;
    const isMainSection = entry.section === "Pamatdaļa";
    const mainCls = calendarMode === "week" ? ' class="plan-main-line"' : "";
    const sectionText = stripLabel ? (CALENDAR_SECTION_LABELS[entry.section] || entry.section) : entry.section;
    const label = isMainSection && stripLabel ? "" : `${sectionText}: `;
    if (entry.intervals && entry.intervals.length) {
      const { done, doneReps } = zipDoneIntervals(entry.intervals, entry.reps);
      const display = buildIntervalDisplayHtml(done, paceBoundsMap, entry.section, plannedIntervalCount, planDetails, doneReps);
      // The executed times always start on their own line, below the planned task.
      const mainPartPrefix = isMainSection && plannedMainPart ? `${plannedMainPart}<br>` : "";
      line += isMainSection ? `<strong${mainCls}>${label}${mainPartPrefix}${display}</strong>` : `${label}${display}`;
    } else {
      const dur = (stripLabel && CALENDAR_SECTION_LABELS[entry.section])
        ? formatDurationTick(entry.duration || "", true)
        : (entry.duration || "");
      const bounds = paceBoundsMap?.[entry.section];
      const paceHtml = entry.pace ? colorPaceValue(entry.pace, bounds) : "";
      // Shown exactly as typed - no "vid." added (owner, 2026-11-29).
      const pulseHtml = entry.pulse ? "; " + entry.pulse : "";
      const valueHtml = `${dur}${pulseHtml}${paceHtml ? "; " + paceHtml : ""}`;
      line += isMainSection ? `<strong${mainCls}>${label}${valueHtml}</strong>` : `${label}${valueHtml}`;
    }
    line += `</div>`;
    return line;
  }).join("");
}

// A training that appears in the week being looked at (added, copied, dropped in)
// gets a short highlight so the coach sees where it landed. Ids are remembered per
// athlete+week, so opening another week or athlete never lights everything up.
let lastPlanScope = "";
let lastPlanIds = new Set();
const newPlanUntil = {};
function markNewPlans(scope) {
  const now = Date.now();
  if (scope === lastPlanScope) {
    plans.forEach((p) => {
      if (!lastPlanIds.has(p.id)) newPlanUntil[p.id] = now + 1500;
    });
  }
  lastPlanScope = scope;
  lastPlanIds = new Set(plans.map((p) => p.id));
}
function newPlanClass(planId) {
  return newPlanUntil[planId] > Date.now() ? " plan-just-added" : "";
}

// Copy / paste in the week calendar (coach only). The coach presses the copy
// icon on a training card or on a rest day; from then on every day shows a
// paste icon - beside the three "Ieplānot ..." buttons for a training, beside
// "Ieplānot brīvdienu" for a rest day - until the copy is switched off again
// (same icon, the bar's "Atcelt", Esc, or picking another athlete).
//
// copiedItem is a snapshot, not a reference to the plan: { kind: "plan",
// planId, title, details, custom_icon, coach_comment } or { kind: "rest",
// date, coach_comment }. It deliberately survives a week change, so the same
// training can be dropped into next week; it is cleared on an athlete change
// so one athlete's plan cannot land in another's calendar by accident.
let copiedItem = null;

const COPY_ICON_SVG = '<svg class="cp-icon" viewBox="0 0 16 16" aria-hidden="true"><rect x="5.5" y="5.5" width="8" height="8" rx="1.5"/><path d="M10.5 3.5v-.5a1.5 1.5 0 0 0-1.5-1.5H4A1.5 1.5 0 0 0 2.5 3v5A1.5 1.5 0 0 0 4 9.5h.5"/></svg>';
const PASTE_ICON_SVG = '<svg class="cp-icon" viewBox="0 0 16 16" aria-hidden="true"><path d="M5.5 3H4a1.5 1.5 0 0 0-1.5 1.5v8A1.5 1.5 0 0 0 4 14h8a1.5 1.5 0 0 0 1.5-1.5v-8A1.5 1.5 0 0 0 12 3h-1.5"/><rect x="5.5" y="1.5" width="5" height="3" rx="1"/><path d="M8 7v4.5M6 9.5l2 2 2-2"/></svg>';

function pasteButtonHtml(attrs, label) {
  return `<button class="paste-btn" ${attrs} type="button" title="${label}" aria-label="${label}">${PASTE_ICON_SVG}</button>`;
}

function clearCopiedItem() {
  if (!copiedItem) return;
  copiedItem = null;
  renderCalendar();
}

// The strip above the week that says what is on the clipboard and offers the
// way out. Without it the paste icons would follow the coach into a week where
// the copied card is not on screen, with nothing to switch them off.
function renderCopyModeBar() {
  let bar = document.getElementById("copyModeBar");
  const show = !!copiedItem && activeRole === "coach" && viewMode === "week";
  if (!bar) {
    if (!show) return;
    bar = document.createElement("div");
    bar.id = "copyModeBar";
    bar.className = "copy-mode-bar";
    calendarGrid.parentElement.insertBefore(bar, calendarGrid);
    bar.addEventListener("click", (e) => {
      if (e.target.closest("[data-copy-cancel]")) clearCopiedItem();
    });
  }
  bar.hidden = !show;
  if (!show) return;
  const what = copiedItem.kind === "rest" ? "🌴 Brīvdiena" : escapeHtml(displayTitle(copiedItem.title));
  bar.innerHTML = `<span>Nokopēts: <strong>${what}</strong> — spied ielīmēšanas ikonu dienā, kur to vajag.</span><button class="secondary-action-sm" data-copy-cancel type="button">Atcelt</button>`;
}

document.addEventListener("keydown", (e) => {
  if (e.key !== "Escape" || !copiedItem) return;
  // An open dialog takes Esc for itself.
  if (document.querySelector("dialog[open]")) return;
  clearCopiedItem();
});

function renderPlanCard(plan) {
  const isCoach = activeRole === "coach";
  const coachDisabled = !isCoach ? "disabled" : "";
  const notCompleted = plan.completed === false;
  const todBadge = plan.time_of_day ? `<span class="tod-badge tod-${plan.time_of_day}">${todLabel(plan.time_of_day)}</span>` : "";
  // The coach can click the badge to move the training to another part of the day.
  const todBadgeCoach = plan.time_of_day ? `<span class="tod-badge tod-${plan.time_of_day} tod-change" role="button" tabindex="0" data-change-tod="${plan.id}" title="Pārcelt uz citu dienas daļu">${todLabel(plan.time_of_day)} ▾</span>` : "";
  const hasMoved = plan.original_date && plan.date !== plan.original_date;
  const movedBadge = hasMoved ? `<span class="switch-badge">⇄ no ${formatShortDate(plan.original_date)}</span>` : "";
  const planLog = logEntries.find(l => l.plan_id === plan.id);
  const planLogData = planLog?.log_data || [];
  // A Velo training has no "Pamatdaļa:" line - its one line is "Velo: 1h; 130-140" -
  // and used to show as a bare title because only "Pamatdaļa:" was looked for.
  const hasPamatdala = plan.details && (plan.details.includes("Pamatdaļa:") || plan.details.split("\n").some(cardioLineLabel));

  const paceBoundsMap = buildPaceBoundsMap(plan.details);
  const plannedIntervalCount = getPlannedIntervalCount(plan.details);
  const feelingBadge = planLog?.feeling || planLog?.feeling_tags ? feelingBadgeHtml(planLog.feeling, planLog.feeling_tags) : "";
  const planLogNotes = planLog?.notes ? `<div class="log-notes">${escapeHtml(planLog.notes)}</div>` : "";

  if (isCoach) {
    const isCopied = copiedItem?.kind === "plan" && copiedItem.planId === plan.id;
    const logBlock = planLog
      ? `<div class="log-card log-inline">${loggedTodNoteHtml(planLog, plan)}${planLogData.length ? renderLogEntryLines(planLogData, paceBoundsMap, plannedIntervalCount, plan.details, false, "week") : ""}${feelingBadge}${planLogNotes}${questionBlockHtml(planLog)}${execCoachNoteHtml(planLog)}</div>`
      : "";

    return `
      <article class="session-card plan-card-centered is-draggable${notCompleted ? " not-completed" : ""}${newPlanClass(plan.id)}${isCopied ? " is-copied" : ""}" data-plan-id="${plan.id}">
        ${todBadgeCoach}
        <span class="plan-type-badge">${stravaIconHtml(planLog)}${plan.custom_icon || badgeForTitle(plan.title)}</span>
        ${notCompleted ? '<span class="not-completed-icon-abs">!</span>' : ""}
        <div class="task-card"><h3>${displayTitle(plan.title)}</h3>${movedBadge}${hasPamatdala ? formatDetailsForCard(plan.details, "week").replace(/\n/g, "<br>") : ""}<textarea class="inline-comment" rows="1" data-comment-plan="${plan.id}" data-comment-type="coach" placeholder="Trenera komentārs...">${plainComment(plan.coach_comment) || ""}</textarea></div>
        ${logBlock}
        ${notCompleted ? `<div class="not-completed-badge"><span class="not-completed-icon">!</span> Sportists atzīmēja kā neizpildītu</div>${plan.athlete_comment ? `<div class="log-notes not-completed-comment">${escapeHtml(plan.athlete_comment)}</div>` : ""}` : ""}
        <div class="card-actions"><button class="icon-action-btn" data-edit-plan="${plan.id}" type="button" title="Rediģēt">✏️</button><button class="icon-action-btn is-delete" data-delete-plan="${plan.id}" type="button" title="Dzēst">✕</button><button class="icon-action-btn copy-btn${isCopied ? " is-active" : ""}" data-copy-plan="${plan.id}" type="button" title="${isCopied ? "Beigt kopēšanu" : "Kopēt uz citu dienu"}" aria-label="${isCopied ? "Beigt kopēšanu" : "Kopēt uz citu dienu"}" aria-pressed="${isCopied}">${COPY_ICON_SVG}</button></div>
      </article>
    `;
  }

  const logActions = planLog ? `<div class="log-actions"><button class="edit-log-btn icon-action-btn" data-log-plan="${plan.id}" type="button" title="Rediģēt">✏️</button><button class="log-delete-btn icon-action-btn is-delete" data-delete-log="${planLog.id}" type="button" title="Dzēst">✕</button></div>` : "";

  const logBlock = planLog
    ? `<div class="log-card log-inline">${loggedTodNoteHtml(planLog, plan)}${planLogData.length ? renderLogEntryLines(planLogData, paceBoundsMap, plannedIntervalCount, plan.details, false, "week") : ""}${feelingBadge}${planLogNotes}${questionBlockHtml(planLog)}${execCoachNoteHtml(planLog)}</div>`
    : `<button class="add-day-button log-plan-button" data-log-plan="${plan.id}" type="button">IERAKSTĪT IZPILDI</button>`;

  return `
    <article class="session-card plan-card-centered${notCompleted ? " not-completed" : ""}${newPlanClass(plan.id)}" data-plan-id="${plan.id}">
      ${todBadge}
      <span class="plan-type-badge">${stravaIconHtml(planLog)}${plan.custom_icon || badgeForTitle(plan.title)}</span>
      ${notCompleted ? '<span class="not-completed-icon-abs">!</span>' : ""}
      <div class="task-card"><h3>${displayTitle(plan.title)}</h3>${movedBadge}${hasPamatdala ? formatDetailsForCard(plan.details, "week").replace(/\n/g, "<br>") : ""}${plainComment(plan.coach_comment) ? `<div class="log-notes">${escapeHtml(plainComment(plan.coach_comment))}</div>` : ""}</div>
      ${logBlock}
      ${!planLog || notCompleted ? `<label class="checkbox-row not-completed-row"><input type="checkbox" data-cb-plan="${plan.id}" ${notCompleted ? "checked" : ""} /> Neizpildīts treniņš</label>` : ""}
      ${notCompleted ? `<div class="comment-label">Kas noticis?</div><textarea class="inline-comment not-completed-comment" data-comment-plan="${plan.id}" data-comment-type="athlete">${escapeHtml(plan.athlete_comment || "")}</textarea>` : ""}
      ${planLog ? `<div class="card-actions">${logActions}</div>` : ""}
    </article>
  `;
}

function renderLogCard(log, dayCommentTaken) {
  // The athlete's own record of an unplanned training draws its own card
  // (see panels/self-log.js) — it has a title of its own and free text, not
  // the section/duration/pulse rows a plan-linked log has.
  if (isSelfLog(log)) return renderSelfLogCard(log, dayCommentTaken);
  const data = log.log_data || [];
  if (!data.length && !log?.feeling && !log?.feeling_tags && !log?.notes) return "";
  const plan = log.plan_id ? plans.find(p => p.id === log.plan_id) : null;
  const paceBoundsMap = buildPaceBoundsMap(plan?.details);
  const plannedIntervalCount = getPlannedIntervalCount(plan?.details);
  const items = data.length ? renderLogEntryLines(data, paceBoundsMap, plannedIntervalCount, plan?.details, false, "week") : "";
  const feelingBadge = log?.feeling || log?.feeling_tags ? feelingBadgeHtml(log.feeling, log.feeling_tags) : "";
  const logNotes = log?.notes ? `<div class="log-notes">${escapeHtml(log.notes)}</div>` : "";
  const athleteIsOwner = (activeRole === "athlete") && currentUser.id === getSelectedAthleteId();
  const logActions = athleteIsOwner ? `<div class="log-actions"><button class="edit-log-btn icon-action-btn" data-log-day="${log.date}" type="button" title="Rediģēt">✏️</button><button class="log-delete-btn icon-action-btn is-delete" data-delete-log="${log.id}" type="button" title="Dzēst">✕</button></div>` : "";
  return `<div class="session-card log-card">${items}${feelingBadge}${logNotes}${questionBlockHtml(log)}${athleteIsOwner ? `<div class="card-actions">${logActions}</div>` : ""}</div>`;
}
// #endregion

// #region Drawing the week calendar
// renderCalendar() is one of the largest and most frequently called
// functions - it builds the HTML for all seven day columns (plans, log
// entries, restrictions, health entries, races, "add your own" buttons) and
// writes it into `calendarGrid.innerHTML`. Every time something changes
// (a different athlete selected, a comment saved, etc.), this function is
// called again and redraws the whole calendar from scratch, rather than
// changing only the one piece that changed - simpler, but it also means
// that after any change you have to remember to call the render*()
// function again that draws the affected part of the screen (see
// CLAUDE.md "Data flow pattern").
// Days the athlete opened or closed by hand, keyed by date. A manual choice
// wins over the default below, and survives the re-render that follows saving.
const dayOpenOverride = new Map();

// Decides whether a day in the athlete's phone layout is shown folded to one
// line. The rule is "fold what has nothing left to do, keep open what does", so
// nobody has to tap a day open just to write down a training:
//   open  - today; a past day with a planned training that has no execution
//           yet; any upcoming planned training (the athlete reads those); a
//           race still waiting for its result; a day whose own-record form is open
//   fold  - done days, rest days, restrictions, empty days, finished races
// A folded day still shows its "Treniņš ārpus plāna" button (CSS), so writing
// down an unplanned run is not one tap further away either.
function dayCollapseState(d) {
  const none = { collapsible: false, collapsed: false, summaryHtml: "" };
  if (activeRole !== "athlete" || calendarMode !== "mobile") return none;

  const isToday = d.dateStr === d.todayStr;
  const isFuture = d.dateStr > d.todayStr;
  const hasLog = (p) => d.dayLog.some((l) => l.plan_id === p.id);
  const planNeedsLog = d.dayPlans.some((p) => p.completed !== false && !hasLog(p));
  const upcomingPlan = isFuture && d.dayPlans.length > 0;
  const raceOpen = d.dayRaces.some((r) => d.dateStr >= d.todayStr || !r.result_time);
  const needsAction = isToday || planNeedsLog || upcomingPlan || raceOpen || d.selfLogFormOpen;

  const override = dayOpenOverride.get(d.dateStr);
  const collapsed = override === undefined ? !needsAction : !override;

  const parts = [];
  d.dayPlans.forEach((p) => {
    parts.push(escapeHtml(displayTitle(p.title)) + (hasLog(p) ? " ✓" : ""));
  });
  d.dayRaces.forEach((r) => parts.push("🏁 " + escapeHtml(r.name || "")));
  if (d.daySelfLogs.length) parts.push("📝 Savs treniņš ✓");
  if (!d.dayPlans.length && !d.dayRaces.length && !d.daySelfLogs.length) {
    const first = d.dayRestrictionsList && d.dayRestrictionsList[0];
    if (d.fullyRestricted) parts.push("🚫 " + escapeHtml(d.dayRestrictionReason || ""));
    else if (first) parts.push((isShiftRestriction(first) ? "💼 " : "🚫 ") + escapeHtml(restrictionLabel(first)));
    else if (d.dayNote?.is_rest_day) parts.push("🌴 Brīvdiena");
    else parts.push("Nav plāna");
  }
  return { collapsible: true, collapsed, summaryHtml: parts.join(" · ") };
}

function renderCalendar() {
  const athleteId = getSelectedAthleteId();
  const weekStart = currentWeekStart;

  calendarGrid.classList.toggle("calendar-mobile", calendarMode === "mobile");
  markNewPlans(`${athleteId}|${formatDateISO(weekStart)}`);

  calendarGrid.innerHTML = days
    .map((dayName, i) => {
      const date = addDays(weekStart, i);
      const dateStr = formatDateISO(date);
    let dayPlans = plans.filter((p) => p.date === dateStr);
    dayPlans.sort((a, b) => (TOD_ORDER[a.time_of_day] ?? 3) - (TOD_ORDER[b.time_of_day] ?? 3));
    const dayLog = logEntries.filter((l) => l.date === dateStr);
    const dayRaces = races.filter((r) => r.date === dateStr);
    const dayNote = dayNotes.find((n) => n.date === dateStr);

      const todayStr = formatDateISO(new Date());
      const fullyRestricted = isDayFullyRestricted(dateStr);
      const restrictedTods = getRestrictedTods(dateStr);
      const restrictedClass = fullyRestricted ? " restricted-day" : "";
      const todayClass = dateStr === todayStr ? " today" : "";
      const dayHealth = healthEntries.find(e => dateStr >= e.start_date && dateStr <= (e.end_date || e.start_date));
      const dayRestrictionsList = getDayRestrictions(dateStr);
      const dayRestrictionReason = dayRestrictionsList[0]?.reason;
      // The chain below already shows a "🚫 <iemesls>" note on its own when the
      // day is empty and fully restricted - don't draw a second, identical one.
      // Everywhere else (a plan/race already on the day, or only part of the day
      // restricted) that branch is unreachable, so this note is the only place
      // the restriction shows at all.
      const restrictionAlreadyShown = !dayPlans.length && !dayRaces.length && fullyRestricted;
      const restrictionNoteHtml = dayRestrictionsList.length && !restrictionAlreadyShown
        ? `<div class="day-restriction-text">${dayRestrictionsList.map(r => `<div class="restriction-note-line${isShiftRestriction(r) ? " is-shift" : ""}"><span>${isShiftRestriction(r) ? "💼" : "🚫"}</span>${r.time_of_day ? `<span class="tod-badge restriction-tod-badge tod-${r.time_of_day}">${todLabel(r.time_of_day)}</span>` : ""}<span>${escapeHtml(restrictionLabel(r))}</span></div>`).join("")}</div>`
        : "";
      // The athlete's own record of an unplanned training (panels/self-log.js).
      // While one is being edited its card is hidden, because the inline form
      // takes its place in the same day column.
      const daySelfLogs = dayLog.filter(l => !l.plan_id && isSelfLog(l) && l.id !== selfLogEditingId);
      const selfLogFormOpen = selfLogFormDate === dateStr && activeRole === "athlete";
      // What is already on the day no longer decides - a planned session, a race,
      // a rest day, a restriction, or three records made earlier today, the
      // athlete can still write down one more (owner's request 2026-08-05). Only
      // the open form hides the button, and only on its own day; canAddSelfLog
      // keeps tomorrow and later out.
      const showSelfLogAdd = !selfLogFormOpen && canAddSelfLog(dateStr);
      // Every day-level comment box in this column is bound to the same date, so
      // exactly one of them may exist. These are the ones rendered below by
      // something other than a self-log card; the card loop then claims it for
      // the first record if none of them did.
      const restDayBlockShown = !!dayNote?.is_rest_day && !dayPlans.length && !dayRaces.length && !fullyRestricted;
      const raceCommentShown = activeRole === "coach" && dayRaces.length > 0 && !dayPlans.length;
      const dayCommentTaken = !!((fullyRestricted && activeRole !== "coach") || dayHealth || restDayBlockShown || raceCommentShown);

      // Rendered up here rather than inline in the template because the first
      // self-log card takes the day's comment box and the rest must not.
      let dayCommentUsed = dayCommentTaken;
      const plainLogCardsHtml = dayLog
        .filter(l => !l.plan_id && l.id !== selfLogEditingId)
        .map((l) => {
          const html = renderLogCard(l, dayCommentUsed);
          if (isSelfLog(l)) dayCommentUsed = true;
          return html;
        })
        .join("");
      const raceHtml = dayRaces.length
        ? `<div class="race-list">
            <div class="race-section-header">🏁 ${dateStr >= todayStr ? "Gaidāmās sacensības" : "Aizvadītās sacensības"}</div>
            ${dayRaces.map((r, raceIdx) => {
              const isUpcoming = dateStr >= todayStr;
              const hasResult = !!r.result_time;
              const isAthleteOwner = (activeRole === "athlete") && currentUser.id === athleteId;
              return `
              <div class="race-chip${isUpcoming && !hasResult ? " upcoming" : ""}" data-race-id="${r.id}">
                <div class="race-label">${r.name}</div>
                <div class="race-meta">
                  ${r.distance ? `<span class="race-dist-line"><strong class="race-distance">${r.distance}</strong>${r.terrain ? ` · ${capitalize(r.terrain)}` : ""}</span>` : r.terrain ? `<span class="race-dist-line"><span class="race-distance">${capitalize(r.terrain)}</span></span>` : ""}
                  ${r.target_time ? `<span>Mērķis: ${r.target_time}${r.target_pace ? " (" + r.target_pace.replace(/\/km\s*$/i, "") + "/km)" : ""}</span>` : ""}
                </div>
                ${hasResult ? `<div class="race-result">${r.result_time}${r.result_pace ? " (" + r.result_pace.replace(/\/km\s*$/i, "") + "/km)" : ""}${isRaceCurrentRecord(r) ? ' <span class="race-trophy" title="Pašreizējais personīgais rekords">🏆</span>' : ""}</div>${r.result_feeling ? feelingBadgeHtml(r.result_feeling, null) : ""}` : ""}
                ${isAthleteOwner ? `<button class="add-day-button" data-log-race="${r.id}" type="button">${hasResult ? "✏️ Labot rezultātu" : "Pievienot rezultātu"}</button>` : ""}
                ${activeRole === "coach" && !dayPlans.length && raceIdx === dayRaces.length - 1
                  ? `<textarea class="inline-comment" rows="1" data-comment-day="${dateStr}" placeholder="Trenera komentārs...">${plainComment(dayNote?.coach_comment) || ""}</textarea>`
                  : ""}
                ${activeRole !== "coach" ? `<div class="race-actions"><button class="edit-race-btn icon-action-btn" data-edit-race="${r.id}" type="button" title="Rediģēt">✏️</button><button class="delete-race-btn icon-action-btn is-delete" data-race="${r.id}" type="button" title="Dzēst">✕</button></div>` : ""}
              </div>
            `}).join("")}
          </div>`
        : "";

      // Athlete's phone layout only: a day with nothing left to do folds into one
      // line (see dayCollapseState). Everything that still needs the athlete
      // stays open, so logging a whole week costs no extra taps.
      const collapse = dayCollapseState({
        dateStr, todayStr, dayPlans, dayLog, dayRaces, dayNote, fullyRestricted,
        dayRestrictionReason, dayRestrictionsList, daySelfLogs, selfLogFormOpen,
      });
      const collapseClass = collapse.collapsible ? ` is-collapsible${collapse.collapsed ? " is-collapsed" : ""}` : "";
      const collapseAttrs = collapse.collapsible
        ? ` role="button" tabindex="0" aria-expanded="${collapse.collapsed ? "false" : "true"}" data-day-toggle="${dateStr}"`
        : "";

      return `
        <section class="day-column${restrictedClass}${todayClass}${collapseClass}">
          <div class="day-name"${collapseAttrs}>
            <div class="day-name-row">
              <span>${dayName}</span>
              ${collapse.collapsible ? `<span class="day-summary">${collapse.summaryHtml}</span>` : ""}
            </div>
            <span class="day-date">${date.getDate()}.${date.getMonth() + 1}.</span>
          </div>
          ${raceHtml}
          ${activeRole === "coach" && !fullyRestricted ? `<div class="time-of-day-buttons">${["morning", "afternoon", "evening"].map(tod => {
            if (restrictedTods.includes(tod)) return "";
            const addBtn = `<button class="add-day-button" data-day="${dateStr}" data-tod="${tod}" type="button">${tod === "morning" ? "🌄 Ieplānot no rīta" : tod === "afternoon" ? "☀️ Ieplānot pusdienā" : "🌇 Ieplānot vakarā"}</button>`;
            return copiedItem?.kind === "plan"
              ? `<div class="paste-row">${addBtn}${pasteButtonHtml(`data-paste-day="${dateStr}" data-paste-tod="${tod}"`, "Ielīmēt nokopēto treniņu")}</div>`
              : addBtn;
          }).join("")}</div>` : ""}
          ${dayPlans.length
            ? dayPlans.map(renderPlanCard).join("")
            : dayRaces.length
              ? ""
              : fullyRestricted
                ? `<div class="day-restriction-text">🚫 ${escapeHtml(dayRestrictionReason)}</div>`
                : (selfLogFormOpen || daySelfLogs.length) && !dayNote?.is_rest_day
                  ? ""
                : activeRole === "coach"
                  ? `${dayNote?.is_rest_day
                    ? `<div class="day-rest-text${copiedItem?.kind === "rest" && copiedItem.date === dateStr ? " is-copied" : ""}"><span class="day-rest-head">🌴 Brīvdiena<button class="icon-action-btn copy-btn${copiedItem?.kind === "rest" && copiedItem.date === dateStr ? " is-active" : ""}" data-copy-rest="${dateStr}" type="button" title="Kopēt brīvdienu uz citu dienu" aria-label="Kopēt brīvdienu uz citu dienu">${COPY_ICON_SVG}</button></span><textarea class="inline-comment" rows="1" data-comment-day="${dateStr}" placeholder="Trenera komentārs...">${plainComment(dayNote?.coach_comment) || ""}</textarea></div>`
                    : copiedItem?.kind === "rest"
                      ? `<div class="paste-row"><button class="add-day-button rest-day-toggle-btn" data-rest-day="${dateStr}" type="button">🌴 Ieplānot brīvdienu</button>${pasteButtonHtml(`data-paste-rest="${dateStr}"`, "Ielīmēt nokopēto brīvdienu")}</div>`
                      : `<button class="add-day-button rest-day-toggle-btn" data-rest-day="${dateStr}" type="button">🌴 Ieplānot brīvdienu</button>`
                  }`
                  : dayNote?.is_rest_day
                    ? `<div class="day-rest-text">🌴 Brīvdiena${plainComment(dayNote?.coach_comment) ? "<br>" + escapeHtml(plainComment(dayNote.coach_comment)) : ""}</div><textarea class="rest-day-athlete-comment" data-rest-athlete-comment="${dateStr}" placeholder="Kā pagāja atpūtas diena?" rows="1">${dayNote?.athlete_comment || ""}</textarea>`
                    : `<div class="empty-day">Pašlaik plāns vēl nav sastādīts</div>`
          }
          ${plainLogCardsHtml}
          ${selfLogFormOpen
            ? renderSelfLogForm(dateStr)
            : showSelfLogAdd
              ? `<button class="add-day-button self-log-add-btn" data-self-log-add="${dateStr}" type="button">+ Treniņš ārpus plāna</button>`
              : ""}
          ${dayHealth ? `<div class="day-health-text">⚕ ${escapeHtml(dayHealth.description)}</div>` : ""}
          ${restrictionNoteHtml}
          ${dayHealth && activeRole === "coach"
            ? `<textarea class="inline-comment" rows="1" data-comment-day="${dateStr}" placeholder="Trenera komentārs...">${plainComment(dayNote?.coach_comment) || ""}</textarea>`
            : ""}
          ${(fullyRestricted || dayHealth) && activeRole !== "coach" && plainComment(dayNote?.coach_comment)
            ? `<div class="day-coach-comment">${escapeHtml(plainComment(dayNote.coach_comment))}</div>`
            : ""}
        </section>
      `;
    })
    .join("");

  document.querySelectorAll("[data-rest-day]").forEach(btn => {
    const toggleRestDay = async () => {
      const date = btn.dataset.restDay;
      const athleteId = getSelectedAthleteId();
      try {
        await upsertDayNote({ athlete_id: athleteId, date, is_rest_day: true });
        await loadNonTemplateData();
      } catch (e) {
        console.error(e);
      }
    };
    btn.addEventListener("click", toggleRestDay);
    btn.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        toggleRestDay();
      }
    });
  });

  renderCopyModeBar();
  renderDayFoldBar();
  renderWeeklySummary();
  growAllCommentBoxes();
}

// One button above the days: "open them all" while any day is folded, and "fold
// the finished ones again" once everything is open. Only shown where days can
// fold at all (the athlete's phone layout).
function renderDayFoldBar() {
  const bar = document.getElementById("dayFoldBar");
  const btn = document.getElementById("toggleAllDaysBtn");
  if (!bar || !btn) return;
  const cols = calendarGrid.querySelectorAll(".day-column.is-collapsible");
  bar.hidden = cols.length === 0;
  if (!cols.length) return;
  const anyFolded = calendarGrid.querySelector(".day-column.is-collapsed") !== null;
  btn.textContent = anyFolded ? "Atvērt visas dienas" : "Sakļaut izpildītās dienas";
}

document.getElementById("toggleAllDaysBtn").addEventListener("click", () => {
  const anyFolded = calendarGrid.querySelector(".day-column.is-collapsed") !== null;
  for (let i = 0; i < 7; i++) {
    const dateStr = formatDateISO(addDays(currentWeekStart, i));
    // Opening writes an explicit "open"; folding goes back to the automatic rule
    // (open only what still needs doing) by dropping the manual choice.
    if (anyFolded) dayOpenOverride.set(dateStr, true);
    else dayOpenOverride.delete(dateStr);
  }
  renderCalendar();
});

// Tapping the day heading folds or unfolds a day (athlete's phone layout). A
// separate listener on purpose: the big calendarGrid click handler below is
// shared by plans, races and logs, and this has nothing to do with any of them.
function toggleDayFold(heading) {
  const dateStr = heading.dataset.dayToggle;
  if (!dateStr) return;
  const wasCollapsed = heading.closest(".day-column").classList.contains("is-collapsed");
  dayOpenOverride.set(dateStr, wasCollapsed);
  renderCalendar();
}
calendarGrid.addEventListener("click", (e) => {
  const heading = e.target.closest("[data-day-toggle]");
  if (heading) toggleDayFold(heading);
});
calendarGrid.addEventListener("keydown", (e) => {
  if (e.key !== "Enter" && e.key !== " ") return;
  const heading = e.target.closest("[data-day-toggle]");
  if (!heading || e.target !== heading) return;
  e.preventDefault();
  toggleDayFold(heading);
});

// A coach's comment must always be readable in full. A textarea does not size
// itself to its content, so a long comment used to sit hidden inside a two-row
// box with a scrollbar - and in the weekly summary, where the athlete's copy is
// `disabled`, most browsers will not even let it be scrolled.
//
// Deliberately uncapped, unlike growDiaryTextarea() in panels/diary.js: the
// whole point here is that nothing is cut off.
function growCommentBox(el) {
  if (!el) return;
  el.style.height = "auto";
  // Inside a hidden container everything measures 0 - leave the box at its
  // default height rather than collapsing it to nothing.
  if (!el.scrollHeight) {
    el.style.height = "";
    return;
  }
  // styles.css sets `* { box-sizing: border-box }`, so the height has to
  // include the borders that scrollHeight leaves out.
  el.style.height = el.scrollHeight + (el.offsetHeight - el.clientHeight) + "px";
}

const COMMENT_BOX_SELECTOR =
  "textarea.inline-comment, textarea.rest-day-athlete-comment, #weekComments .ws-comments textarea";

function growAllCommentBoxes() {
  document.querySelectorAll(COMMENT_BOX_SELECTOR).forEach(growCommentBox);
}

// A box is sized for the width it has WHEN MEASURED, and a placeholder wraps to
// two lines in a narrow day column ("Kā pagāja atpūtas diena?") but one line in
// a wider one. So the measurement goes stale whenever the width changes after
// the calendar was drawn: the web font finishing loading (Inter is wider than
// the fallback it replaces), or the sidebar being collapsed/opened. A stale
// measurement left the placeholder clipped at one line with scroll arrows.
// Measure again on both. Only a WIDTH change counts, because growing the boxes
// changes the height and must not trigger itself.
document.fonts?.ready.then(growAllCommentBoxes);
if (window.ResizeObserver) {
  const lastWidth = new WeakMap();
  let growFrame = 0;
  const widthWatcher = new ResizeObserver((entries) => {
    let changed = false;
    for (const entry of entries) {
      const w = Math.round(entry.contentRect.width);
      if (lastWidth.get(entry.target) !== w) {
        lastWidth.set(entry.target, w);
        changed = true;
      }
    }
    if (!changed) return;
    cancelAnimationFrame(growFrame);
    growFrame = requestAnimationFrame(growAllCommentBoxes);
  });
  [calendarGrid, document.getElementById("weekComments")].forEach((el) => el && widthWatcher.observe(el));
}

// Grow while typing too, so a coach writing a long comment sees all of it.
//
// This is "event delegation": instead of attaching a listener to every
// individual comment box (there can be dozens, and new ones appear every
// time renderCalendar() redraws the calendar), the listener is attached
// ONCE on the whole document, and on every click/keystroke it checks
// whether the event actually came from the element it cares about
// (`e.target.matches?.(selector)`). This also works for elements that
// appear later, since the listener doesn't depend on a specific element.
document.addEventListener("input", (e) => {
  if (e.target.matches?.(COMMENT_BOX_SELECTOR)) growCommentBox(e.target);
});
// #endregion

// #region Drawing the weekly summary (figures, comments, "nedēļa apskatīta")
// One weekly_summaries row is now drawn in two different places: the four
// figures inside the "Paveiktā statistika" panel (they are exactly what those
// charts are made of), and the two comments in their own band above Monday, so
// neither has to be scrolled to. Saving is still one shared handler reading both
// by id - the elements sit in different containers, nothing else changed.
function renderWeeklySummary() {
  renderWeekComments();
  renderWeekNumbers();
  wireWeeklySummarySave();
}

// "Nedēļas izpilde ievadīta" is decided by the figures themselves: at least one
// of the four is above zero. Nothing new is stored for this - the owner cannot
// add a column - and nothing needs to be: a week nobody has touched has no
// figures at all. An empty box is allowed and counts as 0, so a week left
// entirely empty stays "neievadīta".
//
// Reads the live inputs when they are on screen, so the badge flips while the
// athlete types, and falls back to the stored row otherwise (coach view, or
// before the week has been rendered).
function isWeekEntryFilled() {
  const inputs = ["wsRunKm", "wsRunMin", "wsVfsSfs", "wsVelo", "wsElipt"].map((id) => document.getElementById(id));
  if (inputs.every(Boolean)) {
    return inputs.some((el) => parseHoursMinutesInput(el.value) > 0);
  }
  const s = weeklySummary || {};
  return [s.run_km, s.run_min, s.vfs_sfs_min, s.velo_min, s.elipt_min].some((v) => Number(v) > 0);
}

// Athlete-only reminder (2026-09-12): the coach isn't the one filling this in,
// so seeing whether the athlete has done it yet isn't useful to them.
function renderWeekEntryBadge() {
  const badge = document.getElementById("weekEntryBadge");
  if (!badge) return;
  const filled = isWeekEntryFilled();
  badge.textContent = filled ? "Šīs nedēļas izpilde ievadīta" : "Šīs nedēļas izpilde vēl nav ievadīta";
  badge.classList.toggle("is-filled", filled);
  badge.hidden = viewMode !== "week" || !getSelectedAthleteId() || isCoach();
}

function renderWeekNumbers() {
  const box = document.getElementById("weekNumbers");
  if (!box) return;
  const athleteId = getSelectedAthleteId();
  const isAthleteView = (activeRole === "athlete") && currentUser.id === athleteId;

  const s = weeklySummary || {};
  const runKm = s.run_km || "";
  // Hours are rounded to two decimals (7.1166666 -> 7.12), and a whole number loses its ".00" (3.00 -> 3); an empty box stays empty.
  const hrs = (v) => (Number(v) > 0 ? String(Math.round(Number(v) * 100) / 100) : "");
  const runMin = hrs(s.run_min);
  const vfsSfs = hrs(s.vfs_sfs_min);
  const velo = hrs(s.velo_min);
  const elipt = hrs(s.elipt_min);

  box.innerHTML = `
    <p class="ws-caption">Šīs nedēļas (${weekRangeShort(currentWeekStart)}) paveiktais</p>
    <div class="ws-fields">
      <label>Kilometrāža <input id="wsRunKm" type="number" step="0.1" value="${runKm}" ${isAthleteView ? "" : "disabled"} /></label>
      <label>Kopējais laiks visos treniņos (h) <input id="wsRunMin" class="ws-time" type="text" value="${runMin}" ${isAthleteView ? "" : "disabled"} ${isAthleteView ? 'placeholder="10h45m"' : ""} /></label>
      <label>VFS/SFS (h) <input id="wsVfsSfs" class="ws-time" type="text" value="${vfsSfs}" ${isAthleteView ? "" : "disabled"} ${isAthleteView ? 'placeholder="1h30m"' : ""} /></label>
      <label>Velo (h) <input id="wsVelo" class="ws-time" type="text" value="${velo}" ${isAthleteView ? "" : "disabled"} ${isAthleteView ? 'placeholder="0h45m"' : ""} /></label>
      <label>Eliptiskais (h) <input id="wsElipt" class="ws-time" type="text" value="${elipt}" ${isAthleteView ? "" : "disabled"} ${isAthleteView ? 'placeholder="0h45m"' : ""} /></label>
    </div>
  `;

  if (isAthleteView) {
    box.querySelectorAll(".ws-time").forEach((inp) => {
      inp.addEventListener("blur", function () {
        if (!this.value.trim()) return;
        this.value = parseHoursMinutesInput(this.value).toFixed(2);
      });
    });
    // Flip the badge as soon as a number appears, not only once the box is left.
    box.querySelectorAll("input").forEach((inp) => {
      inp.addEventListener("input", renderWeekEntryBadge);
    });
  }

  renderWeekEntryBadge();
}

// The coach's weekly comment is one column (the owner cannot add columns) holding
// two texts: what the coach wants from the week ("pirms") and a word about the week
// done ("pēc"), joined by a marker line. An old single comment is all "pirms".
const COACH_WEEK_SPLIT = "\n=== PĒC ===\n";
function splitCoachWeekComment(raw) {
  const text = raw || "";
  const i = text.indexOf(COACH_WEEK_SPLIT);
  if (i < 0) return { before: text, after: "" };
  return { before: text.slice(0, i), after: text.slice(i + COACH_WEEK_SPLIT.length) };
}
function joinCoachWeekComment(before, after) {
  const b = before.trim(), a = after.trim();
  return a ? b + COACH_WEEK_SPLIT + a : b;
}

function renderWeekComments() {
  const box = document.getElementById("weekComments");
  if (!box) return;
  const athleteId = getSelectedAthleteId();
  const isAthleteView = (activeRole === "athlete") && currentUser.id === athleteId;

  const s = weeklySummary || {};
  const { before: coachBefore, after: coachAfter } = splitCoachWeekComment(s.coach_comment);
  const athleteComment = s.athlete_comment ?? "";
  const coachOff = activeRole === "coach" ? "" : "disabled";

  // "Nedēļa apskatīta" lives in the bottom-right corner of the coach's box, i.e.
  // inside the markup replaced below. Put it back in its static home first so the
  // swap cannot destroy it (and its listener); it is moved in again afterwards.
  const reviewedWrap = document.getElementById("weekReviewedWrap");
  const reviewedHome = document.querySelector(".week-reviewed-row");
  if (reviewedWrap && reviewedHome && reviewedWrap.parentElement !== reviewedHome) reviewedHome.appendChild(reviewedWrap);

  const feelingBadge = weekFeelingAverageBadgeHtml();
  // The athlete is not shown an empty, unusable coach box (owner, 2026-12-05).
  // It stays when the coach wrote something or ticked "Nedēļa apskatīta". Hidden,
  // not left out: saving reads the two coach textareas by id.
  const reviewed = weeklyReviews.some((r) => r.week_start === formatDateISO(currentWeekStart));
  const hideCoachBox = activeRole !== "coach" && !coachBefore.trim() && !coachAfter.trim() && !reviewed;
  box.innerHTML = `
    <div class="ws-comments">
      <div class="ws-coach-field"${hideCoachBox ? " hidden" : ""}>
        <span class="ws-comment-head">Trenera komentārs par aizvadīto/gaidāmo nedēļu</span>
        <div class="ws-coach-parts">
          <textarea id="wsCoachComment" rows="1" placeholder="Pirms nedēļas: ko vēlos sasniegt" ${coachOff}>${coachBefore}</textarea>
          <textarea id="wsCoachCommentAfter" rows="1" placeholder="Pēc nedēļas: par paveikto" ${coachOff}>${coachAfter}</textarea>
        </div>
      </div>
      <label>
        <span class="ws-comment-head">Sportista komentārs par aizvadīto/gaidāmo nedēļu</span>
        <div class="ws-athlete-box${feelingBadge ? " has-feeling" : ""}">
          <textarea id="wsAthleteComment" rows="1" ${isAthleteView ? "" : "disabled"}>${escapeHtml(athleteComment)}</textarea>
          ${feelingBadge}
        </div>
      </label>
    </div>
  `;

  // The coach's two parts and the athlete's box are as tall as their text needs.
  box.querySelectorAll(".ws-coach-parts textarea, #wsAthleteComment").forEach((ta) => {
    const fit = () => { ta.style.height = "auto"; ta.style.height = ta.scrollHeight + 2 + "px"; };
    ta.addEventListener("input", fit);
    fit();
  });

  const coachParts = box.querySelector(".ws-coach-parts");
  if (reviewedWrap && coachParts) coachParts.appendChild(reviewedWrap);

  renderWeekReviewed();
}

// "Nedēļa apskatīta" sits just above the weekly comments (moved there
// 2026-09-04 - the week-type row next to Slodze/Sacensības/Atpūta got too
// crowded once this checkbox was added, pushing the Horizontāls/Vertikāls and
// Nedēļas/Mēneša plāns buttons into their own line with wasted space). Static
// markup, so its handler is wired once at load - only its visible/checked
// state is rendered.
function renderWeekReviewed() {
  const wrap = document.getElementById("weekReviewedWrap");
  if (!wrap) return;
  // Shown to the athlete too, but read-only - they see whether the coach has
  // reviewed the week, same as they already see the (disabled) block-type
  // radios above.
  const show = viewMode === "week" && !!getSelectedAthleteId();
  wrap.hidden = !show;
  const box = document.getElementById("weekReviewedCheckbox");
  if (box) {
    box.checked = weeklyReviews.some(r => r.week_start === formatDateISO(currentWeekStart));
    box.disabled = activeRole !== "coach";
  }
}

document.getElementById("weekReviewedCheckbox")?.addEventListener("change", async (e) => {
  if (!isCoach()) return;
  const athleteId = getSelectedAthleteId();
  if (!athleteId) return;
  const weekStartStr = formatDateISO(currentWeekStart);
  const reviewKey = `week-reviewed:${athleteId}:${weekStartStr}`;
  if (e.target.checked) {
    await markWeekReviewed(athleteId, weekStartStr);
    const range = `${formatDateLV(weekStartStr)}–${formatDateLV(formatDateISO(getWeekEnd(currentWeekStart)))}`;
    queueNotificationEmail(reviewKey, {
      target: "athlete",
      athleteId,
      subject: `Nedēļa apskatīta (${range})`,
      message: `Treneris ir apskatījis Tavu nedēļu ${range}\n\nAtver lietotni: ${NOTIFY_APP_URL}`,
    });
  } else {
    cancelNotificationEmail(reviewKey);
    await unmarkWeekReviewed(athleteId, weekStartStr);
  }
  await loadNonTemplateData();
});

// The sidebar's year switch (panels/year-filter.js) changed: reload the charts for
// that year and redraw everything that lists rows. Nothing is refetched for the
// lists - they filter what is already loaded.
async function applyYearFilter() {
  const athleteId = getSelectedAthleteId();
  if (athleteId) {
    [weeklyTrend, monthlyTrend] = await Promise.all([
      safeGet(loadWeeklyTrend(athleteId), []),
      safeGet(loadMonthlyTrend(athleteId), []),
    ]);
  }
  render();
  if (athleteId) {
    const activeTab = document.querySelector("#raceCalendarPanel [data-race-tab].active");
    renderRaceTab(activeTab ? activeTab.dataset.raceTab : "upcoming");
  }
}

function wireWeeklySummarySave() {
  const athleteId = getSelectedAthleteId();
  const isAthleteView = (activeRole === "athlete") && currentUser.id === athleteId;

  document.querySelectorAll("#weekComments textarea, #weekNumbers input").forEach(el => {
    el.addEventListener("change", async () => {
      const weekStart = formatDateISO(currentWeekStart);
      const updates = { athlete_id: athleteId, week_start: weekStart };
      if (activeRole === "coach") {
        updates.coach_comment = joinCoachWeekComment(document.getElementById("wsCoachComment").value, document.getElementById("wsCoachCommentAfter").value);
      }
      if (isAthleteView) {
        updates.run_km = parseFloat(document.getElementById("wsRunKm").value) || 0;
        updates.run_min = parseHoursMinutesInput(document.getElementById("wsRunMin").value);
        updates.vfs_sfs_min = parseHoursMinutesInput(document.getElementById("wsVfsSfs").value);
        updates.velo_min = parseHoursMinutesInput(document.getElementById("wsVelo").value);
        updates.elipt_min = parseHoursMinutesInput(document.getElementById("wsElipt").value);
        updates.athlete_comment = document.getElementById("wsAthleteComment").value.trim();
      }
      try {
        await upsertWeeklySummary(updates);
        weeklySummary = await getWeeklySummary(athleteId, weekStart);
        renderWeekEntryBadge();
        if (isAthleteView) {
          weeklyTrend = await loadWeeklyTrend(athleteId);
          renderStats();
        }
      } catch (e) {
        console.error(e);
      }
    });
  });
}

function escapeHtml(str) {
  const div = document.createElement("div");
  div.textContent = str;
  return div.innerHTML;
}
// #endregion

// #region Drawing the month view
// The same thing renderCalendar() does for the week view, but for a whole
// month at once (a 7×N cell grid, including the previous/next month's days
// that fill out the first/last week row - see getMonthGridStart/End above
// in the file).
// Safety net for the bug described in CLAUDE.md ("month-view duplicate log
// entry"): if two log_entries rows ever end up sharing the same plan_id
// (should no longer happen after the save-time fix in saveLogBtn, but old
// duplicates may still exist in the database until cleaned up), month
// view's "Izpildīts" tab must not draw the same training twice. Entries
// with no plan_id (self-logs, plan-less day logs) are left untouched -
// several of those can legitimately share a day. Where more than one row
// shares a plan_id, keeps whichever has the later `created_at` if that
// column is present, otherwise the one that sorts last in the input order.
function dedupeLogEntriesByPlan(entries) {
  const byPlan = new Map();
  const rest = [];
  entries.forEach((l) => {
    if (!l.plan_id) {
      rest.push(l);
      return;
    }
    const existing = byPlan.get(l.plan_id);
    if (!existing || (l.created_at || "") >= (existing.created_at || "")) {
      byPlan.set(l.plan_id, l);
    }
  });
  return [...rest, ...byPlan.values()];
}

function renderMonthViewInline() {
  const grid = document.getElementById("monthGridInline");
  const label = document.getElementById("monthViewTitleInline");
  if (!grid) return;
  label.textContent = getMonthNameLV(currentMonthDate);
  document.querySelectorAll("[data-month-mode]").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.monthMode === monthSubMode);
  });

  const monthStart = getMonthStart(currentMonthDate);
  const monthEnd = getMonthEnd(currentMonthDate);
  const today = new Date();
  const todayStr = formatDateISO(today);

  const dayHeaders = ["P", "O", "T", "C", "Pk", "S", "Sv"];
  const cells = [];

  const startDay = monthStart.getDay();
  const padStart = (startDay + 6) % 7;

  const firstCell = new Date(monthStart);
  firstCell.setDate(firstCell.getDate() - padStart);

  const totalCells = padStart + monthEnd.getDate();
  const rows = Math.ceil(totalCells / 7);

  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < 7; col++) {
      const d = new Date(firstCell);
      d.setDate(firstCell.getDate() + row * 7 + col);
      const dateStr = formatDateISO(d);
      const isOtherMonth = d.getMonth() !== currentMonthDate.getMonth();
      const isToday = dateStr === todayStr;

      const dayPlans = monthPlans.filter((p) => p.date === dateStr);
      dayPlans.sort((a, b) => (TOD_ORDER[a.time_of_day] ?? 3) - (TOD_ORDER[b.time_of_day] ?? 3));
      const dayRaces = monthRaces.filter((r) => r.date === dateStr);
      const dayLog = dedupeLogEntriesByPlan(monthLogEntries.filter((l) => l.date === dateStr));
      const dayNote = monthDayNotes.find((n) => n.date === dateStr);

      const isRestDay = !!dayNote?.is_rest_day;
      const fullyRestricted = isDayFullyRestricted(dateStr);
      const dayHealth = healthEntries.find(e => dateStr >= e.start_date && dateStr <= (e.end_date || e.start_date));
      const dayRestrictionsList = getDayRestrictions(dateStr);
      // Month cells are too small for the coloured tod-badge week view uses -
      // each restriction gets a plain "Vakars: iemesls" line instead, joined so
      // a multi-restriction day still reads as one truncatable/expandable note
      // (see .month-restriction-text's ellipsis + click-to-expand below).
      const restrictionText = dayRestrictionsList.map(r => `${r.time_of_day ? `${todLabel(r.time_of_day)}: ` : ""}${restrictionLabel(r)}`).join(" · ");
      const cellWeekStart = getWeekStartFromStr(dateStr);
      const cellBlockType = weekBlockTypes.find(b => b.week_start === cellWeekStart)?.block_type || "";

      const plansHtml = dayPlans.map((p) => {
        const titleHtml = `<strong>${displayTitle(p.title)}</strong>`;
        return `
        <div class="month-plan${p.completed === false ? " not-completed" : ""}">
          <span class="month-type-badge">${p.custom_icon || badgeForTitle(p.title)}</span>
          ${p.completed === false ? '<span class="month-not-completed-icon">!</span>' : ""}
          <div class="month-plan-summary">
            ${titleHtml}
            <span>${extractMainPart(p.details).replace(CARDIO_LABEL_RE, "")}</span>
          </div>
          <div class="month-plan-full">
            ${titleHtml}
            ${formatDetailsForCard(p.details, "month").replace(/\n/g, "<br>")}
          </div>
        </div>
        ${p.completed === false && p.athlete_comment ? `<div class="month-comment-text" role="button" tabindex="0">💬 ${escapeHtml(p.athlete_comment)}</div>` : ""}
      `;
      }).join("");

      const doneHtml = dayLog.map((l) => {
        const plan = l.plan_id ? dayPlans.find((p) => p.id === l.plan_id) : null;
        const paceBoundsMap = buildPaceBoundsMap(plan?.details);
        const plannedIntervalCount = getPlannedIntervalCount(plan?.details);
        const logData = l.log_data || [];
        const feelingBadge = l.feeling || l.feeling_tags ? feelingBadgeHtml(l.feeling, l.feeling_tags) : "";
        const logNotes = l.notes ? `<div class="log-notes">${escapeHtml(l.notes)}</div>` : "";

        // The athlete's own record of an unplanned training has no plan to take
        // a title from — it carries its own (panels/self-log.js). Without this
        // it showed up here untitled, with a generic 📝.
        const selfData = isSelfLog(l) ? getSelfLogData(l) : null;
        if (selfData) {
          const lines = (selfData.text || "").split("\n").filter((t) => t.trim());
          const selfTitleHtml = `<strong>${escapeHtml(displayTitle(selfData.title || ""))}</strong>`;
          return `
        <div class="month-plan month-log month-plan-self">
          <span class="month-type-badge"><span class="month-self-mark" title="Sportista ieraksts">📝</span> ${selfData.icon || badgeForTitle(selfData.title)}</span>
          <div class="month-plan-summary">
            ${selfTitleHtml}
            <span>${lines.length ? escapeHtml(lines[0]) : "—"}</span>
          </div>
          <div class="month-plan-full">
            ${selfTitleHtml}
            <div class="month-self-log-note">📝 Sportista ieraksts</div>
            ${stravaIconHtml(l)}
            ${lines.map((t) => `<div>${escapeHtml(t)}</div>`).join("")}
            ${feelingBadge}
            ${logNotes}
          </div>
        </div>
      `;
        }

        const titleHtml = plan ? `<strong>${displayTitle(plan.title)}</strong>` : "";
        return `
        <div class="month-plan month-log">
          <span class="month-type-badge">${plan ? (plan.custom_icon || badgeForTitle(plan.title)) : "📝"}</span>
          <div class="month-plan-summary">
            ${titleHtml}
            <span>${extractLogMainPartHtml(logData, paceBoundsMap, plannedIntervalCount, plan?.details) || "—"}</span>
          </div>
          <div class="month-plan-full">
            ${titleHtml}
            ${stravaIconHtml(l)}
            ${renderLogEntryLines(logData, paceBoundsMap, plannedIntervalCount, plan?.details, true, "month")}
            ${feelingBadge}
            ${logNotes}
          </div>
        </div>
      `;
      }).join("");

      const racesHtml = dayRaces.map((r) => {
        const hasResult = !!r.result_time;
        // Past races (anything but an upcoming one without a result) are light bronze.
        const isPast = !(dateStr >= todayStr && !hasResult);
        return `
        <div class="month-race${isPast ? " month-race-past" : ""}">
          <span>🏁</span>
          <span class="month-race-name">${r.name}</span>
          ${r.location ? `<span class="month-race-location">${r.location}</span>` : ""}
          ${r.distance ? `<strong class="month-race-dist">${r.distance}</strong>` : ""}
          ${monthSubMode === "done" && hasResult ? `<span class="month-race-result">${r.result_time}${r.result_pace ? " (" + r.result_pace.replace(/\/km\s*$/i, "") + "/km)" : ""}</span>${isRaceCurrentRecord(r) ? '<span class="race-trophy" title="Pašreizējais personīgais rekords">🏆</span>' : ""}` : ""}
        </div>
      `;
      }).join("");

      cells.push(`
        <div class="month-day-cell ${isOtherMonth ? "other-month" : ""}${isToday ? " today" : ""}${fullyRestricted ? " restricted-day" : ""}${cellBlockType ? " week-block-" + cellBlockType : ""}" data-date="${dateStr}">
          <div class="month-day-num">${d.getDate()}.</div>
          ${dayRestrictionsList.length ? `<div class="month-restriction-text${dayRestrictionsList.every(isShiftRestriction) ? " is-shift" : ""}" role="button" tabindex="0">${dayRestrictionsList.every(isShiftRestriction) ? "💼" : "🚫"} ${escapeHtml(restrictionText)}</div>` : ""}
          ${dayHealth ? `<div class="month-health-text" role="button" tabindex="0">⚕ ${escapeHtml(dayHealth.description)}</div>` : ""}
          ${isRestDay && !dayPlans.length && !dayRaces.length ? `<div class="day-rest-text">🌴 Brīvdiena</div>` : ""}
          ${racesHtml}
          ${monthSubMode === "done" ? doneHtml : plansHtml}
        </div>
      `);
    }
  }

  grid.innerHTML = `
    <div class="month-grid">
      ${dayHeaders.map((h) => `<div class="month-day-header">${h}</div>`).join("")}
      ${cells.join("")}
    </div>
  `;
}

// #endregion

// #region Main render() function and view switches
// render() is the "conductor" - it doesn't draw anything itself, but calls
// the right render*() functions in the right order depending on which view
// (week/month) and which role (coach/athlete) is active. It's called after
// almost every action that changes what's shown on screen.
function renderViewTabs() {
  document.querySelectorAll("[data-view]").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.view === viewMode);
  });
  renderLayoutTabs();
}

// The layout toggle belongs to the week view only — the month view is always a
// 7-column grid, so the whole toggle is hidden there rather than left showing a
// choice that does nothing.
function renderLayoutTabs() {
  const tabs = document.getElementById("layoutModeTabs");
  if (tabs) tabs.hidden = viewMode === "month";
  document.querySelectorAll("[data-layout]").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.layout === calendarMode);
  });
}

function render() {
  weekLabel.textContent = getWeekLabel(currentWeekStart);

  const weekStartStr = formatDateISO(currentWeekStart);
  const blockTypeEntry = weekBlockTypes.find(b => b.week_start === weekStartStr);
  const currentBlockType = blockTypeEntry?.block_type || "";
  document.querySelectorAll('input[name="weekBlockType"]').forEach(r => {
    r.checked = r.value === currentBlockType;
    r.disabled = activeRole !== "coach";
  });
  weekLabel.className = currentBlockType ? "wbt-label-" + currentBlockType : "";

  const activeAthleteEl = document.getElementById("activeAthleteName");
  if (activeRole === "coach") {
    const selected = athletes.find((a) => a.id === athleteSelect.value);
    activeAthleteEl.textContent = selected ? selected.full_name : "";
    // Only once there is a name to show. The element is a solid lime pill with
    // its own padding, so shown while empty it was a bare green stub floating in
    // the week-nav row for as long as no athlete was picked — which is the state
    // a coach lands in on every page load.
    activeAthleteEl.style.display = selected ? "block" : "none";
  } else {
    activeAthleteEl.style.display = "none";
  }
  renderAthleteStepper();

  const hasAthletes = athletes.length > 0;
  athleteSelectorPanel.hidden = activeRole !== "coach" || !hasAthletes;
  document.getElementById("restrictionsPanel").hidden = !hasAthletes;
  document.getElementById("adminPanel").hidden = activeRole !== "coach" || !hasAthletes;
  document.getElementById("weeklyReviewPanel").hidden = activeRole !== "coach" || !hasAthletes;
  document.getElementById("openRaceBtn").hidden = activeRole === "coach" || !hasAthletes;
  document.getElementById("raceCalendarPanel").hidden = !hasAthletes;
  // The social-links section is the one sidebar panel that is not collapsible,
  // so `updateSidebarPanelLock()` — which only walks `.collapsible` — does not
  // shut it. Without this line a coach who has not picked anyone yet would be
  // shown their *own* name and links, because renderProfile() falls back to
  // `currentProfile` when the lookup finds no athlete.
  profileCoachSection.hidden =
    !hasAthletes || (activeRole === "coach" && !getSelectedAthleteId());
  document.getElementById("copyPrevWeekBtn").hidden = activeRole !== "coach" || viewMode !== "week";
  document.getElementById("copyWeekDivider").hidden = activeRole !== "coach" || viewMode !== "week";
  // Coach + week view + an athlete picked: "Nodzēst plānu" has nothing to act on otherwise.
  document.getElementById("clearWeekBtn").hidden =
    activeRole !== "coach" || viewMode !== "week" || !getSelectedAthleteId();
  const isCurrentWeek = formatDateISO(currentWeekStart) === formatDateISO(getMonday(new Date()));
  trainingBar.hidden = activeRole !== "coach" || !hasAthletes;
  document.getElementById("weekBlockTypeSelect").hidden = viewMode !== "week";
  document.getElementById("weekBlockTypeSelect").classList.toggle("readonly-wbt", activeRole !== "coach");

  renderAthleteDropdown();
  renderTemplates();
  renderFrequentTable();
  renderSourcePicker();
  document.getElementById("updateTemplateBtn").hidden = !selectedTemplateId;
  document.getElementById("deleteTemplateBtn").hidden = !selectedTemplateId;
  updateSaveTemplateForAthleteLabel();
  renderViewTabs();
  if (hasAthletes) {
    renderStats();
    document.getElementById("weekView").hidden = viewMode !== "week";
    document.getElementById("monthView").hidden = viewMode !== "month";
    // Both belong to one week, so neither means anything in the month view.
    document.getElementById("weekComments").hidden = viewMode !== "week";
    document.getElementById("weekNumbers").hidden = viewMode !== "week";
    // weekReviewedWrap sits outside #weekComments on purpose (see its own
    // comment in index.html), so it isn't covered by the line above and needs
    // its own hide here - otherwise switching to month view leaves it exactly
    // as visible as it was on the last week-view render.
    document.getElementById("weekReviewedWrap").hidden = viewMode !== "week";
    renderWeekEntryBadge();
    document.getElementById("monthModeTabs").hidden = viewMode !== "month";
    weekLabel.hidden = viewMode !== "week";
    document.getElementById("monthViewTitleInline").hidden = viewMode !== "month";
    document.getElementById("weekNavRow").hidden = viewMode !== "week";
    document.getElementById("monthNavRowInline").hidden = viewMode !== "month";
    if (viewMode === "week") {
      renderCalendar();
    } else {
      renderMonthViewInline();
    }
    // Each sidebar panel redraws in its own try/catch: one that throws must not
    // leave every panel after it showing the old state (what happened when the
    // year switch failed). The error is still logged.
    [
      renderProfile, renderHrZones, renderThresholds, renderPaceHrMap, renderIntervalHistory,
      renderRecords, renderRestrictions, renderDiary, renderSelfTests, renderPolarTests,
      renderHealthJournal, renderLabTests, renderRuffierTests, renderLactateTests, renderAdminAthleteList,
    ].forEach((panelRender) => {
      try { panelRender(); } catch (e) { console.error("Panel redraw failed:", panelRender.name, e); }
    });
  } else {
    calendarGrid.innerHTML = '<p class="empty-state">Nav sportistu. Pievienojiet lietotājus.</p>';
    document.getElementById("monthGridInline").innerHTML = '<p class="empty-state">Nav sportistu. Pievienojiet lietotājus.</p>';
    statsBar.innerHTML = "";
    profileCard.innerHTML = "";
    document.getElementById("hrZonesBody").innerHTML = "";
    document.getElementById("thresholdsBody").innerHTML = "";
    document.getElementById("paceHrBody").innerHTML = "";
    document.getElementById("intervalHistoryBody").innerHTML = "";
    document.getElementById("recordsBody").innerHTML = "";
    document.getElementById("diaryBody").innerHTML = "";
    document.getElementById("selfTestsBody").innerHTML = "";
    document.getElementById("polarTestsBody").innerHTML = "";
    document.getElementById("healthJournalBody").innerHTML = "";
    document.getElementById("labTestsBody").innerHTML = "";
    document.getElementById("lactateTestsBody").innerHTML = "";
  }
  document.getElementById("hrZonesPanel").hidden = !hasAthletes;
  document.getElementById("thresholdsPanel").hidden = !hasAthletes;
  document.getElementById("paceHrPanel").hidden = !hasAthletes;
  document.getElementById("intervalHistoryPanel").hidden = !hasAthletes;
  document.getElementById("recordsPanel").hidden = !hasAthletes;
  document.getElementById("diaryPanel").hidden = !hasAthletes;
  document.getElementById("selfTestsPanel").hidden = !hasAthletes;
  document.getElementById("polarTestsPanel").hidden = !hasAthletes;
  document.getElementById("healthJournalPanel").hidden = !hasAthletes;
  document.getElementById("labTestsPanel").hidden = !hasAthletes;
  document.getElementById("lactateTestsPanel").hidden = !hasAthletes;
  renderCopyModeBar();
  updateSidebarPanelLock();
  refreshInstallButtons();
}

// Every sidebar panel except athlete management shows one athlete's data, so
// until a coach has picked someone there is nothing behind them but an empty
// body. Lock them shut rather than letting the coach open blank panels.
function updateSidebarPanelLock() {
  const locked = activeRole === "coach" && !getSelectedAthleteId();
  document.querySelectorAll(".planner-panel .collapsible").forEach((panel) => {
    if (panel.id === "adminPanel") return;
    panel.classList.toggle("panel-locked", locked);
    const header = panel.querySelector(".panel-header");
    if (header) header.title = locked ? "Vispirms izvēlies sportistu" : "";
    if (locked && !panel.classList.contains("collapsed")) {
      panel.classList.add("collapsed");
    }
  });
}

function resetNewTrainingForm() {
  const form = document.getElementById("newTrainingForm");
  if (form) form.reset();
  if (varSegmentList) varSegmentList.innerHTML = "";
  renderCustomBuilder();
  if (trainingBar) {
    trainingBar.classList.add("collapsed");
    const toggleBtn = trainingBar.querySelector(".collapse-toggle");
    if (toggleBtn) toggleBtn.setAttribute("aria-label", "Rādīt treniņa izvēli");
  }
}
// #endregion

// #region Wiring up events: athlete dropdown, training builder fields, buttons
// From here down the file there's almost no new render*() function - there
// are hundreds of `element.addEventListener("click"/"change"/...,
// () => {...})` calls that wire up behavior for every button, dropdown, and
// field on the page. These run ONCE when the file loads (not on every
// render() call), because the static elements (buttons, dialogs) in
// index.html exist the whole time - only their content/visibility changes.
athleteSelect.addEventListener("change", async () => {
  copiedItem = null;
  const gen = ++loadGen;
  selectedTemplateId = null;
  resetNewTrainingForm();
  await loadAllData();
  if (gen !== loadGen) return;
  render();
});

// Arrows either side of the name tag in the week row (coach): one tap to the
// previous / next athlete, in the dropdown's own order. The tag itself is filled
// by render(), just before this is called.
function renderAthleteStepper() {
  const bar = document.getElementById("athleteStepper");
  if (!bar) return;
  bar.hidden = !(activeRole === "coach" && athletes.some((a) => a.id === athleteSelect.value));
}

document.getElementById("athleteStepper")?.addEventListener("click", (e) => {
  const btn = e.target.closest("[data-athlete-step]");
  if (!btn) return;
  const ids = [...document.querySelectorAll("#dropdownList .athlete-row")].map((r) => r.dataset.athleteId);
  const at = ids.indexOf(athleteSelect.value);
  if (at < 0 || ids.length < 2) return;
  // Wraps round at both ends.
  athleteSelect.value = ids[(at + Number(btn.dataset.athleteStep) + ids.length) % ids.length];
  renderAthleteDropdown();
  athleteSelect.dispatchEvent(new Event("change"));
});

document.getElementById("dropdownTrigger").addEventListener("click", (e) => {
  e.stopPropagation();
  const dd = document.getElementById("athleteDropdown");
  dd.classList.toggle("open");
  if (dd.classList.contains("open")) {
    // The list is as tall as the screen allows below the trigger and scrolls by
    // itself, so the sidebar behind it stays where it is (2026-11-15). Real
    // pixels divided by the body zoom, as in placeFixed().
    const list = document.getElementById("dropdownList");
    // Down to the bottom of the sidebar's own scroll box (or the screen), whichever
    // is higher - a list poking out below the box makes the sidebar scroll.
    const box = document.querySelector(".planner-panel__scroll");
    const floor = Math.min(window.innerHeight, box ? box.getBoundingClientRect().bottom : window.innerHeight);
    const room = floor - document.getElementById("dropdownTrigger").getBoundingClientRect().bottom - 8;
    list.style.maxHeight = `${Math.max(200, room) / uiZoom()}px`;
    list.scrollTop = 0;
  }
});

document.getElementById("dropdownList").addEventListener("click", (e) => {
  e.stopPropagation();
  if (e.target.closest(".athlete-week-header")) return;
  const row = e.target.closest(".athlete-row");
  // Phone layout: picking an athlete is the reason the drawer was opened, so it
  // closes itself and the coach lands on that athlete's calendar without a
  // second tap. Tapping the athlete who is already picked counts too. On a
  // desktop the sidebar is a column, not a drawer, and stays as it is.
  if (row && window.innerWidth <= 1040) togglePlannerMenu(false);
  if (!row || row.classList.contains("selected")) {
    document.getElementById("athleteDropdown").classList.remove("open");
    return;
  }
  athleteSelect.value = row.dataset.athleteId;
  document.getElementById("athleteDropdown").classList.remove("open");
  athleteSelect.dispatchEvent(new Event("change"));
});

document.getElementById("refreshStatusBtn")?.addEventListener("click", async () => {
  await refreshWeekStatuses();
  renderAthleteDropdown();
});

document.addEventListener("click", () => {
  document.getElementById("athleteDropdown").classList.remove("open");
});

weekPrev.addEventListener("click", async () => {
  const newStart = addDays(currentWeekStart, -7);
  if (newStart < MIN_WEEK_START) return;
  currentWeekStart = newStart;
  await loadNonTemplateData();
});

weekNext.addEventListener("click", async () => {
  currentWeekStart = addDays(currentWeekStart, 7);
  await loadNonTemplateData();
});

weekCurrent.addEventListener("click", async () => {
  currentWeekStart = getMonday(new Date());
  await loadNonTemplateData();
});

document.getElementById("weekBlockTypeSelect")?.addEventListener("pointerdown", (e) => {
  const label = e.target.closest(".wbt-option");
  const radio = label?.querySelector('input[name="weekBlockType"]');
  if (radio) radio.dataset.wasChecked = radio.checked ? "1" : "";
});

document.querySelectorAll('input[name="weekBlockType"]').forEach(radio => {
  radio.addEventListener("click", async (e) => {
    if (radio.dataset.wasChecked !== "1") return;
    radio.checked = false;
    const athleteId = getSelectedAthleteId();
    if (!athleteId) return;
    const weekStartStr = formatDateISO(currentWeekStart);
    try {
      await deleteWeekBlockType(athleteId, weekStartStr);
    } catch (e) {
      alert(e.message || "Saglabāšana neizdevās (iespējams, trūkst tiesību) — izmaiņas netika saglabātas.");
    }
    await loadNonTemplateData();
  });

  radio.addEventListener("change", async () => {
    if (!radio.checked) return;
    const athleteId = getSelectedAthleteId();
    if (!athleteId) return;
    const weekStartStr = formatDateISO(currentWeekStart);
    try {
      await upsertWeekBlockType({
        athlete_id: athleteId,
        week_start: weekStartStr,
        block_type: radio.value,
      });
    } catch (e) {
      alert(e.message || "Saglabāšana neizdevās (iespējams, trūkst tiesību) — izmaiņas netika saglabātas.");
    }
    await loadNonTemplateData();
  });
});

document.getElementById("copyPrevWeekBtn")?.addEventListener("click", async () => {
  const panel = document.getElementById("copyWeekDialog");
  if (!panel.hidden) {
    panel.hidden = true;
    return;
  }

  const athleteId = getSelectedAthleteId();
  if (!athleteId) return;

  let pastPlans;
  try {
    showLoading();
    const rangeStart = formatDateISO(MIN_WEEK_START);
    const rangeEnd = formatDateISO(addDays(currentWeekStart, -1));
    pastPlans = await getPlans(athleteId, rangeStart, rangeEnd);
  } finally {
    hideLoading();
  }

  const weeks = new Set();
  pastPlans.forEach(p => weeks.add(getWeekStartFromStr(p.date)));

  if (!weeks.size) {
    alert("Nav pagājušu nedēļu ar ieplānotiem treniņiem, ko kopēt.");
    return;
  }

  const sortedStarts = [...weeks].sort().reverse();
  const blockTypes = await getWeekBlockTypesInRange(athleteId, sortedStarts);
  document.getElementById("copyWeekList").innerHTML = sortedStarts.map(wkStart => {
    const label = getWeekLabel(new Date(wkStart));
    const type = blockTypes[wkStart] || "";
    return `
      <label class="copy-week-row${type ? ` copy-week-row-${type}` : ""}">
        <input type="radio" name="copyWeekPick" value="${wkStart}">
        ${label}
      </label>`;
  }).join("");

  document.getElementById("copyWeekConfirmBtn").disabled = true;
  panel.hidden = false;
});

document.getElementById("copyWeekList")?.addEventListener("change", (e) => {
  if (e.target.name === "copyWeekPick") {
    document.getElementById("copyWeekConfirmBtn").disabled = false;
  }
});

document.getElementById("copyWeekCancelBtn")?.addEventListener("click", () => {
  document.getElementById("copyWeekDialog").hidden = true;
});

document.addEventListener("click", (e) => {
  const dropdown = document.getElementById("copyWeekDropdown");
  const panel = document.getElementById("copyWeekDialog");
  if (dropdown && panel && !panel.hidden && !dropdown.contains(e.target)) {
    panel.hidden = true;
  }
});

document.getElementById("copyWeekConfirmBtn")?.addEventListener("click", async () => {
  const picked = document.querySelector('input[name="copyWeekPick"]:checked');
  if (!picked) return;
  const athleteId = getSelectedAthleteId();
  if (!athleteId) return;

  const pickedStart = picked.value;
  const pickedEnd = formatDateISO(getWeekEnd(new Date(pickedStart)));
  const dayOffset = Math.round((currentWeekStart - new Date(pickedStart)) / 86400000);

  try {
    showLoading();
    const weekPlans = await getPlans(athleteId, pickedStart, pickedEnd);
    for (const plan of weekPlans) {
      const newDate = formatDateISO(addDays(new Date(plan.date), dayOffset));
      await insertPlan({
        athlete_id: plan.athlete_id,
        date: newDate,
        title: plan.title,
        details: plan.details,
        coach_comment: "",
        athlete_comment: "",
        created_by: currentUser.id,
        time_of_day: plan.time_of_day,
      });
    }
    document.getElementById("copyWeekDialog").hidden = true;
    await loadNonTemplateData();
  } catch (e) {
    console.error("Kļūda kopējot nedēļu:", e);
    alert("Neizdevās nokopēt nedēļu.");
  } finally {
    hideLoading();
  }
});

// "Nodzēst plānu" (coach only; the button was "Notīrīt nedēļu" until 2026-11-14): removes the week's trainings and its rest-day
// marks in one go, after a confirmation that says exactly what will go. A training
// the athlete has already logged an execution for is left alone, so a mistake
// while planning can never wipe the athlete's own data. Races, restrictions,
// work shifts and comments are not touched. The per-training delete emails
// are queued the same way as the single ✕ does it (one digest, after 10 quiet minutes).
document.getElementById("clearWeekBtn")?.addEventListener("click", async () => {
  if (!isCoach()) return;
  const athleteId = getSelectedAthleteId();
  if (!athleteId) return;
  const weekStart = formatDateISO(currentWeekStart);
  const weekEnd = formatDateISO(getWeekEnd(currentWeekStart));

  try {
    showLoading();
    // Read live from the database, not from the cached week arrays.
    const [weekPlans, weekNotes] = await Promise.all([
      getPlans(athleteId, weekStart, weekEnd),
      getDayNotes(athleteId, weekStart, weekEnd),
    ]);
    const withLogs = await getPlanIdsWithLogs(weekPlans.map((p) => p.id));
    const toDelete = weekPlans.filter((p) => !withLogs.has(p.id));
    const kept = weekPlans.length - toDelete.length;
    const restDays = weekNotes.filter((n) => n.is_rest_day);
    hideLoading();

    if (!toDelete.length && !restDays.length) {
      alert(kept
        ? `Šajā nedēļā nav ko dzēst: treniņiem, kuriem sportists ir ierakstījis izpildi (${kept}), neviens netiek aiztikts.`
        : "Šajā nedēļā nav ko dzēst.");
      return;
    }

    const label = document.getElementById("weekLabel")?.textContent || "šī nedēļa";
    let message = `Nodzēst plānu (${label})?\n\nTiks dzēsti treniņi: ${toDelete.length}`;
    if (restDays.length) message += `\nTiks noņemtas brīvdienas: ${restDays.length}`;
    if (kept) message += `\n\nNetiks aiztikti treniņi, kuriem sportists jau ir ierakstījis izpildi: ${kept}`;
    message += "\n\nAtcelt dzēšanu vairs nevarēs.";
    if (!confirm(message)) return;

    showLoading();
    for (const plan of toDelete) {
      await deletePlan(plan.id);
      queuePlanDeleteNotification(plan.id, plan.athlete_id, plan.title, plan.date);
    }
    for (const note of restDays) {
      await upsertDayNote({ athlete_id: athleteId, date: note.date, is_rest_day: false });
    }
    await loadNonTemplateData();
  } catch (e) {
    console.error("Kļūda tīrot nedēļu:", e);
    alert("Neizdevās notīrīt nedēļu: " + (e.message || e));
    try { await loadNonTemplateData(); } catch (_) { /* show whatever is left */ }
  } finally {
    hideLoading();
  }
});

// Coach's YouTube tutorials. To add one, add a line: { title: "<title as on YouTube>", url: "<link>" }.
const VIDEO_TUTORIALS = [
  { title: "Iesildīšanās – mobilitāte", url: "https://www.youtube.com/watch?v=qdW_EV7-sM0" },
  { title: "Iesildīšanās – pirms un pēc skrējiena", url: "https://www.youtube.com/watch?v=r9B3HAqwWRo" },
  { title: "Drills – normāli un palēninājumā", url: "https://www.youtube.com/watch?v=k1lxf_IREV8" },
  { title: "Drills – komplekss pirms intensīvajiem treniņiem", url: "https://www.youtube.com/watch?v=YNdwfIdTSrc" },
  { title: "Pliometrija – pēdas", url: "https://www.youtube.com/watch?v=ttArcoo6MCI" },
  { title: "SFS – kājas", url: "https://www.youtube.com/watch?v=tkRCu0LNXnU" },
  { title: "VFS – kājas", url: "https://www.youtube.com/watch?v=QmkWTtoUf5M" },
  { title: "VFS – svari, pamatvingrinājumi", url: "https://www.youtube.com/watch?v=mDAJD6nho3o" },
  { title: "VFS – stabilizējošie (guļus) un planka", url: "https://www.youtube.com/watch?v=_ZD0oGsUgzk" },
  { title: "VFS – elastīgā gumija", url: "https://www.youtube.com/watch?v=xYG3GHrTvUw" },
  { title: "Staipīšanās – pēc treniņa", url: "https://www.youtube.com/watch?v=nd5inCvJkoU" },
];

// A header button that drops a list under itself (the exercise library; its
// Video pamācības entry opens a second list beside it, see below).
const headerMenuClosers = [];
// Wide screens draw <body> at zoom 0.8 (styles.css). getBoundingClientRect() and
// innerWidth are in real screen pixels, but top/left on a fixed element inside
// the zoomed body are in zoomed ones, so a menu placed from a button's rect lands
// 20% too far up-left unless the numbers are divided by the zoom.
function uiZoom() {
  const z = parseFloat(getComputedStyle(document.body).zoom);
  return z > 0 ? z : 1;
}
// Puts a fixed element at a screen position (left/top in real pixels), kept
// fully on screen.
function placeFixed(el, left, top) {
  const z = uiZoom();
  const w = el.offsetWidth * z;
  const h = el.offsetHeight * z;
  el.style.left = `${Math.max(8, Math.min(left, window.innerWidth - w - 8)) / z}px`;
  el.style.top = `${Math.max(8, Math.min(top, window.innerHeight - h - 8)) / z}px`;
}
function setupHeaderMenu(btn, list, html) {
  if (!btn || !list) return;
  list.innerHTML = html;
  const setOpen = (open) => {
    if (open) headerMenuClosers.forEach((close) => close());
    list.hidden = !open;
    if (open) {
      // The list is fixed-position (the header clips anything hanging out of it),
      // so place it under the button by hand, after it is shown so it has a width.
      const r = btn.getBoundingClientRect();
      placeFixed(list, r.left, r.bottom + 6);
    }
    btn.setAttribute("aria-expanded", String(open));
  };
  headerMenuClosers.push(() => { if (!list.hidden) setOpen(false); });
  btn.addEventListener("click", (e) => {
    e.stopPropagation();
    setOpen(list.hidden);
  });
  document.addEventListener("click", (e) => {
    if (!list.hidden && !list.contains(e.target)) setOpen(false);
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") setOpen(false);
  });
}

// Exercise instructions as PDFs in the pdf/ folder (made from the coach's text,
// one shared layout). To add one: add { title, file, time } to its group; time is
// the whole session, as written in the PDF header.
const EXERCISE_PDFS = [
  { group: "VFS", items: [
    { title: "Kājas", file: "pdf/vfs-kajas.pdf", time: "~40 min" },
    { title: "Kājas, pietupieni un palēcieni", file: "pdf/vfs-kajas-palecieni.pdf", time: "~40 min" },
    { title: "Kājas, gurni un korpuss", file: "pdf/vfs-kajas-gurni-korpuss.pdf", time: "~45 min" },
    { title: "Kājas, darbs uz vienas kājas", file: "pdf/vfs-kajas-viena-kaja.pdf", time: "~35–60 min" },
    { title: "Kājas, pēdas un korpuss", file: "pdf/vfs-kajas-pedas-korpuss.pdf", time: "~65 min" },
    { title: "Kājas, korpuss un rokas", file: "pdf/vfs-kajas-korpuss-rokas.pdf", time: "~65 min" },
    { title: "Kājas un ķermeņa augšdaļa", file: "pdf/vfs-kajas-augsdala.pdf", time: "~55–95 min" },
    { title: "Korpuss, gurni un rokas", file: "pdf/vfs-korpuss-gurni-rokas.pdf", time: "~50 min" },
    { title: "Viss ķermenis (1. variants)", file: "pdf/vfs-viss-kermenis.pdf", time: "~60 min" },
    { title: "Viss ķermenis (2. variants)", file: "pdf/vfs-viss-kermenis-garais.pdf", time: "~55 min" },
    { title: "Viss ķermenis (bloki)", file: "pdf/vfs-bloki.pdf", time: "" },
  ] },
  { group: "SFS", items: [
    { title: "Lēkāšana (Stepper)", file: "pdf/sfs-lekasana-stepper.pdf", time: "~45 min" },
    { title: "Lēcieni, seklie un dziļie", file: "pdf/sfs-lecieni-seklie-dziliie.pdf", time: "~30–50 min" },
  ] },
  { group: "Pliometrija", items: [
    { title: "Pēdas bez apaviem", file: "pdf/sfs-pedas-basam-kajam.pdf", time: "~10–15 min" },
    { title: "Pliometrija, lēcieni", file: "pdf/sfs-pliometrija-lecieni.pdf", time: "~25 min" },
  ] },
  { group: "Iesildīšanās", items: [
    { title: "Drills: dinamiskie, dziļie, seklie", file: "pdf/sfs-drills.pdf", time: "~30 min" },
    { title: "Iesildīšanās pirms intensīviem skrējieniem", file: "pdf/iesildisanas-intensivi.pdf", time: "~30–35 min" },
  ] },
];

// Shown shortest first: "~45 min" -> 45, "~35–60 min" -> the middle (47.5); an entry
// without a time goes last. Array.sort is stable, so equal times keep the order above.
function exerciseMenuMinutes(time) {
  const nums = String(time || "").match(/\d+/g);
  if (!nums) return Infinity;
  return nums.map(Number).reduce((a, b) => a + b, 0) / nums.length;
}

// The PDF list is the flyout of its own button, "Vingrojumu teksta pamācības"
// (owner, 2026-11-29); the library list itself holds only the three flyout buttons
// built by setupVideoSubmenus() below.
const EXERCISE_PDF_HTML = EXERCISE_PDFS.length
  ? EXERCISE_PDFS.map((g) => ({ ...g, items: [...g.items].sort((x, y) => exerciseMenuMinutes(x.time) - exerciseMenuMinutes(y.time)) })).map((g) =>
      `<div class="video-menu-group">${g.group}</div>` +
      g.items.map((i) => `<a class="menu-item-timed" href="${i.file}" target="_blank" rel="noopener"><span>${i.title}</span><span class="menu-time">${i.time || ""}</span></a>`).join("")
    ).join("")
  : `<span class="video-menu-empty">Instrukcijas drīzumā</span>`;

setupHeaderMenu(
  document.getElementById("exerciseLibraryBtn"),
  document.getElementById("exerciseMenuList"),
  ""
);

// The coach explaining each kind of run at his computer (not exercise videos, so
// they get their own button, owner 2026-11-29). Titles are the YouTube ones.
const SKRIENU_TIPU_VIDEO = [
  { title: "Atjaunojošie treniņi", url: "https://youtu.be/KUnqKIswR-A" },
  { title: "Vidējas intensitātes treniņi", url: "https://youtu.be/73zzSmMPmpM" },
  { title: "Tempa treniņi", url: "https://youtu.be/txsP1h5T580" },
  { title: "Garie treniņi", url: "https://youtu.be/RO1rxPlkfkM" },
];

// The three flyout buttons (Video pamācības, Vingrojumu teksta pamācības, Sīkāk par
// skrējienu tipiem) are the whole library list (Video pamācības used to be at its
// end, owner's call 2026-11-29); each
// opens a second list beside it (owner's call 2026-11-15; it used to be a header
// button of its own). Wide screens: a flyout to the right of the library list.
// Narrow ones have no room beside it, so it opens just under its row instead.
(function setupVideoSubmenus() {
  const main = document.getElementById("exerciseMenuList");
  if (!main) return;
  const defs = [
    { id: "videoSubList", label: "Video pamācības", items: VIDEO_TUTORIALS },
    { id: "pdfSubList", label: "Vingrojumu teksta pamācības", html: EXERCISE_PDF_HTML },
    { id: "typesSubList", label: "Sīkāk par skrējienu tipiem", items: SKRIENU_TIPU_VIDEO },
  ];
  const subs = defs
    .map((d) => {
      const el = document.getElementById(d.id);
      if (!el) return null;
      el.innerHTML = d.html
        ? d.html
        : d.items.length
        ? d.items.map((v) => `<a href="${v.url}" target="_blank" rel="noopener">${v.title}</a>`).join("")
        : `<span class="video-menu-empty">Video drīzumā</span>`;
      return { ...d, el };
    })
    .filter(Boolean);
  main.insertAdjacentHTML(
    "afterbegin",
    subs.map((d) => `<button type="button" class="video-submenu-trigger secondary-action" data-sub="${d.id}" aria-haspopup="true" aria-expanded="false">${d.label} ▸</button>`).join("")
  );
  subs.forEach((d) => {
    d.trigger = main.querySelector(`[data-sub="${d.id}"]`);
    d.set = (open) => {
      if (open) subs.forEach((o) => { if (o !== d) o.set(false); });
      d.el.hidden = !open;
      d.trigger.setAttribute("aria-expanded", String(open));
      if (!open) return;
      const t = d.trigger.getBoundingClientRect();
      const m = main.getBoundingClientRect();
      const wide = window.innerWidth >= 900;
      placeFixed(d.el, wide ? m.right + 6 : 8, wide ? t.top : t.bottom + 4);
    };
    d.trigger.addEventListener("click", (e) => {
      e.stopPropagation();
      d.set(d.el.hidden);
    });
  });
  // Anything outside the two lists, Esc, or the library list closing shuts it.
  document.addEventListener("click", (e) => {
    subs.forEach((d) => { if (!d.el.hidden && !d.el.contains(e.target)) d.set(false); });
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") subs.forEach((d) => d.set(false));
  });
  new MutationObserver(() => { if (main.hidden) subs.forEach((d) => d.set(false)); }).observe(main, { attributes: true, attributeFilter: ["hidden"] });
})();

document.getElementById("guideBtn")?.addEventListener("click", () => {
  // The coach also gets sections T1-T9 (hidden for athletes); see pamaciba.html.
  window.open(isCoach() ? "pamaciba.html?trenerim=1" : "pamaciba.html", "_blank", "noopener");
});

document.querySelectorAll("[data-layout]").forEach((btn) => {
  btn.addEventListener("click", () => {
    calendarMode = btn.dataset.layout;
    localStorage.setItem("calendarMode", calendarMode);
    renderCalendar();
    renderLayoutTabs();
    updateMobileHeaderHeight();
  });
});

document.querySelectorAll("[data-month-mode]").forEach((btn) => {
  btn.addEventListener("click", () => {
    monthSubMode = btn.dataset.monthMode;
    renderMonthViewInline();
  });
});

document.querySelectorAll("[data-view]").forEach((btn) => {
  btn.addEventListener("click", async () => {
    viewMode = btn.dataset.view;
    if (viewMode === "month") {
      currentMonthDate = new Date(currentWeekStart);
      const athleteId = getSelectedAthleteId();
      if (athleteId) {
        const ms = formatDateISO(getMonthGridStart(currentMonthDate));
        const me = formatDateISO(getMonthGridEnd(currentMonthDate));
        try { monthPlans = await getPlans(athleteId, ms, me); } catch (e) { monthPlans = []; }
        try { monthRaces = await getRacesForWeek(athleteId, ms, me); } catch (e) { monthRaces = []; }
        try { monthLogEntries = await getLogEntries(athleteId, ms, me); } catch (e) { monthLogEntries = []; }
        try { monthDayNotes = await getDayNotes(athleteId, ms, me); } catch (e) { monthDayNotes = []; }
      }
    }
    render();
  });
});

document.getElementById("monthPrevInline")?.addEventListener("click", async () => {
  const newDate = new Date(currentMonthDate);
  newDate.setMonth(newDate.getMonth() - 1);
  const monthStart = getMonthStart(newDate);
  if (monthStart < MIN_WEEK_START) return;
  currentMonthDate = newDate;
  const athleteId = getSelectedAthleteId();
  if (athleteId) {
    const ms = formatDateISO(getMonthGridStart(currentMonthDate));
    const me = formatDateISO(getMonthGridEnd(currentMonthDate));
    try { monthPlans = await getPlans(athleteId, ms, me); } catch (e) { monthPlans = []; }
    try { monthRaces = await getRacesForWeek(athleteId, ms, me); } catch (e) { monthRaces = []; }
    try { monthLogEntries = await getLogEntries(athleteId, ms, me); } catch (e) { monthLogEntries = []; }
    try { monthDayNotes = await getDayNotes(athleteId, ms, me); } catch (e) { monthDayNotes = []; }
  }
  renderMonthViewInline();
});

document.getElementById("monthNextInline")?.addEventListener("click", async () => {
  currentMonthDate.setMonth(currentMonthDate.getMonth() + 1);
  const athleteId = getSelectedAthleteId();
  if (athleteId) {
    const ms = formatDateISO(getMonthGridStart(currentMonthDate));
    const me = formatDateISO(getMonthGridEnd(currentMonthDate));
    try { monthPlans = await getPlans(athleteId, ms, me); } catch (e) { monthPlans = []; }
    try { monthRaces = await getRacesForWeek(athleteId, ms, me); } catch (e) { monthRaces = []; }
    try { monthLogEntries = await getLogEntries(athleteId, ms, me); } catch (e) { monthLogEntries = []; }
    try { monthDayNotes = await getDayNotes(athleteId, ms, me); } catch (e) { monthDayNotes = []; }
  }
  renderMonthViewInline();
});

document.getElementById("monthCurrent")?.addEventListener("click", async () => {
  currentMonthDate = new Date();
  const athleteId = getSelectedAthleteId();
  if (athleteId) {
    const ms = formatDateISO(getMonthGridStart(currentMonthDate));
    const me = formatDateISO(getMonthGridEnd(currentMonthDate));
    try { monthPlans = await getPlans(athleteId, ms, me); } catch (e) { monthPlans = []; }
    try { monthRaces = await getRacesForWeek(athleteId, ms, me); } catch (e) { monthRaces = []; }
    try { monthLogEntries = await getLogEntries(athleteId, ms, me); } catch (e) { monthLogEntries = []; }
    try { monthDayNotes = await getDayNotes(athleteId, ms, me); } catch (e) { monthDayNotes = []; }
  }
  renderMonthViewInline();
});

document.querySelectorAll(".collapse-toggle").forEach((btn) => {
  btn.addEventListener("click", () => {
    const panel = btn.closest(".collapsible");
    if (panel.classList.contains("panel-locked")) return;
    const wasCollapsed = panel.classList.contains("collapsed");
    panel.classList.toggle("collapsed");
    // The glyph stays ▶ and CSS rotates it 90° while the panel is open, so the
    // arrow turns instead of jumping between two characters. Swapping the text
    // here would defeat the transition - a new character cannot animate.
    btn.setAttribute("aria-expanded", String(!panel.classList.contains("collapsed")));

    if (panel.id === "diaryPanel" && wasCollapsed && !panel.classList.contains("collapsed")) {
      if (activeRole === "coach") {
        const athleteId = getSelectedAthleteId();
        if (athleteId && diaryEntries.length) {
          markAllEntriesRead(athleteId, diaryEntries);
          panel.classList.toggle("has-entries", false);
          panel.querySelector(".panel-header").dataset.count = "0";
          // The 📒 next to the name is the same "unread" state as this counter,
          // so it has to go at the same moment.
          athleteDiarySet.delete(athleteId);
          renderAthleteDropdown();
        }
      }
    }

    if (panel.id === "recordsPanel" && wasCollapsed && !panel.classList.contains("collapsed")) {
      if (activeRole === "coach") {
        const athleteId = getSelectedAthleteId();
        if (athleteId && records.length) {
          markAllRecordsSeen(athleteId, records);
          panel.classList.toggle("has-entries", false);
          panel.querySelector(".panel-header").dataset.count = "0";
        }
      }
    }

    if (panel.id === "healthJournalPanel" && wasCollapsed && !panel.classList.contains("collapsed")) {
      if (activeRole === "coach") {
        if (healthEntries.length) {
          markAllHealthSeen(healthEntries);
          panel.classList.toggle("has-entries", false);
          panel.querySelector(".panel-header").dataset.count = "0";
        }
      }
    }

    if (panel.id === "selfTestsPanel" && wasCollapsed && !panel.classList.contains("collapsed")) {
      if (activeRole === "coach") {
        const athleteId = getSelectedAthleteId();
        if (athleteId && selfTests.length) {
          markAllSelfTestsSeen(athleteId, selfTests);
          panel.classList.toggle("has-entries", false);
          panel.querySelector(".panel-header").dataset.count = "0";
        }
      }
    }

    if (panel.id === "polarTestsPanel" && wasCollapsed && !panel.classList.contains("collapsed")) {
      if (activeRole === "coach") {
        const athleteId = getSelectedAthleteId();
        if (athleteId && polarTests.length) {
          markAllPolarTestsSeen(athleteId, polarTests);
          panel.classList.toggle("has-entries", false);
          panel.querySelector(".panel-header").dataset.count = "0";
        }
      }
    }

    if (panel.id === "labTestsPanel" && wasCollapsed && !panel.classList.contains("collapsed")) {
      const athleteId = getSelectedAthleteId();
      if (activeRole === "coach") {
        if (athleteId && labTests.length) {
          markAllLabTestsSeen(athleteId, labTests);
          panel.classList.toggle("has-entries", false);
          panel.querySelector(".panel-header").dataset.count = "0";
        }
      } else {
        if (athleteId && labTests.length) {
          markAllIzvertetsSeen(athleteId, labTests);
          panel.classList.toggle("has-entries", false);
          panel.querySelector(".panel-header").dataset.count = "0";
        }
      }
    }

    if (panel.id === "ruffierTestsPanel" && wasCollapsed && !panel.classList.contains("collapsed")) {
      if (activeRole === "coach") {
        const athleteId = getSelectedAthleteId();
        if (athleteId && ruffierTests.length) {
          markAllRuffierTestsSeen(athleteId, ruffierTests);
          panel.classList.toggle("has-entries", false);
          panel.querySelector(".panel-header").dataset.count = "0";
        }
      }
    }

    // Not gated on the coach: a lactate test is entered by either side, so
    // both need their own badge cleared when they open the panel.
    if (panel.id === "lactateTestsPanel" && wasCollapsed && !panel.classList.contains("collapsed")) {
      const athleteId = getSelectedAthleteId();
      if (athleteId && lactateTests.length) {
        markAllLactateTestsSeen(athleteId, lactateTests);
        panel.classList.toggle("has-entries", false);
        panel.querySelector(".panel-header").dataset.count = "0";
      }
    }

    // Not gated on the coach like the panels above: pace/HR is edited by both
    // sides, so both need their badge cleared when they look at it.
    if (panel.id === "paceHrPanel" && wasCollapsed && !panel.classList.contains("collapsed")) {
      const profile = getViewedProfile();
      const editedAt = profile?.pace_hr_map?._meta?.at;
      if (profile && editedAt) {
        markPaceHrEditSeen(profile.id, editedAt);
        panel.classList.toggle("has-entries", false);
        panel.querySelector(".panel-header").dataset.count = "0";
      }
    }

    // Not gated on the coach like the panels above: HR zones are edited by
    // both sides, so both need their badge cleared when they look at them.
    if (panel.id === "hrZonesPanel" && wasCollapsed && !panel.classList.contains("collapsed")) {
      const profile = getViewedProfile();
      const editedAt = profile?.hr_zones?._meta?.at;
      if (profile && editedAt) {
        markHrZonesEditSeen(profile.id, editedAt);
        panel.classList.toggle("has-entries", false);
        panel.querySelector(".panel-header").dataset.count = "0";
      }
    }

    // Same as HR zones - thresholds are edited by both sides too.
    if (panel.id === "thresholdsPanel" && wasCollapsed && !panel.classList.contains("collapsed")) {
      const profile = getViewedProfile();
      const editedAt = profile?.thresholds?._meta?.at;
      if (profile && editedAt) {
        markThresholdsEditSeen(profile.id, editedAt);
        panel.classList.toggle("has-entries", false);
        panel.querySelector(".panel-header").dataset.count = "0";
      }
    }

    if (panel.id === "raceCalendarPanel" && wasCollapsed && !panel.classList.contains("collapsed")) {
      onRaceCalendarExpand();
    }

    if (panel.id === "frequentPanel" && wasCollapsed && !panel.classList.contains("collapsed")) {
      loadFrequentTrainings();
    }
  });
});

// --- Panel header click (whole area toggles, not just arrow) ---
document.querySelectorAll(".panel .panel-header, .stats-collapsible .panel-header").forEach((header) => {
  header.addEventListener("click", (e) => {
    // Any button in the header does its own thing and must not also toggle the
    // panel - the arrow has its own handler, and #createUserBtn opens a dialog.
    if (e.target.closest("button")) return;
    const btn = header.querySelector(".collapse-toggle");
    if (btn) btn.click();
  });
});

// Keep the sidebar panel's top offset in sync with the header's actual
// height, since it wraps onto multiple lines on narrow phone screens.
function updateMobileHeaderHeight() {
  const header = document.querySelector(".app-header");
  if (!header) return;
  document.documentElement.style.setProperty("--mobile-header-height", `${header.offsetHeight}px`);
}
if (typeof ResizeObserver !== "undefined") {
  const appHeaderEl = document.querySelector(".app-header");
  if (appHeaderEl) new ResizeObserver(updateMobileHeaderHeight).observe(appHeaderEl);
}
window.addEventListener("resize", updateMobileHeaderHeight);
updateMobileHeaderHeight();
if (document.fonts?.ready) {
  document.fonts.ready.then(updateMobileHeaderHeight);
}

// Hamburger menu (mobile)
function togglePlannerMenu(open) {
  const panel = document.querySelector(".planner-panel");
  const backdrop = document.getElementById("plannerBackdrop");
  if (!panel || !backdrop) return;
  updateMobileHeaderHeight();
  panel.classList.toggle("open", open);
  backdrop.classList.toggle("open", open);
  updateMenuBtnArrow();
  if (open) {
    // Reset both: the panel itself is an overflow:hidden scroll container, so it
    // can silently strand content out of view with no scrollbar to fix it.
    panel.scrollTop = 0;
    const scrollEl = panel.querySelector(".planner-panel__scroll");
    if (scrollEl) scrollEl.scrollTop = 0;
    // The drawer is `position: fixed; left: 0`, and on iOS "fixed" means the
    // *layout* viewport, not what is currently on screen. So if the page is
    // zoomed in and panned to the right — which is where Safari's zoom-on-focus
    // leaves you — the drawer opens off to the left of the visible area and
    // looks like it slid under the calendar. Panning back to the left edge puts
    // it where the user is looking. No-op when nothing is panned.
    window.scrollTo(0, window.scrollY);
    requestAnimationFrame(updateMobileHeaderHeight);
  }
}

function togglePanel(collapsed) {
  panelCollapsed = collapsed;
  localStorage.setItem("panelCollapsed", String(collapsed));
  document.querySelector(".app-body")?.classList.toggle("panel-collapsed", collapsed);
  updateMenuBtnArrow();
}

document.getElementById("mobileMenuBtn")?.addEventListener("click", () => {
  if (window.innerWidth > 1040) {
    togglePanel(!panelCollapsed);
  } else {
    const panel = document.querySelector(".planner-panel");
    togglePlannerMenu(!panel?.classList.contains("open"));
  }
});

document.getElementById("plannerBackdrop")?.addEventListener("click", () => {
  togglePlannerMenu(false);
});

// "Telefona skats" / "Datora skats" toggle, shown on touch devices only.
// The layout viewport is pinned by the inline <head> script in index.html, before
// first paint — rewriting the meta tag afterwards is unreliable across mobile
// browsers, and calendarMode/updateMenuBtnArrow/the hamburger all read the width
// at load time, so switching reloads the page rather than trying to restyle live.
// Named screenViewMode, not viewMode — `viewMode` is already taken by the
// week/month calendar switch (app.js:48).
// Must agree with the <head> script's `mode === "desktop"` test: anything other
// than an explicit, button-written "desktop" means the phone layout, so a device
// that has never touched the button gets its own layout rather than a shrunken
// monitor. Getting these two out of step would put the wrong word on the button.
function getScreenViewMode() {
  try {
    return localStorage.getItem("screenViewMode") === "desktop" ? "desktop" : "mobile";
  } catch (e) {
    return "mobile";
  }
}

// Device-based, not width-based: the pinned viewport makes innerWidth 1200 on a
// phone, so the width tells us nothing — only touch capability, which the meta
// tag does not affect, can tell a phone from a monitor.
//
// Deliberately generous, and the checks are OR'd rather than AND'd: if the user
// also has the browser's own "Request desktop site" switched on, Chrome spoofs a
// desktop and reports `pointer: fine` / `hover: hover`, which would hide this
// button on the very device it exists for and leave them with no way back to the
// phone layout. maxTouchPoints and ontouchstart survive that spoofing. The cost
// of being generous is only that a touchscreen laptop shows one extra button
// that does nothing (desktop browsers ignore the viewport meta); the cost of
// being strict is a phone with no escape hatch, which is far worse.
function isTouchDevice() {
  return (
    window.matchMedia?.("(hover: none) and (pointer: coarse)")?.matches ||
    (navigator.maxTouchPoints ?? 0) > 0 ||
    "ontouchstart" in window
  );
}

function setupScreenViewBtn() {
  const btn = document.getElementById("screenViewBtn");
  if (!btn || !isTouchDevice()) return;
  const switchesToMobile = getScreenViewMode() === "desktop";
  btn.querySelector(".label-full").textContent = switchesToMobile ? "Telefona skats" : "Datora skats";
  btn.querySelector(".label-short").textContent = switchesToMobile ? "Telefons" : "Dators";
  btn.hidden = false;
  btn.addEventListener("click", () => {
    try {
      localStorage.setItem("screenViewMode", switchesToMobile ? "mobile" : "desktop");
    } catch (e) {
      /* private mode — the switch just won't stick */
    }
    location.reload();
  });
}
setupScreenViewBtn();

// "Instalēt lietotni": the portal as an app (own icon, no browser bar).
// Android Chrome hands over an install prompt (beforeinstallprompt) which the
// button fires; iPhone has no such prompt, so the button explains the
// Share -> Add to Home Screen steps. Hidden once running as an installed app.
let installAvailable = false;
// Both install buttons (athlete: sidebar box, coach: bottom of the sidebar) are
// only shown where installing is possible; the coach's one only to a coach,
// because the athlete's already has its own.
function refreshInstallButtons() {
  const a = document.getElementById("installAppBtn");
  const c = document.getElementById("installAppBtnCoach");
  if (a) a.hidden = !installAvailable;
  if (c) c.hidden = !(installAvailable && isCoach());
}
(function setupInstallBtn() {
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("sw.js").catch(() => {});
  }
  const standalone = window.matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
  if (standalone) return;
  let deferred = null;
  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    deferred = e;
    installAvailable = true;
    refreshInstallButtons();
  });
  window.addEventListener("appinstalled", () => { installAvailable = false; deferred = null; refreshInstallButtons(); });
  const isIos = /iphone|ipad|ipod/i.test(navigator.userAgent) && isTouchDevice();
  if (isIos) { installAvailable = true; refreshInstallButtons(); }
  document.querySelectorAll(".install-app-btn").forEach((btn) => btn.addEventListener("click", async () => {
    if (deferred) {
      deferred.prompt();
      await deferred.userChoice.catch(() => {});
      deferred = null;
      installAvailable = false;
      refreshInstallButtons();
    } else if (isIos) {
      alert("iPhone: apakšā nospied Dalīties (kvadrāts ar bultiņu), tad \"Pievienot sākuma ekrānam\". Portāls atvērsies kā lietotne bez pārlūka.");
    }
  }));
})();

document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    const panel = document.querySelector(".planner-panel");
    if (panel?.classList.contains("open")) togglePlannerMenu(false);
  }
});

// Eye toggle for passwords
function setupPwToggle(toggleBtnId, inputId) {
  const btn = document.getElementById(toggleBtnId);
  const input = document.getElementById(inputId);
  if (!btn || !input) return;
  btn.addEventListener("click", () => {
    const isPw = input.type === "password";
    input.type = isPw ? "text" : "password";
    btn.textContent = isPw ? "👁️‍🗨️" : "👁️";
  });
}

setupPwToggle("toggleLoginPw", "loginPassword");
setupPwToggle("toggleResetPw", "resetPwInput");
setupPwToggle("toggleNewPw", "newPassword");
setupPwToggle("toggleConfirmPw", "confirmPassword");
setupPwToggle("toggleLinkAthletePw", "linkAthletePassword");

// Training bar collapsible
if (trainingBar) {
  const toggleBtn = trainingBar.querySelector(".collapse-toggle");
  const header = trainingBar.querySelector(".training-bar-header");
  
  const toggleTrainingBar = () => {
    trainingBar.classList.toggle("collapsed");
    const isCollapsed = trainingBar.classList.contains("collapsed");
    toggleBtn.setAttribute("aria-label", isCollapsed ? "Rādīt treniņa izvēli" : "Sakļaut treniņa izvēli");
  };
  
  toggleBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    toggleTrainingBar();
  });
  
  header.addEventListener("click", (e) => {
    if (e.target.tagName === "BUTTON") return;
    toggleTrainingBar();
  });
}

// Template custom dropdown handlers
document.querySelectorAll(".template-dropdown").forEach(dropdown => {
  const trigger = dropdown.querySelector(".dropdown-trigger");
  trigger.addEventListener("click", (e) => {
    e.stopPropagation();
    document.querySelectorAll(".template-dropdown.open").forEach(d => {
      if (d !== dropdown) d.classList.remove("open");
    });
    dropdown.classList.toggle("open");
  });
});

document.querySelectorAll(".template-dropdown-list").forEach(list => {
  list.addEventListener("click", (e) => {
    const item = e.target.closest(".template-dropdown-item");
    if (!item) return;

    const templateId = item.dataset.templateId;
    const dropdown = list.closest(".template-dropdown");
    const otherDropdown = dropdown.id === "allTemplatesDropdown"
      ? document.getElementById("athleteTemplatesDropdown")
      : document.getElementById("allTemplatesDropdown");

    selectedTemplateId = templateId;
    dropdown.classList.remove("open");

    otherDropdown.classList.remove("open");
    otherDropdown.querySelector(".dropdown-selected").textContent = "Izvēlies sagatavi...";
    otherDropdown.querySelectorAll(".template-dropdown-item").forEach(i => i.classList.remove("selected"));

    dropdown.querySelector(".dropdown-selected").textContent = item.querySelector(".template-dropdown-item-name").textContent;
    dropdown.querySelectorAll(".template-dropdown-item").forEach(i => i.classList.remove("selected"));
    item.classList.add("selected");
    clearOtherSourceSelections("template");

    const t = templates.find(t => t.id === templateId);
    if (t) loadTemplateToForm(t);
    render();
  });
});

// "Biežāk lietotie" — the data is fetched the first time the panel is expanded
// (see the frequentPanel branch in the collapse handler), not at login, so it
// costs nothing for athletes or for a coach who never opens it.
document.getElementById("frequentTable")?.addEventListener("click", (e) => {
  const cell = e.target.closest("[data-frequent-idx]");
  if (!cell) return;
  const entry = frequentVisible[Number(cell.dataset.frequentIdx)];
  if (!entry) return;

  selectedFrequentKey = entry.key;
  clearOtherSourceSelections("frequent");
  // Same entry point the template dropdowns use — pace/pulse fields simply
  // stay empty, since those values were stripped when counting.
  loadTemplateToForm({ name: entry.title, details: entry.details });
  render();
});

document.addEventListener("click", () => {
  document.querySelectorAll(".template-dropdown.open").forEach(d => d.classList.remove("open"));
});

// Training-type custom dropdown (mirrors the hidden #customType select's options)
const customTypeDropdownList = document.querySelector("#customTypeDropdown .dropdown-list");
customTypeDropdownList.innerHTML = Array.from(customType.options)
  .filter(opt => opt.value)
  .map(opt => `<div class="type-dropdown-item" data-value="${opt.value}">${opt.dataset.iconImg ? `<span>${ELIPTISKAIS_ICON_HTML} ${opt.textContent}</span>` : opt.textContent}</div>`)
  .join("");

// The edit dialog's type picker is the same custom list (a native <select> cannot
// show the Eliptiskais picture). #epType stays as the hidden value holder, so
// every `epType.value` read and write elsewhere is unchanged.
const epTypeDropdownList = document.querySelector("#epTypeDropdown .dropdown-list");
epTypeDropdownList.innerHTML = Array.from(document.getElementById("epType").options)
  .map(opt => `<div class="type-dropdown-item" data-value="${opt.value}">${opt.dataset.iconImg ? `<span>${ELIPTISKAIS_ICON_HTML} ${opt.textContent}</span>` : opt.textContent}</div>`)
  .join("");
epTypeDropdownList.addEventListener("click", (e) => {
  const item = e.target.closest(".type-dropdown-item");
  if (!item) return;
  document.getElementById("epType").value = item.dataset.value;
  document.getElementById("epTypeDropdown").classList.remove("open");
  document.getElementById("epType").dispatchEvent(new Event("change"));
});
// Shows the current epType in the trigger and marks it in the list; called from
// renderEditPlanBuilder(), which runs on every change and after a plan is loaded.
function syncEpTypeDropdown() {
  const sel = document.getElementById("epType");
  const trigger = document.querySelector("#epTypeDropdown .dropdown-selected");
  if (!sel || !trigger) return;
  const opt = sel.options[sel.selectedIndex];
  if (opt?.dataset.iconImg) trigger.innerHTML = `<span>${ELIPTISKAIS_ICON_HTML} ${opt.textContent}</span>`;
  else trigger.textContent = opt ? opt.textContent : "Izvēlies treniņa tipu";
  document.querySelectorAll("#epTypeDropdown .type-dropdown-item").forEach((item) => {
    item.classList.toggle("selected", item.dataset.value === sel.value);
  });
}

customTypeDropdownList.addEventListener("click", (e) => {
  const item = e.target.closest(".type-dropdown-item");
  if (!item) return;
  // Picking a type is the start of a new training, so the builder comes up
  // empty - it used to keep whatever the previous type or template had left in
  // the boxes, which read as if the app had prefilled them.
  clearCustomBuilderFields();
  clearOtherSourceSelections("type");
  customType.value = item.dataset.value;
  document.getElementById("customTypeDropdown").classList.remove("open");
  customType.dispatchEvent(new Event("change"));
});

// Edit/Delete template buttons (delegated)
document.addEventListener("click", async (event) => {
  const deleteBtn = event.target.closest("[data-delete-template]");
  if (deleteBtn) {
    event.stopPropagation();
    const id = selectedTemplateId;
    if (!id) return;
    if (confirm("Dzēst šo sagatavi?")) {
      try {
        await deleteTemplate(id);
        templates = templates.filter((t) => t.id !== id);
        if (selectedTemplateId === id) selectedTemplateId = null;
        render();
      } catch (e) {
        alert("Neizdevās dzēst sagatavi: " + (e.message || e));
      }
    }
    return;
  }

  const updateBtn = event.target.closest("#updateTemplateBtn");
  if (updateBtn && selectedTemplateId) {
    if (!requireOtherRunName(customType.value, customName)) return;
    const training = getGeneratedTraining();
    const name = document.getElementById("customName").value.trim() || training.title;
    const details = training.details;
    if (!name) return;
    try {
      const updated = await updateTemplate(selectedTemplateId, { name, details });
      const idx = templates.findIndex((t) => t.id === selectedTemplateId);
      if (idx !== -1) templates[idx] = updated;
      selectedTemplateId = updated.id;
      render();
    } catch (e) {
      console.error(e);
    }
    return;
  }
});

varSegmentList.addEventListener("input", () => {
  renderCustomPreview();
});
document.getElementById("varAddSegment")?.addEventListener("click", () => {
  addVarSegmentRow(varSegmentList);
  renderCustomPreview();
});
document.getElementById("epVarAddSegment")?.addEventListener("click", () => {
  addVarSegmentRow(document.getElementById("epVarSegmentList"));
  renderEditPlanPreview();
});

[customType, warmupDuration, warmupPulse, includeWarmup, includeCooldown, includeDrills, mainAdditional, mainDrills, repeatCount, intervalLength, intervalPace, restDuration, mainDuration, mainPulse, cooldownDuration, cooldownPulse, tempoPace, document.getElementById("includeKoptreniņš"), varLaps, varRestBetweenLaps, document.getElementById("customName"), document.getElementById("customFreeText"), raceNutrition, spikes, raceShoes].forEach((input) => {
  input?.addEventListener("input", renderSourcePicker);
  input?.addEventListener("change", renderSourcePicker);
});
includeStrides.addEventListener("change", () => { renderCustomBuilder(); renderCustomPreview(); });
includePlyo.addEventListener("change", () => renderCustomPreview());
[includeWarmup, includeCooldown].forEach((el) => el.addEventListener("change", () => { renderCustomBuilder(); renderCustomPreview(); }));
stridesDetail.addEventListener("input", () => renderCustomPreview());
customType.addEventListener("change", () => {
  const t = customType.value;
  includeDrills.checked = t === SAME_INTERVAL_TYPE || t === "Intervāli" || t === VAR_INTERVAL_TYPE || t === "Tempa skrējiens";
  // A freshly picked type starts with warm-up / cool-down ticked or not by type.
  includeWarmup.checked = includeCooldown.checked = warmCoolAlwaysShown(t);
  renderCustomBuilder();
  renderCustomPreview();
});

// Coach answers an athlete's question: one line, saved into the coach comment
// that already exists (see ANSWER_PREFIX), then e-mailed to the athlete.
// editedText (the coach clicked into an already answered question and changed the
// text): the old answer lines are replaced by it; an empty text takes the answer
// away, so the question is pending again.
async function sendQuestionAnswer(logId, editedText) {
  const editing = editedText !== undefined;
  const log = logEntries.find((l) => l.id === logId);
  const input = calendarGrid.querySelector(`[data-question-input="${logId}"]`);
  const answer = editing ? editedText.trim() : (input?.value.trim() || "");
  if (!log || (!answer && !editing)) { input?.focus(); return; }
  const athleteId = getSelectedAthleteId();
  const withAnswer = (cur) => editing
    ? (plainComment(cur) ? plainComment(cur) + "\n" : "") + (answer ? ANSWER_PREFIX + answer : "")
    : (cur ? cur.replace(/\s+$/, "") + "\n" : "") + ANSWER_PREFIX + answer;
  try {
    if (log.plan_id) {
      const plan = plans.find((p) => p.id === log.plan_id);
      const box = calendarGrid.querySelector(`[data-comment-plan="${log.plan_id}"][data-comment-type="coach"]`);
      const value = withAnswer(keepAnswers(box ? box.value : plainComment(plan?.coach_comment), plan?.coach_comment));
      await updatePlan(log.plan_id, { coach_comment: value });
      if (plan) plan.coach_comment = value;
    } else {
      const box = calendarGrid.querySelector(`[data-comment-day="${log.date}"]`);
      const note = dayNotes.find((n) => n.date === log.date);
      const value = withAnswer(keepAnswers(box ? box.value : plainComment(note?.coach_comment), note?.coach_comment));
      await upsertDayNote({ athlete_id: athleteId, date: log.date, coach_comment: value });
      if (note) note.coach_comment = value;
      else dayNotes.push({ date: log.date, coach_comment: value, athlete_comment: "" });
    }
    const title = (log.plan_id ? plans.find((p) => p.id === log.plan_id)?.title : getSelfLogData(log).title) || "treniņš";
    if (!answer) { /* answer taken away: nothing to e-mail */ } else
    queueNotificationEmail(`answer:${logId}`, {
      target: "athlete",
      athleteId,
      subject: `Treneris atbildēja uz Tavu jautājumu (${formatDateLV(log.date)})`,
      message: `Jautājums pie "${title}" (${formatDateLV(log.date)})${log.notes ? `:\n"${log.notes}"` : ""}\n\nTrenera atbilde:\n${answer}\n\nAtver lietotni: ${NOTIFY_APP_URL}`,
    });
    await refreshAthleteQuestionSet();
    renderAthleteDropdown();
    render();
  } catch (e) {
    alert("Neizdevās saglabāt atbildi: " + (e.message || e));
  }
}

// A new answer is saved by Enter or by clicking out of the box (no button).
function sendNewQuestionAnswer(inp) {
  if (!inp || inp.dataset.sending || !inp.value.trim()) return;
  inp.dataset.sending = "1";
  sendQuestionAnswer(inp.dataset.questionInput).finally(() => { delete inp.dataset.sending; });
}
calendarGrid.addEventListener("change", (event) => {
  const newInp = event.target.closest?.("[data-question-input]");
  if (newInp) { sendNewQuestionAnswer(newInp); return; }
  const inp = event.target.closest?.("[data-question-edit]");
  if (inp && inp.value !== inp.dataset.original) sendQuestionAnswer(inp.dataset.questionEdit, inp.value);
});
calendarGrid.addEventListener("keydown", (event) => {
  if (event.key === "Enter" && event.target.closest?.("[data-question-edit]")) { event.preventDefault(); event.target.blur(); return; }
  if (event.key !== "Enter") return;
  const inp = event.target.closest?.("[data-question-input]");
  if (inp) { event.preventDefault(); sendNewQuestionAnswer(inp); }
});

calendarGrid.addEventListener("click", async (event) => {
  const dayButton = event.target.closest("[data-day]");
  const logDayButton = event.target.closest("[data-log-day]");
  const logPlanButton = event.target.closest("[data-log-plan]");
  const deletePlanBtn = event.target.closest("[data-delete-plan]");
  const deleteRaceBtn = event.target.closest("[data-delete-race-btn], [data-race]");

  // The athlete's own record of an unplanned training (panels/self-log.js).
  // These sit here, in the shared day-cell handler, for the same reason the
  // race branches do — the buttons are part of the day column, not of a panel.
  const selfLogAddBtn = event.target.closest("[data-self-log-add]");
  if (selfLogAddBtn) {
    startSelfLogEdit(selfLogAddBtn.dataset.selfLogAdd, null);
    return;
  }

  const selfLogEditBtn = event.target.closest("[data-self-log-edit]");
  if (selfLogEditBtn) {
    const log = logEntries.find(l => l.id === selfLogEditBtn.dataset.selfLogEdit);
    if (log) startSelfLogEdit(log.date, log.id);
    return;
  }

  if (event.target.closest("[data-self-log-cancel]")) {
    cancelSelfLogEdit();
    return;
  }

  if (event.target.closest("[data-self-log-save]")) {
    await saveSelfLogForm();
    return;
  }

  if (logPlanButton) {
    openPlanLogDialog(logPlanButton.dataset.logPlan);
    return;
  }

  // Copy / paste (coach). The comment is read from the box on screen first:
  // it autosaves on a delay, so what is typed can be newer than what is stored.
  const copyPlanBtn = event.target.closest("[data-copy-plan]");
  if (copyPlanBtn && activeRole === "coach") {
    const id = copyPlanBtn.dataset.copyPlan;
    const plan = plans.find(p => p.id === id);
    if (copiedItem?.kind === "plan" && copiedItem.planId === id) {
      copiedItem = null;
    } else if (plan) {
      const box = calendarGrid.querySelector(`[data-comment-plan="${id}"][data-comment-type="coach"]`);
      copiedItem = {
        kind: "plan", planId: id, title: plan.title, details: plan.details,
        custom_icon: plan.custom_icon || null,
        coach_comment: box ? box.value : plainComment(plan.coach_comment),
      };
    }
    renderCalendar();
    return;
  }

  const copyRestBtn = event.target.closest("[data-copy-rest]");
  if (copyRestBtn && activeRole === "coach") {
    const date = copyRestBtn.dataset.copyRest;
    if (copiedItem?.kind === "rest" && copiedItem.date === date) {
      copiedItem = null;
    } else {
      const box = calendarGrid.querySelector(`[data-comment-day="${date}"]`);
      const note = dayNotes.find(n => n.date === date);
      copiedItem = { kind: "rest", date, coach_comment: box ? box.value : plainComment(note?.coach_comment) };
    }
    renderCalendar();
    return;
  }

  const pasteBtn = event.target.closest("[data-paste-day]");
  if (pasteBtn && activeRole === "coach" && copiedItem?.kind === "plan") {
    const day = pasteBtn.dataset.pasteDay;
    const tod = pasteBtn.dataset.pasteTod || "";
    if (isTimeSlotRestricted(day, tod || null)) return;
    await insertTrainingToDay(day, copiedItem, tod);
    return;
  }

  const pasteRestBtn = event.target.closest("[data-paste-rest]");
  if (pasteRestBtn && activeRole === "coach" && copiedItem?.kind === "rest") {
    const note = { athlete_id: getSelectedAthleteId(), date: pasteRestBtn.dataset.pasteRest, is_rest_day: true };
    // An empty copied comment is left out, so a comment already written on
    // the target day is not wiped by pasting a rest day over it.
    if (copiedItem.coach_comment) note.coach_comment = copiedItem.coach_comment;
    try {
      await upsertDayNote(note);
      await loadNonTemplateData();
    } catch (e) {
      alert("Neizdevās ielīmēt brīvdienu: " + (e.message || e));
    }
    return;
  }

  if (dayButton && activeRole === "coach") {
    const day = dayButton.dataset.day;
    const tod = dayButton.dataset.tod || "";
    if (isTimeSlotRestricted(day, tod || null)) return;
    // Nothing picked in "Treniņu plānošana" yet: a day-part button then plans the
    // most common training (easy run) instead of an empty one (owner, 2026-11-23).
    // Goes through the same "change" the type dropdown fires, so the builder and
    // its dropdown show the type afterwards.
    if (!customType.value) {
      customType.value = "Atjaunojošais/lēnais skrējiens";
      customType.dispatchEvent(new Event("change"));
    }
    if (!requireOtherRunName(customType.value, customName)) return;
    const training = getGeneratedTraining();
    if (training) {
      await insertTrainingToDay(day, training, tod);
    } else {
      console.warn("Nav pieejams treniņš — pārslēdzies uz 'Jauns treniņš' vai izveido sagatavi");
    }
  }

  if (logDayButton) {
    openLogDialog(logDayButton.dataset.logDay);
  }

  const logRaceBtn = event.target.closest("[data-log-race]");
  if (logRaceBtn) {
    openRaceResultDialog(logRaceBtn.dataset.logRace);
  }

  if (deletePlanBtn) {
    if (!confirm("Dzēst šo treniņu?")) return;
    const deletedPlan = plans.find(p => p.id === deletePlanBtn.dataset.deletePlan);
    try {
      await deletePlan(deletePlanBtn.dataset.deletePlan);
      if (isCoach() && deletedPlan?.athlete_id) {
        queuePlanDeleteNotification(deletedPlan.id, deletedPlan.athlete_id, deletedPlan.title, deletedPlan.date);
      }
      await loadNonTemplateData();
    } catch (e) {
      alert("Neizdevās dzēst: " + (e.message || e));
    }
  }

  const editPlanBtn = event.target.closest("[data-edit-plan]");
  if (editPlanBtn) {
    const planId = editPlanBtn.dataset.editPlan;
    const plan = plans.find(p => p.id === planId);
    if (plan) {
      editPlanDialog.dataset.editId = planId;
      parsePlanToForm(plan);
      // The part of the day: preselected, and one the athlete cannot train in (a
      // restriction) is greyed out unless it is already the plan's own.
      document.querySelectorAll('input[name="epTod"]').forEach((r) => {
        r.checked = r.value === plan.time_of_day;
        r.disabled = r.value !== plan.time_of_day && isTimeSlotRestricted(plan.date, r.value);
        r.closest("label").style.opacity = r.disabled ? "0.45" : "";
      });
      editPlanDialog.showModal();
    }
  }

  const deleteLogBtn = event.target.closest("[data-delete-log]");
  if (deleteLogBtn) {
    if (!confirm("Dzēst šo izpildījuma ierakstu?")) return;
    try {
      const deletedId = deleteLogBtn.dataset.deleteLog;
      await deleteLogEntry(deletedId);
      if (selfLogEditingId === deletedId) {
        selfLogEditingId = null;
        selfLogFormDate = null;
      }
      await loadNonTemplateData();
    } catch (e) {
      alert("Neizdevās dzēst: " + (e.message || e));
    }
  }

  const editRaceBtn = event.target.closest("[data-edit-race]");
  if (editRaceBtn) {
    openRaceDialog(editRaceBtn.dataset.editRace);
  }

  if (deleteRaceBtn) {
    if (!confirm("Dzēst šīs sacensības?")) return;
    const raceId = deleteRaceBtn.dataset.race || deleteRaceBtn.dataset.deleteRaceBtn;
    try {
      await deleteRace(raceId);
      await loadNonTemplateData();
    } catch (e) {
      alert("Neizdevās dzēst sacensības: " + (e.message || e));
    }
  }

});

// --- Month view expandable restriction/health text, and tap-a-training-to-reveal-full-plan ---
document.addEventListener("click", (e) => {
  if (e.target.closest("a")) return;
  const el = e.target.closest(".month-restriction-text, .month-health-text, .month-comment-text, .month-plan-full .log-notes, .month-plan");
  if (el) el.classList.toggle("expanded");
});

// --- Drag & Drop (Pointer Events) ---
let dragState = null;

function getDropDay(target) {
  const col = target.closest(".day-column");
  if (!col) return null;
  const btn = col.querySelector("[data-day]");
  return btn ? btn.dataset.day : null;
}

document.addEventListener("pointerdown", (e) => {
  const card = e.target.closest(".session-card.is-draggable");
  if (!card || e.target.tagName === "TEXTAREA" || e.target.tagName === "INPUT" || e.target.closest("button, a") || e.target.closest("[data-change-tod]")) return;
  e.preventDefault();
  const planId = card.dataset.planId;
  if (!planId) return;
  const rect = card.getBoundingClientRect();
  const clone = card.cloneNode(true);
  clone.className = "drag-clone";
  clone.style.width = rect.width + "px";
  clone.style.left = (e.clientX - rect.width / 2) + "px";
  clone.style.top = (e.clientY - 12) + "px";
  document.body.appendChild(clone);
  dragState = { planId, offsetX: e.clientX - rect.left, offsetY: e.clientY - rect.top, clone };
  document.body.classList.add("is-dragging");
});

document.addEventListener("pointermove", (e) => {
  if (!dragState) return;
  e.preventDefault();
  dragState.clone.style.left = (e.clientX - dragState.offsetX) + "px";
  dragState.clone.style.top = (e.clientY - dragState.offsetY) + "px";
  const target = document.elementFromPoint(e.clientX, e.clientY);
  document.querySelectorAll(".day-column.drag-target").forEach(el => el.classList.remove("drag-target"));
  if (target) {
    const col = target.closest(".day-column");
    if (col) col.classList.add("drag-target");
  }
});

// #region Coach-edit email notifications
// When the coach changes the DATA of an already-existing training - moves it
// to another day, or edits it via "Rediģēt treniņu" - the athlete gets one
// email about it (see CLAUDE.md "E-pasta paziņojumi"). Deleting an existing
// training also notifies, but directly (see the deletePlanBtn handler), not
// through this queue. Two deliberate non-triggers: a coach *comment* on a
// card does NOT send (only real data changes do), and *adding a brand-new*
// training does NOT send either - a whole freshly-planned week is announced
// once by the "Nedēļas plāns gatavs" email in refreshWeekStatuses().
//
// Several data changes to the SAME card within a short window are bundled
// into one email (e.g. reschedule + re-edit in one sitting).
//
// Deliberately does NOT try to describe what changed inside `details` (the
// positional, semicolon-separated string documented at length elsewhere in
// CLAUDE.md - parsing it wrong has caused real bugs before) - the email
// just says the training was changed and points the athlete at the app.
// Everything the coach changes for ONE athlete while planning is collected into a
// single email (2026-11-10). It goes out only after PLAN_DIGEST_QUIET_MS without
// any further change to that athlete's plans, so a coach building a week sends
// one email when the work has settled instead of one per drag or edit. The wait
// restarts on every change; a change that is undone drops out of the list (a
// training dragged back to its old day, a week that stops being full), and when
// nothing is left the email is cancelled. Closing the page sends whatever is
// waiting right away (flushPlanDigestsOnLeave) so it is never lost.
const PLAN_DIGEST_QUIET_MS = 10 * 60 * 1000;
const NOTIFY_APP_URL = "https://tksportisti.netlify.app";
// athleteId -> { lines: Map(key -> text), weekKeys: Set, moves: Map(planId -> {from, to, title}), timer }
const pendingPlanDigests = new Map();

function digestEntry(athleteId) {
  let entry = pendingPlanDigests.get(athleteId);
  if (!entry) {
    entry = { lines: new Map(), dates: new Map(), moves: new Map(), timer: null };
    pendingPlanDigests.set(athleteId, entry);
  }
  return entry;
}

// Restarts the quiet period, or drops the digest when it has become empty.
function touchPlanDigest(athleteId) {
  const entry = pendingPlanDigests.get(athleteId);
  if (!entry) return;
  clearTimeout(entry.timer);
  if (!entry.lines.size && !entry.moves.size) {
    pendingPlanDigests.delete(athleteId);
    return;
  }
  entry.timer = setTimeout(() => {
    pendingPlanDigests.delete(athleteId);
    buildPlanDigestPayloads(athleteId, entry).forEach((pl) => sendNotificationEmail(pl));
  }, PLAN_DIGEST_QUIET_MS);
}

// "Nedēļas plāns gatavs" and "plāns atjaunināts" are two separate emails. The first
// only says the week is ready (no list: the plan was just made, nothing in it has
// "changed"), once per week. The second lists real changes. A change to a day that
// falls in a week announced as ready in the same batch is part of building that
// week, so it is left out. Returns a list of 0-2 payloads.
function buildPlanDigestPayloads(athleteId, entry) {
  const weekLines = [...entry.lines.entries()].filter(([k]) => k.startsWith("week:"));
  const weeks = weekLines.map(([, t]) => t);
  const readyMondays = new Set(weekLines.map(([k]) => k.split("|")[1]));
  const inReadyWeek = (d) => !!d && readyMondays.has(formatDateISO(getMonday(new Date(d + "T00:00:00"))));
  const other = [...entry.lines.entries()]
    .filter(([k]) => !k.startsWith("week:") && !inReadyWeek(entry.dates?.get(k)))
    .map(([, t]) => t);
  entry.moves.forEach((m) => {
    if (inReadyWeek(m.to)) return;
    other.push(`Diena pārcelta: ${m.title}, ${formatDateLV(m.from)} → ${formatDateLV(m.to)}`);
  });
  const payloads = [];
  if (weeks.length) {
    payloads.push({
      target: "athlete", athleteId,
      subject: `Nedēļas plāns gatavs (${weeks.join(", ")})`,
      message: `Treneris ir pabeidzis Tavu treniņu plānu nedēļai: ${weeks.join(", ")}\n\nAtver lietotni: ${NOTIFY_APP_URL}`,
    });
  }
  if (other.length) {
    payloads.push({
      target: "athlete", athleteId,
      subject: "Treniņu plāns atjaunināts",
      message: `Treneris atjaunināja Tavu treniņu plānu.\n\nIzmaiņas:\n${other.map((t) => `- ${t}`).join("\n")}\n\nAtver lietotni: ${NOTIFY_APP_URL}`,
    });
  }
  return payloads;
}

// A single training edited ("Rediģēt treniņu").
function queuePlanEditNotification(planId, athleteId, title, dateStr) {
  if (!athleteId) return;
  const e = digestEntry(athleteId);
  e.lines.set(`plan:${planId}:edit`, `Mainīts uzdevums: ${title} (${formatDateLV(dateStr)})`);
  e.dates.set(`plan:${planId}:edit`, dateStr);
  touchPlanDigest(athleteId);
}

// A training dragged to another day. Several drags of one card collapse into
// first-day → last-day, and dragging it back home removes the line.
function queuePlanMoveNotification(planId, athleteId, title, fromDate, toDate) {
  if (!athleteId) return;
  const entry = digestEntry(athleteId);
  const origin = entry.moves.get(planId)?.from || fromDate;
  if (origin === toDate) entry.moves.delete(planId);
  else entry.moves.set(planId, { from: origin, to: toDate, title });
  touchPlanDigest(athleteId);
}

// A training deleted: whatever was waiting about it is replaced by "deleted".
function queuePlanDeleteNotification(planId, athleteId, title, dateStr) {
  if (!athleteId) return;
  const entry = digestEntry(athleteId);
  entry.lines.delete(`plan:${planId}:edit`);
  entry.moves.delete(planId);
  entry.lines.set(`plan:${planId}:delete`, `Dzēsts: ${title} (${formatDateLV(dateStr)})`);
  entry.dates.set(`plan:${planId}:delete`, dateStr);
  touchPlanDigest(athleteId);
}

// A week became fully planned ("Nedēļas plāns gatavs"). `weekKey` is
// "<athleteId>|<monday>"; `range` is the text shown in the email.
function queueWeekReadyNotification(athleteId, weekKey, range) {
  digestEntry(athleteId).lines.set(`week:${weekKey}`, range);
  touchPlanDigest(athleteId);
}

// The week stopped being full while its email was still waiting. Returns true
// if there was something to take back.
function cancelWeekReadyNotification(athleteId, weekKey) {
  const entry = pendingPlanDigests.get(athleteId);
  if (!entry || !entry.lines.delete(`week:${weekKey}`)) return false;
  touchPlanDigest(athleteId);
  return true;
}

// The page is closing: send every waiting digest now.
function flushPlanDigestsOnLeave() {
  pendingPlanDigests.forEach((entry, athleteId) => {
    clearTimeout(entry.timer);
    buildPlanDigestPayloads(athleteId, entry).forEach((pl) => sendNotificationEmailOnLeave(pl));
  });
  pendingPlanDigests.clear();
}
window.addEventListener("pagehide", () => {
  flushPlanDigestsOnLeave();
  flushPendingNotificationEmails();
});
// #endregion

// Moving a training to another part of the day (rīts / pusdiena / vakars): click the
// badge on the card, pick the new part. Day-parts the athlete cannot train in
// (restrictions) are greyed out. Nothing is deleted or re-created.
let todMenuEl = null;
function closeTodMenu() {
  if (todMenuEl) { todMenuEl.remove(); todMenuEl = null; }
}
function openTodMenu(badge) {
  closeTodMenu();
  const plan = plans.find((p) => p.id === badge.dataset.changeTod);
  if (!plan) return;
  const menu = document.createElement("div");
  menu.className = "tod-menu";
  menu.innerHTML = ["morning", "afternoon", "evening"].map((t) => {
    const here = t === plan.time_of_day;
    const blocked = !here && isTimeSlotRestricted(plan.date, t);
    return `<button type="button" class="tod-menu-item tod-${t}" data-tod-pick="${t}" ${here || blocked ? "disabled" : ""}${blocked ? ' title="Šajā dienas daļā sportistam ir ierobežojums"' : ""}>${here ? "✓ " : ""}${todLabel(t)}</button>`;
  }).join("");
  document.body.appendChild(menu);
  const r = badge.getBoundingClientRect();
  placeFixed(menu, r.left, r.bottom + 4);
  todMenuEl = menu;
  menu.addEventListener("click", async (e) => {
    const pick = e.target.closest("[data-tod-pick]");
    if (!pick || pick.disabled) return;
    const tod = pick.dataset.todPick;
    closeTodMenu();
    try {
      await updatePlan(plan.id, { time_of_day: tod });
      plan.time_of_day = tod;
      if (isCoach()) queuePlanEditNotification(plan.id, plan.athlete_id, `${plan.title} (${todLabel(tod).toLowerCase()})`, plan.date);
      render();
    } catch (err) {
      alert("Neizdevās pārcelt uz citu dienas daļu: " + (err.message || err));
    }
  });
}
calendarGrid.addEventListener("click", (e) => {
  const badge = e.target.closest("[data-change-tod]");
  if (badge) { e.stopPropagation(); openTodMenu(badge); }
});
calendarGrid.addEventListener("keydown", (e) => {
  const badge = e.target.closest?.("[data-change-tod]");
  if (badge && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); openTodMenu(badge); }
});
document.addEventListener("pointerdown", (e) => { if (todMenuEl && !e.target.closest(".tod-menu") && !e.target.closest("[data-change-tod]")) closeTodMenu(); });
document.addEventListener("keydown", (e) => { if (e.key === "Escape") closeTodMenu(); });

document.addEventListener("pointerup", async (e) => {
  if (!dragState) return;
  const target = document.elementFromPoint(e.clientX, e.clientY);
  const day = target ? getDropDay(target) : null;
  dragState.clone.remove();
  document.querySelectorAll(".day-column.drag-target").forEach(el => el.classList.remove("drag-target"));
  document.body.classList.remove("is-dragging");
  const { planId } = dragState;
  dragState = null;
  if (!day) return;
  const plan = plans.find(p => p.id === planId);
  if (!plan || plan.date === day) return;
  try {
    await updatePlan(planId, { date: day });
    if (isCoach()) {
      queuePlanMoveNotification(planId, plan.athlete_id, plan.title, plan.date, day);
    }
    await loadNonTemplateData();
  } catch (err) {
    alert("Neizdevās pārvietot treniņu: " + (err.message || err));
  }
});

async function saveCommentTextarea(textarea, event, silent) {
  if (!textarea) return;
  if (textarea.dataset.saving) return;
  textarea.dataset.saving = "1";
  clearTimeout(commentAutosaveTimers.get(textarea));

  const raceCommentId = textarea.dataset.commentRace;
  if (raceCommentId) {
    event?.preventDefault();
    const value = textarea.value.trim();
    try {
      await updateRace(raceCommentId, { result_comment: value });
      const race = races.find(r => r.id === raceCommentId);
      if (race) race.result_comment = value;
      if (!silent) render();
    } catch (e) {
      alert("Neizdevās saglabāt komentāru: " + (e.message || e));
    }
    delete textarea.dataset.saving;
    return;
  }

  const execId = textarea.dataset.execComment;
  if (execId) {
    event?.preventDefault();
    const log = logEntries.find((l) => l.id === execId);
    const text = textarea.value.trim();
    if (log && text !== loggedCoachNote(log)) {
      const newData = (log.log_data || []).filter((e) => !(e && e.section === "_coach"));
      if (text) newData.push({ section: "_coach", text });
      try {
        await updateLogEntry(execId, { log_data: newData });
        log.log_data = newData;
      } catch (e) {
        alert("Neizdevās saglabāt komentāru (iespējams, trūkst tiesību - skatīt supabase/log_entries_coach_update.sql): " + (e.message || e));
      }
    }
    delete textarea.dataset.saving;
    return;
  }

  const planId = textarea.dataset.commentPlan;
  if (planId) {
    event?.preventDefault();
    const type = textarea.dataset.commentType;
    const planBefore = plans.find(p => p.id === planId);
    const value = type === "coach" ? keepAnswers(textarea.value, planBefore?.coach_comment) : textarea.value.trim();
    try {
      await updatePlan(planId, { [`${type}_comment`]: value });
      const plan = plans.find(p => p.id === planId);
      if (plan) plan[`${type}_comment`] = value;
      // No email for comments — only actual training-data changes notify the
      // athlete (see the digest functions: queuePlanEditNotification / ...MoveNotification / ...DeleteNotification).
      if (!silent) render();
    } catch (e) {
      alert("Neizdevās saglabāt komentāru: " + (e.message || e));
    }
    delete textarea.dataset.saving;
    return;
  }

  const dayDate = textarea.dataset.commentDay;
  if (dayDate) {
    event?.preventDefault();
    const value = keepAnswers(textarea.value, dayNotes.find(n => n.date === dayDate)?.coach_comment);
    try {
      await upsertDayNote({
        athlete_id: getSelectedAthleteId(),
        date: dayDate,
        coach_comment: value,
      });
      let note = dayNotes.find(n => n.date === dayDate);
      if (note) note.coach_comment = value;
      else dayNotes.push({ date: dayDate, coach_comment: value, athlete_comment: "" });
      if (!silent) render();
    } catch (e) {
      alert("Neizdevās saglabāt komentāru: " + (e.message || e));
    }
    delete textarea.dataset.saving;
    return;
  }

  const restDate = textarea.dataset.restAthleteComment;
  if (restDate) {
    event?.preventDefault();
    const value = textarea.value.trim();
    try {
      await upsertDayNote({
        athlete_id: getSelectedAthleteId(),
        date: restDate,
        athlete_comment: value,
      });
      let note = dayNotes.find(n => n.date === restDate);
      if (note) note.athlete_comment = value;
      else dayNotes.push({ date: restDate, athlete_comment: value, coach_comment: "" });
      if (!silent) render();
    } catch (e) {
      alert("Neizdevās saglabāt komentāru: " + (e.message || e));
    }
    delete textarea.dataset.saving;
    return;
  }

  delete textarea.dataset.saving;
}

calendarGrid.addEventListener("keydown", async (event) => {
  if (event.key !== "Enter" || event.shiftKey) return;
  const textarea = event.target.closest("textarea");
  if (!textarea) return;
  await saveCommentTextarea(textarea, event);
});

calendarGrid.addEventListener("focusout", async (event) => {
  const textarea = event.target.closest("textarea");
  if (!textarea) return;
  if (!(textarea.dataset.execComment || textarea.dataset.commentRace || textarea.dataset.commentPlan || textarea.dataset.commentDay || textarea.dataset.restAthleteComment)) return;
  await saveCommentTextarea(textarea);
});

// Autosave while typing (debounced, no re-render) so a comment isn't lost if
// the user leaves the page without ever tapping/clicking elsewhere first
// (e.g. on mobile, switching apps or closing the tab directly).
const commentAutosaveTimers = new WeakMap();
calendarGrid.addEventListener("input", (event) => {
  const textarea = event.target.closest("textarea");
  if (!textarea) return;
  if (!(textarea.dataset.execComment || textarea.dataset.commentRace || textarea.dataset.commentPlan || textarea.dataset.commentDay || textarea.dataset.restAthleteComment)) return;
  clearTimeout(commentAutosaveTimers.get(textarea));
  commentAutosaveTimers.set(textarea, setTimeout(() => {
    saveCommentTextarea(textarea, null, true);
  }, 1200));
});

calendarGrid.addEventListener("change", async (event) => {
  const cb = event.target.closest("[data-cb-plan]");
  if (!cb) return;
  const planId = cb.dataset.cbPlan;
  const completed = !cb.checked;
  const updates = { completed };
  if (!completed) updates.coach_acknowledged = false;
  try {
    await updatePlan(planId, updates);
    const plan = plans.find(p => p.id === planId);
    if (plan) plan.completed = completed;
    // Athlete ticked "Neizpildīts treniņš" (completed === false) - tell the
    // coach. Only on ticking, not on un-ticking; the athlete's follow-up
    // "Kas noticis?" comment is not emailed (no comment goes by email).
    if (!completed && !isCoach() && plan) {
      const who = currentProfile?.full_name || "Sportists";
      queueNotificationEmail("plan-notcompleted:" + planId, {
        target: "coach",
        subject: `Neizpildīts treniņš: ${who} — ${plan.title} (${formatDateLV(plan.date)})`,
        message: `${who} atzīmēja treniņu "${plan.title}" (${formatDateLV(plan.date)}) kā neizpildītu.\n\nAtver lietotni: ${NOTIFY_APP_URL}`,
      });
    } else if (completed) {
      cancelNotificationEmail("plan-notcompleted:" + planId);
    }
    if (!completed && plan) maybeNotifyWeekDone(plan.athlete_id, plan.date);
    await refreshAthleteNotCompletedSet();
    render();
  } catch (e) {
    alert("Neizdevās atjaunot plāna statusu: " + (e.message || e));
  }
});

async function saveNewTemplate(forAthlete) {
  if (!requireOtherRunName(customType.value, customName)) return;
  const training = getGeneratedTraining();
  try {
    const saved = await insertTemplate({
      name: training.title,
      details: training.details,
      created_by: currentUser.id,
      athlete_id: forAthlete ? getSelectedAthleteId() : null,
    });
    templates.push(saved);
    selectedTemplateId = saved.id;
    render();
  } catch (e) {
    console.error(e);
  }
}

document.getElementById("saveTemplateOnlyBtn")?.addEventListener("click", () => saveNewTemplate(false));
document.getElementById("saveTemplateForAthleteBtn")?.addEventListener("click", () => saveNewTemplate(true));

document.getElementById("saveEditPlanBtn")?.addEventListener("click", async () => {
  const id = editPlanDialog.dataset.editId;
  if (!id) return;
  if (!requireOtherRunName(document.getElementById("epType").value, document.getElementById("epCustomName"))) return;
  const training = getEditPlanTraining();
  if (!training.title) return;
  const beforeEdit = plans.find(p => p.id === id);
  try {
    const updates = { title: training.title, details: training.details };
    const pickedTod = document.querySelector('input[name="epTod"]:checked')?.value;
    if (pickedTod && pickedTod !== beforeEdit?.time_of_day) updates.time_of_day = pickedTod;
    if (training.custom_icon) updates.custom_icon = training.custom_icon;
    const updated = await updatePlan(id, updates);
    const idx = plans.findIndex(p => p.id === id);
    if (idx !== -1) plans[idx] = updated;
    if (isCoach() && beforeEdit) {
      queuePlanEditNotification(id, beforeEdit.athlete_id, training.title, beforeEdit.date);
    }
    editPlanDialog.close();
    await loadNonTemplateData();
  } catch (e) {
    console.error(e);
  }
});

[document.getElementById("epType"), document.getElementById("epIncludeWarmup"), document.getElementById("epIncludeCooldown"), document.getElementById("epIncludeKoptreniņš")].forEach((el) => {
  el?.addEventListener("change", () => {
    if (el === document.getElementById("epType")) {
      const t0 = document.getElementById("epType").value;
      document.getElementById("epIncludeWarmup").checked = document.getElementById("epIncludeCooldown").checked = warmCoolAlwaysShown(t0);
    }
    renderEditPlanBuilder();
    if (el === document.getElementById("epType")) {
      const t = document.getElementById("epType").value;
      document.getElementById("epIncludeDrills").checked = t === SAME_INTERVAL_TYPE || t === "Intervāli" || t === VAR_INTERVAL_TYPE || t === "Tempa skrējiens";
    }
  });
});

["epType", "epWarmupDuration", "epWarmupPulse", "epIncludeWarmup", "epIncludeCooldown", "epIncludeDrills", "epMainAdditional", "epMainDrills", "epRepeatCount", "epIntervalLength", "epIntervalPace", "epRestDuration", "epMainDuration", "epMainPulse", "epCooldownDuration", "epCooldownPulse", "epTempoPace", "epFreeText", "epIncludeKoptreniņš", "epVarLaps", "epVarRestBetweenLaps", "epCustomName", "epRaceNutrition", "epSpikes", "epRaceShoes"].forEach((id) => {
  document.getElementById(id)?.addEventListener("input", () => renderEditPlanPreview());
});
document.getElementById("epVarSegmentList")?.addEventListener("input", () => {
  renderEditPlanPreview();
});
document.getElementById("epIncludeWarmup")?.addEventListener("change", () => renderEditPlanPreview());
document.getElementById("epIncludeCooldown")?.addEventListener("change", () => renderEditPlanPreview());
document.getElementById("epIncludeStrides")?.addEventListener("change", () => { renderEditPlanBuilder(); renderEditPlanPreview(); });
document.getElementById("epStridesDetail")?.addEventListener("input", () => renderEditPlanPreview());
document.getElementById("epIncludePlyo")?.addEventListener("change", () => renderEditPlanPreview());

async function insertTrainingToDay(dateStr, training, tod = "") {
  try {
    await insertPlan({
      athlete_id: getSelectedAthleteId(),
      date: dateStr,
      title: training.title,
      details: training.details,
      // Only a pasted copy carries a comment; a training from the builder has none.
      coach_comment: training.coach_comment || "",
      athlete_comment: "",
      created_by: currentUser.id,
      time_of_day: tod || null,
      custom_icon: training.custom_icon || null,
    });
    const restNote = dayNotes.find(n => n.date === dateStr && n.is_rest_day);
    if (restNote) {
      await upsertDayNote({ athlete_id: getSelectedAthleteId(), date: dateStr, is_rest_day: false });
    }
    await loadNonTemplateData();
  } catch (e) {
    console.error(e);
  }
}

// "Piemērot vairākiem sportistiem" - the same training inserted for several
// checked athletes at once, mainly used in winter when most athletes share
// one plan (e.g. "60 min pulsā 110-125"). Reuses insertPlan() exactly like
// insertTrainingToDay() above, just looped per checked athlete instead of
// always writing to getSelectedAthleteId() - and each athlete's OWN
// restrictions/day-note are checked, since `restrictions`/`dayNotes` are only
// loaded for the single currently-selected athlete.
const bulkApplyDialog = document.getElementById("bulkApplyDialog");
const bulkApplyDateInput = document.getElementById("bulkApplyDate");
const bulkApplyAthleteListEl = document.getElementById("bulkApplyAthleteList");
let bulkApplyTraining = null;

function openBulkApplyDialog() {
  if (!requireOtherRunName(customType.value, customName)) return;
  const training = getGeneratedTraining();
  if (!training) {
    alert("Vispirms izveido treniņu (izvēlies tipu un aizpildi laukus).");
    return;
  }
  bulkApplyTraining = training;
  bulkApplyDateInput.value = "";
  bulkApplyDialog.querySelectorAll('input[name="bulkApplyTod"]').forEach(r => (r.checked = false));
  bulkApplyAthleteListEl.innerHTML = athletes
    .map(a => `
      <label class="bulk-athlete-row">
        <input type="checkbox" data-bulk-athlete-id="${a.id}" />
        <span>${a.full_name}</span>
      </label>`)
    .join("");
  bulkApplyDialog.showModal();
}

async function applyBulkTraining() {
  if (!bulkApplyTraining) return;
  const dateStr = bulkApplyDateInput.value;
  const tod = bulkApplyDialog.querySelector('input[name="bulkApplyTod"]:checked')?.value || "";
  const ids = [...bulkApplyAthleteListEl.querySelectorAll("input[data-bulk-athlete-id]:checked")]
    .map(cb => cb.dataset.bulkAthleteId);

  if (!dateStr || !tod) {
    alert("Izvēlies datumu un diennakts daļu.");
    return;
  }
  if (!ids.length) {
    alert("Izvēlies vismaz vienu sportistu.");
    return;
  }

  showLoading();
  let applied = 0;
  const skippedNames = [];
  try {
    for (const athleteId of ids) {
      const athleteRestrictions = await getRestrictions(athleteId);
      if (isTimeSlotRestricted(dateStr, tod, athleteRestrictions)) {
        const a = athletes.find(x => x.id === athleteId);
        skippedNames.push(a ? a.full_name : athleteId);
        continue;
      }
      await insertPlan({
        athlete_id: athleteId,
        date: dateStr,
        title: bulkApplyTraining.title,
        details: bulkApplyTraining.details,
        coach_comment: "",
        athlete_comment: "",
        created_by: currentUser.id,
        time_of_day: tod,
        custom_icon: bulkApplyTraining.custom_icon || null,
      });
      const dayNote = await getDayNote(athleteId, dateStr);
      if (dayNote?.is_rest_day) {
        await upsertDayNote({ athlete_id: athleteId, date: dateStr, is_rest_day: false });
      }
      applied++;
    }

    await refreshWeekStatuses(ids);
    if (ids.includes(getSelectedAthleteId())) {
      await loadNonTemplateData();
    }

    bulkApplyDialog.close();
    let msg = `Treniņš pievienots ${applied} sportistiem.`;
    if (skippedNames.length) {
      msg += `\n\nIzlaisti (ierobežojuma dēļ): ${skippedNames.join(", ")}.`;
    }
    alert(msg);
  } catch (e) {
    console.error(e);
    alert("Neizdevās piemērot treniņu.");
  } finally {
    hideLoading();
  }
}

document.getElementById("bulkApplyBtn")?.addEventListener("click", openBulkApplyDialog);
document.getElementById("bulkApplySelectAllBtn")?.addEventListener("click", () => {
  const boxes = bulkApplyAthleteListEl.querySelectorAll("input[data-bulk-athlete-id]");
  const allChecked = [...boxes].every(cb => cb.checked);
  boxes.forEach(cb => (cb.checked = !allChecked));
});
document.getElementById("bulkApplySaveBtn")?.addEventListener("click", applyBulkTraining);

function feelingBadgeHtml(feeling, feelingTags) {
  const colors = {
    "Tempu nespēju noturēt, nebija iekšās šoreiz": { bg: "var(--danger-bg)", color: "var(--danger)" },
    "Brīžiem temps kritās, ar piepūli noturēju": { bg: "var(--warning-bg)", color: "var(--warning-dark)" },
    "Izpildīju, bet ne pārliecinoši": { bg: "var(--info-bg)", color: "var(--info)" },
    "Spēks un solis jaudīgs, psiholoģiski pārliecinoši!": { bg: "var(--success-bg)", color: "var(--success)" },
    "Kājas pasmagas, motivācija zema, jau pusē bija viss :[": { bg: "var(--danger-bg)", color: "var(--danger)" },
    "Normāli, nevaru sūdzēties.": { bg: "var(--info-bg)", color: "var(--info-dark)" },
    "Diezgan labi - kā gaidīts.": { bg: "var(--info-bg)", color: "var(--info)" },
    "Viena no veiksmīgākajām dienām pedējā laikā": { bg: "var(--success-bg)", color: "var(--success)" },
    "Jutos pārliecināts un kājas jutās svaigas": { bg: "var(--success-bg)", color: "var(--success-dark)" },
    "Jutu progresu un spēka pieaugumu, esmu priecīgs.": { bg: "var(--success-bg)", color: "var(--success-dark)" },
    "Slikti — kājas nemaz nevilka, motivācija zema.": { bg: "var(--danger-bg)", color: "var(--danger)" },
    "Grūti — izpildīju ar piepūli, neīpaši pozitīvi.": { bg: "var(--violet-bg)", color: "var(--violet-dark)" },
    "Normāli — varēja ripot labāk, bet nebija slikti, jutos pieņemami.": { bg: "var(--info-accent-bg)", color: "var(--info-accent-dark)" },
    "Normāli — varēja vēlēties justies svaigāk, bet jutos pieņemami, laba slodze uz noguruma fona.": { bg: "var(--info-accent-bg)", color: "var(--info-accent-dark)" },
    "Ļoti labi — jutos pārliecināts fiziski un psiholoģiski, garīgais labs.": { bg: "var(--warning-bg)", color: "var(--warning-dark)" },
    "Lieliski — viena no labākajām dienām, pilns enerģijas.": { bg: "var(--lime-bg)", color: "var(--lime-dark)" },
    // The 1-8 scale (2026-09-05), replacing the 5-card layout above - kept
    // side by side with every earlier wording rather than replacing it, so a
    // training logged under any past version of this feature keeps its badge
    // colour (the owner cannot run a migration to rewrite old rows).
    // Pale tint of the same hex the picker button uses (own -50-shade from
    // the same Material family), not the fully-saturated colour itself - a
    // badge sitting on a card follows this map's own light-bg/dark-text
    // convention, same as every other row above.
    "Slikti — ķermenis un galva bija pilnīgi negatavi treniņam, biju tuvu lēmumam to izlaist.": { bg: "#FFEBEE", color: "#D32F2F" },
    "Grūti — treniņš prasīja vairāk piepūles nekā parasti, elpošana neregulāra, pulss paaugstināts.": { bg: "#FFF3E0", color: "#F57C00" },
    "Diezgan grūti — uzdevumu izpildīju, bet ar manāmu piepūli.": { bg: "#FFF3E0", color: "#EF6C00" },
    "Zem vidējā — nedaudz smagāk nekā parasti, bet nekas dramatisks.": { bg: "#FFF8E1", color: "#F9A825" },
    "Normāli — būtu vēlējies justies svaigāks, taču slodze uz noguruma fona bija samērā pieņemama.": { bg: "#F5F5F5", color: "#616161" },
    "Diezgan labi — sajūta bija patīkama, treniņš aizritēja bez lielām grūtībām.": { bg: "#E8F5E9", color: "#2E7D32" },
    "Ļoti labi — jutos fiziski un psiholoģiski pārliecināts, treniņš aizritēja viegli.": { bg: "#E8F5E9", color: "#388E3C" },
    "Lieliski — sen nebiju juties tik labi, pilns enerģijas un motivācijas.": { bg: "#E8F5E9", color: "#1B5E20" },
  };
  // The current wording is coloured like its level's earlier sentence.
  FEELING_OPTIONS.forEach((o, i) => { colors[o.label] = colors[FEELING_LEGACY_LABELS[i]]; });
  const all = [];
  if (feeling) all.push(feeling);
  if (feelingTags) {
    const tags = typeof feelingTags === "string" ? feelingTags.split(",") : feelingTags;
    tags.forEach((t) => { if (t && !all.includes(t.trim())) all.push(t.trim()); });
  }
  if (!all.length) return "";
  return all.map((v) => {
    const c = colors[v] || { bg: "var(--surface-alt)", color: "var(--muted)" };
    return `<div class="feeling-tag-badge" style="background:${c.bg};color:${c.color};border-color:${c.color}">${v}</div>`;
  }).join("");
}

function getActivityType(title) {
  const t = (title || "").toLowerCase();
  if (t.includes("vfs") || t.includes("sfs")) return "gym";
  if (t === "velo") return "bike";
  return "run";
}

// The eight feeling options (expanded from five, 2026-09-05), shared by the
// log dialog and by the athlete's own inline record (panels/self-log.js). The
// `label` strings are what gets stored in log_entries.feeling and what
// feelingBadgeHtml() colours by, so they must stay byte-identical in both
// places — hence one list, not two copies.
// Bg/border are the same solid hex (the owner's own chosen 8-step gradient,
// 2026-09-05, worst to best); colour is whichever of white/near-black actually
// reads on that hex, not a fixed choice - the four middle, lighter swatches
// need dark text, the four saturated/dark ones need white.
// The wording used until 2026-11-21 (before the shorter, conversational texts), one per
// level. Rows already saved carry these strings, so they must keep resolving to the same
// level and colour; the reopen code maps them to the current label (currentFeelingLabel).
const FEELING_LEGACY_LABELS = [
  "Slikti — ķermenis un galva bija pilnīgi negatavi treniņam, biju tuvu lēmumam to izlaist.",
  "Grūti — treniņš prasīja vairāk piepūles nekā parasti, elpošana neregulāra, pulss paaugstināts.",
  "Diezgan grūti — uzdevumu izpildīju, bet ar manāmu piepūli.",
  "Zem vidējā — nedaudz smagāk nekā parasti, bet nekas dramatisks.",
  "Normāli — būtu vēlējies justies svaigāks, taču slodze uz noguruma fona bija samērā pieņemama.",
  "Diezgan labi — sajūta bija patīkama, treniņš aizritēja bez lielām grūtībām.",
  "Ļoti labi — jutos fiziski un psiholoģiski pārliecināts, treniņš aizritēja viegli.",
  "Lieliski — sen nebiju juties tik labi, pilns enerģijas un motivācijas.",
];

const FEELING_OPTIONS = [
  { label: "Slikti — pavisam nebija spēka, gandrīz izlaidu vai pārtraucu treniņu.", bg: "#D32F2F", border: "#D32F2F", color: "#ffffff" },
  { label: "Ļoti grūti — katrs solis bija cīņa, jutos pārguris.", bg: "#F57C00", border: "#F57C00", color: "#ffffff" },
  { label: "Grūti — nācās piespiesties, smagāk nekā parasti.", bg: "#FFA726", border: "#FFA726", color: "#1a1a1a" },
  { label: "Nedaudz smagi — tiku galā, bet manāmi smagāk nekā parasti.", bg: "#FFD54F", border: "#FFD54F", color: "#1a1a1a" },
  { label: "Normāli — tāpat kā parasti, ne labāk, ne sliktāk.", bg: "#E0E0E0", border: "#E0E0E0", color: "#1a1a1a" },
  { label: "Labi — gāja viegli, bez lielām pūlēm.", bg: "#81C784", border: "#81C784", color: "#1a1a1a" },
  { label: "Ļoti labi — viegli un spēcīgi, jutos svaigi.", bg: "#388E3C", border: "#388E3C", color: "#ffffff" },
  { label: "Lieliski — vislabākā pašsajūta un pārliecība, kāda sen nav bijusi.", bg: "#1B5E20", border: "#1B5E20", color: "#ffffff" },
];

// A saved feeling only maps back to a 1-8 level if it byte-matches one of the
// CURRENT eight sentences - anything logged under an older wording (the
// 5-card scale, or earlier phrasings feelingBadgeHtml still colours) can't be
// placed on this scale with any confidence, so it is excluded rather than
// guessed at.
function feelingToLevel(feeling) {
  let idx = FEELING_OPTIONS.findIndex((o) => o.label === feeling);
  if (idx === -1) idx = FEELING_LEGACY_LABELS.indexOf(feeling);
  return idx === -1 ? null : idx + 1;
}

// A saved feeling in today's wording: an old sentence is swapped for its level's
// current one, so reopening an old record shows its choice ticked instead of
// silently dropping it on the next save.
function currentFeelingLabel(feeling) {
  const level = feelingToLevel(feeling);
  return level ? FEELING_OPTIONS[level - 1].label : feeling;
}

// The owner's own threshold, not standard "round half up": a fractional part
// below .6 stays at the floor, .6 and above steps up to the next level.
function roundFeelingLevel(avg) {
  const floor = Math.floor(avg);
  const level = avg - floor >= 0.6 ? floor + 1 : floor;
  return Math.min(FEELING_OPTIONS.length, Math.max(1, level));
}

// This week's average pašsajūta, floated over the top-right corner of the
// comments card (mirroring how .week-reviewed-row already floats "Nedēļa
// apskatīta" over the top-left corner, see styles.css) rather than sitting
// inside the athlete's <label> as a normal row - that grid row would push
// "Sportista komentārs" (and its textarea) down out of line with the
// coach's side, since .ws-comments label is display:grid and the coach's
// label has no matching extra row. The number shown is the precise average
// (one decimal); only the word next to it comes from the rounded level, so a
// week sitting right on the .6 threshold reads as e.g. "6.6 - Ļoti labi"
// rather than silently becoming "7.0".
function weekFeelingAverageBadgeHtml() {
  const levels = logEntries.map((e) => feelingToLevel(e.feeling)).filter((n) => n !== null);
  if (!levels.length) return "";
  const avg = levels.reduce((a, b) => a + b, 0) / levels.length;
  const opt = FEELING_OPTIONS[roundFeelingLevel(avg) - 1];
  const word = opt.label.split("—")[0].trim();
  return `<div class="ws-feeling-corner">
    <div class="week-feeling-caption">Nedēļas vidējais pašnovērtējums</div>
    <div class="week-feeling-badge" style="background:${opt.bg};border-color:${opt.border};color:${opt.color}">${avg.toFixed(1)} - ${escapeHtml(word)}</div>
  </div>`;
}

// Eight full sentences stacked as cards (the pre-2026-09-05 layout) made the
// dialog very long to scroll - a compact 1-8 number row instead, with only
// the selected option's full sentence shown below it. Shared by the log
// dialog (group "trainingRating") and the athlete's self-log (group
// "selfLogRating", panels/self-log.js) - one component, not two.
function feelingScaleHtml(groupName, selectedLabel) {
  selectedLabel = currentFeelingLabel(selectedLabel);
  const numbersHtml = FEELING_OPTIONS.map((o, i) => `
    <label class="feeling-num" style="--fbg:${o.bg};--fborder:${o.border};--fcolor:${o.color}">
      <input type="radio" name="${groupName}" value="${escapeHtml(o.label)}" ${selectedLabel === o.label ? "checked" : ""} />
      <span>${i + 1}</span>
    </label>`).join("");
  const descHtml = FEELING_OPTIONS.map((o) => `
    <div class="feeling-desc" data-feeling-desc="${escapeHtml(o.label)}"${selectedLabel === o.label ? "" : " hidden"}>${escapeHtml(o.label)}</div>`).join("");
  // First word of each end's own label (before the em dash), not hardcoded -
  // stays correct if the wording is ever revised again without a second edit.
  const worst = FEELING_OPTIONS[0].label.split("—")[0].trim();
  const best = FEELING_OPTIONS[FEELING_OPTIONS.length - 1].label.split("—")[0].trim();
  return `<div class="feeling-scale-wrap">
    <div class="feeling-tags-label">Pašsajūtas novērtējums (1 - ${escapeHtml(worst)}, ${FEELING_OPTIONS.length} - ${escapeHtml(best)})</div>
    <div class="feeling-scale">${numbersHtml}</div>
    <div class="feeling-desc-wrap">${descHtml}</div>
  </div>`;
}

// Checking a radio from script (the reopen-fill code below) fires no change
// event, so revealing the matching description text has to be done by hand
// there - this is the one function both that code and the live click
// listener call, so the two can never disagree on how a reveal happens.
function showFeelingDesc(radioEl) {
  const wrap = radioEl.closest(".feeling-scale-wrap");
  wrap?.querySelectorAll("[data-feeling-desc]").forEach((el) => {
    el.hidden = el.dataset.feelingDesc !== radioEl.value;
  });
}

document.addEventListener("change", (e) => {
  const radio = e.target.closest('.feeling-scale input[type="radio"]');
  if (radio) showFeelingDesc(radio);
});

function getRatingHtml(planTitle, customIcon) {
  return feelingScaleHtml("trainingRating", "");
}

// Log entry dialog
const logDialog = document.getElementById("logDialog");
const logFormContent = document.getElementById("logFormContent");
const saveLogBtn = document.getElementById("saveLogBtn");
let logDialogDate = null;
let logDialogPlanId = null;

saveLogBtn.addEventListener("click", async () => {
  const athleteId = getSelectedAthleteId();
  if (!logDialogDate) return;
  const feelingEl = document.querySelector('input[name="trainingRating"]:checked');
  const feeling = feelingEl ? feelingEl.value : null;
  const feelingTags = null;
  const notes = document.getElementById("logAthleteComment")?.value.trim() || "";
  // Only the plan-linked dialog has this picker; "" when nothing is chosen.
  const doneTod = document.querySelector('input[name="logTod"]:checked')?.value || "";

  const durationMin = 0;
  const runningKm = 0;
  const planTitleEl = document.querySelector(".log-plan-block h3");
  const planTitle = planTitleEl ? planTitleEl.textContent : "";
  const activityType = getActivityType(planTitle);

  const stravaText = document.getElementById("logStrava")?.value.trim() || "";
  const stravaUrl = stravaUrlFrom(stravaText);
  if (stravaText && !stravaUrl) {
    alert(STRAVA_BAD_LINK_MSG);
    document.getElementById("logStrava").focus();
    return;
  }

  // One save at a time: since the new row is written before the old one goes, a
  // double tap would otherwise leave two rows behind.
  if (saveLogBtn.disabled) return;
  saveLogBtn.disabled = true;

  let wasAsked = false;
  try {
    const entries = [];
    document.querySelectorAll("[data-log-section]").forEach((el) => {
      const section = el.dataset.logSection;
      const duration = el.querySelector(".log-actual-duration")?.value || "";
      const pulse = el.querySelector(".log-actual-pulse")?.value || "";
      const pace = el.querySelector(".log-actual-pace")?.value || "";
      const intervals = [];
      // Parallel to `intervals`, one entry per block - the actual rep count
      // typed in a block's own "Reizes" box (see the "No"/"Līdz" branch
      // below), or "" for a block that has none (a single-rep box, or an
      // old-style extra row).
      const reps = [];
      el.querySelectorAll("[data-log-interval]").forEach((inp) => {
        // A "No"/"Līdz" pair is one logged block, not two - the "to" box is
        // folded into its "from" partner's entry and skipped on its own.
        if (inp.classList.contains("log-range-to")) return;
        if (inp.classList.contains("log-range-from")) {
          const fg = inp.closest(".field-grid");
          const to = fg?.querySelector(".log-range-to");
          const repsInp = fg?.querySelector(".log-actual-reps");
          const from = inp.value.trim();
          const toVal = to ? to.value.trim() : "";
          intervals.push(from && toVal ? from + "-" + toVal : (from || toVal || ""));
          reps.push(repsInp ? repsInp.value.trim() : "");
          return;
        }
        const extraRow = inp.closest('.extra-interval-row');
        if (extraRow) {
          const distInput = extraRow.querySelector('.log-extra-dist');
          intervals.push(distInput.value + ' ' + inp.value);
        } else {
          intervals.push(inp.value);
        }
        reps.push("");
      });
      entries.push({ section, duration, pulse, intervals, reps, pace, ...(doneTod ? { tod: doneTod } : {}) });
    });
    // Nothing to hang the part of the day on (see logSectionEntries): keep it anyway.
    if (doneTod && !entries.length) entries.push({ section: "_tod", tod: doneTod });
    const asksQuestion = !!document.getElementById("logQuestion")?.checked;
    if (asksQuestion) entries.push({ section: "_q" });
    if (stravaUrl) entries.push({ section: "_strava", url: stravaUrl });
    if (logDialogPlanId) {
      // Looked up straight from the database (not the in-memory `logEntries`
      // array, which is scoped to whatever week is currently loaded and can
      // be stale) - otherwise a save that can't find the old row because the
      // local copy is out of date creates a second row instead of replacing
      // the first, which then shows as the same training twice in month
      // view's "Izpildīts" tab. Deletes every match, in case a stale-data
      // save already created a duplicate before this fix.
      const existing = await getLogEntriesByPlanId(logDialogPlanId);
      wasAsked = existing.some(loggedQuestion);
      const keptCoachNote = existing.flatMap((e) => (e.log_data || []).filter((x) => x && x.section === "_coach")).slice(0, 1);
      // New row first, old ones only once it is safely stored (as in
      // panels/self-log.js) - a refused save must not cost the earlier record.
      await insertLogEntry({
        athlete_id: athleteId,
        date: logDialogDate,
        plan_id: logDialogPlanId,
        activity_type: activityType,
        log_data: [...entries, ...keptCoachNote],
        feeling,
        feeling_tags: feelingTags,
        notes,
        duration_min: durationMin,
        distance_km: runningKm,
      });
      for (const e of existing) await deleteLogEntry(e.id);
      const p = plans.find(p => p.id === logDialogPlanId);
      // Recording an execution means the training was done: take back an earlier
      // "Neizpildīts treniņš" tick, or the card would stay marked as not done.
      if (p && p.completed === false) {
        await updatePlan(logDialogPlanId, { completed: true });
        p.completed = true;
      }
      if (p && logDialogDate !== p.date) {
        if (!p.original_date) {
          await updatePlan(logDialogPlanId, { original_date: p.date, date: logDialogDate });
        } else {
          await updatePlan(logDialogPlanId, { date: logDialogDate });
        }
      }
      maybeNotifyWeekDone(athleteId, logDialogDate); // not awaited: never holds up the save
    } else {
      // This dialog owns exactly one row: the old day-level, plan-less log it
      // was opened from. It used to clear *every* log entry for the date, which
      // took the plan-linked ones with it — and, since a day can now hold the
      // athlete's own records too (panels/self-log.js), would have deleted those
      // as well. Only its own kind is replaced.
      const existing = logEntries.filter((l) => l.date === logDialogDate && !l.plan_id && !isSelfLog(l));
      wasAsked = existing.some(loggedQuestion);
      await insertLogEntry({
        athlete_id: athleteId,
        date: logDialogDate,
        activity_type: activityType,
        log_data: entries,
        feeling,
        feeling_tags: feelingTags,
        notes,
        duration_min: durationMin,
        distance_km: runningKm,
      });
      for (const e of existing) {
        await deleteLogEntry(e.id);
      }
    }
    if (asksQuestion && !wasAsked) {
      const planTitleForMail = plans.find((p) => p.id === logDialogPlanId)?.title || "treniņš";
      notifyCoachOfQuestion(athleteId, logDialogDate, planTitleForMail, notes);
    }
    logDialog.close();
    // Saved by now: a failed redraw must not be reported as a failed save.
    await loadNonTemplateData().catch((e) => console.error(e));
  } catch (e) {
    // The dialog stays open with everything typed, so it can simply be retried.
    console.error(e);
    alert("Saglabāšana neizdevās. Pārbaudi internetu un mēģini vēlreiz - ierakstītais paliek logā.");
  } finally {
    saveLogBtn.disabled = false;
  }
});

// E-mail to the coach when an athlete asks a question (also used by the
// self-log form) and to the athlete when the coach answers.
function notifyCoachOfQuestion(athleteId, dateStr, title, text) {
  const who = currentProfile?.full_name || "Sportists";
  queueNotificationEmail(`question:${athleteId}:${dateStr}:${title}`, {
    target: "coach",
    subject: `Jautājums: ${who} — ${title} (${formatDateLV(dateStr)})`,
    message: `${who} uzdod jautājumu pie "${title}" (${formatDateLV(dateStr)}).${text ? `\n\n"${text}"` : ""}\n\nAtver lietotni: ${NOTIFY_APP_URL}`,
  });
}
// #endregion

// #region Log dialog (recording what was actually done)
// Everything related to the dialog where the athlete records exactly what
// they did (openPlanLogDialog - opening from a specific plan; openLogDialog
// - opening a day with no plan selected), including generating the
// interval boxes.

// A variable-interval session is drawn as one .var-seg-log-group per repeated
// block (6x400m, 4x200m) and one .var-seg-log-row per segment run once. Each of
// those owns its boxes, and an extra interval belongs to the block it was added
// under - not to the section as a whole. A plain same-length session has no
// blocks, so the section row is its own single host.
function logDialogHosts(sectionEl) {
  // `[...something]` (the spread operator) converts a list-like value
  // (here - a querySelectorAll result, which isn't a "real" array) into a
  // real JS array, so .length, .map() etc. can be used on it.
  const segs = [...sectionEl.querySelectorAll(".var-seg-log-group, .var-seg-log-row")];
  return segs.length ? segs : [sectionEl];
}

// What an extra interval added under this host should default to.
function logDialogHostDefaults(hostEl, sectionEl) {
  const label = hostEl.querySelector(".log-target")?.textContent
    || hostEl.querySelector(".var-seg-log-label")?.textContent
    || sectionEl.querySelector(".log-target")?.textContent
    || "";
  const repMatch = label.match(/(\d+)x([^\s(]+)/);
  const bareMatch = label.match(/^\s*([^\s@]+)\s*@/);
  const pace = hostEl.querySelector("[data-log-interval]")?.dataset.targetPace
    || extractPace(label)
    || "";
  return { dist: repMatch ? repMatch[2] : bareMatch ? bareMatch[1] : "400m", pace, count: repMatch ? parseInt(repMatch[1]) : 1 };
}

// data-log-interval is only ever read in document order, but keeping the
// numbers in step makes the form readable while debugging.
function renumberSectionIntervals(sectionEl) {
  sectionEl.querySelectorAll("[data-log-interval]").forEach((inp, i) => {
    inp.dataset.logInterval = String(i);
  });
}

function addExtraIntervalRow(hostEl, defaultDist, defaultPace) {
  const sectionRow = hostEl.closest(".log-section-row") || hostEl;
  const row = document.createElement("div");
  row.className = "extra-interval-row";
  const distInput = document.createElement("input");
  distInput.className = "log-extra-dist";
  distInput.placeholder = defaultDist || "400m";
  const paceInput = document.createElement("input");
  paceInput.className = "log-interval-pace";
  paceInput.dataset.logInterval = "0";
  if (defaultPace) paceInput.dataset.targetPace = defaultPace;
  if (defaultDist) paceInput.dataset.targetDist = defaultDist;
  paceInput.placeholder = defaultPace || "min/km";
  row.appendChild(distInput);
  row.appendChild(paceInput);

  const fg = hostEl.querySelector(".field-grid");
  if (fg) {
    fg.appendChild(row);
  } else if (hostEl.classList.contains("var-seg-log-row")) {
    // Behind any extras already added to this same one-off segment.
    let anchor = hostEl;
    while (anchor.nextElementSibling?.classList.contains("extra-interval-row")) {
      anchor = anchor.nextElementSibling;
    }
    anchor.after(row);
  } else {
    hostEl.appendChild(row);
  }
  renumberSectionIntervals(sectionRow);

  const defaultDistanceMeters = defaultDist ? parseDistanceMeters(defaultDist) : null;
  const bounds = defaultPace ? parsePaceBounds(defaultPace, defaultDistanceMeters) : null;
  if (bounds) attachPaceColouring(paceInput, bounds);
  attachIntervalStepper(paceInput, defaultPace || "", defaultDistanceMeters);

  // An extra rep can be logged at a different distance than the block it was
  // added under (e.g. an extra 800m under a 400m block) - re-running the same
  // sweep that coloured every other box picks that up and rescales this one
  // too, instead of leaving it pinned to the block's default distance.
  // Both boxes need it: attachPaceColouring() only ever wires its own
  // input-driven recolouring once (on the very first call, with whatever
  // bounds were current then), so typing in the pace box *after* the
  // distance was edited would otherwise still validate against the stale
  // pre-edit bounds. Re-running the sweep on every keystroke in either box
  // keeps both aimed at the same, current target.
  distInput.addEventListener("input", attachIntervalPaceValidation);
  paceInput.addEventListener("input", attachIntervalPaceValidation);
  return row;
}

// The "+ Pievienot papildus intervālu" button (and addExtraIntervalButton /
// logDialogAddExtraButtons, which built it) was removed 2026-09-04 at the
// owner's request - an unplanned extra rep is now just a line in the free-text
// comment instead of its own row. addExtraIntervalRow() itself stays: an old
// log that already has an extra saved (from before this change) still needs
// somewhere to land when it's reopened - see logDialogFillIntervals below.

function logDialogFillIntervals(sectionEl, intervals, reps) {
  // Three shapes, told apart by punctuation when a saved log is reopened:
  // a planned single value is just the time; an old-style extra is
  // "<distance> <time>" (a space); a block logged as a range is one
  // "<no>-<lidz>" value (a dash - the same range writing already used for
  // target paces, and never producible by a single logged time, so this is
  // unambiguous).
  const isExtra = (v) => typeof v === "string" && v.indexOf(" ") > -1;
  const isRangeValue = (v) => typeof v === "string" && /^[^\s-]+-[^\s-]+$/.test(v);
  const hosts = logDialogHosts(sectionEl);
  let i = 0;

  // Any values left over past what a host's own boxes account for are old
  // extras (or, for the last host, anything at all left over) - materialize a
  // row per value, same as always.
  const fillExtras = (host, last) => {
    const { dist, pace } = logDialogHostDefaults(host, sectionEl);
    while (i < intervals.length && (isExtra(intervals[i]) || last)) {
      const row = addExtraIntervalRow(host, dist, pace);
      const val = intervals[i];
      const extraInp = row.querySelector("[data-log-interval]");
      const spaceIdx = val.indexOf(" ");
      if (spaceIdx > -1 && spaceIdx < val.length - 1) {
        row.querySelector(".log-extra-dist").value = val.substring(0, spaceIdx);
        extraInp.value = val.substring(spaceIdx + 1).trim();
      } else {
        extraInp.value = val;
      }
      i++;
    }
  };

  hosts.forEach((host, hostIdx) => {
    const last = hostIdx === hosts.length - 1;
    const rangeFrom = host.querySelector(".log-range-from");
    const rangeTo = host.querySelector(".log-range-to");

    if (rangeFrom && rangeTo) {
      const val = intervals[i];
      if (isRangeValue(val)) {
        // Already logged with this same "No"/"Līdz" UI - split straight back.
        const dashIdx = val.indexOf("-");
        rangeFrom.value = val.substring(0, dashIdx);
        rangeTo.value = val.substring(dashIdx + 1);
        // The reps box already defaults to the planned count from the HTML
        // itself - only overwrite it when a saved value actually exists.
        const repVal = reps ? reps[i] : "";
        if (repVal) {
          const repsInp = host.querySelector(".log-actual-reps");
          if (repsInp) repsInp.value = repVal;
        }
        i += 1;
      } else {
        // An older entry, logged one split per repetition - take this block's
        // planned share of the list and show the fastest/slowest of whatever
        // was actually typed, so nothing from the old log is lost.
        const { count } = logDialogHostDefaults(host, sectionEl);
        const take = Math.min(count, Math.max(0, intervals.length - i));
        const legacyVals = intervals.slice(i, i + take).filter(Boolean);
        const readable = legacyVals
          .map((v) => { const p = parseAthleteInput(v); return p ? { v, t: p.m * 60 + p.s } : null; })
          .filter(Boolean);
        if (readable.length) {
          rangeFrom.value = readable.reduce((a, b) => (b.t < a.t ? b : a)).v;
          rangeTo.value = readable.reduce((a, b) => (b.t > a.t ? b : a)).v;
        }
        i += take;
      }
      fillExtras(host, last);
      return;
    }

    // A single-repetition block, or a plain field - fill its one box directly.
    const singleInp = host.querySelector("[data-log-interval]");
    if (singleInp && i < intervals.length) {
      singleInp.value = intervals[i];
      i++;
    }
    fillExtras(host, last);
  });
}
// A training the coach gave no length/pulse/pace for has no "Pamatdaļa:" line, so
// the loops below build no row for it and the athlete had nowhere to write how
// long they trained (2026-11-29). When a plan ends up with no row at all, this
// supplies the main-part row with the same boxes the normal rows carry.
// Same section name and classes as a real row, so saving, reopening and the
// card all treat it like one the coach had filled in; there is just no target
// line above it.
function countLogRows(html) {
  return (html.match(/data-log-section="/g) || []).length;
}
function logFallbackMainRowHtml(plan) {
  const st = (plan.title || "").replace(/\s*Koptreniņš\s*$/, "").trim();
  const cardio = isCardioLineType(plan.title);
  const section = cardio ? plan.title : "Pamatdaļa";
  // The VFS / SFS group sessions always run an hour (owner, 2026-11-29), so a
  // "Koptreniņš" with no written length starts at 1h; the athlete can change it.
  const groupSession = /Koptreniņš\s*$/.test(plan.title || "") && (st === "VFS" || st === "SFS");
  const duration = `<label>Garums/ilgums <input class="log-actual-duration"${groupSession ? ' value="1h"' : ""} /></label>`;
  const pulse = `<label>Pulss <input class="log-actual-pulse" /></label>`;
  const pace = `<label>Temps <input class="log-actual-pace" /></label>`;
  let fields, grid = "field-grid";
  if (st === "VFS" || st === "SFS") {
    fields = duration;
  } else if (cardio) {
    fields = duration + pulse;
  } else {
    fields = duration + pulse + pace;
    grid += " field-grid-3";
  }
  return `<div class="log-section-row" data-log-section="${section}">
        <div class="${grid}">${fields}</div>
      </div>`;
}

// Both dialogs are <form method="dialog"> whose only submit button is "Atcelt",
// so Enter (or a phone keyboard's "Go") in any box closed them and threw the
// typing away. Enter now does nothing there.
["logDialog", "editPlanDialog"].forEach((id) => {
  document.getElementById(id)?.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && e.target.tagName === "INPUT") e.preventDefault();
  });
});

// The log dialog also asks before "Atcelt" / Esc discards something typed or
// ticked. Filling it from a saved record fires no events, so merely looking at
// one and closing it asks nothing.
// The log dialog also asks on "Atcelt" and Esc (see keepDialogTyping at the top).
logDialog.querySelector('button[value="cancel"]').addEventListener("click", (e) => {
  if (keepDialogTyping(logDialog)) e.preventDefault();
});
logDialog.addEventListener("cancel", (e) => {
  if (keepDialogTyping(logDialog)) e.preventDefault();
});

function openPlanLogDialog(planId) {
  const plan = plans.find((p) => p.id === planId);
  if (!plan) return;
  delete logDialog.dataset.dirty;
  logDialogDate = plan.date;
  logDialogPlanId = plan.id;
  const existingLog = logEntries.find((l) => l.plan_id === plan.id);
  let html = `<div class="log-main-col">`;
  if (activeRole !== "coach") {
    html += `<label class="field-label">Izpildes datums (ir iespējams mainīt) <input type="date" id="logDatePicker" value="${plan.date}" /></label>`;
    // Preselected with the planned part of the day (or the one already logged),
    // so an execution done as planned needs no click at all.
    html += logTodPickerHtml(loggedTod(existingLog) || plan.time_of_day || "");
  }
  html += `<div class="log-plan-block"><h3>${displayTitle(plan.title)}</h3>`;
  const lines = (plan.details || "").split("\n");
  const rowsBefore = countLogRows(html);
  lines.forEach((line) => {
    if (!line.trim()) return;
    // The athlete isn't asked to log actual warmup/cooldown numbers, a Drill
    // duration, footwear or race-nutrition use, any more (2026-09-04, the
    // coach's call) - all of that already showed on the training card (the
    // checkboxes/fields that produce these lines live there, untouched), and
    // anything unusual goes in the free-text comment below instead. No row
    // is built for these lines at all.
    if (line.startsWith("Iesildīšanās:") || line.startsWith("Atsildīšanās:") || line === "Drill"
      || isStridesLine(line) || isPlyoLine(line) || isRaceNutritionLine(line) || isFootwearDetailLine(line)) return;
    if (isVarIntervalLine(line)) {
      const result = parseSegmentsFromVarLine(line);
      // No section-wide `.log-target` here (unlike the other branches below) -
      // every segment box already carries its own "NxLENGTH(pace)" label right
      // above its fields, so repeating the whole line here duplicated it.
      html += `<div class="log-section-row" data-log-section="Pamatdaļa">`;
      let globalIdx = 0;
      const lapCount = Math.max(1, result.laps);
      // The whole block comes round again on every lap, so each lap gets its
      // own boxes, in the order they are actually run.
      for (let lap = 0; lap < lapCount; lap++) {
        if (lapCount > 1) html += `<div class="var-seg-lap-label">${lap + 1}. aplis</div>`;
        result.segments.forEach((seg) => {
          const count = seg.reps;
          if (count > 1) {
            const ph = isDurationLength(seg.length) ? ' placeholder="temps"' : "";
            html += `<div class="var-seg-log-group">
              <div class="log-target">${count}x${escapeHtml(seg.length)}${seg.pace ? "(" + escapeHtml(seg.pace) + ")" : ""}</div>
              <div class="field-grid field-grid-3">
                <label>No <input class="log-interval-pace var-seg-pace-input log-range-from" data-log-interval="${globalIdx}" data-target-pace="${escapeHtml(seg.pace || "")}" data-target-dist="${escapeHtml(seg.length || "")}"${ph} /></label>
                <label>Līdz <input class="log-interval-pace var-seg-pace-input log-range-to" data-log-interval="${globalIdx}" data-target-pace="${escapeHtml(seg.pace || "")}" data-target-dist="${escapeHtml(seg.length || "")}"${ph} /></label>
                <label>Reizes <input class="log-actual-reps" type="text" inputmode="numeric" value="${count}" /></label>
              </div></div>`;
            globalIdx++;
          } else {
            const label = seg.length + (seg.pace ? " @" + seg.pace : "");
            html += `<div class="var-seg-log-row">
              <span class="var-seg-log-label">${escapeHtml(label)}</span>
              <label>Temps <input class="log-interval-pace var-seg-pace-input" data-log-interval="${globalIdx}" data-target-pace="${escapeHtml(seg.pace || "")}" data-target-dist="${escapeHtml(seg.length || "")}" /></label>
            </div>`;
            globalIdx++;
          }
        });
      }
      html += `</div>`;
    } else {
      // "10-12x300m" is a range, not a fixed count - the coach's real answer
      // once the athlete gets to pick how many they manage. (?:\d+-)? skips
      // the lower end so intervalMatch[1] is always the upper number, same as
      // getPlannedIntervalBlocks()/getPlannedIntervalCount() below.
      let intervalMatch = line.match(/Pamatdaļa:\s*(?:\d+-)?(\d+)x(\S+)/);
      if (intervalMatch) {
        const count = parseInt(intervalMatch[1]);
        const lengthMatch = closeLengthUnitGap(line).match(/(\d+)x([^\s;()]+)/);
        const durationPlaceholder = lengthMatch && isDurationLength(lengthMatch[2]) ? ' placeholder="temps"' : "";
        html += `<div class="log-section-row" data-log-section="Pamatdaļa">
          <div class="log-target">${line}</div>
          <div class="field-grid${count > 1 ? " field-grid-3" : ""}">`;
        if (count > 1) {
          html += `<label>No <input class="log-interval-pace log-range-from" data-log-interval="0"${durationPlaceholder} /></label>
            <label>Līdz <input class="log-interval-pace log-range-to" data-log-interval="0"${durationPlaceholder} /></label>
            <label>Reizes <input class="log-actual-reps" type="text" inputmode="numeric" value="${count}" /></label>`;
        } else {
          html += `<label>1. atkārtojums <input class="log-interval-pace" data-log-interval="0"${durationPlaceholder} /></label>`;
        }
        html += `</div></div>`;
      } else if (line.includes(":")) {
        const st = (plan.title || "").replace(/\s*Koptreniņš\s*$/, "").trim();
        const isSimple = st === "VFS" || st === "SFS";
        if (isSimple) {
          // VFS/SFS is gymnastics/strength work - only a duration is meaningful,
          // matching the coach's builder where pulse/pace are hidden for these.
          html += `<div class="log-section-row" data-log-section="${line.split(":")[0]}">
        <div class="log-target">${line}</div>
        <div class="field-grid">
          <label>Garums/ilgums <input class="log-actual-duration" /></label>
        </div>
      </div>`;
        } else {
        const paceStr = extractPace(line);
      // A written pace can be one reading ("4:32") or a "no-lidz" range
      // ("4:35-4:28", the same dash convention as target paces and interval
      // blocks) - one free-text box, the athlete's choice which they write.
      const paceField = `<label>Temps <input class="log-actual-pace" /></label>`;
      const pulseStr = extractPulse(line);
      html += `<div class="log-section-row" data-log-section="${line.split(":")[0]}">
        <div class="log-target">${line}</div>
        <div class="field-grid field-grid-3">
          <label>Garums/ilgums <input class="log-actual-duration" /></label>
          <label>Pulss <input class="log-actual-pulse" /></label>
          ${paceField}
        </div>
      </div>`;
        }
    } else {
      const sectionName = cardioLineLabel(line) || "Pamatdaļa";
      html += `<div class="log-section-row" data-log-section="${sectionName}">
        <div class="log-target">${line}</div><div class="field-grid">
          <label>Garums/ilgums <input class="log-actual-duration" /></label>
          <label>Pulss <input class="log-actual-pulse" /></label>
        </div>
      </div>`;
    }
    }
  });
  if (countLogRows(html) === rowsBefore) html += logFallbackMainRowHtml(plan);
  html += `</div>`;

  html += `</div>`; // end of .log-main-col
  html += `<div class="dlg-card log-extra-card">`;
  html += getRatingHtml(plan.title, plan.custom_icon);
  html += `<div class="comment-label">Papildus komentāri un piezīmes par treniņa norisi</div><div class="log-comment-wrap"><textarea class="inline-comment" id="logAthleteComment" rows="3"></textarea>`;
  html += logQuestionCheckboxHtml(loggedQuestion(existingLog)) + `</div>`;
  html += logStravaFieldHtml(loggedStrava(existingLog));
  html += `</div>`;
  logFormContent.innerHTML = html;

  if (existingLog?.log_data) {
    existingLog.log_data.forEach((entry) => {
      const sectionEl = logFormContent.querySelector(`[data-log-section="${entry.section}"]`);
      if (!sectionEl) return;
      const durInput = sectionEl.querySelector(".log-actual-duration");
      if (durInput && entry.duration) durInput.value = entry.duration;
      const pulseInput = sectionEl.querySelector(".log-actual-pulse");
      if (pulseInput && entry.pulse) pulseInput.value = entry.pulse;
      const paceInput = sectionEl.querySelector(".log-actual-pace");
      if (paceInput && entry.pace) paceInput.value = entry.pace;
      if (entry.intervals) logDialogFillIntervals(sectionEl, entry.intervals, entry.reps);
    });
  }

  if (existingLog?.feeling) {
    const radio = logFormContent.querySelector(`input[name="trainingRating"][value="${currentFeelingLabel(existingLog.feeling)}"]`);
    if (radio) { radio.checked = true; showFeelingDesc(radio); }
  }

  if (existingLog?.notes) {
    const ta = document.getElementById("logAthleteComment");
    if (ta) ta.value = existingLog.notes;
  }

  attachIntervalPaceValidation();
  const datePicker = document.getElementById("logDatePicker");
  if (datePicker) {
    datePicker.addEventListener("change", () => { logDialogDate = datePicker.value; });
  }
  logDialog.showModal();
  wireLogCommentGrow();
}

// The log dialog's comment box starts at 3 rows and grows with its text.
function wireLogCommentGrow() {
  const ta = document.getElementById("logAthleteComment");
  if (!ta) return;
  ta.addEventListener("input", () => growCommentBox(ta));
  growCommentBox(ta);
}

function openLogDialog(dateStr) {
  delete logDialog.dataset.dirty;
  logDialogDate = dateStr;
  logDialogPlanId = null;
  const existingLog = logEntries.find((l) => l.date === dateStr && !l.plan_id);
  const dayPlans = plans.filter((p) => p.date === dateStr);
  dayPlans.sort((a, b) => (TOD_ORDER[a.time_of_day] ?? 3) - (TOD_ORDER[b.time_of_day] ?? 3));
  if (!dayPlans.length) {
    logFormContent.innerHTML = '<p class="muted">Šajā dienā nav plānotu treniņu.</p>';
    logDialog.showModal();
    return;
  }
  let html = `<div class="log-main-col">`;
  dayPlans.forEach((plan) => {
    html += `<div class="log-plan-block"><h3>${displayTitle(plan.title)}</h3>`;
    const lines = (plan.details || "").split("\n");
    const rowsBefore = countLogRows(html);
    lines.forEach((line) => {
      if (!line.trim()) return;
      // Same as openPlanLogDialog: no warmup/cooldown/Drill/footwear/race-nutrition
      // execution row at all.
      if (line.startsWith("Iesildīšanās:") || line.startsWith("Atsildīšanās:") || line === "Drill"
        || isStridesLine(line) || isPlyoLine(line) || isRaceNutritionLine(line) || isFootwearDetailLine(line)) return;
      if (isVarIntervalLine(line)) {
        const result = parseSegmentsFromVarLine(line);
        // No section-wide `.log-target` here - see openPlanLogDialog.
        html += `<div class="log-section-row" data-log-section="Pamatdaļa">`;
        let globalIdx = 0;
        const lapCount = Math.max(1, result.laps);
        // Same as in openLogDialog: one set of boxes per lap.
        for (let lap = 0; lap < lapCount; lap++) {
          if (lapCount > 1) html += `<div class="var-seg-lap-label">${lap + 1}. aplis</div>`;
          result.segments.forEach((seg) => {
            const count = seg.reps;
            if (count > 1) {
              const ph = isDurationLength(seg.length) ? ' placeholder="temps"' : "";
              html += `<div class="var-seg-log-group">
                <div class="log-target">${count}x${escapeHtml(seg.length)}${seg.pace ? "(" + escapeHtml(seg.pace) + ")" : ""}</div>
                <div class="field-grid field-grid-3">
                  <label>No <input class="log-interval-pace var-seg-pace-input log-range-from" data-log-interval="${globalIdx}" data-target-pace="${escapeHtml(seg.pace || "")}" data-target-dist="${escapeHtml(seg.length || "")}"${ph} /></label>
                  <label>Līdz <input class="log-interval-pace var-seg-pace-input log-range-to" data-log-interval="${globalIdx}" data-target-pace="${escapeHtml(seg.pace || "")}" data-target-dist="${escapeHtml(seg.length || "")}"${ph} /></label>
                  <label>Reizes <input class="log-actual-reps" type="text" inputmode="numeric" value="${count}" /></label>
                </div></div>`;
              globalIdx++;
            } else {
              const label = seg.length + (seg.pace ? " @" + seg.pace : "");
              html += `<div class="var-seg-log-row">
                <span class="var-seg-log-label">${escapeHtml(label)}</span>
                <label>Temps <input class="log-interval-pace var-seg-pace-input" data-log-interval="${globalIdx}" data-target-pace="${escapeHtml(seg.pace || "")}" data-target-dist="${escapeHtml(seg.length || "")}" /></label>
              </div>`;
              globalIdx++;
            }
          });
        }
        html += `</div>`;
      } else {
        // "10-12x300m" is a range, not a fixed count - see openPlanLogDialog.
        let intervalMatch = line.match(/Pamatdaļa:\s*(?:\d+-)?(\d+)x(\S+)/);
        if (intervalMatch) {
          const count = parseInt(intervalMatch[1]);
          const lengthMatch = closeLengthUnitGap(line).match(/(\d+)x([^\s;()]+)/);
          const durationPlaceholder = lengthMatch && isDurationLength(lengthMatch[2]) ? ' placeholder="temps"' : "";
          html += `<div class="log-section-row" data-log-section="Pamatdaļa">
            <div class="log-target">${line}</div>
            <div class="field-grid${count > 1 ? " field-grid-3" : ""}">`;
          if (count > 1) {
            html += `<label>No <input class="log-interval-pace log-range-from" data-log-interval="0"${durationPlaceholder} /></label>
              <label>Līdz <input class="log-interval-pace log-range-to" data-log-interval="0"${durationPlaceholder} /></label>
              <label>Reizes <input class="log-actual-reps" type="text" inputmode="numeric" value="${count}" /></label>`;
          } else {
            html += `<label>1. atkārtojums <input class="log-interval-pace" data-log-interval="0"${durationPlaceholder} /></label>`;
          }
          html += `</div></div>`;
        } else if (line.includes(":")) {
        const st = (plan.title || "").replace(/\s*Koptreniņš\s*$/, "").trim();
        const isSimple = st === "VFS" || st === "SFS";
        if (isSimple) {
          // VFS/SFS is gymnastics/strength work - only a duration is meaningful,
          // matching the coach's builder where pulse/pace are hidden for these.
          html += `<div class="log-section-row" data-log-section="${line.split(":")[0]}">
          <div class="log-target">${line}</div>
          <div class="field-grid">
            <label>Garums/ilgums <input class="log-actual-duration" /></label>
          </div>
        </div>`;
        } else {
        const paceStr = extractPace(line);
      // Same single free-text box as openPlanLogDialog, same dash-range choice.
      const paceField = `<label>Temps <input class="log-actual-pace" /></label>`;
        const pulseStr = extractPulse(line);
        html += `<div class="log-section-row" data-log-section="${line.split(":")[0]}">
          <div class="log-target">${line}</div>
          <div class="field-grid">
            <label>Garums/ilgums <input class="log-actual-duration" /></label>
            <label>Pulss <input class="log-actual-pulse" /></label>
            ${paceField}
          </div>
        </div>`;
        }
      } else {
        html += `<div class="log-section-row">
          <div class="log-target">${line}</div>
        </div>`;
      }
      }
    });
    if (countLogRows(html) === rowsBefore) html += logFallbackMainRowHtml(plan);
    html += `</div>`;
  });

  html += `</div>`; // end of .log-main-col
  html += `<div class="dlg-card log-extra-card">`;
  html += getRatingHtml(dayPlans[0].title, dayPlans[0].custom_icon);
  html += `<div class="comment-label">Papildus komentāri un piezīmes par treniņa norisi</div><div class="log-comment-wrap"><textarea class="inline-comment" id="logAthleteComment" rows="3"></textarea>`;
  html += logQuestionCheckboxHtml(loggedQuestion(existingLog)) + `</div>`;
  html += logStravaFieldHtml(loggedStrava(existingLog));
  html += `</div>`;
  logFormContent.innerHTML = html;

  if (existingLog?.log_data) {
    existingLog.log_data.forEach((entry) => {
      const sectionEl = logFormContent.querySelector(`[data-log-section="${entry.section}"]`);
      if (!sectionEl) return;
      const durInput = sectionEl.querySelector(".log-actual-duration");
      if (durInput && entry.duration) durInput.value = entry.duration;
      const pulseInput = sectionEl.querySelector(".log-actual-pulse");
      if (pulseInput && entry.pulse) pulseInput.value = entry.pulse;
      const paceInput = sectionEl.querySelector(".log-actual-pace");
      if (paceInput && entry.pace) paceInput.value = entry.pace;
      if (entry.intervals) logDialogFillIntervals(sectionEl, entry.intervals, entry.reps);
    });
  }

  if (existingLog?.feeling) {
    const radio = logFormContent.querySelector(`input[name="trainingRating"][value="${currentFeelingLabel(existingLog.feeling)}"]`);
    if (radio) { radio.checked = true; showFeelingDesc(radio); }
  }

  if (existingLog?.notes) {
    const ta = document.getElementById("logAthleteComment");
    if (ta) ta.value = existingLog.notes;
  }

  attachIntervalPaceValidation();
  logDialog.showModal();
  wireLogCommentGrow();
}

function extractDuration(line) {
  const m = line.match(/(\d+)(?:['′]| min|min\b)/);
  return m ? m[1] : "";
}

function extractPulse(line) {
  const m = line.match(/([\d\-]+)sr/);
  return m ? m[1] + "sr" : "";
}

function extractPace(line) {
  if (!line) return "";
  let s = line.trim();
  const parenMatch = s.match(/\(([^)]+)\)/);
  if (parenMatch) return parenMatch[1].trim();
  const paceMatch = s.match(/(\d+:\d+(?:-\d+:\d+)?)\s*\/?\s*km/);
  if (paceMatch) return paceMatch[1];
  const secMatch = s.match(/(\d+(?:-\d+)?)\s*(?:sek|sec|s)\b/);
  if (secMatch) return secMatch[1] + "sec";
  const rangeMatch = s.match(/(\d+:\d+-\d+:\d+)/);
  if (rangeMatch) return rangeMatch[1];
  const singleMatch = s.match(/(\d+:\d{2})\b/);
  if (singleMatch) return singleMatch[1];
  return "";
}

function getPlannedMainPartSummary(details) {
  if (!details) return "";
  const lines = details.split("\n");
  for (const line of lines) {
    if (!line.includes("Pamatdaļa:")) continue;
    if (isVarIntervalLine(line)) {
      const { segments, laps } = parseSegmentsFromVarLine(line);
      // "1x400m" is noise - a segment run once is just its length.
      const summary = segments.map(s => (s.reps > 1 ? `${s.reps}x${s.length}` : s.length)).join(" + ");
      return laps > 1 ? `${summary} × ${laps}` : summary;
    }
    const m = line.match(/Pamatdaļa:\s*(?:\d+-)?(\d+)x(\S+)/);
    if (m) return `${m[1]}x${m[2]}`;
  }
  return "";
}

function getPlannedIntervalCount(details) {
  if (!details) return 0;
  let count = 0;
  const lines = details.split("\n");
  lines.forEach(line => {
    if (!line.trim()) return;
    if (isVarIntervalLine(line)) {
      const result = parseSegmentsFromVarLine(line);
      // Per line, so the lap count cannot multiply what an earlier line added.
      let lineCount = 0;
      result.segments.forEach(seg => { lineCount += seg.reps; });
      count += lineCount * Math.max(1, result.laps);
      return;
    }
    const m = line.match(/Pamatdaļa:\s*(?:\d+-)?(\d+)x(\S+)/);
    if (m) count += parseInt(m[1]);
  });
  return count;
}
// #endregion

// #region Interval box stepping and pace/pulse coloring
// Every log box that corresponds to a planned interval has two things:
// coloring (green/yellow/red - how close the entered value is to the
// planned pace/pulse) and ▲/▼ stepper buttons (see CLAUDE.md "Interval time
// boxes step themselves"). Both are based on the same "target" value
// (parsePaceBounds), so they can never disagree with each other.
function secToPace(totalSec) {
  if (totalSec < 0) totalSec = 0;
  return { m: Math.floor(totalSec / 60), s: totalSec % 60 };
}
function parsePaceBounds(paceStr, distanceMeters) {
  if (!paceStr) return null;
  let s = paceStr.trim().replace(/\s*\/\s*km\s*$/i, "").replace(/\s*(sek|sec|s)\s*$/i, "").trim();
  let minTotal, maxTotal;
  let isClock = false;
  if (s.includes(":")) {
    // Written as minutes:seconds, this is a pace per kilometre ("4:45" on a
    // 500m repeat), and the box keeps that same pace-per-km format: the
    // athlete types, steps and sees 4:45, not the 2:23 the repeat would take
    // (changed 2026-12-06). Logs saved before that hold the repeat time, so
    // the scaled bounds ride along as `alt` and getPaceColor() judges a value
    // against whichever of the two it is nearer to.
    isClock = true;
    const range = s.match(/^(\d+):(\d+)-(\d+):(\d+)$/);
    if (range) {
      minTotal = +range[1] * 60 + +range[2];
      maxTotal = +range[3] * 60 + +range[4];
    } else {
      const single = s.match(/^(\d+):(\d+)$/);
      if (single) minTotal = maxTotal = +single[1] * 60 + +single[2];
    }
  } else {
    const range = s.match(/^(\d+(?:\.\d+)?)-(\d+(?:\.\d+)?)$/);
    if (range) {
      minTotal = +range[1];
      maxTotal = +range[2];
    } else {
      const single = s.match(/^(\d+(?:\.\d+)?)$/);
      if (single) minTotal = maxTotal = +single[1];
    }
  }
  if (minTotal === undefined) return null;
  const build = (lo, hi) => {
    const center = (lo + hi) / 2;
    const warnOff = Math.max(1, Math.round(center * 0.03), Math.ceil((hi - lo) / 2));
    let greenMin, greenMax;
    if (lo !== hi) {
      greenMin = lo;
      greenMax = hi;
    } else {
      const greenOff = Math.max(1, Math.round(center * 0.015));
      greenMin = center - greenOff;
      greenMax = center + greenOff;
    }
    return {
      min: secToPace(Math.max(0, greenMin)),
      max: secToPace(Math.max(0, greenMax)),
      warnBelow: secToPace(Math.max(0, center - warnOff)),
      warnAbove: secToPace(center + warnOff),
      isRange: lo !== hi
    };
  };
  const result = build(minTotal, maxTotal);
  if (isClock && distanceMeters > 0 && distanceMeters !== 1000) {
    const scale = distanceMeters / 1000;
    result.alt = build(minTotal * scale, maxTotal * scale);
  }
  return result;
}
function paceLt(a, b) {
  return (a.m * 60 + a.s) < (b.m * 60 + b.s);
}
function parseAthleteInput(str) {
  if (!str) return null;
  let s = str.trim().replace(/\s*\/\s*km\s*$/i, "").replace(/\s*(sek|sec|s)\s*$/i, "").trim();
  const mmss = s.match(/^(\d+):(\d+(?:\.\d+)?)$/);
  if (mmss) return { m: +mmss[1], s: +mmss[2] };
  const num = s.match(/^(\d+(?:\.\d+)?)$/);
  if (num) return { m: 0, s: +num[1] };
  return null;
}
function getPaceColor(athlete, bounds) {
  if (!athlete || !bounds) return "";
  if (bounds.alt) {
    const mid = (b) => (b.warnBelow.m * 60 + b.warnBelow.s + b.warnAbove.m * 60 + b.warnAbove.s) / 2;
    const a = athlete.m * 60 + athlete.s;
    if (Math.abs(a - mid(bounds.alt)) < Math.abs(a - mid(bounds))) bounds = bounds.alt;
  }
  if (paceLt(athlete, bounds.warnBelow)) return "fast";
  if (paceLt(bounds.warnAbove, athlete)) return "slow";
  if (!paceLt(athlete, bounds.min) && !paceLt(bounds.max, athlete)) return "good";
  return "warn";
}
function buildPaceBoundsMap(planDetails) {
  const map = {};
  if (!planDetails) return map;
  planDetails.split("\n").forEach((line) => {
    const idx = line.indexOf(":");
    if (idx === -1) return;
    const section = line.slice(0, idx).trim();
    if (isVarIntervalLine(line)) {
      const varBounds = parseVarIntervalPaceBounds(line);
      const firstKey = Object.keys(varBounds)[0];
      if (firstKey) {
        map[section] = varBounds[firstKey];
      }
      Object.assign(map, varBounds);
    } else {
      const paceStr = extractPace(line);
      if (paceStr) {
        // A plain (non-var) interval line has one rep length for the whole
        // line - "10x400m(4:00-4:05)" - so the same distance applies to
        // every box under this section.
        const lengthMatch = closeLengthUnitGap(line).match(/(\d+)x([^\s;()]+)/);
        const distanceMeters = lengthMatch ? parseDistanceMeters(lengthMatch[2]) : null;
        const bounds = parsePaceBounds(paceStr, distanceMeters);
        if (bounds) map[section] = bounds;
      }
    }
  });
  return map;
}
// Colours one box against the pace it is actually meant to hit. Safe to call
// twice on the same box - an extra interval row wires itself up when it is
// created, and attachIntervalPaceValidation() then sweeps the whole form once
// the saved values are in, which is what colours them on opening.
function attachPaceColouring(inp, bounds) {
  function validate() {
    const v = parseAthleteInput(inp.value);
    inp.classList.remove("pace-fast", "pace-good", "pace-slow", "pace-warn");
    if (!v) return;
    const c = getPaceColor(v, bounds);
    if (c) inp.classList.add("pace-" + c);
  }
  if (inp.dataset.paceWired !== "1") {
    inp.dataset.paceWired = "1";
    inp.addEventListener("input", validate);
  }
  validate();
}

// A single box can't show two different colours on two different parts of
// what's typed into it, so a written range is judged as a whole: whichever
// end sits furthest from "good" decides the colour, so a range that drifts
// outside the target on either side gets flagged rather than averaged away.
function getPaceRangeColor(fromP, toP, bounds) {
  const fromC = fromP ? getPaceColor(fromP, bounds) : "";
  const toC = toP ? getPaceColor(toP, bounds) : "";
  if (!fromC) return toC;
  if (!toC) return fromC;
  const rank = { good: 0, warn: 1, slow: 2, fast: 2 };
  return rank[fromC] >= rank[toC] ? fromC : toC;
}

// "Temps" is one free-text box where the athlete writes
// either a single reading ("4:32") or a "no-lidz" range ("4:35-4:28", the
// same dash convention as target paces) - whichever shape it reads as,
// colour accordingly, on every keystroke.
function attachAveragePaceColouring(inp, bounds) {
  function validate() {
    inp.classList.remove("pace-fast", "pace-good", "pace-slow", "pace-warn");
    if (!bounds) return;
    const v = inp.value.trim();
    const rangeMatch = v.match(/^([^\s-]+)-([^\s-]+)$/);
    let c = "";
    if (rangeMatch) {
      c = getPaceRangeColor(parseAthleteInput(rangeMatch[1]), parseAthleteInput(rangeMatch[2]), bounds);
    } else {
      const p = parseAthleteInput(v);
      c = p ? getPaceColor(p, bounds) : "";
    }
    if (c) inp.classList.add("pace-" + c);
  }
  if (inp.dataset.avgPaceWired !== "1") {
    inp.dataset.avgPaceWired = "1";
    inp.addEventListener("input", validate);
  }
  validate();
}

// One interval session is 20+ boxes filled in by hand on a phone, all within a
// second of each other, so every interval box gets its own up/down arrows.
const INTERVAL_STEP_SECONDS = 0.2;

// The middle of the planned range, in seconds. parsePaceBounds() centres its
// green band on that value in both cases - a range keeps its own ends, a single
// number gets a band around itself - so averaging the two ends gives the middle
// either way. null when nothing usable was written.
function intervalTargetMiddle(targetStr, distanceMeters) {
  const b = targetStr ? parsePaceBounds(targetStr, distanceMeters) : null;
  if (!b) return null;
  return ((b.min.m * 60 + b.min.s) + (b.max.m * 60 + b.max.s)) / 2;
}

// One decimal place of precision, formatted as "m:ss" or "m:ss.s" - shared by
// the stepper and by averageIntervalTime() so the two can never format the
// same value two different ways. Not snapped to the 0.5s step grid: a step
// moves an existing value by 0.5s regardless of what it started from, and an
// average of two 0.5s-apart values can land exactly between two grid points
// (e.g. 3:47.5 and 3:48 average to 3:47.75, which reads better as "3:47.8"
// than rounded away to one or the other).
function formatClockSeconds(totalSec) {
  if (totalSec < 0) totalSec = 0;
  const t = Math.round(totalSec * 10) / 10;
  const m = Math.floor(t / 60);
  // Rounded again, or float subtraction leaves 47.699999999999996.
  const secs = Math.round((t - m * 60) * 10) / 10;
  const secStr = Number.isInteger(secs) ? String(secs).padStart(2, "0") : secs.toFixed(1).padStart(4, "0");
  return m + ":" + secStr;
}

function formatIntervalStep(totalSec, useClock) {
  if (totalSec < 0) totalSec = 0;
  if (useClock) return formatClockSeconds(totalSec);
  // Rounded, or 73 + 0.2 + 0.2 comes out as 73.39999999999999.
  return (Math.round(totalSec * 10) / 10).toFixed(1);
}

// Typing a pace like "3:06/km" into an interval box - the number a watch
// reports when a manual stop landed a bit long or short of the planned
// distance - converts it into the time that distance would actually take.
// Reuses intervalTargetMiddle()/parsePaceBounds() for the scaling, the same
// pace-to-time math already used to draw the green target zone, so there is
// no second conversion formula to keep in sync. A plain time, with no "/km",
// returns null and is left untouched.
function resolvePaceKmEntry(rawValue, distanceMeters) {
  if (!distanceMeters) return null;
  const m = rawValue.trim().match(/^(\d+:\d+)\s*\/?\s*km$/i);
  if (!m) return null;
  return intervalTargetMiddle(m[1], distanceMeters);
}

// Wraps one interval box in its own little up/down stepper. The first press on
// an empty box drops in the exact middle of the planned range - deliberately
// nothing is shown before that, so the box still reads as empty and can be
// typed into by hand.
function attachIntervalStepper(inp, targetStr, distanceMeters) {
  if (inp.dataset.stepWired === "1") return;
  inp.dataset.stepWired = "1";

  function step(dir) {
    // Read live rather than close over the values from when this was wired -
    // an extra interval row's distance box can be edited afterwards, and
    // attachIntervalPaceValidation() keeps dataset.targetDist in step with it.
    const liveTarget = inp.dataset.targetPace || targetStr;
    const liveDistance = inp.dataset.targetDist ? parseDistanceMeters(inp.dataset.targetDist) : distanceMeters;
    // A target written as minutes:seconds (3:20-3:25 for 1000m intervals) steps
    // by half a second too, same as the bare-seconds boxes - written as "3:20.5".
    const useClock = !!liveTarget && liveTarget.indexOf(":") > -1;
    const stepBy = useClock ? 1 : INTERVAL_STEP_SECONDS;
    const middle = intervalTargetMiddle(liveTarget, liveDistance);

    const cur = parseAthleteInput(inp.value);
    let total;
    if (cur) {
      total = cur.m * 60 + cur.s + dir * stepBy;
    } else if (inp.value.trim()) {
      return; // Something unreadable is typed in there - don't overwrite it.
    } else if (parseAthleteInput(inp.placeholder)) {
      // The faint hint in the empty box ("32") is the starting value, so the
      // first press moves from it by one step (32 -> 32.2), not to the middle.
      const ph = parseAthleteInput(inp.placeholder);
      total = ph.m * 60 + ph.s + dir * stepBy;
    } else if (middle !== null) {
      total = middle; // First press starts at the middle itself, not middle ± step.
    } else {
      return; // No pace planned, nothing typed - nothing to step from yet.
    }
    inp.value = formatIntervalStep(total, useClock);
    // Same event typing fires, so the pace colouring updates immediately.
    inp.dispatchEvent(new Event("input", { bubbles: true }));
  }

  const wrap = document.createElement("span");
  wrap.className = "int-step-wrap";
  inp.parentNode.insertBefore(wrap, inp);
  wrap.appendChild(inp);

  const btns = document.createElement("span");
  btns.className = "int-step-btns";
  // Down first, so left is less and right is more.
  [["down", "▼", -1], ["up", "▲", 1]].forEach(([name, glyph, dir]) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "int-step-btn int-step-" + name;
    btn.textContent = glyph;
    btn.tabIndex = -1; // Tabbing runs box to box, not through 40 arrows.
    btn.setAttribute("aria-label", name === "up" ? "Palielināt" : "Samazināt");
    // Keeps the caret in the box, so clicking and typing can be mixed.
    btn.addEventListener("mousedown", (e) => e.preventDefault());
    btn.addEventListener("click", () => step(dir));
    btns.appendChild(btn);
  });
  wrap.appendChild(btns);

  inp.addEventListener("keydown", (e) => {
    if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
    e.preventDefault();
    step(e.key === "ArrowUp" ? 1 : -1);
  });

  // Leaving the box after typing a "3:06/km"-style pace converts it to the
  // time this box's own distance would take, same live-read distance/target
  // as step() above.
  inp.addEventListener("blur", () => {
    const liveDistance = inp.dataset.targetDist ? parseDistanceMeters(inp.dataset.targetDist) : distanceMeters;
    const liveTarget = inp.dataset.targetPace || targetStr;
    const useClock = !!liveTarget && liveTarget.indexOf(":") > -1;
    if (useClock) {
      // The box is in pace per km already: "4:45/km" just loses its suffix.
      const same = inp.value.trim().match(/^(\d+:\d+(?:\.\d+)?)\s*\/?\s*km$/i);
      if (same) inp.value = same[1];
      return;
    }
    const totalSec = resolvePaceKmEntry(inp.value, liveDistance);
    if (totalSec === null) return;
    inp.value = formatIntervalStep(totalSec, useClock);
    inp.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function attachIntervalPaceValidation() {
  document.querySelectorAll("[data-log-section]").forEach((sectionEl) => {
    const targetLine = sectionEl.querySelector(".log-target")?.textContent || "";
    const paceStr = extractPace(targetLine);
    // A plain interval line has one rep length for the whole section
    // ("10x400m(...)"). A non-interval line (a whole-run average pace field)
    // never matches this, so distanceMeters stays null there and the pace
    // passes through unscaled, same as before this existed.
    const lengthMatch = closeLengthUnitGap(targetLine).match(/(\d+)x([^\s;()]+)/);
    const sectionDistanceMeters = lengthMatch ? parseDistanceMeters(lengthMatch[2]) : null;
    const sectionBounds = paceStr ? parsePaceBounds(paceStr, sectionDistanceMeters) : null;

    sectionEl.querySelectorAll("[data-log-interval]").forEach((inp) => {
      // A variable-interval session has a different target pace per block, but
      // the section's line only carries the first one - reading the pace off
      // that line judged the 200m times against the 400m target, so they were
      // coloured wrong until the card was saved and re-rendered. Each box now
      // carries its own target, and its own rep length for the same reason.
      const own = inp.dataset.targetPace;
      // An extra row lets the athlete type their own distance, which can
      // differ from whatever this box was created with - that live value
      // wins over the dataset default, and is written back into the dataset
      // so the stepper (wired once, read live) picks it up too.
      const extraDist = inp.closest(".extra-interval-row")?.querySelector(".log-extra-dist")?.value.trim();
      if (extraDist) inp.dataset.targetDist = extraDist;
      const ownDistanceMeters = inp.dataset.targetDist ? parseDistanceMeters(inp.dataset.targetDist) : sectionDistanceMeters;
      const bounds = own ? parsePaceBounds(own, ownDistanceMeters) : sectionBounds;
      // The planned value as a faint hint in the empty box ("32-35" gives "32"
      // in No and "35" in Līdz) - it is only a placeholder, the box stays empty.
      const hintTarget = (own || paceStr || "").replace(/\s*\/\s*km\s*$/i, "").replace(/\s*(sek|sec|s)\s*$/i, "").trim();
      if (hintTarget && !inp.placeholder) {
        const parts = hintTarget.match(/^(\d+(?::\d+)?(?:\.\d+)?)\s*-\s*(\d+(?::\d+)?(?:\.\d+)?)$/);
        if (parts && inp.classList.contains("log-range-from")) inp.placeholder = parts[1];
        else if (parts && inp.classList.contains("log-range-to")) inp.placeholder = parts[2];
        else inp.placeholder = hintTarget;
      }
      if (bounds) attachPaceColouring(inp, bounds);
      // Same resolved target, so the arrows start from the value the box is
      // coloured against.
      attachIntervalStepper(inp, own || paceStr || "", ownDistanceMeters);
    });

    const paceInp = sectionEl.querySelector(".log-actual-pace");
    if (paceInp && sectionBounds) attachAveragePaceColouring(paceInp, sectionBounds);
  });
}
// #endregion

