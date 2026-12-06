# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

"Toma Komasa Sportistu Portāls" — a training-plan web app for a coach and their athletes, deployed at `tksportisti.netlify.app`. Vanilla HTML/CSS/JS, no build step, no bundler, no framework, no test runner. Backend is Supabase (Postgres + Auth + Edge Functions).

It replaces a Google Sheets workflow the coach previously used to plan training for ~20-25 athletes, which was hard to track and not user-friendly. The goal is to make the coach-athlete relationship more transparent and efficient: let the coach build precise, individualized training plans quickly (athletes have very different fitness levels) and let athletes follow their plan easily. Favor changes that reduce clicks/time for the coach's day-to-day planning flow and keep per-athlete data clearly distinguished — that's the app's core value over the spreadsheet it replaced.

The project owner is not a programmer and cannot review JavaScript diffs themselves — they rely on Claude to self-verify correctness and to explain changes in plain, non-technical language (in Latvian). This is their first project working with any code agent, so err on the side of caution, small steps, and clear explanations over assumed technical fluency.

**Plan Mode output must stay short and non-technical.** No large code blocks, no quoted diffs, no long multi-paragraph "Context" essays. Describe what will change in a few plain-language sentences (what the user will see/notice), not how it will be implemented internally.

## Commands

There is no package.json, npm, linter, formatter, or CI. The only "command" is opening the app:

```bash
xdg-open index.html
```

Because the app calls Supabase directly from the browser (see `auth.js`), opening `index.html` as a local file works against the live Supabase project — there is no local/mock backend. A test account ("Testa Sportists") exists and is safe to use for testing writes; use it rather than a real athlete's account.

## Architecture

Flat files, loaded in this order from `index.html`:

1. **`auth.js`** — Supabase client init, login/logout, password change. Defines `currentUser`, `currentProfile`, `isCoach()`, `showApp()`/`showAuth()`.
2. **`db.js`** — all Supabase queries (one thin async function per table operation, e.g. `getPlans`, `insertPlan`, `updateRestriction`). This is the only file that talks to `supabase.from(...)` — treat it as the data-access layer and add new queries here rather than inlining `supabase.from()` calls in `app.js`.
3. **`panels/*.js`** — feature areas extracted out of `app.js` (see "Splitting `app.js` into smaller files" below), e.g. `panels/self-tests.js`, `panels/polar-tests.js`, `panels/health-journal.js`, `panels/lab-tests.js`, `panels/restrictions.js`, `panels/races.js`, `panels/profile.js`, `panels/stats.js`, `panels/interval-history.js`, `panels/diary.js`, `panels/records.js`, `panels/admin.js`. Each still uses the same shared global scope as `app.js` (plain `<script>` tags, no modules/imports) — they just physically separate one panel's state + render + event-wiring code into its own file. **These must load before `app.js`**, because `app.js` contains the top-level "is someone already logged in?" check that can call these panels' `render*()` functions almost immediately; if `app.js` loaded first, a fast-resolving session check could try to call a not-yet-defined function.
4. **`app.js`** (~5800 lines and shrinking) — everything not yet extracted into `panels/`: global mutable state (`let athletes = []`, `plans`, `templates`, `restrictions`, `weeklyTrend`, etc. declared at the top), all rendering (`render*` functions that rebuild DOM from state), and all event wiring. No components, no virtual DOM — state mutation is followed by manually calling the relevant `render*()` function.
5. **`styles.css`** — all styles, using CSS custom properties for the design system.

`index.html` is the entrypoint: static DOM shell for both the `#authView` and `#appView` (all panels/sections/dialogs are pre-declared in HTML and toggled via `hidden`), plus the `<script>` tags loading the Supabase JS SDK, then `db.js`, `auth.js`, any `panels/*.js` files, then `app.js` last.

### Data flow pattern

Global arrays in `app.js` (`plans`, `templates`, `athletes`, `restrictions`, `dayNotes`, `logEntries`, etc.) are the in-memory cache of Supabase tables, scoped to the currently selected athlete/week/month. The typical flow for a feature is:

- a `db.js` function fetches/mutates rows in Supabase
- the caller in `app.js` reassigns the relevant global array
- the caller then invokes the matching `render*()` function to redraw that section

`loadAllData()` / `loadNonTemplateData()` / `loadWeekOverviewPlanData()` in `app.js` are the main data-loading entry points, called on login and when the selected athlete/week/view changes.

### Roles

Two roles: `coach` and `athlete` (`currentProfile.role`, checked via `isCoach()`). The coach manages multiple athletes (selects one via the athlete dropdown, sees an admin panel for creating/deleting athlete accounts). An athlete sees only their own data. Many `render*` functions branch on `isCoach()` to show/hide coach-only controls.

### Supabase backend

- `auth.js` connects to a fixed Supabase project (URL + anon key hardcoded). Auth uses synthetic emails (`username@skmitauer.app`) with `localStorage`/`sessionStorage` swapped based on a "remember me" checkbox.
- `supabase/functions/` holds three Deno Edge Functions requiring the caller to be an authenticated coach: `create-user`, `delete-user`, `reset-password`. These exist because creating/deleting Supabase Auth users needs the service-role key, which must never reach the browser.
- Core tables referenced from `db.js`: `profiles`, `plans`, `templates`, `races`, `records`, `log_entries`, `weekly_summaries`, `day_notes`, `restrictions`, `diary_entries`, `self_tests`, `polar_tests`, `health_entries`, `lab_tests`, `week_block_types`.

### A training's `details` string is positional — treat it as a record, not prose

`plans.details` / `templates.details` is a newline-separated block written by `getGeneratedTraining()` in `app.js` (`Iesildīšanās: …`, optional `Drill`, `Pamatdaļa: …`, `• Apavi: …`, `Atsildīšanās: …`), and each `Label: …` line is **semicolon-separated fields in a fixed order**: warmup/cooldown are `duration; pulse; extra`, a plain main part is `duration; pulse; pace`, an interval main part is `NxLENGTH (pace); caur REST`. `loadTemplateToForm()` and `parsePlanToForm()` read those fields **by position**, so anything that rewrites a details string must keep the slots aligned — dropping a middle field shifts every field after it into the wrong input box. Where a middle field has to go away, leave the slot empty (`15min; ; ar Drills`) and trim only trailing empties; clean the `"; ;"` up for display, not in the stored string. `normalizeTrainingDetails()` (the "Biežāk lietotie" feature) is the worked example.

`loadTemplateToForm()`'s main-part branch was fixed to do exactly this on 2026-08-02: it used to sniff the line with regexes (`/^(\d+)\s*(?:['′]|min)/`), which silently dropped every duration that was not minutes — `10 km`, `2h`, `20–26km`, `Koptrenins` — and read `90-120 min` as a pulse range with no duration at all. Warmup and cooldown always split on `;`; the main part now does too.

Related: the parenthetical on an interval line is the **pace** and only the pace — `caur 2min` is rest and always stays. When no pace is written, the line reads `Pamatdaļa: 6x400m; caur 2min`, which is why the length is matched with `/(\d+)x([^\s;()]+)/`; the older `(\d+)x(\S+)` swallowed the `;` and loaded the length as `"400m;"`.

### A variable-interval main part has two independent counts

`Pamatdaļa: 6x400m(76-76s) caur 1.5 + 4x200m(32-33) caur 1.5 × 3; caur blokiem 3min` — the `Nx` on each segment is **Reizes** (how many times that segment runs in one pass), the `× N` at the end is **Apļi** (how many times the whole block comes round), and `caur blokiem` is the rest between laps. `parseSegmentsFromVarLine()` / `buildVarIntervalMain()` in `app.js` are the only two places that know this.

Until 2026-08-05 the two could not coexist. `buildVarIntervalMain` dropped the lap count outright whenever any segment had reps > 1, and `syncVarLapsState()` therefore **disabled** the "Apļi" input and forced it to 1 — which, since a real interval session always has reps > 1, meant the field could never be used at all. That function is gone; laps and reps are now written and read side by side.

The same code had a silent data bug: an ungrouped line (`400m + 200m × 3`, i.e. 400,200,400,200,400,200) was parsed by copying the lap count onto **every segment's reps**, so reopening and saving it rewrote the training as `3x400m + 3x200m` — 400,400,400,200,200,200, a different session. `reps` now always comes from the segment's own `Nx` and nothing else.

**In the log dialog each block is its own thing** (fixed 2026-08-05). Two bugs came from code that read the *section* rather than the block:

- `attachIntervalPaceValidation()` took the first `.log-target` in the section — the whole `Pamatdaļa:` line — and `extractPace()` returns its **first** parenthetical, so every box in the session was coloured against the 400m target and the 200m times came out wrong until the card was saved and re-rendered (the card itself uses `buildPaceBoundsMap`, which is per segment and was always right). Each interval input now carries `data-target-pace` from its own segment and the validator prefers it.
- `logDialogAddExtraButtons()` inserted its button after `row.querySelector('.field-grid')` — the **first** one — so "+ Pievienot papildus intervālu" only ever appeared under the first block and added there. There is now one button per `.var-seg-log-group`, and `logDialogFillIntervals()` walks the saved list block by block so a reopened log puts each extra back under the block it was added to. An extra is stored as `"<distance> <time>"` and a planned one as just the time; that space is the only thing telling them apart, and both the save and the fill go by **document order**, not by the `data-log-interval` number.

Downstream, the total is always `reps × laps`: `getPlannedIntervalBlocks()` repeats the segment pattern once per lap (`6x400m + 4x200m × 3` → `[6,4,6,4,6,4]`), `getPlannedIntervalCount()` multiplies per line, and both log-dialog builders wrap their segment loop in a lap loop with a `.var-seg-lap-label` heading, so `data-log-interval` still runs 0..n-1 unbroken across laps. The `isGrouped` flag the parser used to return is gone — every caller had been using it to decide whether `reps` could be trusted.

### Interval time boxes step themselves

**Update 2026-12-06: a `mm:ss` target is pace per km and the box stays in pace per km.** `parsePaceBounds()` no longer scales it to the repeat length (`8x500m (4:45)` shows/steps/saves `4:45`, not `2:23`); the scaled bounds ride along as `bounds.alt` and `getPaceColor()` judges a value against whichever is nearer, so logs saved earlier as repeat times keep their colour. A bare-seconds target (`30-32`) is unchanged, and `"3:06/km"` typed into such a box still converts to repeat time on blur; in a pace box it just loses the `/km`. Anything below that says the middle/step is a repeat time for a `mm:ss` target is out of date.

Every `[data-log-interval]` box carries its own ▲/▼ arrows (`attachIntervalStepper()`, added 2026-08-05) — one session is 20+ near-identical numbers typed by hand on a phone.

- **The first press on an empty box drops in the exact middle of that box's planned range**, and only then. Nothing is shown before the athlete asks for it — that was the owner's explicit condition, so the box still reads as empty and can be typed into. Not a placeholder either.
- **The middle comes from `parsePaceBounds()`, not from a second parser.** That function centres its green band on the same value in both cases — a range keeps its own ends, a bare number gets a band around itself — so averaging `bounds.min` and `bounds.max` gives the middle either way.
- **The step is 0.2s, except on a `mm:ss` target (`3:20-3:25`), where it is 1s** and the value is written back in the same notation. A tenth of a second cannot be written as `mm:ss`.
- **It is wired in `attachIntervalPaceValidation()` off the same resolved target as the colouring** (`inp.dataset.targetPace || extractPace(section line)`), which is what makes a 200m box start from the 200m middle rather than the 400m one, in every lap, in both log-dialog builders. `addExtraIntervalRow()` wires its own box the same way. Don't add a third place that guesses the target.
- **Stepping dispatches a real `input` event** so the pace colouring updates immediately. Safe here because the colouring listener only sets classes; do not copy this into the HR-zones panel, where two handlers write each other's `.value`.
- Guards worth keeping: an unreadable value already in the box is left alone rather than replaced, and a box with no planned pace does nothing until something is typed. `dataset.stepWired` makes the wiring idempotent — `attachIntervalPaceValidation()` sweeps rows that `logDialogFillIntervals()` already created.
- The arrows sit inside the box (`.int-step-wrap`, the same construction as `.pw-toggle` in a password field) and are transparent, so the box's pace colour still shows through.
- **They are side by side (▼ left, ▲ right), not stacked** (changed 2026-08-05 at the owner's request): stacked, each arrow got half the box height (~24×17px), which is not a reliable thumb target on a phone. Across, each is 30×30 with a 6px gap between them, so a near miss lands on nothing rather than on the wrong arrow. That costs 76px of the box's width, which is why `#logFormContent .field-grid > .extra-interval-row` spans `1 / -1`: an extra interval carries a distance box *as well as* a time box, and left in one column of the `auto auto` grid it made that column wide and squeezed the opposite one to ~90px — about 8px of room for the number. The span was chosen over `:has()` or a blanket `1fr 1fr` so the single-input rows (Drill, warmup) keep their current widths.

**`parsePlanToForm()` (the "Rediģēt treniņu" dialog) had the same two bugs plus a worse one, all fixed 2026-08-02.** It seeded every input with a hardcoded example (`"45 min"`, `"145-155"`, `"4:15/km"`, `"600 m"`, `"6"`, `"3:45/km"`, `"2 min"`, `"15 min"`, `"130-145"`, `"120-135"`) and then only overwrote the fields the plan happened to mention. So editing `Pamatdaļa: 60 min; 120-130` showed a pace of `4:15/km` that was never in the plan — and because the preview and the save build the details string from the inputs, **saving wrote that invented pace into the training**. Rules now:

- Every field is cleared to `""` first, then filled from the plan; the `value="…"` attributes were stripped from the eleven `ep*` inputs in `index.html` too (the new-training builder never had them — the edit dialog was the odd one out).
- Warmup, cooldown and the main part all read by position via `splitDetailFields()`, matching `loadTemplateToForm`. Don't reintroduce `if (m[2]) …`-style guarded assignment here: a guard means "keep whatever was in the box", which is exactly the bug.
- The interval branch clears pace and rest when the line has neither, and uses the `/^(\d+)x([^\s;()]+)/` length matcher rather than the old `([\d.\s]+\s*\w+)`.

### "Sacensību uzturs" is only offered for the hard sessions

The checkbox shows for both interval kinds, long runs and tempo runs and nowhere else (owner's call 2026-11-15; before that it showed for every type). `supportsRaceNutrition()` in `app.js` decides, in both the builder (`renderCustomBuilder`) and the edit dialog (`renderEditPlanBuilder`, whose row used to be always visible). **A row that is already ticked stays visible whatever the type** - an older easy-run plan or template that carries the "✓ Sacensību uzturs" line must still be untickable; hiding it and clearing it would silently drop the line on the next save. Picking a type in the builder clears the box first (`clearCustomBuilderFields()`), so a ticked box does not follow the coach to a type that has no use for it.

### "Cita veida treniņš" needs a name (2026-11-15)

With the Nosaukums box empty the builder used to fall back to the generic title "Cita veida treniņš", so coaches typed the real name ("Latvijas Kontūras skrējiens") into the comment instead - and such a training also has no fields for the athlete to log. `requireOtherRunName()` in `app.js` now blocks adding to a day, saving a template, updating one, "Piemērot vairākiem sportistiem" and the edit dialog's save until the name is filled in: an alert, the box turns red (`input.needs-value`) and takes focus. The red clears on the first keystroke. Plans already saved with the generic title are untouched; they only meet the rule if someone opens ✏️ on one and saves it.

### The athlete says which part of the day a planned training was really done in

The log dialog (`openPlanLogDialog()`, athlete only) has a "Kurā dienas daļā izpildīji?" radio group (`logTodPickerHtml()`, `name="logTod"`) under the date, preselected with the plan's `time_of_day` (or the one already logged). Added 2026-11-15: before it, an athlete who did the morning run in the evening could only say so in the comment.

- **Stored as `tod` on the log's section objects** (`log_data[].tod`, written by `saveLogBtn`) - no new column (the owner cannot run migrations) and no extra marker section, because every reader that walks `log_data` ignores an unknown field but would trip over an unknown *section*. `loggedTod(log)` reads it.
- **A plan with no main-part line now gets a fallback row** (2026-11-29, owner): a training the coach gave no length/pulse/pace ("VFS Koptreniņš" with empty details) used to build no row, so the athlete had nowhere to write how long they trained. `logFallbackMainRowHtml()` (`app.js`, above `openPlanLogDialog`) is called by both log-dialog builders when `countLogRows()` shows a plan produced no `data-log-section` row: VFS/SFS get Garums/ilgums only, Velo/Eliptiskais ilgums + pulss under their own section name, anything else ilgums + pulss + temps; same classes as a real row, no target line. A VFS/SFS "Koptreniņš" starts at `1h` in that row (group sessions always run an hour, owner); a coach-written length is left alone. That makes the bare-`_tod` case below rare (it stays as the safety net).
- **A training with no fields to fill in has nothing to hang `tod` on** (a plan with empty details - just a title and a coach comment, e.g. a race named by hand). The dialog then stores a bare `{ section: "_tod", tod }` entry, and `logSectionEntries()` (used by `renderLogEntryLines()` and `extractLogMainPartHtml()`) drops every section starting with `_` so it never draws as a line. Found when the owner marked several such trainings "Vakars" and only the one with fields showed it. A section starting with `_` is bookkeeping: any new reader of `log_data` must go through `logSectionEntries()`.
- **It never touches the plan.** The plan keeps the coach's time of day, unlike the date, which `saveLogBtn` does move (with `original_date` remembering it). The execution box shows "Izpildīts: Vakars" (`loggedTodNoteHtml()`, both roles) **only when it differs from the plan** - done as planned shows nothing extra, and so does an old log with no `tod`.
- Only the week-view card shows the note; the month view's "Izpildīts" list does not.

### Velo and Eliptiskais are "one-line" training types (`CARDIO_LINE_TYPES`)

Eliptiskais (elliptical trainer; it was called "Eliptical" for a few hours on 2026-11-15 and was renamed at the owner's request) was added next to Velo, because coaches kept typing it by hand under "Cita veida treniņš". Both write one line, `Velo: 1h; 130-140` / `Eliptiskais: 45min; 130-140` - **the label is the type's own name, not `Pamatdaļa:`** - with no warm-up, cool-down or drills.

- **The list lives in `CARDIO_LINE_TYPES` (`app.js`, above `getGeneratedTraining()`)** with `isCardioLineType()`, `cardioLineLabel(line)` and `CARDIO_LABEL_RE`. The builder, the edit dialog, `loadTemplateToForm()`, `parsePlanToForm()`, `normalizeTrainingDetails()`, the week and month cards and the log dialog all go through them; the old code compared against the literal `"Velo"` in about twenty places, and the card used to show a bare title for a Velo training because it only looked for a `Pamatdaļa:` line. A third such type = add it to the list, `TEMPLATE_GROUPS`, both type `<select>`s in `index.html` and `badgeForTitle()`.
- The builder's local flag is still called `isVelo` in a few functions; it now means "any one-line type".
- **Velo and Eliptiskais are one group, "Velo/Eliptiskais"** (`TEMPLATE_GROUPS`, key `velo`), shown in the template dropdowns and as the last row of "Biežāk lietotie" below "Citi skrējieni" (owner's call 2026-11-15). Their log entries keep the default `activity_type` ("run"); only `"velo"` maps to "bike", and those per-day sums are always zero anyway (see the stats section).
- **Eliptiskais has an image icon, not an emoji** (`images/eliptiskais.png`, 96px, cropped square from the owner's pick of an "Elliptical trainer" icon on Flaticon, 2026-11-15 - there is no elliptical emoji). **Flaticon's free licence requires crediting the author; the author's name was not on the screenshot the icon came from, so no credit is shown yet** - the owner has been told. `badgeForTitle()` returns an `<img class="type-icon">` for it (`ELIPTISKAIS_ICON_HTML`), `.type-icon` sizes it like an emoji, and the type dropdown marks the option with `data-icon-img` so its list item and trigger carry the image too. **Never store `badgeForTitle()`'s result in the database**: for this type it is markup, and `panels/self-log.js` writes it through `emojiOnlyIcon()` (an empty icon falls back to `badgeForTitle()` at draw time). The native `<select>` in the edit dialog cannot show an image, so its option has no icon.

### `TEMPLATE_GROUPS` is one group per training type

The group list in `app.js` that headings both template dropdowns and the most-used table used to lump the three easy/medium/long runs into one "Lēnie/vidēji/garie skrējieni" group and the two interval kinds into one "Intervāli". Both were split on 2026-08-02 at the owner's request — a coach picking a template should never have to tell an equal-length interval session from a mixed-length one by reading the details. Keep it one group per type; the only remaining multi-type group is VFS/SFS. `"Intervāli"` with no suffix stays listed under the equal-length group as the legacy type name.

### "Biežāk lietotie" — most used trainings across all athletes

A collapsible panel (`#frequentPanel`) in the main column just below the training builder, coach only, added 2026-08-02: one row per training type, each holding the 5 most used trainings from **every** athlete's plans over the last `FREQUENT_MONTHS` (4) months. Clicking a cell loads it into the builder via `loadTemplateToForm()`, exactly like a template. Points worth knowing before touching it:

- **It started life as a dropdown and was rebuilt as a table the next day** — the owner's point was that a dropdown shows a sliver at a time. The whole value of the panel is that expanding it shows everything at once, so `.frequent-grid` must never gain a vertical scrollbar; only the ≤1040px fallback scrolls, and it scrolls sideways. Empty slots are rendered as invisible `.frequent-cell-blank` cells so the five columns stay aligned across rows.
- **`FREQUENT_GROUPS` is `TEMPLATE_GROUPS` minus VFS/SFS** (Velo and Eliptiskais are the last two rows, each its own, `velo_only`/`eliptiskais_only` - in the template dropdowns they stay one group, owner's call 2026-11-15). VFS/SFS is excluded from the table *and* not counted at all (`frequentGroupKey()` returns `null` for them, which `buildFrequentTrainings()` skips). A title matching **no** group is a coach-written name and goes to "Citi skrējieni" — don't collapse those two cases together.

- **Every way of writing minutes is folded into `min`.** The coach writes `60 min`, `60min`, `60'`, `60′`, `60 minūtes`, `60 min.` for one and the same session, and without this each spelling was its own entry with the count split between them (14x and 13x sitting side by side in the table). `normalizeTrainingDetails()` rewrites them all to the tight `60min`, and that is what the table shows and what gets loaded back into the builder. Other units are only space-closed, never rewritten. Two traps: **`m` is metres, never minutes** (`400m`), and `1'30s` is a compound that correctly becomes `1min30s`. This only rewrites what the table counts and displays; nothing in the database is changed, and the builder still stores whatever the coach types.
- **Two trainings are "the same" once pace and pulse are stripped** — those are athlete-specific, so leaving them in would give every athlete their own bucket and no training would ever repeat. `isPaceOrPulseToken()` decides what counts as a bare number; anything containing real words (`caur 2min`) is content and survives.
- **Loaded lazily on first open**, not at login, and cached for the session — it is a cross-athlete query and must not sit on the login path. `frequentLoading` drives the "Ielādē..." row.
- **`getPlanTitlesSince()` in `db.js` pages the query** (`.range()` in 1000-row chunks). PostgREST caps a plain select at 1000 rows and ~25 athletes over 4 months exceeds that — without paging the counts would be silently wrong rather than visibly broken.
- **Cells are addressed by index (`data-frequent-idx`), never by their key.** The key is a whole multi-line training and a newline does not survive a round trip through an HTML attribute — an earlier version used `data-frequent-key` and every click silently did nothing. (The key also once contained a real NUL byte as its separator, which made `grep` treat `app.js` as a binary file and report zero matches for anything. It is `\u0000` now; if a search of `app.js` ever comes back mysteriously empty, check for stray control characters before doubting the search.)
- **Picking a cell clears both template dropdowns** via `clearOtherSourceSelections("frequent")`, and picking a template clears the highlighted cell; the table and the two dropdowns are alternative sources for the same builder form.

### Picking a training type empties the builder

Choosing anything in the "Izveidot jaunu treniņu" dropdown calls `clearCustomBuilderFields()` and `clearOtherSourceSelections("type")` before setting the type (2026-08-05). Until then the boxes kept whatever the previous type or the last loaded template had left in them, which read as if the app had prefilled the form with invented values — the owner reported it as exactly that.

- `clearCustomBuilderFields()` is the "Reset form defaults" block lifted out of `loadTemplateToForm()`, which still calls it (first thing, before it sets `customType`/`customName`). Add any new builder input to that one function, not to a second list. It also clears `customName`, `varLaps`, `varRestBetweenLaps` and the custom icon, none of which the old inline block touched.
- The clearing must **not** move into `renderCustomBuilder()`/`renderSourcePicker()`: those run on every full `render()` and would wipe a half-typed training. Only the dropdown's own click handler clears.
- `"type"` also releases the template selection and hides "Saglabāt izmaiņas"/"Dzēst sagatavi" — those belong to a template, and `render()` (which normally sets them from `selectedTemplateId`) does not run on this path.
- The `customType` `change` listener that ticks Drills for interval/tempo/other-run types runs *after* the clear, so those per-type defaults still apply. That checkbox being on for a fresh interval session is intended, not leftover state.

### HR zones: the percent column is derived, and `.zone-row` is shared

"Sirdsritma darba zonas" (`renderHrZones()` in `panels/profile.js`) gained a third input per row on 2026-08-02 showing each zone as a percentage of max HR, editable in **both** directions: typing pulse fills the percent, typing percent (`71-78`, `71-78%`, or a single number → only "no") fills the pulse boxes. Things to know:

- **Nothing new is stored.** `hr_zones` still holds only `{ no, lidz }` per zone plus `max_hr`; the percent is recomputed from `max_hr` on every render. `saveHrZones()` was left untouched — it reads `.zone-no`/`.zone-lidz` only, so `.zone-pct` is invisible to it. The owner can't run migrations, so a derived column is the only option that doesn't need a schema change (same reasoning as `pace_hr_map._meta`).
- **Live recalculation rides on `input`, saving still rides on `change`.** Writing an input's `.value` from script fires no `input` event, so the percent↔pulse handlers cannot bounce off each other. Don't switch either side to dispatching synthetic events.
- **`.zone-row`/`.zone-num`/`.zone-no`/`.zone-lidz` are shared with the pace/HR panel** (`renderPaceHrMap`, same file). Every *static* colour rule is therefore scoped under `#hrZonesBody` — never restyle the bare `.zone-*` classes. The pace/HR panel does get colour, but computed per row (see below), applied as an inline `style`.
- **The colour rules must stay *after* `#hrZoneFields input[disabled]`** in `styles.css`. Both selectors are specificity (1,1,1), so source order is what makes zone colours survive into the athlete's read-only view.
- Colours are fixed per zone (1 grey, 2 light blue, 3 yellow, 4 orange, 5 red, "Maks." row violet) via `zone-c1`…`zone-c5`/`zone-max` classes. When `max_hr` is empty the percent boxes render blank and a `.zone-hint` line explains why — typing a percent with no max HR is a deliberate no-op, not a crash.
- **Thresholds ("Sliekšņvērtības", `renderThresholds()`) reuse the same palette as gradients**, one row per threshold via `thr-a`/`thr-b`/`thr-c`: aerobic blends zone 2→3, anaerobic 3→4, lactate 4→5, so the three rows climb blue→red the same way the zones above them do. Same scoping rule — everything sits under `#thresholdsBody`, because `.field-grid` is used all over the app. Panel order in the sidebar is deliberately zones → pace/HR → thresholds (moved 2026-08-02).

### The social-links section is the one sidebar panel that does not collapse

`#profileCoachSection` (Garmin / Strava / the plan archive) lost its `collapsible` class, its `.panel-header` and its ▶ arrow on 2026-08-10: those links are opened constantly, and a click to reach them cost more than the saved space. The heading went with the arrow — the two wordmarks say what they are — and the athlete's name stayed, so the coach can see whose links these are. Empty rows still render their input, so an athlete can paste a link without opening anything.

**The trap this creates is in `app.js`, not here.** `updateSidebarPanelLock()` walks `.planner-panel .collapsible`, so a non-collapsible panel silently drops out of the "pick an athlete first" lock — and `renderProfile()` falls back to `currentProfile` when the lookup finds no athlete, which means a coach who has not picked anyone would be shown **their own** name and links. `render()` therefore hides the whole section on `!hasAthletes || (coach && no selection)`. Any future panel that stops being collapsible needs the same treatment; there is no generic guard.

Its `.panel-body` also carries its own vertical padding (`styles.css`), because `.planner-panel .panel` has none and the header used to be what held the content off the card's top edge.

### A profile URL row that is not on screen must not be saved

Garmin / Strava / the plan archive (`urlRow()` in `panels/profile.js`) render as an **input while empty or being edited, and as a clickable logo otherwise** — so at most one of the three inputs normally exists. `saveProfileUrls()` used to read all three ids and send all three columns, and a missing input read as `""`: entering Strava wrote an empty string over the saved Garmin link, and the two logos could never be shown at the same time. Fixed 2026-08-09 — it now builds the patch from the inputs that actually exist (`updateProfile` writes only the columns it is handed). Any new field in that section must follow the same rule.

Two things sit on top of that fix and are easy to undo by accident:

- **`savingProfileUrls` is a re-entrancy guard, not decoration.** Saving runs on `blur`, and Chrome fires a *second* `blur` when the focused input is removed — which is exactly what this function's own `renderProfile()` does. Without the guard, restoring focus after the render makes the two feed each other in an endless loop of database writes. Measured, not assumed: removing a focused input via `innerHTML` fires `blur` and leaves `document.activeElement` on `<body>`.
- **The re-render restores both focus and the half-typed values.** The athlete pastes one link, clicks into the next box and starts typing while the first save is still in flight; a plain re-render would swap that box for a fresh empty one mid-paste.

The "Labot" button's own focus call needs `capitalize()` — the state key is `garmin`, the input id is `editGarminUrl`. It had been looking up `editgarminUrl` and silently focusing nothing.

### The zone palette lives in `:root`, because JS reads it too

`--zone1-tint/-line/-text` … `--zone6-*` in `styles.css` are the single source of truth for the HR colour scale (`zone6` = "above zone 5" / max HR violet). Don't hardcode those hexes anywhere — `zoneToken()` in `panels/profile.js` reads them back with `getComputedStyle(document.documentElement)` (memoised in `zoneTokenCache`), so a hex written straight into JS or into another rule would silently drift.

**"Temps pret sirdsritmu" tints each row by where that pulse actually falls in the athlete's zones** (added 2026-08-02). `locateHrZone(pulse, hrZones)` returns `{ index, progress }` — which zone, and how far through it (0 at the lower bound, 1 at the upper) — and `hrZoneTintStyle()` turns that into `linear-gradient(120deg, own 0%, own ${(1-progress)*100}%, next 100%)`. A pulse just inside zone 3 is ~85% yellow with the tail sliding into orange; one near the top of zone 3 is almost entirely orange. Border and number colour follow whichever zone occupies more than half the box.

- **Zones are read from `profile.hr_zones`, which the coach may not have filled in.** `locateHrZone` returns `null` when no zone has a usable `no`+`lidz` pair, and the rows then render exactly as they did before — plain white, no inline style. Keep that fallback; the panel is used by athletes whose zones were never entered.
- Values outside every zone clamp to the nearest end (below zone 1 → start of zone 1, above zone 5 → end of zone 5), and a pulse landing in a gap the coach left between two zones is treated as the top of the highest zone below it. None of these can throw.
- The tint refreshes because `saveHrZones()` calls `render()`, which re-runs `renderPaceHrMap()`. Live typing in the zones panel does *not* restain pace/HR until the save lands — that's fine, not a bug to chase.
- **The pulse rows changed once already** — `125/135/145/155/165` → `120/130/140/150/160/170/180` on 2026-08-02. Because `savePaceHrMap()` rebuilds the whole object from the DOM, changing `hrValues` would otherwise delete every stored pulse that lost its row on the *next unrelated save*. It now carries forward stored keys that aren't currently rendered (skipping `_meta`), so old numbers survive invisibly. Keep that carry-forward if you ever change the list again.

### A phone can be pinned to the desktop layout — but only if it asks

The desktop-on-a-phone layout exists because the owner had been switching Chrome's own "Request desktop site" on by hand every time, the phone layout feeling cramped (2026-08-03). It was the **default** for two days and is now **opt in**, changed back on 2026-08-05 at the owner's request: someone opening the app on a phone for the first time should get the phone layout, not a shrunken monitor. The button is how you get the other one, and the choice sticks per device.

- **Two places hold the default and they must agree**: the inline `<head>` script in `index.html` pins the viewport only when `localStorage.screenViewMode === "desktop"`, and `getScreenViewMode()` in `app.js` returns `"desktop"` only for that same explicit value. Both treat anything else — unset, `"mobile"`, junk, localStorage throwing in private mode — as the phone layout. If they ever disagree, the page lays out one way and the button offers to switch to the way it already is.
- **One inline script in `index.html`'s `<head>`** rewrites the `viewport` meta to `width=1200`. It must stay inline and stay ahead of the stylesheet — the layout viewport has to be settled before first paint, or the page flashes the other layout first. `window.DESKTOP_VIEW_WIDTH` holds the number.
- **1200 is chosen, not arbitrary.** It has to clear the 1040px mobile breakpoint in `styles.css` to get the two-column layout at all, and *smaller* means *larger* text on the phone — but `.calendar-grid` needs 7 × 155px = 1085px for a whole week, so under ~1185 the week only fits once the sidebar is collapsed. 1200 is the smallest width where collapsing the sidebar (the header's ◀ button) shows all seven days with no sideways scroll. Verified by measuring `calendarGrid.scrollWidth` vs `clientWidth` at 1100/1130/1150/1200. Tune it if asked; re-check that measurement if you do.
- **`setupScreenViewBtn()` in `app.js`** wires the header's `#screenViewBtn` ("Telefona skats" ⇄ "Datora skats"). Switching **reloads the page** — rewriting the meta live is unreliable across mobile browsers, and `calendarMode` (app.js:15), `updateMenuBtnArrow()` and the hamburger's branch all read the width once at load. Don't try to make it live.
- **The button is shown by device, never by width, and `isTouchDevice()` is deliberately generous.** A pinned viewport makes `innerWidth` 1200 on a phone, so width tells you nothing once someone has opted in. The three checks (`(hover: none) and (pointer: coarse)`, `maxTouchPoints > 0`, `"ontouchstart" in window`) are **OR'd, not AND'd**, specifically because a user who *also* has the browser's own "Request desktop site" on gets a spoofed desktop from Chrome — `pointer: fine`, `hover: hover` — which would hide the button on exactly the device it exists for. An earlier version AND'd `maxTouchPoints` with `screen.width <= 820` and was too strict. A touchscreen laptop showing one dead button (desktop browsers ignore the viewport meta) is a much cheaper mistake than a phone with no way back.
- **The state is `screenViewMode`, not `viewMode`** — `viewMode` (app.js:48) is already the week/month calendar switch. Two different things; don't merge them.
- **The `max-width: 1040/720/380px` blocks simply stop matching while the viewport is pinned** — nothing about the phone layout was ever deleted, which is what makes both directions real. Since 2026-08-05 those blocks are what a phone gets by default again, and the owner has flagged that the phone layout still has buttons running off the edge and overlapping — a known, separate piece of work.
- The login screen follows the same setting, deliberately: switching the viewport at login time would make the layout jump. The role is unknown before first paint (it takes a Supabase round trip), so the default cannot depend on coach vs athlete — a coach who wants the wide planner on their phone presses the button once.

### Copy / paste in the week calendar (coach, 2026-11-14)

A copy icon on every coach plan card (third in `.card-actions`) and on a rest day; while something is copied, a paste icon stands beside each "Ieplānot no rīta/pusdienā/vakarā" button (training) or beside "Ieplānot brīvdienu" (rest day). State is one global, `copiedItem` in `app.js`, next to `renderPlanCard()`.

- **`copiedItem` is a snapshot** (`{ kind: "plan", planId, title, details, custom_icon, coach_comment }` or `{ kind: "rest", date, coach_comment }`), so it survives a week change and the plan being edited or deleted afterwards. **It is cleared in the `athleteSelect` change handler** - one athlete's plan must not be pasteable into another's calendar.
- **It stays on after a paste** (the point is the same training on several days). Off: the same copy icon again, "Atcelt" in `#copyModeBar`, Esc (ignored while a dialog is open), athlete switch. The bar exists because the paste icons follow the coach into weeks where the copied card is not on screen.
- **The coach comment is copied, read from the textarea on screen first** - it autosaves on a delay, so the box can be newer than `plans`. The athlete's log and comment are never copied.
- **Paste reuses `insertTrainingToDay()`**, which now takes `training.coach_comment` (builder trainings have none, so nothing changed for them). A rest day goes through `upsertDayNote()`; an empty copied comment is left out of the upsert so it cannot wipe a comment already on the target day.
- **The paste button is a sibling of the add button inside `.paste-row`, never a child** (a button cannot nest in a button) and carries `data-paste-day`/`data-paste-rest`, not `data-day`/`data-rest-day` - the shared `calendarGrid` click handler would otherwise read a paste as "add the builder's training". `.paste-row` is only emitted while copying, so the normal markup is unchanged.
- A restricted day-part has no add button and therefore no paste icon; `isTimeSlotRestricted()` is checked again on paste anyway.
- Week view only; the month renderer is untouched. The icons are inline SVG (`COPY_ICON_SVG`/`PASTE_ICON_SVG`, `currentColor`).

### The UI colour is warm sand and peach, not lime (2026-11-14)

The owner found the lime green glaring across the whole portal and chose this out of three mocked-up alternatives (sand paper, steel gradient, sunset gradient - this is the third). Older notes in this file that say "lime" for a save button or a panel edge mean these tokens now.

- **Everything is in `:root`**: `--surface`/`--surface-alt`/`--surface-hover`/`--panel-row-hover` (sand to peach), `--btn-bg`/`--btn-bg-hover` (the top-to-bottom gradient on `.secondary-action`, `.add-day-button`, `.secondary-action-sm`), `--brand`/`--brand-dark` (dark brown: now only `#activeAthleteName`, ticked checkboxes and the active copy icon - white text on it), `--edge`/`--edge-soft`/`--edge-glow` (the peach left border and glow on `.panel`).
- **Save buttons (`.primary-action`, `.save-template-athlete-btn`, `.self-log-save-btn`) are the same peach gradient as the header buttons** (`--btn-bg`, ink text, 1px `--edge` border - the peach edge is what tells them from a plain `.secondary-action`). They were dark brown until 2026-11-15 and the owner found that too heavy; don't put `--brand` back on a button.
- **Red text needs the light tones.** `--accent` on `--surface-hover` is 4.53:1 and that is the floor - don't darken it. The lower end of `--btn-bg` is only 4.2:1 for red, which is why `.delete-action` is overridden back to the flat `--surface-alt`/`--surface-hover`. Any new button with red text must do the same.
- **`--lime`, `--lime-dark`, `--lime-bg` still exist and are still green on purpose**: they are the "excellent" status colour, read from JS (`panels/ruffier-test.js` "Teicami", the top feeling rating in `app.js`). Don't delete them and don't use them for UI chrome again.
- Left as they were: the red accent, plan/execution card fills (`--card-plan-bg`, `--card-done-bg`), time-of-day, HR zones, week boxes, feeling scale.

### The header fits from 1100px up (2026-11-15)

Reported from a phone showing the desktop view (pinned to 1200px): "Paziņojumu e-pasts" and the buttons after it were cut off. The header is `overflow: hidden` and does not wrap, and for a coach who also has the "Sportista skats" and "Datora skats" buttons the full-label row needed ~1425px - so it clipped down to a 1366px laptop, not just on phones. Measured with iframes at 1100/1200/1280/1366/1440.

- **Short labels (`.label-short`) are used from 1041px to 1460px**, as on the phone layout (`Bibliotēka`, `Video`, `Lietošanas instrukcija`, `E-pasts`, `Dators`, `Sportists`); the ▾ is hidden below 1300px because it wrapped under the word. Nothing is clipped at 1100px and up.
- **Don't "fix" this with `flex-wrap: wrap` on `.app-header`.** Tried and reverted the same day: it works at narrow widths, but on a wide screen the items no longer shrink, so the title and the buttons stop wrapping their own text and the right-hand group drops to a second row - the wide desktop screenshot changed. Short labels leave the wide layout pixel-identical (verified at 1779px).
- The calendar in the pinned desktop view still shows 5 of 7 days with a sideways scroll until the sidebar is collapsed; the owner chose to leave that as it is.

### `tools/layout-check.mjs` measures the phone layout (2026-12-06)

`node tools/layout-check.mjs [scenario...] [--widths 360,390] [--css "..."]` stages a stubbed copy (nothing reaches Supabase), opens 19 scenarios (athlete/coach week, sidebar panels, stats, every dialog, login) in 320/360/390/414px iframes and reports things **sticking out** of the screen or their own card, **clipped text/values**, **overlapping controls** and **small tap targets**. Run it after any CSS/markup change that touches a phone screen; `--css` appends a rule to the staged copy, which both tries a fix and proves the check catches a breakage. Deliberately exempt: the closed phone drawer, collapsed panels, sideways-scrolling boxes, the eye button inside a password box. A dialog or its form scrolling sideways is **not** exempt. "small-tap-target" is information (the compact sidebar buttons are 25px high by design), not a failure. It measures; it cannot say whether something looks good. Not covered: real-phone quirks (address bar, keyboard), the coach builder, month view.

### Phone overflow pass (2026-11-14)

Three phone-only fixes in `styles.css`, found by measuring the page at 320/360/390/414/768px rather than by eye; the desktop screenshot is pixel-identical before and after.

- **The drawer carries its own 8px side gutter** (`.planner-panel__scroll` in the ≤1040px block). `.planner-panel` clips at its edge and the cards ran its full width, so every card's side borders were cut off.
- **Short header labels (`.label-short`) apply up to 720px, not 380px.** At 390–414px the full labels put one button per row and the header stood 260px tall (148px now). The block must stay *after* the base `.label-short { display: none }` rule — same specificity.
- **In the log dialog, "No" sits above "Līdz" with "Reizes" beside them at ≤560px.** In three equal columns (~70px each on a phone) a time box with its 76px of arrows was wider than its column: the boxes overlapped and the typed time had 0px to show in. Scoped with `:has(.log-range-from)`. At ≤380px `#logDialog form` also gives back 6px of padding a side, or `76.5` is still clipped at 320px.
- **Measuring phone widths headless:** Chromium clamps the window to ~500px, so load the staged `index.html` in `<iframe width="360">`s inside a wrapper page — media queries follow the iframe. `file://` frames cannot be read from the parent; have the probe `postMessage` its findings up. Desktop scrollbars take 15px in headless and phones' do not, so a "content 16px wider" on a scrolling element is usually that, and a `::after` separator at `right: -6px` reports as 6px of overflow.
- Known and left alone: the Garmin and Strava logos touch each other (also on desktop), and the stats placeholders (`piem. 10h45m`) are clipped at 320px.

### Every date field draws its own calendar (`date-picker.js`)

Added 2026-08-05. `<input type="date">` draws its calendar from the **browser's** language, not the page's: an English browser gives a Sunday-first week and `08/02/2026`. `lang="lv"` on the input changes nothing — measured in a headless browser, plain / `lang="lv"` / `lang="en-GB"` all render `08/02/2026`. So the only way to get a Monday-first Latvian calendar is to draw it, which `date-picker.js` (loaded before the panels) does for all ten date fields.

- **The original input stays in the DOM as the value holder** and `.value` still reads and writes ISO `YYYY-MM-DD`. That is what makes this a ~150-line addition instead of an edit to fifteen call sites: `raceDate.value = r.date`, `document.getElementById("stDate").value`, `.disabled = !isAthleteView` all keep working. Both `value` and `disabled` are re-defined on the element with `Object.defineProperty` so assignment also refreshes the visible box — don't "simplify" that away, a plain hidden input would silently show a stale date.
- **Fields are converted by a `MutationObserver`, not by a call in each panel.** The panels build their forms as HTML strings at render time, so the fields appear and vanish constantly. The observer only scans added nodes. It is asynchronous (a microtask), so a test that checks right after `render()` will still see `type="date"` — wait a tick.
- **The popup is appended inside the field's own `.dp-wrap`**, never to `<body>`: half these fields live inside a `<dialog>`, and a body-level popup is painted underneath the dialog's top layer.
- **Two things fought the popup and both are handled on open**: `.panel .panel-body` is `overflow: hidden` for the collapse animation and cut the last week off, and `.planner-panel .panel` is `position: relative; z-index: 1` — its own stacking context — so the next panel painted over whatever hung outside. Both get `dp-overflow-open` while the calendar is open.
- **`popup.addEventListener("click", e => e.preventDefault())` is load-bearing.** Every date field sits inside a `<label>`, and clicking a plain `<div>` inside a label makes the browser forward a second synthetic click to the label's control — so picking a day closed the calendar and instantly reopened it.
- Dates are built with a local-time helper, never `toISOString()`, which shifts to UTC and can land on the previous day.

### The four boxes next to an athlete's name

`weekIndicators()` inside `renderAthleteDropdown()` (`app.js`) draws one `.week-slot` per week — **this week and the next three** — fed by `weekStatuses` / `weekBlockTypesByAthlete`, both filled by `refreshWeekStatuses()`. Three bugs were fixed here on 2026-08-05; all three are easy to reintroduce.

- **`refreshWeekStatuses(ids)` must merge, never assign.** `loadNonTemplateData()` calls it with a single id, and `getWeekStatuses` returns a map keyed only by the ids it was asked about — so the old `[weekStatuses, weekBlockTypesByAthlete] = await Promise.all(...)` threw away every *other* athlete's boxes the moment the coach picked someone. `weekIndicators` then hit its `if (!statuses)` fallback and the whole list rendered as four empty red squares, which is exactly how the owner reported it. `Object.assign` both.
- **The range starts at *this* Monday.** It used to start at next Monday, so the week the coach was actually looking at was never one of the four. `getWeekStatuses`/`getWeekBlockTypesForAthletes` in `db.js` both take that start and walk 4 weeks from it.
- **A cross means all seven days are covered** — a plan, an `is_rest_day` day note, a race, **any restriction (whole-day or partial) touching that date**, **or the athlete's own self-log** (a plan-less `log_entries` row with the `_self` marker), on every day. Self-logs were added to the coverage check 2026-09-03 at the owner's request — a week where the athlete recorded their own training on the otherwise-unplanned day should fill in its cross automatically, same as a restriction does (this reverses the earlier "a self-log deliberately does not count" call). A plan-linked execution (`log_entries` row *with* a `plan_id`) is still not counted separately — the plan already covers that day. **The frame colour is independent of that**: it follows the week's block type as soon as the coach sets one, finished or not, and the cross is drawn in the same colour. A week with no type is red until finished, then neutral grey. The `.week-slot-type-*` rules in `styles.css` must therefore stay **after** `.week-slot-done` — both are (0,2,0), so source order is what stops a typed week turning plain grey.
- **Restrictions were added to the coverage check 2026-08-24** (owner report: a week fully planned around one restricted day never got its cross, because a restricted day can't be planned into in the first place — see below). `getWeekStatuses()` (db.js) fetches `restrictions` rows overlapping the 4-week window as a fourth parallel query and adds every date each row spans (clamped to the window, so a long-running restriction can't blow up the loop) straight into the same per-athlete `covered` `Set` used by plans/day-notes/races. **Any** restriction counts, not just a whole-day one — a coach can still fill an unrestricted part of the day, but the owner's explicit call was that the cross itself should fill in automatically either way, with no extra action required.
- **The mark is a corner-to-corner cross drawn in CSS, not a character** (changed 2026-08-07). It used to be a `✓` written into the span at `0.7rem`, which inside a 22px box with a 3px coloured frame was invisible from any distance — the owner reported seeing only the frame. `weekIndicators()` now emits an **empty** span and `.week-slot-done::before/::after` draw two 3px bars: `width: 200%`, rotated ±45°, `background: currentColor`, clipped by `overflow: hidden` on `.week-slot`. The over-long bars plus the clip are what make it reach the corners whatever the border width (2px untyped, 3px typed), and `currentColor` is what makes it follow the block-type colour without a fourth set of rules. A finished week with no type is `--info-bg`/`--ink` rather than green — green next to the orange/blue/yellow read as a fourth block type.
- **Clearing a type deletes the row; it is not stored as `""`.** `week_block_types` has a check constraint accepting only the three real types, so the old "upsert an empty string" raised `week_block_types_block_type_check` and the coach got a raw Postgres error instead of the type coming off (fixed 2026-08-07 with `deleteWeekBlockType()` in `db.js`). Every reader does `?.block_type || ""`, so a missing row and an empty type mean the same thing downstream — don't "fix" this back by writing a placeholder value.
- The old `anyFull` flag is gone: an unfinished week used to be red only when *none* of the four was finished, and neutral grey otherwise — the same state with two looks.

### Three icons ride in front of the athlete's name

`⚕` (a health-journal entry in force **today**), `!` (the athlete ticked "Neizpildīts treniņš" and the coach hasn't opened them since), and `📒` (an unread diary entry, added 2026-08-05). All three are coach-only, computed into `athleteHealthSet` / `athleteNotCompletedSet` / `athleteDiarySet` in `app.js`.

- **They are cross-athlete, so they are loaded in `initApp()` too**, not only from `loadNonTemplateData()` — that function returns immediately while the dropdown still says "Izvēlies sportistu...", which left the list with no icons at all until someone was picked.
- **Only the coach may clear the `!`.** `acknowledgeNotCompletedPlans()` is guarded on `activeRole === "coach"`; it used to run for the athlete as well, so an athlete who ticked "Neizpildīts treniņš" wiped their own warning the next time they opened their calendar and the coach never saw it.
- **`📒` reuses the Diary panel's own read state** (`readDiaryEntryIds` / `isEntryRead()` in `panels/diary.js`, localStorage, per browser) — no new table, no new column. `getAllDiaryEntryIds()` in `db.js` fetches ids only. The diary branch of the collapse handler deletes the athlete from `athleteDiarySet` and re-renders the dropdown, so the icon and the panel's red counter always go out together.

### Sidebar panels are locked until a coach picks an athlete

`updateSidebarPanelLock()` in `app.js` (called at the end of `render()`) puts a `panel-locked` class on every `.planner-panel .collapsible` **except `#adminPanel`** while `activeRole === "coach"` and `getSelectedAthleteId()` is empty; the `.collapse-toggle` click handler returns early on that class. Added 2026-08-02 — before it, a coach who hadn't picked anyone could open a dozen panels and find them all blank.

- **`#adminPanel` is deliberately exempt.** It is not athlete-scoped, and locking it would leave a coach with zero athletes unable to create their first one.
- The "nothing selected yet" state is real and load-bearing: `renderAthleteDropdown()` sets `athleteSelect.selectedIndex = -1` for coaches, because populating a `<select>` otherwise makes the browser auto-select the first option.
- The lock also **collapses** a panel that is already open, so it can't be left hanging open when the selection is cleared.
- Main-column collapsibles (`#frequentPanel`, `#raceCalendarPanel`, stats) are **not** locked — `#frequentPanel` is cross-athlete and works fine with nobody selected.

### Logged interval times are shown block by block, with an average per block

`buildIntervalDisplayHtml()` in `app.js` is the single place that turns a log entry's `intervals` array into the displayed line (added 2026-08-02; `extractLogMainPartHtml` and `renderLogEntryLines` both call it — they used to carry two near-identical copies of this code, so don't reintroduce a second one). Output looks like `76.5, 77.5, … (vid. 74.6) + 31.5, 33.1, … (vid. 32.3)`.

- **Blocks come from the plan, not from the logged data.** `getPlannedIntervalBlocks(planDetails)` returns the reps per segment (`6x400m + 4x200m` → `[6, 4]`, a plain `6x400m` → `[6]`, a non-interval main part → `[]`). That means **every caller has to pass `planDetails`** — the parameter used to be optional and only one call site passed it.
- **`showPlannedPrefix` is a separate 5th parameter for exactly that reason.** Passing `planDetails` used to be what switched on the "6x400m + 4x200m" line above the times; that is only wanted in the month-view detail, so the prefix now has its own flag and `planDetails` is passed everywhere.
- **`averageIntervalTime()` mirrors whatever the athlete typed** — bare seconds in, one-decimal seconds out (`72.2`, and `72` rather than `72.0`); `mm:ss` in, `mm:ss` out. Fewer than two readable values yields `""`, so a single interval and unparseable text simply show no average rather than `NaN`.
- Extras beyond the planned count keep their old treatment (appended after the last block, each joined with `" + "`, not averaged), and doing fewer than planned just makes the last block short. Neither can throw.

### A logged execution is replaced by plan_id, looked up live — not from the cached week/month arrays

Fixed 2026-09-01, reported as "this one training shows twice in month view's Izpildīts tab" (week view and month view's Plāni tab both looked fine for the same day). `saveLogBtn`'s plan-linked branch used to decide whether to delete an old log row with `logEntries.find(l => l.plan_id === logDialogPlanId)` — `logEntries` is the in-memory, date-range-scoped cache for whatever week is currently loaded (see "Data flow pattern" above), not a live view of the database. If that cache was out of date at the moment of a second save of the same plan's execution (e.g. a `loadNonTemplateData()` refresh silently came back empty — `safeGet` swallows fetch errors — or the plan's log simply wasn't in the currently-loaded range), the lookup found nothing to delete and `insertLogEntry` created a second `log_entries` row next to the first, both sharing the same `plan_id`.

This stayed invisible almost everywhere: `renderPlanCard()`'s nested log block also does `logEntries.find(l => l.plan_id === plan.id)` — `.find()` returns only the *first* match, so week view kept showing one green log box even with two rows in the database. Month view's "Plāni" tab never looks at `log_entries` at all. Only month view's "Izpildīts" tab (`renderMonthViewInline`'s `doneHtml`) draws one line per `log_entries` row with no dedup, which is why that was the only place the duplicate ever surfaced.

Two-part fix, both belt-and-suspenders rather than either alone:
- `getLogEntriesByPlanId(planId)` (`db.js`) queries `log_entries` directly by `plan_id`, no date range. `saveLogBtn`'s handler now calls this instead of reading `logEntries`, and deletes **every** row it returns (plural, in case a stale-cache save had already created a duplicate before this fix) before inserting the new one. This is the actual fix — it can no longer matter whether the local cache is fresh.
- `dedupeLogEntriesByPlan()` (`app.js`) is a safety net applied to `dayLog` in `renderMonthViewInline` only: if two rows ever do share a `plan_id` (leftover from before this fix, or some future bug), it keeps whichever has the later `created_at` and drops the rest, while leaving plan-less rows (self-logs, day-level logs) untouched since several of those can legitimately share a day. It does not fix the cause, only hides a recurrence from view — don't treat it as a substitute for the live-lookup fix above if this pattern shows up somewhere else.

**Since 2026-12-04 `saveLogBtn` inserts the new row first and deletes the old ones afterwards** (both branches), so a refused save (no internet) cannot cost the earlier record; a failure shows an alert, the dialog stays open, and the button is disabled while saving (a double tap would leave two rows). `getLogEntriesByPlanId()` returns whole rows and throws on error - it used to select only `id`, which silently dropped the coach's `_coach` note on every re-save and re-sent the question e-mail.

`supabase/cleanup_duplicate_logs.sql` finds and removes any duplicates that already exist from before this fix (keeps the newest `log_entries` row per `plan_id`, run manually in the Supabase SQL editor).

### `races` and `monthRaces` are week/month-scoped — look races up with `findRaceById`

`races` is filled by `getRacesForWeek(athleteId, weekStart, weekEnd)` in `loadNonTemplateData()` and `monthRaces` by the same call for the visible month. The **race-calendar panel lists every race the athlete has**, so almost nothing in its "Notikušās" tab is in either global. `openRaceDialog`/`openRaceResultDialog` used to do `races.find(...)` and `if (!r) return;`, which is why the panel's ✏️ Rediģēt button silently did nothing on past races (reported and fixed 2026-08-02). `renderRaceTabFromRaces()` now caches its full list in `raceCalendarRaces`, and `findRaceById()` searches all three. Use it for any new race lookup — a bare `races.find()` will work in testing (today's week) and fail in use.

### A saved race result stays editable

`openRaceResultDialog()` in `panels/races.js` always could edit — it pre-fills time, pace and comment from the race — but until 2026-08-05 nothing reached it once a result existed: the week calendar's button was gated on `!hasResult`, and the race-calendar panel's on `tab === "upcoming" && !hasResult`. A mistyped time was therefore permanent, and a race that had already happened could never be given a result from the panel at all. Both buttons are now unconditional for the athlete and only their label changes ("Pievienot rezultātu" / "✏️ Labot rezultātu"). Same class of bug as the unreachable lab-test edit below — when a dialog supports editing, check that something actually opens it in that mode.

### "Saglabāt kā rekordu" — races feed the records panel

Each finished race in the panel's past tab has a 🏅 button (`data-race-record`, athlete-only like the rest of the row's actions) that writes it into `records`. `saveRaceAsRecord()` lives in `panels/races.js`, the distance helpers in `panels/records.js`.

- **Distances are compared as metres, not as strings** — `distanceToMeters()` turns `5km`, `5 km`, `21,1km`, `400m`, `1 jūdze` and a bare `10` (assumed km) into a number, so a race and a record match however each was typed. A mile is 1609 m specifically so `1 jūdze` can't collide with `1km`. `0` means "no number in it", and both the button and the matching treat that as "cannot match" rather than guessing.
- **`renderRecords()` puts a record in a standard row only on an exact string match** with `RECORD_DISTANCES[].value` (`"5 km"`, `"21 km"`, …). So a *new* record's distance is normalised through `standardRecordDistanceLabel()` first — saving a `5km` race verbatim would have parked it in the custom-records list instead of the 5 km row. When *replacing*, the existing record's own wording is kept, so it never jumps rows.
- **A slower time asks before overwriting** (owner's choice 2026-08-02); a faster one just replaces. `raceTimeToSeconds()` returns 0 for anything it can't read, and the check is skipped in that case rather than assuming an order.
- Manual record add/edit through the sidebar dialog is untouched — this is an additional entry point, not a replacement.

### The athlete can record a training the coach never planned

`panels/self-log.js`, added 2026-08-04. Before it, the athlete could only log execution against an existing plan — an empty day showed `Pašlaik plāns vēl nav sastādīts` and nothing else, so when the coach hadn't got round to Monday and Tuesday the athlete had to wait for a plan and hope it matched what they actually did.

- **It is a normal `log_entries` row with no `plan_id`.** That shape was always allowed by the schema and the renderers were already null-safe for it; nothing could *create* one. `openLogDialog(dateStr)` still exists and still refuses on a day with no plans — it is the edit path for the old-style plan-less log, not this feature.
- **The type and the free text live inside `log_data` under a `_self` marker**, not in new columns — the owner can't run migrations (same reasoning as `pace_hr_map._meta`). `isSelfLog()` / `getSelfLogData()` are the only two functions that should ever know that shape. `feeling` and `notes` use the columns they always use.
- **The button is unconditional** (2026-08-05, owner's request): `canAddSelfLog()` asks one thing — is an athlete looking at their own calendar. Any day, any number of records already on it, planned or not, rest day, restriction, race, future date. It briefly had a set of rules (empty day only, today or earlier, one per day, "a dragged-in plan doesn't count as planning the day"); all of that is gone, and a condition should not be added back into that function — `showSelfLogAdd` in `renderCalendar` is where a new one would belong. The only thing that hides the button is the form being open on that same day. The coach never sees it: a record of what the athlete did is made by the athlete.
- **The form and the button render *after* the plan cards and the log cards**, outside the big empty-day chain, which is what lets them appear on a day that already has content. The chain's own self-log branch (`(selfLogFormOpen || daySelfLogs.length) && !dayNote?.is_rest_day`) exists only to keep `Pašlaik plāns vēl nav sastādīts` from appearing above a record — the `is_rest_day` half was added when records became allowed on rest days, so that `🌴 Brīvdiena` isn't silently replaced by the record.
- **The coach's reply goes to `day_notes.coach_comment`**, reusing the existing `data-comment-day` textarea and `saveCommentTextarea` — so it belongs to the **day**, not to the record, and several records on one day share it. **Exactly one box may render per day**, or two textareas write over each other. `dayCommentTaken` in `renderCalendar` names every non-card element that renders one (restriction, health entry, rest-day block, race chip), and the log-card loop then hands it to the first self-log card and passes `true` to the rest — which is why that loop is built into `plainLogCardsHtml` above the template rather than inline. A per-record reply would need a column on `log_entries`, which the owner cannot add.
- **Save inserts first and deletes the old row afterwards**, not the delete-then-insert `saveLogBtn` uses, so a refused insert can't destroy the athlete's existing record. `saveLogBtn`'s no-plan branch used to delete *every* log entry for the date — plan-linked ones included — which became a live hazard once records could share a day with anything; it now deletes only the plan-less, non-self row that dialog actually owns.
- **The form is rendered by `renderCalendar`, and typing must not re-render** — `selfLogFormDate`/`selfLogEditingId` are the only state, read at save time from the DOM. Same inline pattern as Restrictions/Lab tests.
- **The five feeling labels come from `FEELING_OPTIONS` in `app.js`**, shared with `getRatingHtml()`. They are stored verbatim in `log_entries.feeling` and `feelingBadgeHtml()` colours by exact string match, so there must never be a second copy. The inline form shows only the first word (`"Grūti"`), one per row — two per row clips `"Normāli"` at a day column's ~104px.
- **The type dropdown uses the raw type name, not `displayTitle()`** — `displayTitle` strips the parenthetical, which would render both interval types as an identical `"Intervāli"`. The *card* title does use `displayTitle`, matching plan cards.
- Month view renders it with its own title and icon (it used to be untitled with a generic 📝); adding one is week-view only. `buildIntervalHistory()` now skips logs with no `plan_id`, which would otherwise all collide on a single null key.
- The self-log CSS sits at the **end** of `styles.css` on purpose: `.session-card` / `.task-card` / `.session-card h3` are later in the file than the `.log-card` block it was first written next to, and were winning on equal specificity.

### The restrictions panel lists only current and upcoming entries

`renderRestrictionCards()` maps `activeRestrictions` (the same list the badge count already used), not `restrictions` — changed 2026-08-04 at the owner's request, because a season's worth of expired entries made the panel unusable. Past entries are **not** deleted and still render in the week and month calendars; `.restriction-past-note` tells the reader where they went. Don't filter the `restrictions` global itself — the calendar renderers read it directly.

### Restrictions have day-part granularity

A `restrictions` row can block a whole day or just one part (`time_of_day`: null = whole day, else `morning`/`afternoon`/`evening`). Check `isTimeSlotRestricted(dateStr, tod)`, `isDayFullyRestricted(dateStr)`, and `getRestrictedTods(dateStr)` in `panels/restrictions.js` before adding new scheduling logic that touches restrictions — `app.js`'s calendar renderers (`renderCalendar`/`renderMonthViewInline`) just call these as global functions, same as any other panel's exported helpers.

**`end_date: null` means single-day, not open-ended — this is a codebase-wide date-range convention, not just for restrictions.** Both `restrictions` and `health_entries` store a single-day entry as `end_date: null` (only `start_date` set), not as `end_date` equal to `start_date` (the Health journal form's "Līdz" field literally says "tukšs, ja viena diena" — empty, if single day). A bug fixed 2026-07-15 had every date-range containment check read `!row.end_date` as "no upper bound, active forever from `start_date` onward" instead of "ends on `start_date`" — so a single-day restriction or health-journal entry silently stayed "active" every day after it forever. Found and fixed in **six** places total: for restrictions, `isTimeSlotRestricted` and the day-restriction-reason lookups in `renderCalendar`/`renderMonthViewInline`; for health entries, `refreshAthleteHealthSet` and the `dayHealth` lookups in the same two calendar renderers. The fix, applied everywhere: always compare against `row.end_date || row.start_date`, never short-circuit on `!row.end_date` alone. If you add another place that reads `restrictions` or `healthEntries` by date — or any other table using this same single-day-means-null-end_date convention — use that same `row.end_date || row.start_date` form.

**UI is inline in the panel, not a dialog** (changed 2026-07-15, at the owner's request, matching Diary's pattern) — the mini-calendar, time-of-day radios, and reason field render directly inside `#restrictionsBody` (built by `renderRestrictionCards()` in `panels/restrictions.js`), not in a popup. `startRestrictionEdit(restrictionId)` (pass `null`/omit for a new entry) populates `restrictionEditingId`/`restrictionSelectedDates`/etc. and re-renders the panel with the form pre-filled; `cancelRestrictionEdit()` resets back to the blank "new entry" state; `saveRestrictionForm()` does the actual insert/update. There is no dialog to show/hide — don't reintroduce `restrictionModal`-style open/close plumbing here.

**"🌴 Ieplānot brīvdienu" only shows on a partially restricted day, never a fully restricted one** (confirmed with the owner 2026-08-24 — briefly changed and reverted the same day). In `renderCalendar`'s day-column template, `fullyRestricted` is a terminal branch: it shows only the "🚫 &lt;reason&gt;" text, in place of the rest-day button/text entirely. A day where only 1-2 of the 3 time-of-day slots are restricted is `fullyRestricted === false`, so it already falls through to the normal branch — both the remaining "Ieplānot no rīta/pusdienā/vakarā" buttons and the "Ieplānot brīvdienu" button render there with no special-casing needed.

### Notification badges (unseen-entry count on collapsible sidebar panels)

Seven sidebar panels (Restrictions, Health journal, Diary, Records, Self-tests, Polar-tests, Lab tests) show a small red "N" badge on their header when the coach has entries they haven't looked at yet. The pattern, consistent across all seven — follow it exactly when adding a new one:

- **State**: a `seen<Thing>Ids` Set (or `readDiaryEntryIds`), persisted to `localStorage` (not Supabase — per-browser, not per-account). Loaded once at script-load time via a `loadSeen<Thing>Ids()` call.
- **Marking as seen**: `mark all as seen` fires from the generic panel-collapse click handler in `app.js` (search `wasCollapsed && !panel.classList.contains("collapsed")`), *only* when `activeRole === "coach"` and only on the collapsed→expanded transition. Athletes never see their own "new entry" badge by design — except in the two-way case below.
- **Important gotcha**: opening a panel to check whether something is there **is itself** the action that clears its badge. When debugging a "badge not showing" report, don't expand-and-look — that destroys the evidence. Inspect the DOM (`data-count` attribute) without clicking, or check with a fresh page load you haven't touched.
- **Computing the badge**: each panel's `render*()` function computes `unseen = items.filter(i => !isXSeen(...)).length`, then sets `panel.classList.toggle("has-entries", unseen > 0)` and writes the count as `data-count` on the panel's **`.panel-header`** element (not `.collapse-toggle` — see below).
- **CSS**: `#panelId.has-entries .panel-header::after { content: attr(data-count); ... }`, gated on the `has-entries` class (or `has-restrictions` for the Restrictions panel specifically).

**The pace/HR panel is a two-way variant of this (added 2026-08-01)** — worth reading before copying the seven-panel pattern into anything else that both roles can edit. "Temps pret sirdsritmu" (`renderPaceHrMap` in `panels/profile.js`) used to be athlete-editable only (`canEdit = !isCoach()`, coach saw `disabled` inputs); now **both** roles edit it, and each side gets the badge when the *other* one changed it. What differs from the seven-panel recipe:

- **The badge is not a count of rows**, it's "someone else touched this since you last looked" — `data-count` is always `"1"`, and the `unseen` test is `meta.by !== myRole && !isPaceHrEditSeen(profile.id, meta.at)`.
- **Who-and-when lives inside the existing `pace_hr_map` JSON** under a `_meta` key (`{ by: "coach"|"athlete", at: ISO }`), deliberately **not** in new `profiles` columns — the owner can't run migrations, so a schema change would have blocked the feature. This is safe only because `renderPaceHrMap` iterates a fixed `hrValues` list (`["125","135","145","155","165"]`) rather than `Object.keys(paceHrMap)`, so `_meta` can never render as an HR row. **If you ever switch that panel to derived/dynamic HR keys, filter `_meta` out first.** `savePaceHrMap` rebuilds the object from the DOM rows, so it re-stamps `_meta` explicitly on every save.
- **Seen state is a timestamp map, not an id Set**: `seenPaceHrEdits` = `{ athleteId: lastSeenISO }` in `localStorage`. A *newer* edit by the other side makes the badge reappear, which an id-Set can't express.
- **The collapse-handler branch is deliberately not gated on `activeRole === "coach"`** (it's the one branch in that handler that isn't) — both sides need their own badge cleared.
- **`savePaceHrMap` marks its own edit seen immediately**, so your own save never comes back at you as a notification.
- The panel also shows a plain-language line under the rows (`.pace-hr-note`, e.g. "Sportists laboja 1.8.2026. 21:05"), rendered from **local** time — `meta.at` is UTC, and slicing the date off the ISO string showed the previous day for evening edits in Latvia.
- **Freshness caveat**: the badge is computed from profile data loaded on login / athlete switch. There is no realtime subscription, so an edit made while the other person already has the page open shows up on their next load or athlete switch — same as everything else in this app.

**Why `.panel-header` and not `.collapse-toggle`:** the badge used to be attached to the small ▶/▼ toggle button. As of 2026-07-14, `.planner-panel .collapse-toggle { display: none; }` intentionally hides that button (the whole panel header is clickable instead — see the `"Panel header click (whole area toggles, not just arrow)"` listener in `app.js`). A `display: none` element cannot render pseudo-elements, so a badge attached to a hidden element can never show, no matter how correct the has-entries computation is. If you ever see a badge silently fail to appear, check whether its anchor element got hidden by an unrelated CSS change before assuming the JS logic is wrong.

### "Atcelt" is always `.cancel-action` — the save button in grey

Added 2026-08-02 at the owner's request: a cancel button must be the *same* button as the save button sitting next to it — same radius, weight, padding and hover lift — differing only in colour (grey `#d6d9de` instead of `--lime`). Before this, dialog cancels had **no class at all** and rendered as thin default buttons next to a big lime "Saglabāt".

- Every "Atcelt" in the app carries `cancel-action`: the ten `<button value="cancel" type="submit">` in `index.html`'s dialogs, and the four inline panel forms (`panels/restrictions.js`, `health-journal.js`, `lab-tests.js`, `ruffier-test.js`).
- **In a sidebar panel, add `panel-add-btn` alongside it** (`class="cancel-action panel-add-btn"`). The rule is "cancel looks like the save button *in that same place*", and in a sidebar panel the save button is deliberately the compact `.secondary-action panel-add-btn`, not the big lime one — so a full-size grey cancel there would be bigger than the save it belongs to.
- `.cancel-action` is listed in the shared geometry rule next to `.primary-action`/`.secondary-action` in `styles.css`; keep it there rather than restating radius/weight/padding.

### An icon-only ✏️ / ✕ is always `.icon-action-btn` (+ `.is-delete`)

Added 2026-08-07 at the owner's request. Every bare pencil-and-cross pair that sits on a card or a list row — plan card, log card, self-log card, race chip, diary row, restriction row — carries **both** the shared class and, on the delete, `is-delete`. No box, no fill, `--muted` until pointed at; hover is a faint grey wash and `--accent` for edit, `--danger-bg`/`--danger` for delete. The rule lives next to `.add-day-button`/`.secondary-action` in `styles.css`, i.e. with the rest of the button system.

Before this, the same two actions had four different looks on one screen: a plan card drew a 44px filled `.icon-button` circle beside a framed `.delete-action`, a log card a 40px outlined `.edit-log-btn` box, a race chip a smaller variant again, and the restrictions/diary panels the flat one that won. Five near-identical rule pairs collapsed into one.

- **Keep whatever class the element already had** and add the shared one (`class="edit-restriction-btn icon-action-btn"`). Several of those old names are how the JS finds the button — `document.querySelectorAll(".edit-restriction-btn")` in `panels/restrictions.js` — and are load-bearing, not decoration.
- **Never restyle `.delete-action` to get here.** That class is also the full-size "Dzēst" in dialogs and in the lab-test / Rufjē panel forms; the icon-only deletes were moved *off* it, they did not take it with them.
- **A labelled button is not one of these.** `✏️ Rediģēt` in the race-calendar panel is `.secondary-action-sm` and stays that way — this convention is for the icon alone.
- **The calendar is the one exception, and it is 1.2× of the base — nothing else.** The flat look shrank the target to ~30×18px, which is fine in a sidebar panel used at a desk but not for a thumb in a day column, so `.card-actions`/`.log-actions`/`.race-actions` (all three exist only inside the week calendar's cards) scale font-size and padding by exactly 1.2, to ~36×22. Written as `1.08rem` / `2.4px 7.2px` deliberately: they are the base numbers multiplied, so the two cannot drift apart. If the base changes, re-multiply — don't pick fresh round numbers, and don't add a third size somewhere else.
- **`.card-actions` carries `margin-top: 8px`**, because the feeling badge above it has a top margin and no bottom one, so the row of buttons was otherwise drawn hard against it.

### Time of day is one palette, in one place

`morning` / `afternoon` / `evening` are drawn in exactly three places in `styles.css` and must agree: `.tod-badge.tod-*` (the badge on a card), `.time-of-day-buttons .add-day-button[data-tod=*]` (the coach's "Ieplānot no rīta" buttons in an empty day), and `.tod-radio-label.tod-*` (the restrictions form and the self-log form). Rīts is `#fff7d6`/`#5a4a00`, Pusdiena `#e0f2fe`/`#075985`, Vakars `#fce7f3`/`#9b1c47`.

Until 2026-08-07 the radios had their own set (Rīts pink, Vakars violet) and the restriction card's badge a third one (red), so the same word was three colours in three panels. Anything new that shows a time of day should render `class="tod-badge tod-${tod}"` and add only positioning of its own — `.restriction-tod-badge` is now nothing but `margin-top: 0`, and is the model for that.

**The two forms share the `.tod-radio-label` class but not the input type any more.** The restrictions form (`panels/restrictions.js`) switched to `type="checkbox"` on 2026-08-24, so one entry can cover more than one day-part (e.g. morning **and** evening) — each checked box becomes its own `restrictions` row on save, since a row only ever holds one `time_of_day`. "Visa diena" is kept mutually exclusive with the other three via a `change` listener (checking it clears the rest and vice versa), since it already covers them. The self-log form (`panels/self-log.js`, `name="selfLogTod"`) is a separate radio group in a separate file and stays single-select — don't assume the shared class means shared behaviour.

### Sidebar panel visual conventions (rows, buttons, sizing)

When building or restyling a list-style panel body in the sidebar (the narrow ~300px column), follow the pattern refined in `panels/lab-tests.js` / the `.labtest-*` rules in `styles.css` (added 2026-07-15) as the reference implementation, rather than inventing new spacing/sizing from scratch:

- **The panel's own "add new entry" button** uses `class="secondary-action panel-add-btn"` (both in `styles.css`) — `.secondary-action` gives the light neutral background/thin border instead of `.primary-action`'s solid red/bold (that's reserved for prominent calls-to-action elsewhere, like dialog save buttons — a bold red button for a routine, low-frequency "add" action inside a compact sidebar panel reads as too attention-grabbing), and `.panel-add-btn` is the shared compact-sizing class (smaller font/padding, `width: auto`, its own `margin-top` for spacing above it) used by every panel's add button (lab tests, self-tests, polar-tests, health journal) — extend that one shared class rather than adding a new per-button override each time. No "+" prefix on the label, and the label text itself is always exactly **"Pievienot"** — not "Pievienot paštestu" / "Pievienot ierakstu" / etc. — the same word in every panel, regardless of what's being added (confirmed with the owner 2026-07-15: they want this literally uniform across sections, not just similarly styled). **Placement: always at the bottom of the panel body, after the entry list** (not above it) — moved there 2026-07-15 per the owner's explicit feedback that having it above the list in some panels and below in others (Diary already had it at the bottom, since its "add" form is always inline rather than a dialog) read as an inconsistency once panels were viewed side by side.
- **List row layout**: for rows with per-item action icons/buttons (download, delete, checkboxes — e.g. Lab tests), use `position: relative; display: flex; flex-direction: column;` on the row with padding that reserves space on one side (e.g. `padding: 8px 46px 8px 12px;`), group compact metadata (date, type/status badges) into its own inner flex-wrap container (e.g. `.labtest-info`) so it can wrap onto a second line by itself, and give the actions group `position: absolute; top: 8px; right: 8px;` so they're pinned in a fixed corner, outside the normal wrapping flow — otherwise they get squeezed out or dropped onto their own mostly-empty line when the row's text needs more room (a real, visually-confirmed bug in an earlier iteration of this exact row). For rows with no per-item actions (the whole row is just clickable, e.g. Self-tests/Polar-tests), a simple `display: flex; align-items: center;` row is enough — no need for the pinned-corner treatment.
- **Typography scale inside a row**: dates/timestamps ~`0.8rem`, `font-weight: 600`, `color: var(--muted)` (not full-strength `var(--ink)` — a date is metadata, not the primary content). Small status/type pill badges ~`0.7–0.75rem`, `padding: 1px 6px`, `border-radius: 4px`. The row's main content (name/description) gets no explicit font-size override, so it reads clearly larger/more prominent than its own metadata — don't let the date or a badge end up the same size as, or larger than, the actual content, since nothing in the browser's default styling stops that (an unset `font-size` inherits the page default, which is often *larger* than the small badges next to it — this exact bug hit both the Lab tests and Self-tests/Polar-tests date labels before being fixed 2026-07-15).
- **Date position inside a row**: the date is always the *first* element in the row's metadata line, before any type/status badges (see `.labtest-info`'s child order: date, then type badge, then status badge) — not buried at the end of a details/secondary line. This was missed once on Records (date sat at the end of `.profile-record-details`, after competition/location) because this rule was only implicit in the Lab tests markup and never written down explicitly; write conventions down explicitly rather than leaving them to be inferred from one reference file, since inference is exactly the step that gets skipped under time pressure.
- **Row hover color**: every panel row (Lab tests, Self-tests/Polar-tests, Health journal, Diary) uses `background: var(--panel-row-hover)` on `:hover` — a dedicated CSS variable (`#f7efe2`, a lighter tan than the general-purpose `--surface-hover: #efe6d8` used elsewhere in the app for buttons/dropdowns) added 2026-07-15 specifically so sidebar panel rows get a consistent, lighter hover tone without changing hover color anywhere else in the app. Every row in these four panels should have *some* hover feedback, even rows that aren't clickable (e.g. Diary entries, where only the ✏️/✕ buttons are actionable) — the owner flagged Diary's missing hover as an inconsistency once panels were compared side by side.
- **Add/edit form: inline in the panel, not a `<dialog>`** — Diary was always inline; Restrictions, Health journal, and Lab tests were converted from a popup dialog to an inline form (rendered inside the panel body, below the entry list) on 2026-07-15 at the owner's request. The pattern: a `render*()`-owned `editing<Thing>Id` state var; a `start<Thing>Edit(id)` function that sets it (pass no id / null for "new") and re-renders the panel (plus `scrollIntoView` on the form so editing an entry further down the list is visible); a `cancel<Thing>Edit()` that clears it and re-renders; the form's title/field values/submit-button label all read from `editing<Thing>Id ? entries.find(...) : null` at render time (declarative — don't imperatively poke form field `.value` from the "open" function, the old dialog-era pattern). Self-tests/Polar-tests still use a real `<dialog>` and there's no standing requirement to convert those too — only do it when asked, the same way this one was.
  - **The gap under the add button is 10px, and four panels used to lose it.** `.panel-add-btn` carries `margin-bottom: 10px` and `.planner-panel .panel` has no bottom padding of its own, so that margin is the *only* thing holding the button clear of the panel frame. Where the button sits in a row with "Atcelt"/"Dzēst" (`.health-form-actions`, `.labtest-form-actions`, `.restriction-form-actions`) a shared rule sets `margin: 0` on every button in the row and quietly took it away — those four panels' buttons sat flush against the frame while Polar/Paštesti/Dienasgrāmata/Rekordi had their 10px. Fixed 2026-08-07 by giving the *row* the bottom margin, not each button, so a row that wraps onto a second line does not get the gap in the middle of itself. Measured: all eight panels now end 11px (10 + the 1px border) below the button. If you add a ninth, measure it rather than eyeballing it.
  - **Lab tests conversion also surfaced dead code worth knowing about**: `openLabTestDialog(existing)` accepted an `existing` param and had a fully-built edit mode (title, delete button, pre-filled fields), but nothing in the UI ever called it with a non-null value — there was no ✏️ or row-click affordance, so editing an existing lab test was unreachable. The owner asked to make it reachable (row click → edit) rather than delete the dead branch. Doing that exposed a second, latent bug in the same spirit as the "Izvērtēts checkbox not saving" fix from earlier the same day: `saveLabTest()`'s edit branch called `supabase.from("lab_tests").update(...)` directly instead of going through `updateLabTest()` in `db.js`, so an RLS-blocked update would have silently no-opped instead of showing an error. Fixed by routing it through `updateLabTest()` like the checkbox handler. **Not yet confirmed**: whether an athlete has an UPDATE RLS policy on `lab_tests` for their own rows at all — this edit path was never exercised before, so if the athlete gets the same "Saglabāšana neizdevās (iespējams, trūkst tiesību)" error the coach hit before, the fix is the same one: add an athlete-scoped UPDATE policy in the Supabase dashboard (`using (auth.uid() = athlete_id)`), the same way `lab_tests_update_coach` was added.
- These are visual defaults to reach for unless the user asks for something else for a specific panel — not a mandate to retroactively restyle older panels that already work and haven't been flagged as visually off.

### Laktāta tests — a step test entered as a table, with LT1/LT2 read off the curve

`panels/lactate-test.js`, added 2026-08-10, backed by a new `lactate_tests` table (one row per test, `steps` as a JSON array — no `lactate_steps` child table, since steps are always read and written together with their test, same reasoning as `hr_zones`). New table, new file, new panel — this one was never part of the `app.js`-splitting effort (see TODO.md) and doesn't belong there.

- **What a step needs to count**: a readable pace (`4:30`, or a bare number taken as whole minutes) *and* a lactate reading. A row missing either is silently dropped from the curve and the threshold maths — not from the table, so a coach mid-entry doesn't have a row vanish under them. HR is optional; a threshold found with no HR on either side of it just omits the pulse rather than guessing one.
- **Thresholds are found by linear interpolation between the two stages that bracket the target concentration**, walking stages slowest-to-fastest regardless of the order they were typed in (`lactateUsableSteps` sorts before `lactateThresholdAt` ever sees them). Three are shown: LT1 at the fixed 2.0 mmol/L, LT1 by "lowest reading + 1.0" (the other common way coaches place it, shown side by side rather than picking one), and LT2 at 4.0 mmol/L.
- **Three honest "can't answer" states, not a guessed number**: fewer than two usable stages → no thresholds at all; the target concentration was never reached (test stopped early) → "nav sasniegts"; the *first* stage already sits at or above the target (test started too fast to see the crossing) → "zem testētā diapazona". `lactateThresholdAt` returns `{ belowRange: true }` for the last case specifically so the UI can tell it apart from "never reached" — both are `null`-adjacent but mean opposite things to a coach reading the result.
- **The curve reuses `smoothLinePath()`/`edgeAnchor()` from `panels/stats.js`** (global functions, callable from any panel loaded after it — see the "Splitting app.js" section on cross-file calls) but does **not** reuse `buildFacetHtml()`/`CHART_W`/`PAD`: those are welded to an ordinal x-axis and the fixed 4 stats metrics. A lactate curve's x-axis is a real numeric scale (pace in seconds, faster to the right), so it needed its own `xAt()`. Its own chart constants are prefixed `LT_` (`LT_CHART_W`, `LT_PAD`, …) specifically because the stats ones are bare `const` at global scope — a second unprefixed declaration would be a page-killing `SyntaxError`, not a silent shadow.
- **Both roles can add and edit** (unlike Polar/self-tests/Rufjē, which are athlete-only with the coach reading). The badge therefore follows the pace/HR-map two-way pattern, not the seven-panel one-way pattern: `edited_by`/`edited_at` ride inside each row, `lactateSeenKey()` folds both into the localStorage key so a re-edit by the other side reopens the badge, and the collapse-handler branch that clears it is deliberately not gated on `activeRole === "coach"`.
- **The dialog is intentionally still a `<dialog>`, not inline-in-panel.** The "Sidebar panel visual conventions" note above prefers inline forms for anything converted since 2026-07-15, but a stage table (4-7 rows × 4 columns) does not fit in the ~300px sidebar column at all — Polar tests already established the dialog escape hatch for exactly this shape of form, and `.lactate-dialog` widens the shared `.session-dialog` (`max-width: 620px`) rather than trying to shrink the table.
- **Typing in a stage must not rebuild the step rows** — same caret-loss trap documented elsewhere in this file for the self-log and restrictions forms. `renderLactateSteps()` only rebuilds the DOM when a step is added or removed; every keystroke instead calls `renderLactateResult()`, which reads current values via `readLactateStepsFromDom()` and only touches the result/curve container.

### Fixes and conveniences from the 2026-12-05 critique

- **Athlete-typed text is always `escapeHtml()`-ed** before it goes into a template (log notes, `athlete_comment`, the weekly athlete comment) - it used to be raw HTML in the coach's browser. Other free-text fields (race names, logged duration/pulse) have not been audited yet.
- **Log / edit dialogs ignore Enter in an input** (their only submit button is "Atcelt"); the log dialog asks before Atcelt/Esc throws away anything typed (`logDialogDirty`, reset by both openers).
- Race ✕ asks `confirm()` first.
- The athlete's "📝 Pierakstīt izpildīto" is now "+ Treniņš ārpus plāna", a quiet dashed button (still unconditional). Older notes naming the old label mean this button.
- `scrollToToday()`: athlete, <=1040px, once from `initApp()`.
- `#athleteStepper` wraps the week row's name tag (`#activeAthleteName`) with ‹ › (coach with an athlete picked), `renderAthleteStepper()`; order = the dropdown rows. It was briefly a fixed pill at the bottom of the screen; the owner did not want the name shown twice.
- The athlete does not see the coach's weekly comment box when it is empty and the week is not marked reviewed (`hideCoachBox` in `renderWeekComments()`); it is `hidden`, not removed, because the shared save reads its textareas.

### Work shifts with typed hours (2026-12-05)

Supersedes "A work shift is saved only through its button". The restrictions form has an "Ierobežojums | Darba maiņa" switch (`restrictionKind`; toggles two blocks with `hidden`, no redraw). A shift is either a preset name or typed hours stored as `Maiņa: 13:00-22:00` with `time_of_day` null (`SHIFT_PREFIX`; `isShiftRestriction()` recognises both). No day-part, blocks nothing, no new column. Text typed earlier as an ordinary restriction stays a restriction.

## Conventions

- **UI language is Latvian** — all user-facing strings, labels, day names. Code identifiers and comments are in English.
- Add new Supabase table access as a new function in `db.js`, not inline in `app.js`.
- No localStorage is used for domain data (only for small UI prefs like `calendarMode`, `panelCollapsed`, `rememberLogin`, and "seen/read" ID sets for notification badges) — everything else is Supabase-backed.
- **`body { overflow-wrap: break-word }` is the app-wide floor — don't add per-element copies of it.** Added 2026-08-05 after the owner reported text painted out over a card's border in a 155px day column. A browser breaks only at a space by itself, and `paskriet/30min` has none (a slash followed by a digit is not a break opportunity under UAX #14), so the run was drawn whole, past the box. Half a dozen elements already carried their own `word-break`/`overflow-wrap` (`.session-card p`, `.log-line`, `.log-card h3`, …) and half a dozen others didn't (`.log-notes`, `.task-card`, `.feeling-tag-badge`, `.month-plan`) — the inherited rule closes that gap once instead of every new panel having to remember. `break-word` deliberately, **not** `anywhere`: `anywhere` shrinks an element's min-content width and so can resize flex/grid columns, while `break-word` cannot change any layout width — measured on the week view, the only elements it alters are the overflowing note box and its ancestors getting taller. `white-space: nowrap` still wins wherever something is meant to stay on one line.
- **`.checkbox-row` (Drill, Naglenes, Sacensību apavi, Sacensību uzturs, etc.) sizes to its label text, not full width.** Fixed 2026-07-19: the class used `display: flex`, which is block-level and stretches to fill its container; changed to `display: inline-flex; width: fit-content;` app-wide so every checkbox+label row (in the training builder, edit-plan dialog, anywhere else this shared class is used) shrink-wraps around its own text instead of spanning the whole card/column. Any new checkbox row added later automatically gets this by using the existing `.checkbox-row` class — don't add a one-off width override per element.

## Working carefully in `app.js`

`app.js` has accumulated structural damage from prior low-effort automated edits: duplicate/dead code, half-finished features, inconsistent patterns across similar sections, and state-management bugs (globals drifting out of sync with what's rendered). Given this history, and that the project owner cannot review JS themselves:

- Read the surrounding function fully rather than pattern-matching on a nearby similar-looking function — similar features (e.g. the various `render*Tests` / `renderHealthJournal` / diary sections) do not always follow identical conventions despite looking alike.
- Ask before making a large or sweeping change; prefer small, targeted diffs. Don't "clean up while you're in there" unless asked.
- Commit in small, frequent increments rather than one large commit, so a bad change is easy to spot and revert.
- After editing, actually exercise the affected flow in a browser (open `index.html`, log in as the test account "Testa Sportists" or as coach, click through it) before declaring the task done — there is no test suite to catch regressions. Explain what you tested in plain, non-technical terms.
- **Never commit or push to `main`** — all work happens on `feature` (or another working branch); the user merges to `main` themselves to trigger the Netlify deploy.
- Keep explanations simple and non-technical when talking to the user, and respond in Latvian (per the user's stated preference).

### Verifying in a headless browser (screenshots included)

The owner has standing permission for Claude to take screenshots of the app during testing **and to read them back** — reading a screenshot you just captured is part of the normal verify step, not something to ask about each time. Look at the picture; do not stop at "the script ran without errors". For anything visual (layout, spacing, colour, whether an element is on screen at all), the screenshot *is* the evidence — several bugs this repo has hit were invisible to DOM/computed-style probes and obvious in the image.

The working recipe, refined over several sessions:

- **Stage a copy, don't test in place.** Copy `index.html`, `styles.css`, `db.js`, `auth.js`, `app.js`, `panels/`, `images/` into a scratch dir **under `~/.cache/`** — snap chromium cannot read `/tmp/claude-.../scratchpad`, so a page staged there loads as a blank screen.
- **Stub Supabase.** In the staged `index.html`, replace the `<script src="https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2">` tag with an inline `window.supabase` stub exposing `createClient()` (returning itself), `auth.getSession/onAuthStateChange/signInWithPassword/signOut/updateUser`, and a chainable `from()` whose `then()` resolves `{ data: [], error: null }`. `db.js` does `window.supabase = window.supabase.createClient(...)`, so the stub must be defined *before* it. This keeps tests off the live database entirely.
- **Drive it with a probe script** appended after `app.js`: unhide `#appView`, set the globals the feature needs (`currentUser`, `currentProfile`, `activeRole`, `athletes`, `athleteSelect.value`, the relevant `month*`/`plans`/`restrictions`/… arrays), then call the real `render*()` function. Note `renderProfile()` reads `currentUser.id` and `profile.role`, so those must be set or `render()` throws.
- **`--dump-dom` gives no computed styles**, so a probe must write its findings into a `<pre id="...">` in the page and the shell extracts that element from the dumped DOM. Add `* { transition: none !important }` when reading values that animate.
- **Screenshot with `--screenshot=` plus a wide `--window-size`**, then crop/downscale with PIL (Pillow is available; imagemagick and ffmpeg are not) and open the result with the Read tool. Below 1040px `.planner-panel` becomes an off-canvas fixed drawer, so sidebar-panel screenshots need a wide viewport or the sidebar comes out blank. Chromium also clamps `--window-size` width to ~500px minimum, so a "375px phone" screenshot is really ~500px.
- Playwright's bundled chromium is broken here (missing `libnspr4.so`) — use the system `chromium` binary with `--headless --no-sandbox --disable-gpu --virtual-time-budget=<ms>`.
- **`--screenshot` does not capture `<dialog>` content**, whether opened with `showModal()` or by setting the `open` attribute — the top layer simply isn't painted. Don't waste time trying to force it; verify dialogs by reading their fields and rendered text out of the dumped DOM instead.
- **Top-level `let` in a classic script is not on `window`.** `window.currentProfile = x` from a probe creates a *different* binding that `app.js`'s `let currentProfile` never sees, and the render call then throws on null. Assign with the bare name (`currentProfile = x`).
- **Delete the staged directory when done.**

### The weekly summary was split into three places (2026-08-07)

`.weekly-summary` / `#weeklySummary` is gone. One `weekly_summaries` row used to be
drawn as one box below the calendar holding four figures, two comments and the
coach's "Nedēļa apskatīta". Each of those now lives where it is actually used:

- **The four figures** (`renderWeekNumbers`) sit in `#weekNumbers`, inside the
  `#statsCollapsible` panel body **above** `#statsBar`. They are the only thing
  those charts are drawn from, so they belong next to them. The panel itself was
  moved up to sit directly under `#raceCalendarPanel` and still opens collapsed
  on every load — there is no stored open/closed state and none was added.
- **The two comments** (`renderWeekComments`) sit in `#weekComments`, a band
  directly above the calendar grid: two columns on a desktop, one under the
  other below 720px. Labels are the full "…par aizvadīto/gaidāmo nedēļu".
- **"Nedēļa apskatīta"** moved into `#weekBlockTypeSelect`, after Atpūta behind a
  `.week-nav-divider` — it is a statement about the week, like the three block
  types beside it. Its markup is **static** in `index.html`, so its `change`
  handler is wired once at load and `renderWeekReviewed()` only sets
  `hidden`/`checked`. Do not re-wire it from a render function.

Three things worth knowing before touching this:

- **`renderWeeklySummary()` still exists** and still calls all of it, so the one
  call site at the end of `renderCalendar()` is unchanged. Saving is still one
  shared `change` handler (`wireWeeklySummarySave`) that reads both containers by
  id — splitting the markup did not split the row.
- **`#weekComments` and `#weekNumbers` are hidden in the month view**, the same
  way `#weeklySummary` was; `#weekBlockTypeSelect` (and with it the checkbox) was
  already hidden there.
- **`.ws-comments label { display: grid }` outranks `.checkbox-row`'s
  `inline-flex`** — while the checkbox still lived inside the comment heading it
  rendered stacked, box above its own words. That is why it is not enough to drop
  a `.checkbox-row` into that panel.

**"Šīs nedēļas izpilde ievadīta / vēl nav ievadīta" — a badge with words, not a counter.**
`renderWeekEntryBadge()` writes `#weekEntryBadge` in the stats panel header:
red while none of the four figures is above zero, green once one is.

- **Nothing new is stored for it.** `isWeekEntryFilled()` asks the figures
  themselves — an untouched week simply has none. The owner cannot add a column,
  and this needs no marker at all. An empty box is allowed and counts as 0, so a
  week left entirely empty stays red; that was the owner's choice.
- It reads the **live inputs** when they are on screen (so it flips while the
  athlete types, off an `input` listener) and falls back to the stored row
  otherwise. One function, not two code paths.
- **Both roles see it** — the athlete as the reminder, the coach as the answer to
  "has this week been filled in yet".
- It is a real `<span>`, **not** the `::after { content: attr(data-count) }`
  counter the seven sidebar panels use: a sentence cannot live in an attribute
  badge. `.stats-header-text` wraps the title and the badge in a wrapping flex
  row so that on a phone the badge drops under the title instead of pushing the
  ▶ off the panel.
- The auto-upsert at [app.js:766](app.js#L766) writes computed sums that are
  always zero (see the stats section below), so it cannot flip this badge green.
  If anything ever starts filling `distance_km`/`duration_min` in, that changes.

### The collapse arrow rotates; the glyph is always ▶

`.collapsible:not(.collapsed) .collapse-toggle { transform: rotate(90deg) }` plus
`transform 0.2s` on the base class — the same movement `#mobileMenuBtn`'s
`.menu-btn-arrow` already made. Until 2026-08-07 the JS swapped `textContent`
between ▶ and ▼ in four places, which is why it jumped: **a replaced character
cannot animate**. All four swaps are gone (the collapse handler, the training-bar
toggle, `resetNewTrainingForm`, `updateSidebarPanelLock`); the aria-labels they
also set stayed. `.training-bar:not(.collapsed) .collapse-toggle` already had the
rotation and now inherits the transition too.

Visible on four things only — `#trainingBar`, `#frequentPanel`,
`#raceCalendarPanel`, `#statsCollapsible`. Sidebar panels hide the button
outright (`.planner-panel .collapse-toggle { display: none }`), so nothing
changes there. Measured headless: `--virtual-time-budget` does not advance a CSS
transition reliably, so a transform read after a click comes back as the
*starting* value; kill transitions with an injected `*{transition:none}` and read
the final state instead of waiting.

### "Paveiktā statistika" is four hand-drawn SVG small multiples

Rebuilt twice on 2026-08-02: stacked bars → one combined line chart → **one small multiple per metric**. `buildFacetHtml()` in `panels/stats.js` writes each `<svg>` as a string; there is no chart library and there must not be one (no build step, no CDN, and athlete data must not leave the browser).

**Why four plots and not one.** `run_km` is kilometres, the other three are hours. On a shared axis the hour lines flatten against zero; scaling each line to its own maximum on one plot (which the combined version did) is the classic dual-axis mistake — the crossings are artefacts of the scaling, not facts about the training. Each facet now carries its own `0`/max ticks, so the y axis means something again. **Don't merge them back onto one plot.**

- **The palette is validated, not chosen by eye.** The old red/blue/green/amber set *failed* colourblind separation outright — amber vs green ΔE 3.6 under protanopia against a floor of 8, i.e. indistinguishable. The current hues are categorical slots 1–4 (`#2a78d6` `#eb6834` `#1baf7a` `#eda100`, worst adjacent ΔE 9.1). They live as `--series` on `.chart-series-1…4` in `styles.css` and are inherited by every mark in the facet. Re-validate before changing any of them.
- **Identity never rests on colour**: every facet is titled in plain text, so there is no legend box (one series per plot needs none).
- **`smoothLinePath()` is Catmull-Rom converted to cubic beziers with the control points clamped** to the facet rectangle — without the clamp a steep step bows the curve out through the top or bottom edge.
- **Coordinates are fixed (`CHART_W`/`FACET_H`) and the SVGs are stretched by CSS.** Every facet and the axis row share `PAD`, which is what keeps the x positions aligned across all five SVGs — change the padding in one place only. Lines and grid use `vector-effect: non-scaling-stroke`; **the dots deliberately do not**, or the surface ring swallows the marker at phone width.
- **`getWeeklyTrend`/`getMonthlyTrend` used to clamp their start to a hardcoded `TREND_START = 2026-06-01`**, so in August 2026 every range button returned the same span and looked dead: 4/8/12 months all gave 3 months, and "12 nedēļas" gave 10. Removed 2026-08-02 — periods with nothing logged simply come back as zeros, which the chart draws as a flat line with no label. **Don't reintroduce a date floor**; if the empty tail ever needs trimming, derive it from the athlete's first log entry, not from a constant. (`MIN_WEEK_START` in `app.js` is a different thing — it stops the *calendar* navigating before the portal existed — and stays.)
- **Every number on these charts comes from `weekly_summaries`, one row of four figures typed in per week.** The per-day sums both trend functions also compute from `log_entries` always add zero: `saveLogBtn` and `panels/self-log.js` write `duration_min: 0, distance_km: 0` unconditionally, and the "auto" upsert in `loadNonTemplateData()` ([app.js:733](app.js#L733)) therefore stores zeros too. `getMonthlyTrend` adds the two sources (`+=`) where `getWeeklyTrend` replaces (`=`) — harmless only because one side is always zero. Anything that starts filling `distance_km`/`duration_min` in must fix that first, or every month doubles.
- **A week that straddles a month boundary is split by day count** (`trendWeekMonthDays()` in `db.js`, 2026-08-05). 27 July – 2 August gives 5/7 of its 86 km to July and 2/7 to August. Until then the whole week went to the month holding its **Monday**, which lifted the old month and left the new one empty over its first days — the owner spotted it on the August curve. Two things this depends on: the `weekly_summaries` query starts **six days before** the range, or a week straddling into the first month is never fetched; and the helper counts **whole days** and divides once, because adding `1/7` seven times comes to `0.9999999999999998` and a whole week has to keep every metre of its 100 km. There is no finer data to split with — the figure is typed once per week, so nothing records which of the 86 km were run on the 1st. The weekly chart is untouched.
- **Both range pickers offer 4/8/12** (weeks and months alike, owner's call 2026-08-02); `trendMonths` defaults to 8 so one of the buttons always reads as active.
- **Months are named, not numbered** — `statsMonthName()` runs Intl `lv-LV` through `capitalize()`, so the tooltip and table read "Jūlijs 2026" and the axis "Jūl.". The **year rides a second axis line** (`.chart-axis-year`) under the first period and wherever the year rolls over: inline, "Janv. 2026" collided with "Febr." at twelve months across.
- **Every period is labelled and gets its own vertical hairline** (`.chart-grid-tick`) — no thinning, because the owner wants to see at a glance which point is which month. Past eight labels the axis type steps down (`svg.is-dense`), which is what keeps twelve from touching. The crosshair is `--muted`, not `--line`, or it vanishes into that grid.
- **`edgeAnchor()` anchors the first and last label inwards.** Careful: a `text-anchor` in CSS *beats* the presentation attribute, so `.chart-axis-label`/`.chart-point-label` must NOT declare it — that override silently undid the anchoring once and left both ends hanging outside the card.
- **Every point carries its own figure** (`.chart-point-label`), so nothing has to be hovered for — the owner's call 2026-08-02, and the reason there are no y-axis ticks and no end-of-line label any more (the numbers *are* the scale). **Zero weeks are deliberately left unlabelled**: the point already sits on the baseline, and a row of "0.0" across every untrained week is noise. Labels are clamped into the plot box and hidden below 700px, where 12 of them cannot be read and the tooltip/table take over — `PAD.top` is the room they need, so don't shrink it.
- **`attachStatsHover()` puts one crosshair and one tooltip across all four facets** — that is what gives back the "what did every metric do that week" reading the combined plot had. It reads pixel geometry from the first facet's rendered `getBoundingClientRect()`, so it survives any width. Keyboard arrows mirror hover.
- **There is no table view any more** (removed 2026-11-14 at the owner's request - "Rādīt tabulu" and the table under the charts were not wanted at all). On a desktop every point still carries its own figure; below 700px those labels are hidden, so on a phone a value is reached by tapping the chart (the tooltip). Don't add the table back without being asked.
- Metrics that are zero across the whole period keep their heading but draw no line — a flat line on the baseline says nothing.
- No dark mode: the app is light-only, so there is no second set of steps to validate.

### The athlete's calendar link (`supabase/functions/calendar-feed`, `panels/calendar-link.js`)

Added 2026-11-08 at the coach's request: an athlete can subscribe Google Calendar / the iPhone calendar to their plan, so changes appear without opening the portal.

- **One function, two jobs.** `GET ?a=<athleteId>&t=<token>` returns the `.ics` feed and needs **no login** (calendar apps cannot send one), so the function must be deployed with **"Verify JWT" off**. `POST` with the athlete's session returns their personal link; the token is never built in the browser.
- **The token is `HMAC-SHA256(CAL_SECRET, athleteId)`**, so nothing is stored — the owner cannot run migrations. Changing the `CAL_SECRET` Supabase secret invalidates every link at once; there is no per-athlete revoke.
- **A training with a day-part is an event spanning its part of the day (the owner's spans: rīts 04:00-11:00, pusdiena 11:00-16:00, vakars 16:00-24:00, floating local time; `TOD_SPAN`), a training without one stays all-day** (changed 2026-11-18: a Garmin watch showed "Visa diena", which said nothing). The real training time is still unknown, so the description starts with "No rīta" / "Pusdienā" / "Vakarā" in words. The title is the plain type name without emoji and without "(rīts)", because the watch cuts it at ~30 characters. Races and rest days stay all-day. Trainings, races and rest days only; shifts/restrictions are the athlete's own business. Window: 14 days back to 120 days ahead. Each event has a stable UID (`plan-<id>`), so edits replace the old event.
- **Refresh is the calendar app's choice, not ours** — Google takes hours to a day, iPhone is quicker. The e-mail notifications remain the way to reach someone about an urgent change.
- **The ICS builder is pure** (between the `ICS BUILDER` markers in `index.ts`) so it can be checked in Node without Deno: byte-correct 75-octet line folding (Latvian letters and emoji are multi-byte), escaping, all-day end dates across month/year ends.
- Like the other functions it is pasted into the Supabase dashboard by hand (no CI).

### Splitting `app.js` into smaller files (in progress)

The owner agrees the single ~6100-line `app.js` is itself a source of the recurring damage and wants it split into smaller, focused files (still plain `<script>` tags, no bundler/build step needed) — but has delegated the *how* entirely to Claude, since they can't evaluate JS structure themselves.

**`TODO.md` (repo root) is the plain-language status tracker for this effort** — a Done/Candidates/Won't-move checklist written for the owner to read directly, without needing to ask. Update it whenever a panel is extracted or a candidate is scouted and accepted/rejected, alongside the detailed technical notes below (which stay here since they're written for whoever — human or Claude — needs the *why*, not just the *what*).

**Started 2026-07-14.** Extracted so far: `panels/self-tests.js`, `panels/polar-tests.js`, `panels/health-journal.js`, `panels/lab-tests.js` (2026-07-15), `panels/diary.js` (2026-07-15), `panels/records.js` (2026-07-15), `panels/admin.js` (2026-07-15 — covers create/delete athlete + reset password, all three since they're one coherent coach-only admin feature; the shared `setupPwToggle` helper and its non-admin calls for login/change-own-password fields stayed in `app.js` since those are unrelated features that happened to sit physically next to the admin block), `panels/restrictions.js` (2026-07-16 — previously rejected as an extraction candidate on the theory that its `isTimeSlotRestricted`/`isDayFullyRestricted`/`getRestrictedTods` helpers being called from `app.js`'s calendar renderers made it non-isolated; that turned out not to be a real blocker — in this plain-`<script>`-tag global-scope setup, cross-file function calls work fine as long as the panel file loads before `app.js`, since the calendar renderer only *calls* these functions at render time, never at load time. The whole feature — state, the three calendar-shared helpers, and the render/form logic — moved as one unit). The established, verified recipe for each panel:

1. Identify a panel with its own state variable(s), its own `render*()` function, and its own dialog/save/delete handlers, with minimal cross-references from the rest of `app.js` (check via `grep` before starting).
2. Move that panel's state declarations, "seen/read" tracking helpers, `render*()` function, and dialog/event-listener code into a new `panels/<name>.js` file, verbatim (no behavior changes).
3. Remove the same code from `app.js`. Watch for code that's *physically* interleaved with the panel you're extracting but *logically* belongs to a different panel (this has happened — e.g. a neighboring panel's button listeners sitting in the middle of another panel's block) — leave those in `app.js`.
4. Add the new `<script>` tag to `index.html`, positioned **before** `app.js` (see Architecture note above on why).
5. Bring the panel's markup/CSS in line with the "Sidebar panel visual conventions" section below (add-button class/text/placement, row layout, typography, hover color) as part of the same extraction — don't wait to be asked separately each time; apply it by default whenever a panel is touched, the same way it was retrofitted onto Self-tests/Polar-tests/Health journal/Diary/Records.
6. Verify: `node --check` on every touched `.js` file, grep for duplicate declarations and dangling references to the moved names.
7. Ask the owner to click through the affected feature in the browser before moving to the next panel.

Diary, Records, Admin (athlete management), Restrictions, and Races are now extracted.

**Races was a partial extraction (2026-07-16), not a full one — this is a deliberate exception to the usual "move verbatim" recipe.** Unlike every other panel so far, Races' code was split across two tiers: an isolated tier (state — `races`, `monthRaces`, `seenRaceIds` — the seen-tracking helpers, and the whole race dialog/race-result-dialog/race-calendar-list block: `openRaceDialog`, `openRaceResultDialog`, `renderRaceTab`, `updateRaceCalendarBadge`, `refreshRaceCalendar`, `openRaceCalendarDialog`) which moved cleanly to `panels/races.js`; and a genuinely-interleaved tier that was **deliberately left in `app.js`**:

- The inline race-chip/race-badge HTML built directly inside `renderCalendar` and `renderMonthViewInline` (reading the `races`/`monthRaces` globals directly, not via a function call) — these functions render the whole day cell (plans, restrictions, health, races all interleaved in one template), so pulling just the race lines out would mean editing the most heavily-used rendering code in the app for marginal benefit.
- The race-related branches (`data-edit-race`, `data-delete-race-btn`/`data-race`, `data-log-race`) inside the single shared `calendarGrid.addEventListener("click", ...)` handler, and the race-comment-save branch inside the shared `calendarGrid` `keydown` handler — both handlers are one big delegated listener shared across plans/races/other day-cell actions, not race-specific code that happens to sit nearby.

If you're asked to touch Races again, know that `app.js` still legitimately owns those two pieces — that's not leftover mess, it's the deliberate boundary. Only pull them into `panels/races.js` too if specifically asked, since it would mean editing shared calendar-rendering/event-delegation code rather than moving isolated code.

**`panels/profile.js` extracted 2026-07-16** (athlete profile card + Garmin/Strava/spreadsheet URLs, HR zones, thresholds, pace-HR map) — a clean, fully-isolated extraction like Diary/Records/Admin/Restrictions, no partial-split exception needed. Scouting it surfaced two pieces of dead/redundant code sitting right next to it, both deleted rather than moved:

- `loadProfileData()` — its entire body just re-fetched `records` into the global `records` array a second time on every athlete switch; `loadNonTemplateData()` (called immediately before it, in the same `athleteSelect` change handler) already does that fetch. Pure wasted network round-trip, no other effect — deleted along with its one call site.
- `setupRecordHandlers()` — zero call sites anywhere in the codebase, and its DOM lookups (`addRecordBtn`, `recordDistance`, `recordTime`) don't exist in current `index.html` — leftover from before Records became a dialog-based UI (see `panels/records.js`). Deleted.

**`panels/stats.js` extracted 2026-07-16** (the weekly/monthly training-load bar charts — `renderStats`, tab/range handlers, `statsPeriod`/`trendWeeks`/`trendMonths`/`weeklyTrend`/`monthlyTrend` state). Clean, fully-isolated extraction. `renderWeeklySummary()` (still in `app.js` — it's the weekly km/hours input form, a different, more deeply-woven feature) calls the now-external `renderStats()` after saving, same cross-file-call pattern as every other panel.

Scouting it surfaced a bigger dead-fetch problem than Profile's: `weeklyStats`, `monthlyRunKm`, and `monthlyRunMin` were all fetched from Supabase on every single athlete/week load (three separate queries, via `db.js`'s `getWeeklyStats`/`getMonthlyRunKm`/`getMonthlyRunDuration`) and assigned to global state — but **never read anywhere** in the app. All three globals, their `Promise.all` fetches, and the three now-orphaned `db.js` functions were deleted. If a "monthly running totals" or "weekly stats breakdown" feature is ever wanted again, it needs to be built fresh — this wasn't a working feature with a UI, just a silent, discarded network cost on every load.

**`panels/interval-history.js` extracted 2026-07-16** (the interval-history tabs on the profile sidebar — `renderIntervalHistory`, `renderIntervalHistoryCard`, plus the parsing/derivation layer described below). This was literally the tail end of `app.js` (nothing followed it), the simplest boundary of any extraction so far. No dead code found this time. Note the direction of the calls here is reversed from most other panels: this panel's functions call *into* `app.js`-core shared helpers (`isVarIntervalLine`, `parseSegmentsFromVarLine`, `extractMainPart`, `buildPaceBoundsMap`, `feelingBadgeHtml`, `todLabel`, `badgeForTitle`, `getPaceColor`, `parseAthleteInput`, `allLogEntries`, `allPlans`) rather than being called *by* app.js's calendar/dispatcher — that's fine and doesn't need any special load-order handling, since none of these are invoked until something actually renders the panel (well after every script, including `app.js`, has finished loading and defined its functions).

**Interval-history tabs are derived per athlete, never hardcoded (reworked 2026-08-01).** There used to be a fixed `INTERVAL_DISTANCES = [200,300,400,800,1000]` shown to every athlete, so tabs with no data were always present and a 2km interval had nowhere to appear. Now `buildIntervalHistory()` makes one pass over `allPlans`/`allLogEntries` and returns `{ dist: Map, time: Map }` — length to its `MAX_INTERVAL_SESSIONS` most recent sessions. Things to know before touching it:

- **A length only counts once the athlete has logged that session** (past-or-today plan **and** a matching `log_entries` row). That invariant is what guarantees no tab is ever empty — don't relax it to "any planned interval" without also handling empty tabs.
- **Two kinds of length, one switch.** Coaches write an interval either as a distance (`6x400m`) or as a duration (`6x4min`) — the latter is common. `classifyIntervalLength()` routes each written length through `parseDistanceMeters()` first, then `parseDurationSeconds()`, and the panel shows an Attālums/Laiks segmented control (`.interval-mode-tabs`, a compact restyle of the shared `.view-tabs`) above the length tabs. Both switch buttons are always rendered; the empty side shows a message rather than being hidden (the owner's explicit choice 2026-08-01).
- **The plausibility ranges are load-bearing, not decoration.** The length field in the training builder is free text with no validation, so `"3"` (meaning 3 min) parses as 3 metres. `MIN/MAX_INTERVAL_METERS` (50m–20km) and `MIN/MAX_INTERVAL_SECONDS` (10s–60min) are what stop junk from becoming a visible tab — with a hardcoded tab list this never mattered, with derived tabs it does.
- **A session appears in every tab whose length it contains.** `3x400m + 2x200m` shows up under both 400m and 200m; `400m + 3min` shows up under Attālums 400m *and* Laiks 3min. Confirmed intended with the owner.
- **`.interval-tabs` must stay `flex-wrap: wrap`** — the tab count is unbounded now. And `#intervalHistoryPanel:not(.collapsed) .panel-body` overrides the shared 2000px collapse cap to 4000px because five full cards measure ~1944px; the `:not(.collapsed)` part is required, since an id selector would otherwise beat `.panel.collapsed .panel-body` and the panel could never close again.

**The athlete's own records count too (2026-08-09).** A self-log (`panels/self-log.js`) has no plan behind it, so there is no `Pamatdaļa:` line to anchor on — `extractIntervalLengthsFromText()` reads its free text instead, and `buildIntervalHistory()` now merges both sources and sorts by date before the 5-per-tab cap (it used to lean on `allPlans` already being date DESC).

- **The repetition is the only marker, and it is read both ways round** — `9x400m`, `1×300m`, `8x1km`, `6x3min`, and equally `400m x 9`, `400mx9`, `200 m x 4`. Whichever side carries a unit is the length; with no unit anywhere (`9x400`) the first number is the count.
- **A bare number is never a length.** The executed times sit in the same text (`9x400m- 72, 74.2, 72.5`) and `72` clears the 50m plausibility floor, so it would open a phantom "72m" tab. This was the owner's decision when the feature was specified — don't loosen it. For the same reason a unit-carrying token on its own (`paskrēju uz 10km tempu`) is not enough either.
- **`IV_TEXT_*` use `[ ]`, never `\s`.** A line break gluing two unrelated numbers together is not hypothetical: `caur 2min` ending one line and `200 m x 4` starting the next parsed as one length and lost the 200m. Caught only because the check listed the expected answer per case rather than eyeballing the output.
- The self-log card is drawn by `renderIntervalHistorySelfCard()`, deliberately **without** the coach-comment textarea `renderSelfLogCard()` has: that box is bound to the day, and exactly one of them may exist per day.

**Tempo runs share the panel (2026-08-10).** It is now "Nesenākie intervālu un tempa skrējieni" (the subtitle was dropped) and carries **two identical `.view-tabs interval-mode-tabs` switches**: Intervāli/Tempa skr. above Garums/Laiks ("Attālums" was renamed to "Garums"). `buildIntervalHistory()` returns `{ interval: {dist,time}, tempo: {dist,time} }`; everything below that is unchanged. **No CSS was added** — the second switch is the same markup as the first, which is what the owner asked for.

- **The kind is decided by the training type, never by the content.** `isTempoTitle()` matches the exact type `"Tempa skrējiens"` and nothing else — a coach-written name containing "temp" is not one (owner's choice). Everything else keeps going through the interval reader, which needs an `Nx` and so finds nothing in a training that has none. Don't try to infer the kind from the details string: every easy run would become a tempo run.
- **A tempo run's length is a single written value, so the plausibility ranges do all the work.** 1km–60km and 10min–3h (`MIN/MAX_TEMPO_*`), much narrower than the interval ranges: they are the only thing stopping a stride (`100m`), a rest (`2min`) or a pace from being read as the length of the run. A **bare number is ignored** on both sides — in a plan field `60` is as likely 60 min as 60 km, and in free text it is usually a pulse.
- **A planned tempo run reads slot 0 of the main part** (`splitDetailFields`), i.e. the same positional field `loadTemplateToForm()` fills. It looks up the `Pamatdaļa:` line itself rather than calling `extractMainPart()`, which falls back to the first line — `Iesildīšanās: 15min` would otherwise be read as a 15-minute tempo run.
- **`classifyTempoLength()` runs the token through `normalizeTrainingDetails()` (app.js) first.** That is where `60 min` / `60min` / `60'` / `60 min.` / `60 minūtes` are already folded into one form; reusing it means there is no second list of spellings to keep in step. It is safe on a bare token (no colon → no field branch) and must be called at render time, since app.js loads after this file.
- **A self-logged tempo run only counts a number carrying a unit** (`TEMPO_TEXT_TOKEN_RE`) — `12km`, `40 min`, `1500m`. The unit must follow the number directly, which is what keeps `4:00/km` out (the colon is in the way); `[ ]`, never `\s`, for the same line-break reason as `IV_TEXT_*`. A text holding both a distance and a time appears under both, exactly as an interval session does.
- **`renderIntervalHistory(keep)` takes `"kind"` / `"mode"` from the buttons.** The auto-switches used to run on the render the click itself caused, so pressing an empty side bounced straight back, the button looked dead, and the "nothing on this side" message was unreachable — invisible while there was one switch, obvious the moment a coach with no tempo runs pressed Tempa skr. A **kind** press deliberately does not keep the mode, so a side whose remembered Garums/Laiks is empty still lands on content. An argument-less call (app.js, athlete switch) still auto-switches both.
- **Garums/Laiks and the length tab are remembered per kind** (`intervalHistoryActive[kind]`). Shared state was wrong in both directions: intervals are looked at by length and tempo runs mostly by time.

All TODO.md candidates are now done. Next candidates haven't been scouted yet — look for another panel with its own isolated state var + `render*()` fn + dialog/save/delete handlers, the same way the panels above were identified, before starting.

### The coach's plan emails are one digest per athlete, sent after 10 quiet minutes

Changed 2026-11-10: a coach building a week used to trigger one email per drag, edit or delete (7s after each) and the athlete got ten. Now everything the coach changes for one athlete — edit, move, delete, "Nedēļas plāns gatavs" — is collected in `pendingPlanDigests` (`app.js`, search `PLAN_DIGEST_QUIET_MS`) and goes out as **one** email only after `PLAN_DIGEST_QUIET_MS` (10 min) with no further change to that athlete's plans; every change restarts the clock.

- **Undone changes drop out**: dragging a card back to its first day removes the line, several drags collapse into first-day → last-day, deleting replaces earlier edit/move lines, and a week that stops being full is taken back with `cancelWeekReadyNotification` (which is also how `notifiedFullWeeks` gets cleared). An empty digest cancels its timer.
- **The timer lives in the open tab**, so `pagehide` flushes every waiting digest (and everything still in db.js's `pendingNotificationEmails`) immediately via `sendNotificationEmailOnLeave()` — a `keepalive` fetch using `cachedAccessToken` from `db.js`, because a closing page cannot finish an `await`. Deliberately `pagehide`, **not** `visibilitychange`: switching tabs mid-planning must not send.
- Not part of the digest, still on the 7s `queueNotificationEmail`: "Nedēļa apskatīta", health/restriction emails, the athlete's "Neizpildīts treniņš" to the coach. Adding a brand-new training still sends nothing by itself.

### The exercise library is a dropdown of PDFs, generated from the coach's pasted text

Added 2026-11. The header button "Fiziskās sagatavotības bibliotēka" (`#exerciseLibraryBtn`; renamed from "VFS/SFS/Iesildīšanās/Drill bibliotēka" 2026-11-29) used to open a Google Drive folder; it now drops a list of training instructions, each opening a PDF in a new tab. Groups so far: VFS, SFS, Iesildīšanās.

- **The list is `EXERCISE_PDFS` in `app.js`**: `{ group, items: [{ title, file, time }] }`. Adding a training = one line there + one PDF in `pdf/`. `time` is the whole session as written in the PDF header (`"~45 min"`, `"~35–60 min"`); it is shown on the right of each row and **the list is sorted by it, shortest first, per group** (`exerciseMenuMinutes()`: a range counts as its middle, an empty time goes last). The array order only breaks ties.
- **One dropdown helper, `setupHeaderMenu(btn, list, html)`**, drives both this menu and "Video pamācības" — opening one closes the other (`headerMenuClosers`). Both lists reuse the `.video-menu-list` styles. **The list's `z-index` must stay above the phone header's (1001)**: it was 1000, so on a phone the header buttons painted over the open list.
- **The `▾` on the header menu buttons is `.video-arrow`, hidden at ≤1040px** — it wrapped under the label on a phone.
- **PDFs are built, not written by hand: `pdf-src/build.py`.** `python3 pdf-src/build.py [name]` reads `pdf-src/<name>.txt` and writes `pdf/<name>.pdf` through headless Chromium (`--print-to-pdf`, system `chromium`, staged under `~/.cache` because snap chromium cannot read `/tmp`). No pip packages; there is no PDF rasteriser here, so check the layout by screenshotting the staged HTML. Source format is described at the top of `build.py`: `key: value` header (`grupa`, `nosaukums`, `ilgums`, `fails`), `## Section | time`, `### Block`, `> note` (yellow box), `~` gap, `— Pauze 60'' —` (any line starting `— ` is a grey marker row), and a `(https://…)` link anywhere in a line becomes a clickable "▶ video" (`(label - https://…)` keeps the label). `.gitignore` in `pdf-src/` keeps `__pycache__` out.
- **House style, agreed with the owner — keep it for new PDFs:** no portal name on the page (it gets printed); no subtitle repeating the title; seconds are written `30''`, never `30 s`; dark-green diamond bullets; section times on the right of the headings plus one "Ilgums" line; the coach's wording is kept as pasted, and only obvious typos / broken links / stray symbols are fixed, **and the owner is told which**. A heading like `Pamatdaļa - atkārtojam 2 vai 3 reizes` is split into the heading plus a yellow note.
- **Times are estimates I work out from the text** (timed items summed, `katra kāja/puse` counted twice, rests added, repeats given as a range). They are labelled "aptuveni" and the owner is told so. Cool-down is normally included in the total; the one exception is *Iesildīšanās pirms intensīviem skrējieniem*, where the owner asked for it to be left out.
- **The group is the owner's to name** — when a paste does not say, VFS/SFS was assumed from the content and said so in the reply. A paste may hold several trainings (the A–F "tabulas" text was two); ask before guessing how to split it.
### "Nodzēst plānu" — the coach clears a whole week in one go

The button was labelled "Notīrīt nedēļu" until 2026-11-14, renamed at the owner's request; the id is still `#clearWeekBtn`.

Added 2026-11-14, in the week navigation row next to "Nokopēt plānu" (`#clearWeekBtn`, shown by `render()` to the coach only, in week view, with an athlete picked). Before it, a mistake while planning meant deleting every training by hand with its ✕.

- **It deletes the week's plans and the week's rest-day marks, nothing else.** Races, restrictions, work shifts and comments stay. A rest day is cleared with `upsertDayNote({ …, is_rest_day: false })`, so a comment written on that day survives (same as the existing "remove rest day" paths).
- **A training the athlete has already logged an execution for is never deleted.** `getPlanIdsWithLogs()` (`db.js`) asks the database directly, not the cached `logEntries` — same reason as `getLogEntriesByPlanId()` above: the cache covers only the loaded week and can be stale, and here a stale cache would delete the athlete's data. The confirmation says how many were left.
- **The confirmation lists counts, not sentences with a number in them** ("Tiks dzēsti treniņi: 4") — Latvian declension (1 treniņš / 2 treniņi) is not something to get wrong in a dialog that cannot be undone. There is no undo.
- **Each deleted plan goes through `queuePlanDeleteNotification()`**, exactly like the single ✕: one digest email to the athlete after 10 quiet minutes. The week stops being "full" by itself — `refreshWeekStatuses()` cancels a pending "Nedēļas plāns gatavs" email when the week no longer is.
- Verified headless against a stubbed database: coach sees the button, athlete and month view do not; cancelling changes nothing; confirming leaves the logged plan, other weeks and other athletes alone and clears the rest days.

### "Eliptiskais" is the fifth figure and the fifth chart (2026-11-15)

The weekly figures ("Paveiktā statistika") got a fifth box, `wsElipt` ("Eliptiskais (h)"), and `STATS_METRICS` a fifth facet below Velo (`elipt_min`, `chart-series-5`, violet `#8a5cc7` - **not** run through the colourblind check the first four passed; identity does not rest on colour because every facet is titled). It follows Velo exactly: a real column, `weekly_summaries.elipt_min`.

- **The column needs `supabase/weekly_summaries_elipt.sql` run once** in the Supabase SQL editor. Until then the code degrades instead of failing: the trend queries use `select("*")`, and `upsertWeeklySummary()` retries without `elipt_min` if the database rejects it, so everything else still saves - only the Eliptiskais number is lost.
- It counts in `isWeekEntryFilled()` and in the "auto upsert" emptiness check, like the other four.

### The portal can be installed as an app (2026-11-15)

`manifest.webmanifest` + `sw.js` + icons in `images/app/` (192/512 for Android, 180 for iPhone; a silver glass "TK" plate on dark steel, drawn with PIL (2026-11-18) - replace with a real logo if the owner has one). Installed, it opens full screen with no browser bar.

- **`sw.js` caches nothing, on purpose.** It exists only so Android Chrome offers "Install"; every request still goes to the network, so the `?v=` cache-busting and a fresh deploy behave exactly as before. Don't add caching without thinking about stale code staying on phones.
- **`#installAppBtn` sits under "Pievienot e-pastu paziņojumiem" in the sidebar's `#calendarLinkBox`** (moved there from the header at the owner's request, which also keeps the cramped header alone). A coach never sees that box, so there is a second button, `#installAppBtnCoach`, in the header's right-hand group (owner's choice; short label "Instalēt" where the other header buttons are short); `refreshInstallButtons()` (called from `render()`) shows it only to a coach (`setupInstallBtn()` in `app.js`, next to `setupScreenViewBtn()`): shown on Android only after the browser fires `beforeinstallprompt`, on iPhone always (an alert explains Share -> Add to Home Screen, there is no install prompt on iOS), never when already running standalone.
- Not verifiable headless: the real install flow. The owner has to try it on a phone after deploy. No offline mode and no push notifications.

### Phone header uses the full labels again (2026-11-15)

At the owner's request (the installed app has room), `max-width: 720px` now shows `.label-full` - "Video pamācības", "Portāla lietošanas instrukcija", "Datora skats", "Paziņojumu e-pasts" - instead of `.label-short`. The library's full name is a whole line, so `#exerciseLibraryBtn` shows its own `.label-mid` ("Vingrinājumu bibliotēka"). The 1041-1460px short-label rule is untouched. This reverses the 2026-11-14 "short labels up to 720px" decision, which was made because the header stood 260px tall at 390-414px; measured now, nothing is clipped and the header is 168-240px tall at 320-412px (148px at 720px). If the owner finds it too tall, go back to short labels for the right-hand group only.

### Wide screens are drawn at 80% (2026-11-15)

From 1400px of viewport width up, `body { zoom: 0.8 }` (end of `styles.css`): the owner found 100% "too close" and the browser's 80% "how it should be". It is on `<body>`, not `<html>`, because vh units inside a zoomed element shrink too (`min-height` is compensated with `/ 0.8`). Media queries still see the real width, which is harmless: at 80% there is 25% more room than they assume. A phone pinned to the desktop view (1200px) and anything under 1400px are untouched. Checked only by screenshot at 1400px; modal dialogs (top layer) and the date picker/chart tooltips were not exercised under zoom - look there first if something sits off by 20%. To undo: delete that one media block.

### "Video pamācības" moved inside the library dropdown (2026-11-15)

The separate header button is gone. The library dropdown (`#exerciseMenuList`) ends with a "Video" heading and a "Video pamācības ▸" row (`.video-submenu-trigger`, a `.secondary-action` button like the header ones, added by `setupVideoSubmenu()` in `app.js`); clicking it opens `#videoSubList` (`VIDEO_TUTORIALS`) as a flyout to the right of the library list on screens >= 900px, and just under its row on narrower ones. The library list is as tall as the screen allows (`max-height: calc(100vh - 90px)`) so the whole list shows without scrolling.

**Update 2026-11-29:** the two flyout buttons now sit at the **top** of the library list, not the end: "Video pamācības ▸" and a second one, "Sīkāk par skrējienu tipiem ▸" (the coach at his computer explaining the atjaunojošie / vidējas intensitātes / tempa / garie runs, `SKRIENU_TIPU_VIDEO`, not exercise videos). `setupVideoSubmenus()` builds both from one definition list, inserts them `afterbegin`, and opening one closes the other; each has its own `<div class="video-sub-list">` in `index.html` (`#videoSubList`, `#typesSubList`). Anything below that says the "Video" heading / trigger is at the end of the list is out of date.

**Update 2026-11-29 (later):** the library list now holds only three flyout buttons, in this order: "Video pamācības ▸", "Vingrojumu teksta pamācības ▸" (the PDFs: `EXERCISE_PDF_HTML`, flyout `#pdfSubList`, which is the one that is "as tall as the screen allows" now) and "Sīkāk par skrējienu tipiem ▸". `setupVideoSubmenus()` takes `items` (links) or `html` per button. Whatever above says the PDFs are the main list itself is out of date.

**Menus are placed with `placeFixed()`, which divides by `uiZoom()`**: `<body>` is drawn at `zoom: 0.8` on wide screens, `getBoundingClientRect()` is in real pixels, but `left`/`top` on a fixed element inside the zoomed body are in zoomed ones - without the division the list sat 20% up-left of its button (measured at 1400px). Any new fixed popup positioned from a rect needs the same.

### Empty sidebar lists say "Nav veiktu ierakstu" (2026-11-15)

Health journal, Diary, Restrictions, Records, the five test panels and Laktāta tests show `<p class="panel-empty">Nav veiktu ierakstu</p>` when the athlete has nothing in them, instead of a blank body (Restrictions says "Nav spēkā esošu ierakstu" when only past entries exist, since the past-note sits right under it). A new list panel needs the same. Interval history has had its own messages since earlier; HR zones, pace/HR and thresholds are always forms and need none.

### "Cita veida treniņš" has the warm-up / cool-down tick boxes too (2026-11-15)

Same boxes as a long run (builder and edit dialog): untick them and the fields hide and the lines are left out of the details. `isOtherRun` joins `isEasyOrLong` in the toggle-row / field-visibility branches of `renderCustomBuilder()` and `renderEditPlanBuilder()` and in the Other branches of `getGeneratedTraining()` / `getEditPlanTraining()`. Loading a template or plan already set the boxes from whether the lines exist, so old ones come back correctly; the default for a fresh one is ticked, as before.

**It also offers "Sacensību uzturs", "Naglenes" and "Sacensību apavi"** (2026-11-15): `supportsRaceNutrition()` now includes `OTHER_RUN_TYPE`, and the spikes / race-shoes rows show for it in the builder and the edit dialog. In the Other branch of both generators the footwear line (`✓ Naglenes, Sacensību apavi`) goes after the cool-down and before the nutrition line; reading it back is the generic footwear-line parsing, which was already type-independent.

### Every form label is a grid with a 6px gap - don't override its `display` (2026-11-15)

The base `label` rule is `display: grid; gap: 6px`, which is what holds the caption off its box. `#warmupAdditionalRow` / `#cooldownAdditionalRow` had `display: block`, which ignores `gap`, so "Papildus uzdevums" sat tight on its input while "Garums/ilgums" beside it did not (owner spotted it). Use `display: grid` if a label needs a display override, and when adding a field, measure caption-to-box distance against a neighbour (19px).

### "Taku/kalnu skrējiens" - a free-text type with a fixed name (2026-11-15)

Own row under Tempa skrējiens in the template lists and in "Biežāk lietotie" (`TEMPLATE_GROUPS` key `trail`), icon 🌲 (`badgeForTitle()`; there is no forest-and-mountains emoji, so this is the closest - a drawn image like Eliptiskais's is the alternative). It uses the same form as "Cita veida treniņš" - free-text Pamatdaļa for tasks of any pace and length, warm-up/cool-down ticks, footwear and nutrition options - through `isFreeTextType()`, but has **no Nosaukums box and no icon picker** (title and icon are fixed; `requireOtherRunName()` does not apply). In the render functions `isFree` drives the shared form and `isOtherRun` only the name/icon rows. A new free-text type = add it to `isFreeTextType()`, `knownTypes` (two lists), `TEMPLATE_GROUPS`, both type `<select>`s and `badgeForTitle()`.

Trail runs never offer "Naglenes" (spikes row hidden and cleared for `TRAIL_TYPE`, builder and edit dialog); "Cita veida treniņš" still does.

The main part of the free-text types has no "Drills" box any more (2026-11-15); `#mainDrillsRow` / `#epMainDrillsRow` stay hidden unless an older plan or template already carries a main-part `Drill` line, so that one can still be unticked instead of silently kept.

### The "Cita veida treniņš" icon row has 🌲 and the Eliptiskais image (2026-11-15)

Two more buttons at the end of `#customIconPicker` / `#epIconPicker`, with 6px above the row (`.icon-picker { margin-top: 6px }`). The Eliptiskais one is an image, so its `data-icon` - and therefore the plan's `custom_icon` - holds the `<img>` markup. That is rendered raw at every `custom_icon` site and works, but it is the one place markup is stored in `plans`: if `images/eliptiskais.png` is ever renamed, old plans lose the picture; and `panels/self-log.js` still strips markup (`emojiOnlyIcon()`), which is separate.

The builder / edit-dialog preview of a Velo or Eliptiskais training now reads like the card (title bold, "120min" below, no second "Velo:") - `formatDetailsForCard(details, "preview")` drops the label but keeps the other lines as they were. Template lists still keep the label.

### Iesildīšanās / Atsildīšanās: a tick box on every type that has them (2026-11-28)

Supersedes the 2026-11-15 "tick boxes are gone" note. Every type except VFS/SFS/Velo/Eliptiskais (which have neither part) shows a **tick box beside the heading** (`.section-toggle` inside the `.section-label`; ids `warmupToggleRow`/`cooldownToggleRow` and the `ep…` twins) and the fields show only while it is ticked. **What differs is the starting state**: `warmCoolAlwaysShown(type)` (`app.js`, above `supportsStrides()`) is true for both interval kinds, tempo and trail runs - those start **ticked** (and can be unticked, owner's call); every other type starts **unticked**. The starting state is set where a type is *picked*: the builder's `customType` change listener and the edit dialog's `epType` change handler, **before** the render call. Loading a template or plan sets the boxes from whether the line exists (`hasWarmup`/`hasCooldown`, `epIncludeWarmup = true`), so a tempo plan saved without a warm-up opens unticked. **Unticking, or a closed part, empties its fields** (and the warm-up's Drills box) on every render, so nothing typed earlier slips into the details; `clearCustomBuilderFields()` resets both boxes to unticked. The long run, which always showed a warm-up before, now hides it behind the box (owner's call).

### The athlete dropdown scrolls by itself (2026-11-15)

Opening "Sportisti" sets `#dropdownList`'s `max-height` to the room between the trigger and the bottom of `.planner-panel__scroll` (or the screen), divided by `uiZoom()`; the list has `overflow-y: auto` and `overscroll-behavior: contain`. Before, the absolutely positioned list poked out below the sidebar's scroll box, so the whole sidebar scrolled and the list ran off the screen. ~25 athletes do not fit on a normal screen, so the list itself scrolls; on a tall one it shows everything.

### One year switch for the sidebar lists and the charts (`panels/year-filter.js`, 2026-11-15)

"Gads 2026 | 2027 | Visi" at the top of the sidebar (`#yearFilter`), prepared for 2027 at the owner's request. State is `selectedYear` (number or `"all"`), in memory only. **Default: 2026 until 1 February 2027** (`YEAR_DEFAULT_UNTIL`, the owner may extend it), then the current calendar year. The years offered run from `YEAR_FIRST` (2026) to the current year, but never less than 2027.

- **Nothing is filtered in the database.** Each panel still loads every row and filters when it draws, with `filterByYear(rows, "date")` or, for entries that span days (health journal, restrictions), `filterByYearRange()`; a row with no usable date stays visible. So adding/editing never depends on the filter, and the "unseen" badges and the restrictions count still use every row. Filtered: health journal, diary, self-tests, Polar, Rufjē, lab tests, lactate tests, restrictions (list only), race-calendar list (the cache `raceCalendarRaces` keeps all), interval/tempo history, and the stats charts. A new list panel must call the helper too. Left alone: the calendar, templates, "Biežāk lietotie", week boxes, the weekly review dialog (last 13 weeks).
- **A record belongs to the year of its `date`; an entry spanning New Year (a health entry 30 Dec - 3 Jan) shows in both years.** Adding something dated in another year than the selected one makes it vanish from the list until that year is picked - expected.
- **Stats:** `statsYearArgs()` in `panels/stats.js` turns the year into a range for `getWeeklyTrend(id, n, anchorDate)` / `getMonthlyTrend(id, n, anchorDate)` (the new third parameter ends the period on that date): a past year to 31 Dec, the current year to today, a future year shows its first month. With a year picked the 4/8/12 buttons are replaced by "2026. gads"; "Visi" brings them back with the old last-N behaviour. Note the default is now a whole year of weeks (~46 points in Nov 2026) instead of the last 8.
- Changing the year runs `applyYearFilter()` (`app.js`): reload the two trends, `render()`, redraw the race list.

Under the 80% body zoom every `100vh`-based height must be divided by 0.8 (the sidebar scroll box `.planner-panel__scroll` and `#exerciseMenuList` are, in the last `@media (min-width: 1400px)` block of `styles.css`), or the box ends 20% short of the screen. Do the same for any new viewport-height box.

The year switch also appears inside the race calendar panel (`.year-filter-inline`, above the list). Every `[data-year-filter]` element is drawn by `renderYearFilter()` and clicks are delegated on the document, so the sidebar one and this one always show the same year; an empty list says "Nav sacensību".

### The stats charts: always the last 12 periods, ending where the sidebar's year says (2026-11-18)

Supersedes the stats paragraphs under "One year switch" and the earlier 4/8/12 buttons: the owner wants no range buttons at all. Weekly charts show **16 weeks**, monthly **12 months** (`statsYearArgs()` in `panels/stats.js`; the owner changed weeks 12 -> 16); the sidebar year only moves the end: the current year and "Visi" end today, any other year ends on 31 December. `trimLeadingEmpty()` cuts the empty periods before the first one with data (portal started June 2026), derived from the data and never from a date constant; the recent end is never cut. `buildStatsRangeHtml()` returns "" (kept so the call sites and the dead click handler stay harmless). With ~12 points the axis labels and per-point figures fit as before; the thinning code in `buildAxisLabels()` / `buildFacetHtml()` stays for safety.

Each facet also draws a thin dashed **average trend line** (`.chart-trend`): a least-squares straight line through that metric's points (nedēļas and mēneši alike), clamped to the plot, pointer-events off so the hover is unaffected. Not drawn for an empty metric or fewer than two points.
### "Jautājums trenerim" - one question, one short answer on the record (2026-11-18)

The coach used to answer athletes' comment-questions on WhatsApp. Now the athlete ticks "❓ Jautājums trenerim" in the log dialog (both builders) or the self-log form; it is stored as a bookkeeping `{ section: "_q" }` entry in `log_data` (or `q: true` on the `_self` object) - no new column. `loggedQuestion()`, `questionBlockHtml()` and friends sit next to `loggedTod()` in `app.js`.

- **The answer is a line starting with `↩ ` inside the coach comment that already exists** (`plans.coach_comment`; for a plan-less log or a self-log `day_notes.coach_comment`). "Answered" = such a line exists. Reason: the coach's write access to `log_entries` is unproven (nothing in the code ever updates a log as the coach) and the owner cannot add columns or policies. Cost: several records on one day share the day comment, so one answer marks all of that day's plan-less questions answered.
- The coach sees a one-line reply box (`.question-reply`, handled by `sendQuestionAnswer()`) on a pending question; it appends to the comment (reading the live textarea first, like copy does) and e-mails the athlete straight away via `queueNotificationEmail` (7 s). A new question e-mails the coach (`notifyCoachOfQuestion()`); re-saving an already flagged record does not re-send.
- **A ❓ in front of the athlete's name** (`athleteQuestionSet`, `getOpenQuestionAthleteIds()` in `db.js`: flagged logs of the last 60 days whose plan/day coach comment has no `↩ ` line; refreshed with the other name badges and after an answer). Week view only for the reply box.

### The test account never e-mails the coach (2026-11-18)

`isTestAthleteActive()` in `db.js` (profile or selected athlete named "Testa Sportists") makes both senders (`sendNotificationEmail`, `sendNotificationEmailOnLeave`) drop every `target: "coach"` message, so testing as that athlete cannot reach the real coach. E-mails to the athlete are untouched. It goes by the name, so renaming the test account switches the exception off.
### The week toolbar is two rows in the narrow desktop view (2026-11-16)

At 1041-1460px (a phone in the desktop view is 1200px) the toolbar above the calendar was three rows: date + Slodze/Sacensības/Atpūta, then Horizontāls/Vertikāls + Nedēļas/Mēneša plāns, then the week buttons. The last block of `styles.css` now makes it two: the Horizontāls/Vertikāls switch (`#layoutModeTabs`) is **hidden** in this range (the owner agreed; the vertical layout is a phone thing), the dividers inside the block-type group and the week-button row go, and date, type and tab buttons are smaller. Measured at 1200px with Ubuntu Sans (the nearest installed font to Inter; DejaVu is much wider and still wraps): one line for the label row and one for the week buttons, coach and athlete. At 1100px it still wraps; wider than 1460px is untouched. The coach's name tag stays.

A day column in the week calendar is at least **180px** wide (was 155px; owner, 2026-11-16, so plan titles such as "Atjaunojošais un lēnais skrējiens" do not break mid-word). Seven of them need 1260px, so in the 1200px desktop view on a phone the week scrolls sideways (about 5 of 7 days visible, a little less than before); on wide screens the columns just share the space. This supersedes the "155px / 1085px" figure in "A phone can be pinned to the desktop layout".
### The edit dialog's type picker is the custom dropdown too (2026-11-16)

`#epType` is now a hidden value holder; the visible control is `#epTypeDropdown` (same `.type-dropdown-item` list as the builder, built from `#epType`'s options in `app.js`, kept in step by `syncEpTypeDropdown()` at the top of `renderEditPlanBuilder()`). A native `<select>` cannot show the Eliptiskais picture, which is why the edit dialog had no icon for it. Every `epType.value` read/write and the `change` listener are unchanged. It sits in a `div.field-like`, **not a `<label>`**: a click on a dropdown inside a label is forwarded to the hidden select and closes the list again. A new type must be added to this select's options too (it already was in the list of places).

### A coach's plan card must fit its three icons on a touch screen (2026-11-16)

In the phone's desktop view a day column leaves a card ~92px of row; the pencil, cross and copy icons each had `min-width: 44px` and a 12px gap under `(pointer: coarse)`, so the copy icon fell outside the card. The last `@media (pointer: coarse)` block of `styles.css` now lets the three share the row (`flex: 1 1 0`, 6px gap, ~27px wide, still 40px tall). Measured by injecting the rules into a 115px box (headless cannot emulate a coarse pointer). If a fourth icon is ever added to `.card-actions`, this will not fit either.

### The edit-training dialog is wide on big screens (2026-11-16)

From 1000px of viewport width `#editPlanDialog` is up to 1180px wide and its form is a 3-column grid: Iesildīšanās | Pamatdaļa (`.ep-main-column`) | Atsildīšanās side by side, like the builder, with the type picker, nutrition row, preview and buttons spanning the full width. Measured at 1400px: no vertical scrolling for the Other, variable-interval and long-run types. Narrower screens keep the single column and its scroll. From 1400px the dialog's vh-based `max-height` is divided by 0.8 (the body zoom). Other dialogs (log, race, ...) were not touched.

The heading-to-fields gap under "PAMATDAĻA" in the interval blocks (`#intervalFields`, `#varIntervalFields` and their `ep…` twins) is set by its own rule next to the sibling-margin rule: those blocks wrap their heading and fields, so the "every sibling after the first gets 12px" rule never reached them. Measured equal to the Iesildīšanās gap (edit dialog, same-length intervals).
### The race that holds a personal record is marked 🏆 PB (2026-11-16)

In the race calendar's "Notikušās" list, a race gets a "🏆 PB" chip beside its result when `isRaceCurrentRecord()` (`panels/races.js`) finds a record with the **same date, the same distance (compared as metres) and the same time** as the race - which is exactly what "Saglabāt kā rekordu" writes, so it also marks old records saved that way. A record typed in by hand with a different date does not match, and a better record set later replaces the row, so the mark moves. A marked race no longer offers "Saglabāt kā rekordu" (it is already one), and saving a record redraws the list so the mark appears at once.

Race results (the list chip, the week-calendar race chip, the month "Izpildīts" line) no longer carry a ✅ or a green fill: plain peach (`--surface-hover`, `--edge-soft` border), ink text - the same peach as the rest of the UI (owner, 2026-11-16).
### The 1041-1460px header may wrap as a safety net (2026-11-16)

A phone in the desktop view (pinned to 1200px) showed the header's right-hand buttons ("Telefons", "Mainīt paroli", "Iziet") and the right end of the week-navigation row cut off at the screen edge. **This could not be reproduced headless**: at 1200px, with a wide fallback font and enlarged buttons, nothing overflows (the phone loads the real Inter, and also shows the "Telefona skats" button, which headless hides). The only change made is limited to 1041-1460px: `.app-header`, `.header-left` and `.header-right` may wrap, so what does not fit drops to a second row instead of being clipped; while it fits, nothing changes (header height 96-98px at 1200/1440/1700, same as before). The week-navigation row was **not** touched. If the owner still sees something cut, get a screenshot of the whole page zoomed out and measure from that rather than guessing again. Observed on the phone: the ▾ after "Bibliotēka" was visible, which only happens above 1300px - so the phone's layout width may not be 1200 at all.

### The builder's section row wraps instead of squeezing (2026-11-18)

`.builder-sections-row` (Iesildīšanās | Pamatdaļa | Atsildīšanās | preview) is a **wrapping flex row**, not the old `auto auto auto 300px` grid. At 1041-1460px (a laptop, or a phone pinned to 1200px) the grid squeezed the main-part column to ~60px and its fields spilled over the neighbours. Verified headless at 1050/1100/1200/1300/1460/1600px for all 12 types: no column or control overlaps, and the edit, log and race dialogs are clean too. The ≤1040px blocks switch it back to `display: grid; 1fr`. (The ▲▼ stepper arrows sitting over an interval box are by design.)
### "Biežāk lietotie" lives inside "Treniņu plānošana" (2026-11-18)

`#frequentPanel` is no longer a separate card under the planning bar: it is the last child of `.training-bar-content`, after the form, so it collapses and opens with the bar and stays closed inside it. Two CSS consequences: the bar's open arrow rule is scoped to `.training-bar-header` (the old `.training-bar:not(.collapsed) .collapse-toggle` would have kept the nested arrow turned all the time), and the open bar's `max-height` is 8000px (it was 2000px with `overflow: visible`, which would let a tall bar spill over the panels below).

### Race calendar and statistics sit under the calendar days (2026-11-18)

`#raceCalendarPanel` and `#statsCollapsible` come after `#monthView` at the end of `.calendar-shell` (owner's call), no longer above the week header. Consequence worth knowing: the five weekly figures (`#weekNumbers`) and the red/green "Šīs nedēļas izpilde ievadīta / vēl nav ievadīta" badge are now at the bottom of the page, so an athlete has to scroll down past the week to fill them in. Nothing in JS depends on the order.

### Dialogs may use the whole screen height (2026-11-18)

Every dialog's maximum height comes from one variable, `--dlg-h` (`:root`, top of `styles.css`): the screen height minus 12px (`100dvh` where supported, so a phone's address bar is not counted; `/ 0.8` from 1400px up because of the body zoom). The session, edit and month dialogs and their forms (`- 48px` / `- 40px` for the dialog's own padding) read it. It used to be a hard `90vh` in four places. Measured headless at 1200/1600px and phone width: the log dialog (easy run and intervals), the edit dialog, race/record/password/etc. dialogs do not scroll on a ~820px-high screen; the self-test dialog (about 920px of form) legitimately still does. A new dialog should use the variable, not its own vh number.

### After every push to main, write a "kas ir jauns" text file (owner's rule, 2026-11-18)

Right before (or as part of) each release to `main`, create a new plain-text file in `kas-jauns/` named after the date (`2026-11-18.txt`, a second release the same day gets `-2`): a short Latvian summary of what changed and improved, split into "SPORTISTIEM" and "TRENERIM", written for athletes and the coach to be shared as-is (no technical words, no branch names). Only changes that functionally mean something to a user (new features, fixed bugs, moved things); leave out purely visual details such as hover, colours, spacing, sizes. Mention a new SQL step only if the reader has to do something. Tell the owner the file name.
### The look is silver glass over a snow photo, not sand and peach (2026-11-18, "variant D")

Supersedes "The UI colour is warm sand and peach" and the notes that say peach: the owner chose a metallic look with a snow-street photo (`images/bg-snow.jpg`, 1920px, ~600KB; source unknown, licence not checked). Same token names, new values in `:root`: `--surface*` cool greys (`--surface-hover` #e1e6ec is the floor: `--accent` red text on it is 4.5:1, on `--surface-alt` 4.6:1 - do not darken them), `--btn-bg` a glassy gradient with a darker band across the middle (ink text only; `.delete-action` stays flat for red text, as before), `--edge` silver, `--brand` dark slate (ticked checkboxes, selected athlete tag). `.panel`, `.calendar-shell`, `.stats-collapsible`, `.training-bar`, `.auth-card` and `.year-filter` are glass-look (silver, 92-94% opaque, bright top edge; **no `backdrop-filter` except on the single login card** - it made scrolling lag with ~20 big cards over a fixed photo, 2026-11-18); buttons are pills (block "Look D" at the end of `styles.css`, the day-part buttons keep their colours and a 10px corner); the header shows the photo under a dark scrim with light text. Dialogs and chart colours are unchanged. The app icon (`images/app/icon-{180,192,512}.png`, `?v=2` in the manifest and the apple-touch-icon link) is a silver glass "TK" plate on a dark steel square, drawn with PIL to match; `theme_color`/`background_color` are `#222a35`.

Also in this change: `.calendar-grid` has no `min-height` any more (it was 580px, which left a big empty block under days with little in them); the grid is as tall as the tallest day.
### A work shift is saved only through its button (2026-11-18)

`restrictionShift` (`panels/restrictions.js`) holds the pressed shift button (null = none); the four `SHIFT_PRESETS` buttons are stacked, the pressed one is dark grey (`.is-selected`). Typing the shift name by hand does not make a shift: `saveRestrictionForm()` refuses with an alert, and editing the reason text after pressing un-presses the button, turning it into an ordinary restriction (which needs a day-part). Rows already saved are still read as shifts by their reason text (`isShiftRestriction()`); editing one shows its button as pressed.
### The manual has coach-only sections T1-T9 (2026-11-18)

`pamaciba.html` opens with nine sections "Trenerim" (T1-T9: layout and signs, building a training, training types and their fields, templates/frequent/bulk apply, week calendar actions, execution/questions/week review, sidebar data, e-mails, athlete management). They carry `class="coach-only"` and are hidden (`display: none !important`) unless `<html>` has `is-coach`, which a tiny inline script sets when the URL has `?trenerim=1`. `#guideBtn` in `app.js` opens the manual with that parameter only for the coach. This is a convenience, not security: the text is in the page source. **When a coach-side feature changes, update the matching T section too.**

### A date calendar inside a dialog grows the dialog instead of making it scroll (2026-11-18)

`openDatePicker()` (`date-picker.js`) gives the dialog's form exactly as much bottom padding as the calendar sticks out below its last child, so the dialog gets taller (up to `--dlg-h`); if even that cannot hold it (a short screen) the calendar opens **upwards** (`.dp-popup.dp-up`) over the fields above. Padding is removed when the calendar closes. Measured headless at 1200x800, 1200x1100, 1600x900 and 500x900 on the record dialog: no scrolling in any. Layout is forced by calling the adjust function synchronously after render (a `ResizeObserver` alone did not fire reliably in headless).
`#raceCalendarPanel` and `#statsCollapsible` come after `#monthView` at the end of `.calendar-shell` (owner's call), no longer above the week header. Consequence worth knowing: the five weekly figures (`#weekNumbers`) and the red/green "Nedēļas izpilde ievadīta/neievadīta" badge are now at the bottom of the page, so an athlete has to scroll down past the week to fill them in. Nothing in JS depends on the order.

### A saved entry from another year switches the year to "Visi" (2026-11-18)

Records are NOT year-filtered any more (a personal record is the best ever, whatever year; owner 2026-11-18) and do not call `revealYearOf`. Tests, health journal, diary, lab and lactate tests are filtered by the sidebar year when drawn, so an entry dated 2025 saved while "2026" is selected vanished from the list - the owner read it as "it did not save" (and 2025 is not even a button: the years start at `YEAR_FIRST`). `revealYearOf(dateStr)` (`panels/year-filter.js`) is called by each panel right after it inserts: if the date's year differs from the selected one it sets the switch to "Visi", redraws (`applyYearFilter()`, not awaited) and says so in an alert. A new dated list panel needs the same call.

In the month view's "Izpilde", the athlete's own record (a self-log) carries a 📝 (`.month-self-mark`) beside the type icon inside `.month-type-badge`; `.month-plan-self` reserves the extra room at the right.

### "Neizpildīts treniņš" can always be unticked (2026-11-21)

The tick box under a plan card used to render only while the plan had no execution (`!planLog`). An athlete who ticked it and then recorded an execution lost the box while the card stayed red and marked "!". It now also shows whenever the plan is `completed === false`, and saving a plan-linked execution sets `completed: true` again (`saveLogBtn`).
### `safeGet` is global, and each sidebar panel redraws in its own try/catch (2026-11-21)

The year switch did nothing visible for the sidebar lists (owner: switching to 2027 still showed 2026 entries in the health journal and the diary). Cause: `safeGet()` was declared **inside** `loadNonTemplateData()`, but `applyYearFilter()` and `loadWeekOverviewPlanData()` also called it, so they threw a `ReferenceError` on their first line - `applyYearFilter()` died before `render()`, so nothing was redrawn. It is now a top-level function above `loadNonTemplateData()`. Also, `render()` draws the sidebar panels through one loop with a try/catch per panel (errors go to the console), so one failing panel can no longer leave every panel after it on stale content. Headless check: 2026 / 2027 / "Visi" show exactly their own entries, and a deliberately throwing `renderRecords` leaves the health journal and diary drawn.
### The feeling scale has shorter, conversational wording; old wording still resolves (2026-11-21)

`FEELING_OPTIONS` (`app.js`) keeps its eight levels and colours, but each label is now "Word — short spoken sentence" that never repeats the word (owner's wording for levels 7 and 8, the rest agreed in review). The label string is what is stored in `log_entries.feeling`, so the previous eight sentences live on in `FEELING_LEGACY_LABELS` (same order, one per level): `feelingToLevel()` accepts both (averages), `feelingBadgeHtml()` colours a current label like its level's old sentence, and `currentFeelingLabel()` swaps an old sentence for the current one when a record is reopened (`feelingScaleHtml()` and the log dialog's prefill) - otherwise the old choice would be unticked and dropped on the next save. Verified headless: an old level-6 record and a new level-8 one average to "7.0 - Ļoti labi", and reopening the old one ticks level 6. A reworded scale in future: append the then-current labels to the legacy list, never edit them.
### A race result has a feeling too (2026-11-21)

`#raceResultFeeling` in the race-result dialog holds the same 1-8 scale as a training (`feelingScaleHtml("raceRating", …)`); the choice is stored as the label text in a new `races.result_feeling` column, shown as the usual `feelingBadgeHtml()` badge beside the result in the race list and under it on the week-calendar race chip. **The column needs `supabase/races_feeling.sql` run once.** Until then the save retries without it (the same degradation as `elipt_min`): the result and comment still save, and an alert says the feeling was not stored. Not shown in the month view.
### Past races are light bronze (2026-11-21)

The "Aizvadītās sacensības" card in the week view (`.race-chip` without `.upcoming`) and the race line in the month view (`.month-race-past`, set in `renderMonthViewInline()` for anything but an upcoming race without a result) use `--bronze-bg` / `--bronze-bg-2` / `--bronze-border` / `--bronze-inner` (end of `styles.css`). Upcoming races keep their own colours.

### "Nedēļas plāns gatavs" and "Treniņu plāns atjaunināts" are two e-mails (2026-11-21)

`buildPlanDigestPayloads()` (`app.js`) turns one athlete's waiting digest into up to two e-mails. "Nedēļas plāns gatavs (23.11.–29.11.)" has no change list (a freshly made plan has no changes) and goes once per week - `notifiedFullWeeks` keeps the week after it is sent, so it never repeats (a week only becomes eligible again if it stopped being full while the mail was still waiting). Real edits/moves/deletes go in a separate "Treniņu plāns atjaunināts" with the days; a change to a day inside a week announced as ready in the same batch is dropped (`entry.dates` remembers each line's date), since it belongs to building that week.

### The coach's weekly comment is two boxes in one column (2026-11-21)

One bordered box "Trenera komentārs par aizvadīto/gaidāmo nedēļu" with two textareas split by a thin dark-silver line (placeholders say before / after; `#wsCoachComment` and `#wsCoachCommentAfter`), stored together in `weekly_summaries.coach_comment`, split by the marker line `=== PĒC ===` (`splitCoachWeekComment()` / `joinCoachWeekComment()` in `app.js`); the owner cannot add a column. An old single comment reads as "pirms". Nothing else reads that column. If the "pēc" box is empty no marker is stored.

### "Nedēļa aizpildīta": green cross and one e-mail to the coach (2026-11-21)

A week counts as filled by the athlete when it is fully planned (the cross), has at least one plan, and every plan has a plan-linked log or `completed === false`. `getWeekFilledStatuses()` (`db.js`, logs read by date range, paged) feeds `weekFilledByAthlete`; `weekIndicators()` adds `.week-slot-filled`, which turns only the two cross bars green (`#2f9e44`) - frame and fill keep the block type's colour. `maybeNotifyWeekDone()` (`app.js`, called after `saveLogBtn` saves a plan log and when "Neizpildīts treniņš" is ticked, not awaited) queues one "Nedēļa aizpildīta" e-mail to the coach, remembered per browser in localStorage `notifiedWeekDone` (the owner cannot add a column); the test account's coach mails are dropped as for every other coach e-mail. Nothing mentions Strava on purpose - the portal cannot know about syncing. A not-filled week sends nothing.

### The coach moves a training to another part of the day with one click (2026-11-21)

On a coach's plan card the day-part badge is a clickable `.tod-change` (`data-change-tod`), opening a small `.tod-menu` (`openTodMenu()` in `app.js`, next to the drag code) with Rīts / Pusdiena / Vakars; the current one is ticked, restricted ones (`isTimeSlotRestricted`) are greyed. Picking one only runs `updatePlan(id, { time_of_day })` and queues the usual "Mainīts uzdevums" digest line; nothing is deleted. The drag start ignores the badge. Athletes' cards keep the plain badge.

The edit-training dialog has the same choice too: "Dienas daļa" radios (`epTodGroup`, `name="epTod"`), preselected from the plan and greyed for restricted parts; `saveEditPlanBtn` writes `time_of_day` only when it changed.

### The week type "Atpūta" is a true gold, `--week-gold` (2026-11-21)

Was CSS `gold` (#ffd700); a first try at #d4a017 looked brown and too close to the orange "Slodze", so it is a warm yellow-gold in between. The green "athlete filled the week" cross barely showed on it. `--week-gold: #e6c200` (top of `styles.css`) now colours the week box frame and tint, the "Atpūta" radio when chosen, its week label, the copy-week row and `.week-block-rest`. **Not `--rest`**: that name already exists further down `:root` as the teal rest colour, and a second declaration silently won (the gold came out dark green on the first try). Checked on a mock of 25 athletes.

### A silver line sits between the day-part buttons and "Ieplānot brīvdienu" (2026-11-21)

Only when the rest-day button follows (`.time-of-day-buttons:has(+ .rest-day-toggle-btn)`, last block of `styles.css`). The three day-part buttons keep their yellow / blue / pink: the owner briefly had them made neutral and asked for the colours back the same day.

### "Nedēļa apskatīta" sits inside the coach's comment box (2026-11-21)

Small, in the bottom-right corner of the two-part `.ws-coach-parts` box (owner's request); it no longer floats over the card's top-left. The label is still the one static element from `index.html`, **moved by `renderWeekComments()`**: before the `innerHTML` swap it is put back in `.week-reviewed-row`, afterwards appended into `.ws-coach-parts`, so its listener survives. The coach's field is now a `div.ws-coach-field`, not a `<label>` (a label inside a label would forward clicks to the textarea). The red line under the first part was its own focus outline clipped by the box; the focus ring now goes round the whole box (`:focus-within`). The card's top padding is only reserved while the average-feeling badge exists.

The week's average self-assessment badge moved the same day into the **bottom-right corner of the athlete's comment box** (`.ws-feeling-corner` inside `.ws-athlete-box`), mirroring "Nedēļa apskatīta" in the coach's box; the card's top padding reserved for it is gone. The old `.week-feeling-badge-wrap` rules (desktop and the phone blocks) are now dead CSS - the markup no longer uses that class.

### One button system: glass with dark green-grey ink, red frame only on delete (2026-11-21)

Supersedes the notes that call the ✏️ / ✕ icons "no box, no fill" (`.icon-action-btn`) and the grey `.cancel-action` / flat `.delete-action`. Last block of `styles.css`, "One button system". `--btn-ink` (`#24332f`) is the text/icon colour of every glass button; **Atcelt, Dzēst and Saglabāt are one size** (`.panel-body` ones the compact `.panel-add-btn` size - measured 74x22 each in the health form); **the red frame (`1.5px solid var(--accent)`) is the only thing that marks a delete** (`.delete-action`, `.delete-template-btn`, `.delete-athlete-btn`, `.icon-action-btn.is-delete`); the ✏️ / ✕ / copy icons are 30x30 glass squares (`height: auto; min-height: 36px` on touch). Not changed on purpose: the day-part buttons keep their colours, `.rest-day-toggle-btn` its teal tint, the blue "Mainīt paroli". A new button gets one of these classes - don't colour a delete red any other way.

The three day-part buttons copy the **rest-day button's** shape, rim colour (`--rest-border`) and shadow (pill, glass shadow), not the other way round (owner, 2026-11-21); only the tints differ. Last rule in `styles.css`.

A question still waiting for the coach's answer reads just "❓ Gaida atbildi", in small text on a very light red with a dark frame (`.question-tag:not(.is-answered)`); an answered one keeps the longer "Jautājums trenerim · ✔ atbildēts" (owner, 2026-11-21).

### The answer shows with the question, not in the coach comment (2026-11-21)

An answered question is a very light green box reading "✔ Atbildēts" with the answer text under it (`questionBlockHtml`, `.question-tag.is-answered`); the "↩ …" line is **still stored in the coach comment** (see above) but is never shown there. `plainComment()` strips the answer lines wherever a coach comment is displayed (plan card, day / rest-day / self-log comment, interval-history card) and `keepAnswers()` puts them back whenever a comment box is saved (`saveCommentTextarea`, `sendQuestionAnswer`); a copied plan/rest day takes the plain text only. **Any new place that shows or saves a plan's or day's coach comment must go through those two.**

### Week card boxes are faint gradients; "Gaida atbildi" sits in the note box (2026-11-21)

On the week card the plan box (`.plan-card-centered .task-card`) fades white to a barely-there light red, the execution boxes (`.plan-card-centered .log-card`, `.session-card.log-card`, the self-log text view) white to a barely-there light green (end of `styles.css`). A pending "❓ Gaida atbildi" is plain weight and, when the athlete's white note box comes right before it, is pulled up **inside** that box's bottom-left corner (`.log-notes:has(+ .question-tag:not(.is-answered))` adds the room, a negative top margin moves the tag) - with no note box it stays a line of its own. Relies on `:has()`.

The plan box and the execution box on a week card both have a **2px** frame (owner, 2026-11-21). From 1400px the page is at zoom 0.8, where `2px` becomes 1.6 and Chrome rounds it down to one device pixel, so that block uses `2.5px` (lands on exactly 2). The same trap applies to any other thin border meant to look 2px on a wide screen.

The written lines of an athlete's own record (`.self-log-text-view`) are bold, centred and underlined, like the main line of a planned training (owner, 2026-11-21); the bare `<div>` lines are picked out with `:not([class])`, so the badge and the feeling badge are left alone.

**The coach can change an answer** (2026-11-21): on an answered question the answer is a one-line text box (`.question-answer-input`, `data-question-edit`); a `change` (Enter or leaving the box) runs `sendQuestionAnswer(logId, newText)`, which replaces the old answer lines (an empty text removes the answer, so the question is pending again, nothing e-mailed) and e-mails the new answer to the athlete again. The athlete still sees plain text. Several answers sharing one day are shown joined with " / " and saved back as one.

On the athlete's own record the coach comment box has **no caption above it**; its placeholder reads "Trenera komentārs..." like the planned training's box (owner, 2026-11-21 - a small caption on both was tried and dropped the same day). The athlete's read-only version of that comment is plain text with no caption either.

There is **no "Atbildēt" button** any more (owner, 2026-11-21): the coach's reply box saves on Enter or when it loses focus (`sendNewQuestionAnswer()`, `data-sending` stops a double send while the first is in flight).

**Supersedes the "Gaida atbildi" notes above** (owner, 2026-11-21): an unanswered question is the same box as an answered one, headed "? Neatbildēts" (a plain black ?, not the emoji) on the plan box's light-red gradient (`.question-tag.is-pending`), with the coach's reply input inside it; the athlete sees just the heading. It is no longer tucked into the note box (the `:has()` rules for that are gone).

Stacked boxes inside a week card's execution (athlete's note, question box, coach comment box) are all 10px apart (`.log-inline .log-notes`, `.self-log-card .log-notes`, `.question-tag`, last block of `styles.css`); the question box and the coach box used to touch (owner, 2026-11-21).

The question box heading and the athlete's note text are centred the same way on a planned training and on the athlete's own record (`.question-tag`, `.self-log-card .log-notes`); only the answer text inside the coach's input stays left-aligned (owner, 2026-11-21).

The athlete's own record keeps everything - the written lines, the note, the question box and the coach's comment box - in **one 2px frame** (`.self-log-frame` in `renderSelfLogCard`), light green like a planned training's execution box; only the title, day part and the ✏️ / ✕ icons stay outside (owner, 2026-11-21). On a *planned* training the coach's comment box lives in the plan box above; there is no coach box in the execution box, because a coach reply there would need a column on `log_entries` (see the answer notes above).

On the athlete's own record the title is centred and the written lines are 0.88rem, the same as a planned execution's lines (owner, 2026-11-21).

The thin silver line under the three day-part buttons is now **always** there (above the rest-day button and above a training card), no longer only when the rest-day button follows (owner, 2026-11-21).

### The coach has his own comment box on an execution (2026-11-21)

Under the athlete's execution (and the question box) of a planned training the coach always has a one-line "Trenera komentārs..." box (`.exec-coach-comment`, `execCoachNoteHtml()`); the athlete sees the text as a plain note. It is stored **in the execution's own row**: `log_data` gets a `{ section: "_coach", text }` entry (`loggedCoachNote()`), saved through `updateLogEntry()` from `saveCommentTextarea` (`data-exec-comment`, same autosave as the other comment boxes). **This needs the coach to be allowed to UPDATE `log_entries`: run `supabase/log_entries_coach_update.sql` once** - until then the save shows an alert saying rights are missing. `saveLogBtn` (the athlete re-saving an execution) deletes the old row and inserts a new one, so it **carries the `_coach` entry over** (`keptCoachNote`); a self-log (`panels/self-log.js`) is rebuilt without it, and its coach box still belongs to the day, as before. Every coach comment box on a week card starts as one row (`rows="1"`) and grows with its text (`growCommentBox`), with a small placeholder.

Week-card gaps were tightened by about 3px everywhere (card padding 9px, boxes 6px apart, the 10px gaps between note / question / comment boxes now 7px; last block of `styles.css`) to save height (owner, 2026-11-21). Supersedes the "10px" figure above.

### The edit-training dialog is a glass panel of cards (2026-11-21)

`#editPlanDialog` has a light grey glass background and each part in its own card: `.ep-top-card` (type, icons, day part, nutrition - a wrapper added in `index.html` around the first three controls, no JS touches it), Iesildīšanās, Pamatdaļa, Atsildīšanās and `.ep-preview-card`; the side padding is 14px instead of 24px. Last block of `styles.css`; it replaces the dashed frames inside this dialog only (the builder keeps its dashed ones). Dialogs are not captured by `--screenshot`: a probe copies the dialog's markup into a plain fixed `div` with the same id and classes to look at it.

"Sacensību uzturs" now sits **under** Naglenes / Sacensību apavi, on its own line, in both the builder (`#raceNutritionRow`, inside `.main-content-column`) and the edit dialog (`#epRaceNutritionRow`, inside `.ep-main-column`), no longer first / in the top card (owner, 2026-11-21). Same ids, so no JS changed; `display: flex` is set only `:not([hidden])` because an id rule would otherwise beat `[hidden]`.

### Every dialog has the same glass look (2026-11-21)

`.session-dialog` is a light grey glass panel; its fields sit in glass cards (`.dlg-card`) and the buttons below them. **`dialog-cards.js` (loaded after `date-picker.js`) wraps each form's children before `.dialog-actions` in a `.dlg-card` at load** - the nodes are moved, so ids and listeners keep working; the edit-training dialog (hand-written cards in `index.html`) and the log dialog are skipped. The log dialog's cards are CSS on its existing parts (date, day part, `.log-plan-block`) plus a `.dlg-card.log-extra-card` the two builders in `app.js` wrap around rating + comment + question. A **new dialog** just needs `session-dialog`, a `<form>` and a `.dialog-actions` row. The run skill's `driver.mjs` now also stages `dialog-cards.js` (it copies a fixed file list - add any new top-level script there).

The moved-plan badge ("⇄ no 19.11.") has the same 7px gap below it as the boxes in a week card (`.calendar-grid .switch-badge`, `.switch-badge + .inline-comment`; owner, 2026-11-21).

The clickable day-part badge on a coach's card (`.tod-badge.tod-change`) is a little bigger (0.8rem) with a 1px frame in its own tone so it reads as pressable (owner, 2026-11-21); the athlete's plain badge is unchanged.

### The manual (`pamaciba.html`) has the portal's look (2026-11-21)

Same snow photo (`images/bg-snow.jpg`, fixed), a dark strip behind the title, glass cards (`nav.toc`, `section`), links in `--btn-ink` dark green-grey (not red), and `.btn` - the pill that names a button inside the text - is drawn like a real portal glass button. The page is standalone (its own `<style>`), so it does not pick up `styles.css`; a change to the portal's button look has to be copied into it by hand.

### The Strava activity link is pasted by the athlete (2026-12-05)

Fetching it automatically was ruled out: Strava's API terms (June 2026) allow an athlete's data to be shown only to that athlete, cap an unreviewed app at 10 athletes and need a paid subscription; scraping would need athletes' passwords. Both log dialogs and the self-log form have an optional "Strava aktivitātes saite" field. Stored as `{ section: "_strava", url }` in `log_data`, or `strava` on the `_self` object. `stravaUrlFrom()` (`app.js`) picks the link out of pasted "Share" text and accepts only strava.com / strava.app.link - it runs on save **and** on render, so use `stravaIconHtml(log)` for any new place that shows an execution. Anything else in the field blocks the save with an alert.

### A click outside a changed dialog asks first (2026-12-05)

The app-wide backdrop-click handler (top of `app.js`) closes a dialog silently only while nothing in it was changed; otherwise `keepDialogTyping()` confirms. `dialog.dataset.dirty` is set by any input/change inside it and by the buttons in `DIALOG_EDIT_BUTTONS` - **a new button that changes a dialog's contents without an input event belongs in that list**. A dialog that stays open after a successful save must delete the flag itself. "Atcelt"/Esc ask only in the log dialog.

