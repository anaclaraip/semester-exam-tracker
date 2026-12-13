/* Realm — interface.
 *
 * Views: Today · Calendar · Subjects (syllabus) · Materials (uploads) · Settings.
 * The whole UI is re-rendered from `state` after every change; the study plan
 * is recomputed at the same time (see planner.js), so it always reflects what
 * has actually been done.
 */

let state = loadState();
let plan = null;
let examIndex = new Map();

const VIEWS = ["today", "calendar", "subjects", "materials", "settings"];
const ui = { view: "today", subjectId: null, calMonth: null, calDay: null, jobs: [], busy: false, missed: null, session: null, uploadSubject: null, uploadKind: "slides", collapsed: new Set() };

const viewEl = document.getElementById("view");
const sessionEl = document.getElementById("session");
const formEl = document.getElementById("form-dialog");
const toastEl = document.getElementById("toast");

const KIND_LABEL = { slides: "Lecture slides", notes: "Notes / readings", exam: "Past or practice exam", reference: "Formula sheet / reference" };
const RESULT_LABEL = { correct: "Correct", partially_correct: "Partially correct", incorrect: "Incorrect" };
const RESULT_GRADE = { correct: 3, partially_correct: 2, incorrect: 1 };
const STATUS_LABEL = { new: "Not started", learning: "Learning", strong: "Strong" };
const DIFFICULTY_LABEL = { 1: "Easy", 2: "Medium", 3: "Hard" };
const GRADE_CLASS = { 1: "btn-again", 2: "btn-hard", 3: "btn-good", 4: "btn-easy" };
const RATE_HINT = { 1: "Couldn't recall it", 2: "Recalled with effort", 3: "Recalled it well", 4: "Knew it instantly" };
const PLAN_STATUS = {
  "on-track": ["On track", "ok"],
  tight: ["Tight schedule", "warn"],
  behind: ["Falling behind", "warn"],
  "no-time": ["No study time left", "bad"],
};

/* ---------- Helpers ---------- */

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
const fmtDay = (s, opts) => parseDate(s).toLocaleDateString(undefined, opts);
const fmtShort = (s) => (s ? fmtDay(s, { weekday: "short", day: "numeric", month: "short" }) : "—");
const fmtLong = (s) => fmtDay(s, { weekday: "long", day: "numeric", month: "long", year: "numeric" });
const hhmm = (m) => `${pad2(Math.floor(m / 60) % 24)}:${pad2(m % 60)}`;
const mmss = (sec) => `${Math.floor(sec / 60)}:${pad2(sec % 60)}`;
function relDay(s) {
  const d = daysBetween(plan.today, s);
  return d === 0 ? "today" : d === 1 ? "tomorrow" : d === -1 ? "yesterday" : fmtShort(s);
}
function pageRange(pages) {
  if (!pages || !pages.length) return "";
  const sorted = [...pages].sort((a, b) => a - b);
  return sorted.length === 1 ? `${sorted[0]}` : `${sorted[0]}–${sorted[sorted.length - 1]}`;
}
const subjectById = (id) => state.subjects.find((s) => s.id === id);
function findTopic(topicId) {
  for (const subject of state.subjects) {
    const topic = subject.topics.find((t) => t.id === topicId);
    if (topic) return { subject, topic };
  }
  return {};
}
const hitsOf = (id) => examIndex.get(id) || { count: 0, exams: new Set() };
const formatAnswer = (a) => {
  const lines = String(a || "").split("\n").filter(Boolean);
  return lines.length > 1 ? `<ul>${lines.map((l) => `<li>${esc(l)}</li>`).join("")}</ul>` : `<p>${esc(lines[0] || "")}</p>`;
};

function toast(msg) {
  toastEl.textContent = msg;
  toastEl.classList.add("show");
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => toastEl.classList.remove("show"), 4000);
}

function persist() {
  try {
    saveState(state);
    return true;
  } catch (err) {
    console.error(err);
    toast("Couldn't save: browser storage is full. Delete some materials or export a backup.");
    return false;
  }
}
function commit() {
  persist();
  render();
}

function rematchSubject(subject) {
  for (const m of state.materials) if (m.subjectId === subject.id && m.kind === "exam" && m.questions) matchQuestions(subject, m.questions);
}

/* ---------- Render ---------- */

function render() {
  examIndex = buildExamIndex(state);
  plan = buildPlan(state, examIndex);
  const pending = (plan.days.get(plan.today) || { tasks: [] }).tasks.length;
  if (!state.lastSeen || state.lastSeen.date !== plan.today || state.lastSeen.pending !== pending) {
    state.lastSeen = { date: plan.today, pending };
    persist();
  }
  document.querySelectorAll(".tabs a").forEach((a) => {
    if (a.dataset.view === ui.view) a.setAttribute("aria-current", "page");
    else a.removeAttribute("aria-current");
  });
  const body = { today: viewToday, calendar: viewCalendar, subjects: viewSubjects, materials: viewMaterials, settings: viewSettings }[ui.view]();
  // Re-rendering replaces the DOM: keep keyboard focus on the same control.
  const focusId = document.activeElement && viewEl.contains(document.activeElement) ? document.activeElement.id : "";
  viewEl.innerHTML = viewHead() + body;
  viewEl.querySelectorAll("[data-indeterminate]").forEach((el) => (el.indeterminate = true));
  if (focusId) {
    const el = document.getElementById(focusId);
    if (el) el.focus({ preventScroll: true });
  }
}

/* Editorial page header: eyebrow, title, one-line summary. */
function viewHead() {
  const meta = {
    today: [fmtLong(plan.today), "Today", todaySummary()],
    calendar: ["Revision schedule", "Calendar", "Every session, review and deadline, day by day."],
    subjects: ["Exam tracking", "Subjects", "Syllabus, progress and deadlines for each exam."],
    materials: ["Course library", "Materials", "Every document for every subject, kept until you delete it."],
    settings: ["Preferences", "Settings", "When you study, and how Realm plans it."],
  }[ui.view];
  return `<header class="view-head">
    <p class="eyebrow">${esc(meta[0])}</p>
    <h1 class="view-title">${esc(meta[1])}</h1>
    ${meta[2] ? `<p class="view-lede">${esc(meta[2])}</p>` : ""}
  </header>`;
}

function todaySummary() {
  const pending = (plan.days.get(plan.today) || { tasks: [] }).tasks;
  const done = state.log.filter((l) => l.date === plan.today).length;
  if (!state.subjects.length) return "Add an exam to start your plan.";
  if (!pending.length) return done ? `All ${plural(done, "session")} done. Well studied.` : "Nothing scheduled today.";
  const minutes = pending.reduce((n, t) => n + t.minutes, 0);
  return `${plural(pending.length, "session")} · ${minutes} min left${done ? ` · ${done} done` : ""}`;
}

/* ---------- Shared pieces ---------- */

function taskTitle(t) {
  if (t.title) return t.title;
  if (t.topicId) {
    const { topic } = findTopic(t.topicId);
    return topic ? topic.title : "Removed topic";
  }
  return t.type === "mock" ? "Full practice exam" : "Mixed practice questions";
}

function taskRow(t, { showDate = false } = {}) {
  const subject = subjectById(t.subjectId);
  const when = showDate && t.date ? fmtShort(t.date) : "";
  const time = t.start != null ? `<span>${hhmm(t.start)}</span><span>${hhmm(t.end)}</span>` : t.done ? `<span>Done</span>` : "";
  const notes = [`${t.minutes} min`];
  if (t.done) notes.push(t.grade ? `done · rated ${GRADE_LABEL[Math.round(t.grade)].toLowerCase()}` : "done");
  else {
    notes.push(`deadline ${relDay(t.deadline)}`);
    if (t.overdue) notes.push("overdue");
    if (t.overflow) notes.push("over your daily time");
  }
  return `<li class="task${t.done ? " is-done" : ""}${t.overdue ? " is-overdue" : ""}">
    <div class="task-time">${time}</div>
    <div class="task-main">
      <div class="task-meta"><span class="chip chip-${t.type}">${TASK_LABEL[t.type]}</span><span>${esc(subject ? subject.name : "Deleted subject")}</span>${when ? `<span>${when}</span>` : ""}</div>
      <div class="task-title">${esc(taskTitle(t))}</div>
      <small>${notes.join(" · ")}</small>
    </div>
    ${t.done ? `<span class="done-mark" aria-label="Done">✓</span>` : `<button class="btn-small btn-start" data-action="start-task" data-key="${esc(t.key)}">Start <span aria-hidden="true">→</span></button>`}
  </li>`;
}

const doneTasksOn = (date) => state.log.filter((l) => l.date === date).map((l) => ({ ...l, done: true }));

function meter(label, frac, text) {
  const pct = Math.round(Math.max(0, Math.min(1, frac)) * 100);
  return `<div class="meter">
    <div class="meter-label"><span>${label}</span><span>${text}</span></div>
    <div class="meter-track" role="progressbar" aria-label="${label}" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${pct}"><div class="meter-fill" style="width:${pct}%"></div></div>
  </div>`;
}

/* Last answers Realm checked for a topic, oldest first: filled = correct,
   half = partially correct, outlined red = incorrect. */
function trendStrip(t) {
  const log = (t.ai || []).slice(-8);
  if (!log.length) return "";
  const trend = aiTrend(t);
  const words = log.map((e) => RESULT_LABEL[e.result].toLowerCase()).join(", ");
  return `<div class="trend" role="img" aria-label="Last ${plural(log.length, "checked answer")}: ${words}">
    ${log.map((e) => `<i class="tr-${e.result}" title="${fmtShort(e.date)} · ${RESULT_LABEL[e.result]} · ${e.score}/100"></i>`).join("")}
    ${trend > 8 ? `<span class="small trend-up">improving</span>` : trend < -8 ? `<span class="small trend-down">slipping</span>` : ""}
  </div>`;
}

function subjectStats(s) {
  const studied = s.topics.filter((t) => t.status !== "new");
  const memory = studied.length ? Math.round((100 * studied.reduce((n, t) => n + retention(t, plan.today), 0)) / studied.length) : 0;
  return { learned: studied.length, total: s.topics.length, memory, info: plan.info[s.id] };
}

function subjectCard(s) {
  const { learned, total, memory, info } = subjectStats(s);
  const status = info && PLAN_STATUS[info.status];
  let phase = "";
  if (info && info.learnBy) {
    phase = `Learn everything by <strong>${fmtShort(info.learnBy)}</strong>`;
    if (info.finalStart) phase += ` · final revision ${fmtShort(info.finalStart)}${info.finalEnd !== info.finalStart ? ` – ${fmtShort(info.finalEnd)}` : ""}`;
  }
  const daysLeft = daysBetween(plan.today, s.examDate);
  const countdown = daysLeft < 0 ? "Done" : daysLeft === 0 ? "Today" : String(daysLeft);
  return `<article class="card subject-card${ui.subjectId === s.id && ui.view === "subjects" ? " is-selected" : ""}${daysLeft >= 0 && daysLeft <= 7 ? " is-soon" : ""}">
    <div class="subject-header">
      <div>
        <strong>${esc(s.name)}</strong>
        <div class="small muted">Exam ${fmtLong(s.examDate)}</div>
      </div>
      <div>
        <button class="btn-delete" data-action="delete-subject" data-id="${s.id}" title="Delete subject" aria-label="Delete ${esc(s.name)}">✕</button>
      </div>
    </div>
    <div class="countdown">
      <span class="countdown-num">${countdown}</span>
      <span class="countdown-label">${daysLeft > 0 ? `day${daysLeft === 1 ? "" : "s"} to the exam` : daysLeft === 0 ? "Exam day" : "Exam passed"}</span>
      ${status ? `<span class="status status-${status[1]}">${status[0]}</span>` : ""}
    </div>
    ${meter("Covered", total ? learned / total : 0, `${learned}/${total} topics`)}
    ${meter("Recall strength", memory / 100, learned ? `${memory}%` : "–")}
    ${phase ? `<p class="small phase">${phase}</p>` : ""}
    <button class="btn-text" data-action="open-subject" data-id="${s.id}">Open syllabus <span aria-hidden="true">→</span></button>
  </article>`;
}

/* ---------- Today ---------- */

function viewToday() {
  const today = plan.today;
  const pending = (plan.days.get(today) || { tasks: [] }).tasks;
  const done = doneTasksOn(today);
  const minutes = pending.reduce((n, t) => n + t.minutes, 0);

  let notices = "";
  if (ui.missed) {
    notices += `<div class="notice"><span>${plural(ui.missed.count, "session")} from ${fmtShort(ui.missed.date)} weren't finished. They've been moved into the coming days and your plan has been rebalanced.</span><button class="btn-ghost btn-small" data-action="dismiss-missed">Got it</button></div>`;
  }
  for (const w of plan.warnings) notices += `<div class="notice notice-warn">${esc(w)}</div>`;

  if (!state.subjects.length) {
    return `${notices}
    <section class="card due-section">
      <h2>Get started</h2>
      <ol class="steps">
        <li><a href="#subjects">Add a subject</a> and its exam date.</li>
        <li><a href="#materials">Upload your slides, notes and past exams</a>. Realm turns them into a syllabus of study topics.</li>
        <li><a href="#settings">Set how much time you can study</a> on each day.</li>
      </ol>
      <p>Your day-by-day plan, spaced reviews and practice exams then appear here.</p>
    </section>`;
  }

  const upcoming = [];
  for (let d = addDays(today, 1), i = 0; upcoming.length < 6 && i < 45; d = addDays(d, 1), i++) {
    const e = plan.days.get(d);
    if (e && e.tasks.length) upcoming.push(e);
  }

  const active = state.subjects.filter((s) => s.examDate >= today).sort((a, b) => (a.examDate < b.examDate ? -1 : 1));
  const gaps = active.flatMap((s) => s.topics.map((t) => ({ s, t, gap: knowledgeGap(t) })).filter((x) => x.gap));
  let n = 1;
  const num = () => `<span class="section-num">${String(++n).padStart(2, "0")}</span>`;

  return `${notices}
  <section class="card due-section">
    <div class="section-head">
      <h2><span class="section-num">01</span>Sessions${pending.length ? ` <span class="count">${pending.length}</span>` : ""}</h2>
      <span class="small muted">${minutes ? `${minutes} min left` : ""}</span>
    </div>
    <ul class="task-list">
      ${pending.map((t) => taskRow(t)).join("")}
      ${done.map((t) => taskRow(t)).join("")}
      ${!pending.length && !done.length ? `<li class="empty">Nothing scheduled today. Enjoy the break, or start tomorrow's work early from the calendar.</li>` : ""}
      ${!pending.length && done.length ? `<li class="empty">All done for today. Well studied.</li>` : ""}
    </ul>
  </section>

  ${gaps.length ? `<section class="card attention">
    <div class="section-head">
      <h2>${num()}Needs attention <span class="count">${gaps.length}</span></h2>
      <span class="small muted">From answers Realm checked</span>
    </div>
    <p class="small">You've struggled with these more than once. They now come back sooner in your plan; a short targeted practice helps most.</p>
    <ul class="gap-list">${gaps.map(({ s, t, gap }) => `<li class="gap-item">
      <div class="gap-main">
        <div class="task-meta"><span>${esc(s.name)}</span></div>
        <div class="task-title">${esc(t.title)}</div>
        ${gap.concepts.length ? `<p class="small">Misunderstanding: <strong>${gap.concepts.map(esc).join(", ")}</strong></p>` : ""}
        ${trendStrip(t)}
      </div>
      <button class="btn-small btn-start" data-action="practise-topics" data-subject="${s.id}" data-ids="${t.id}">Practise <span aria-hidden="true">→</span></button>
    </li>`).join("")}</ul>
  </section>` : ""}

  <section class="card">
    <h2>${num()}Coming up</h2>
    ${upcoming.length ? `<div class="upcoming">${upcoming
      .map((e) => `<div class="upcoming-day">
          <div class="upcoming-head"><strong>${esc(relDay(e.date))}</strong><span class="small muted">${e.tasks.reduce((n, t) => n + t.minutes, 0)} min</span></div>
          <ul>${e.tasks.map((t) => `<li><span class="chip chip-${t.type}">${TASK_LABEL[t.type]}</span> ${esc(taskTitle(t))}</li>`).join("")}</ul>
        </div>`)
      .join("")}</div>` : `<p>Nothing planned yet. Add topics to your subjects or upload materials.</p>`}
  </section>

  <h2 class="section-title">${num()}Exams</h2>
  <section class="subjects-grid">${active.map(subjectCard).join("") || `<p>No upcoming exams.</p>`}</section>`;
}

/* ---------- Calendar ---------- */

function viewCalendar() {
  const today = plan.today;
  const month = ui.calMonth || today.slice(0, 7);
  const selected = ui.calDay || today;
  const firstDay = `${month}-01`;
  const start = addDays(firstDay, -((weekday(firstDay) + 6) % 7)); // weeks start on Monday
  const label = parseDate(firstDay).toLocaleDateString(undefined, { month: "long", year: "numeric" });
  const weekdays = Array.from({ length: 7 }, (_, i) => fmtDay(addDays("2024-01-01", i), { weekday: "short" }));

  let cells = "";
  for (let i = 0; i < 42; i++) {
    const d = addDays(start, i);
    const e = plan.days.get(d);
    const tasks = e ? e.tasks : [];
    const done = state.log.filter((l) => l.date === d);
    const exams = state.subjects.filter((s) => s.examDate === d);
    const planned = tasks.reduce((n, t) => n + t.minutes, 0);
    const doneMin = done.reduce((n, l) => n + (l.minutes || 0), 0);
    const base = e ? e.base : Number(state.settings.weekdayMinutes[weekday(d)]) || 0;
    const load = base ? Math.min(1, (planned + doneMin) / base) : 0;
    const types = [...new Set(tasks.map((t) => t.type))];
    const cls = ["cal-cell", d.startsWith(month) ? "" : "is-out", d === today ? "is-today" : "", d === selected ? "is-selected" : "", tasks.some((t) => t.overflow) ? "is-over" : "", exams.length ? "has-exam" : ""].filter(Boolean).join(" ");
    cells += `<button class="${cls}" data-action="cal-day" data-date="${d}" aria-pressed="${d === selected}" aria-label="${esc(fmtLong(d))}: ${plural(tasks.length, "session")}${exams.length ? `, exam: ${esc(exams.map((s) => s.name).join(", "))}` : ""}">
      <span class="cal-num">${parseDate(d).getDate()}</span>
      ${exams.map((s) => `<span class="cal-exam">${esc(s.name)}</span>`).join("")}
      ${tasks.length ? `<span class="cal-count">${tasks.length} · ${planned}m</span>` : ""}
      ${done.length ? `<span class="cal-done">✓ ${done.length}</span>` : ""}
      <span class="cal-dots">${types.map((t) => `<i class="dot dot-${t}"></i>`).join("")}</span>
      ${base ? `<span class="cal-load"><i style="width:${Math.round(load * 100)}%"></i></span>` : ""}
    </button>`;
  }

  const dayEntry = plan.days.get(selected);
  const dayTasks = dayEntry ? dayEntry.tasks : [];
  const dayDone = doneTasksOn(selected);
  const dayExams = state.subjects.filter((s) => s.examDate === selected);
  const base = dayEntry ? dayEntry.base : Number(state.settings.weekdayMinutes[weekday(selected)]) || 0;
  const isOff = state.settings.blockedDates.includes(selected) || !base;

  return `<section class="card">
    <div class="section-head">
      <h2>${esc(label)}</h2>
      <div class="row">
        <button class="btn-ghost btn-small" data-action="cal-month" data-delta="-1" aria-label="Previous month">‹</button>
        <button class="btn-ghost btn-small" data-action="cal-month" data-delta="0">Today</button>
        <button class="btn-ghost btn-small" data-action="cal-month" data-delta="1" aria-label="Next month">›</button>
      </div>
    </div>
    <div class="cal-grid" role="group" aria-label="${esc(label)}">
      ${weekdays.map((w) => `<div class="cal-weekday" aria-hidden="true">${esc(w)}</div>`).join("")}
      ${cells}
    </div>
    <div class="legend small">
      ${Object.keys(TASK_LABEL).map((t) => `<span><i class="dot dot-${t}"></i>${TASK_LABEL[t]}</span>`).join("")}
      <span><i class="legend-bar"></i>Planned vs. available time</span>
    </div>
  </section>

  <section class="card">
    <div class="section-head">
      <h2>${esc(relDay(selected) === fmtShort(selected) ? fmtLong(selected) : `${relDay(selected).replace(/^./, c => c.toUpperCase())} · ${fmtShort(selected)}`)}</h2>
      <span class="small muted">${isOff ? "Rest day" : `${base} min available`}</span>
    </div>
    ${dayExams.map((s) => `<div class="notice notice-exam"><strong>Exam:</strong> ${esc(s.name)}</div>`).join("")}
    <ul class="task-list">
      ${dayTasks.map((t) => taskRow(t)).join("")}
      ${dayDone.map((t) => taskRow(t)).join("")}
      ${!dayTasks.length && !dayDone.length ? `<li class="empty">${selected < today ? "Nothing was logged on this day." : "Nothing planned for this day."}</li>` : ""}
    </ul>
  </section>`;
}

/* ---------- Subjects & syllabus ---------- */

function viewSubjects() {
  const selected = ui.subjectId && subjectById(ui.subjectId);
  return `<section class="card">
    <h2>Add exam subject</h2>
    <form id="subject-form" data-form="add-subject">
      <input type="text" name="name" placeholder="e.g., Algorithms & Data Structures" aria-label="Subject name" required />
      <input type="date" name="examDate" aria-label="Exam date" required />
      <button type="submit">Add Subject</button>
    </form>
  </section>

  <section class="subjects-grid">${state.subjects.map(subjectCard).join("")}</section>
  ${selected ? subjectDetail(selected) : state.subjects.length ? `<p class="hint-center">Open a subject to see and edit its syllabus.</p>` : ""}`;
}

function subjectDetail(s) {
  const valid = new Set(s.chapters.map((c) => c.id));
  const loose = s.topics.filter((t) => !valid.has(t.chapterId));
  const chapters = [...s.chapters.map((c) => ({ ...c, topics: s.topics.filter((t) => t.chapterId === c.id) }))];
  if (loose.length) chapters.push({ id: "", title: "Other topics", topics: loose });

  const picked = selectedIds(s);
  return `<section class="card syllabus" id="syllabus">
    <div class="section-head">
      <h2>${esc(s.name)}: syllabus</h2>
      <button class="btn-delete" data-action="close-subject" aria-label="Close syllabus">✕</button>
    </div>
    <form class="subject-meta" data-form="subject-meta" data-id="${s.id}">
      <label class="field"><span>Name</span><input name="name" value="${esc(s.name)}" required /></label>
      <label class="field"><span>Exam date</span><input type="date" name="examDate" value="${s.examDate}" required /></label>
      <button type="submit" class="btn-ghost">Save</button>
    </form>

    ${examInsights(s)}

    ${chapters.length ? `<p class="small syllabus-help">Tick topics, or a chapter to take all of its topics, to build a practice session from just those. <span class="legend"><span class="status-dot status-new"></span>Not started <span class="status-dot status-learning"></span>Learning <span class="status-dot status-strong"></span>Strong</span></p>` : `<p>No topics yet. <a href="#materials">Upload slides or notes</a> to build the syllabus automatically, or add chapters and topics by hand below.</p>`}
    ${chapters
      .map((c) => {
        const learned = c.topics.filter((t) => t.status !== "new").length;
        const key = c.id || `loose-${s.id}`;
        const collapsed = ui.collapsed.has(key);
        const nPicked = c.topics.filter((t) => picked.has(t.id)).length;
        const all = c.topics.length > 0 && nPicked === c.topics.length;
        return `<div class="chapter${collapsed ? " is-collapsed" : ""}">
        <div class="chapter-head">
          ${c.topics.length ? `<input type="checkbox" class="pick" id="pickc-${key}" data-change="pick-chapter" data-subject="${s.id}" data-chapter="${c.id}" ${all ? "checked" : ""} ${nPicked && !all ? "data-indeterminate" : ""} aria-label="Select all ${plural(c.topics.length, "topic")} in ${esc(c.title)}" />` : `<span class="pick-spacer"></span>`}
          <button type="button" class="chapter-toggle" data-action="toggle-chapter" data-key="${key}" aria-expanded="${!collapsed}">
            <span class="chapter-title">${esc(c.title)}</span>
            <span class="small muted">${nPicked ? `<span class="picked-count">${nPicked} selected</span> · ` : ""}${learned}/${c.topics.length} studied</span>
            <span class="chev" aria-hidden="true"></span>
          </button>
          ${c.id ? `<button class="btn-delete" data-action="delete-chapter" data-subject="${s.id}" data-id="${c.id}" aria-label="Delete chapter ${esc(c.title)}">✕</button>` : ""}
        </div>
        <div class="topics-list" ${collapsed ? "hidden" : ""}>
          ${c.topics.map((t) => topicRow(s, t, picked.has(t.id))).join("") || `<p class="small">No topics in this chapter.</p>`}
          ${c.id ? `<form class="topic-form" data-form="add-topic" data-subject="${s.id}" data-chapter="${c.id}">
            <input type="text" name="title" placeholder="Add study topic..." aria-label="New topic in ${esc(c.title)}" required />
            <button type="submit" aria-label="Add topic">+</button>
          </form>` : ""}
        </div>
      </div>`;
      })
      .join("")}
    <form class="topic-form" data-form="add-chapter" data-subject="${s.id}">
      <input type="text" name="title" placeholder="Add chapter or module..." aria-label="New chapter" required />
      <button type="submit">Add chapter</button>
    </form>
    ${s.topics.length ? pickBar(s, picked) : ""}
  </section>`;
}

/* ---------- Topic selection ---------- */

function selectedIds(s) {
  const valid = new Set(s.topics.map((t) => t.id));
  return new Set((state.selection[s.id] || []).filter((id) => valid.has(id)));
}
function setSelection(s, ids) {
  state.selection[s.id] = [...ids];
  persist();
  render();
}

/* What a practice session over these topics would contain. */
function poolFor(s, ids) {
  let cards = 0;
  let exam = 0;
  for (const t of s.topics) if (ids.has(t.id)) cards += t.cards.length;
  for (const m of state.materials) if (m.subjectId === s.id && m.kind === "exam" && m.questions) exam += m.questions.filter((q) => q.topicId && ids.has(q.topicId)).length;
  return { cards, exam, total: cards + exam };
}

function pickBar(s, picked) {
  if (!picked.size) {
    return `<div class="pick-bar" role="region" aria-label="Practice selection">
      <p class="pick-summary"><strong>No topics selected.</strong> <span class="muted">Scheduled practice covers the whole subject; select topics to practise just those.</span></p>
      <div class="row"><button type="button" class="btn-ghost btn-small" data-action="pick-all" data-subject="${s.id}">Select all topics</button></div>
    </div>`;
  }
  const chosen = s.topics.filter((t) => picked.has(t.id));
  const pool = poolFor(s, picked);
  const n = Math.min(pool.total, 12);
  const names = chosen.slice(0, 3).map((t) => esc(t.title)).join(", ") + (chosen.length > 3 ? ` and ${chosen.length - 3} more` : "");
  return `<div class="pick-bar is-active" role="region" aria-label="Practice selection" aria-live="polite">
    <div class="pick-summary">
      <p><strong>${plural(chosen.length, "topic")} selected</strong> · ${names}</p>
      <p class="small">${pool.total ? `${plural(pool.total, "question")} available: ${pool.cards} from your topics${pool.exam ? `, ${pool.exam} from past exams` : ""}. A session asks ${n}.` : "No questions for these topics yet. Add key points or your own questions via Edit, or upload a past exam."}</p>
    </div>
    <div class="row">
      <button type="button" data-action="practise-selection" data-subject="${s.id}" ${pool.total ? "" : "disabled"}>Practise ${pool.total ? plural(n, "question") : "selected"}</button>
      <button type="button" class="btn-ghost btn-small" data-action="pick-clear" data-subject="${s.id}">Clear</button>
    </div>
  </div>`;
}

function topicRow(s, t, isPicked) {
  const tasks = plan.byTopic.get(t.id) || [];
  const learnTask = tasks.find((x) => x.type === "learn");
  const next = tasks.find((x) => x.type !== "learn");
  const hits = hitsOf(t.id);
  const gap = knowledgeGap(t);
  const meta = [];
  if (t.status === "new") {
    if (learnTask) meta.push(`Learn <strong>${relDay(learnTask.date)}</strong> · deadline ${fmtShort(learnTask.deadline)}`);
    else if (s.examDate > plan.today) meta.push("Not scheduled yet");
  } else {
    meta.push(`Recall ${Math.round(retention(t, plan.today) * 100)}%`);
    if (next) meta.push(`next ${TASK_LABEL[next.type].toLowerCase()} <strong>${relDay(next.date)}</strong> (by ${fmtShort(next.deadline)})`);
  }
  meta.push(`~${learnMinutes(t)} min`);
  if (t.srs.lapses) meta.push(`forgotten ${plural(t.srs.lapses, "time")}`);
  if (hits.count) meta.push(`<span class="exam-hit">★ ${plural(hits.count, "past-exam question")}${hits.exams.size > 1 ? ` in ${hits.exams.size} exams` : ""}</span>`);

  return `<div class="topic-item${isPicked ? " is-picked" : ""}${gap ? " has-gap" : ""}">
    <input type="checkbox" class="pick" id="pick-${t.id}" data-change="pick-topic" data-subject="${s.id}" data-id="${t.id}" ${isPicked ? "checked" : ""} />
    <label class="topic-main" for="pick-${t.id}">
      <span class="topic-title"><span class="status-dot status-${t.status}" title="${STATUS_LABEL[t.status]}"></span>${esc(t.title)}</span>
      <small class="muted">${STATUS_LABEL[t.status]} · ${meta.join(" · ")}</small>
      ${gap ? `<span class="gap-flag">Knowledge gap${gap.concepts.length ? `: ${gap.concepts.map(esc).join(", ")}` : ""}</span>` : ""}
      ${trendStrip(t)}
    </label>
    <div class="topic-actions">
      <label class="diff"><span>Difficulty</span>
        <select class="select-small" data-change="difficulty" data-id="${t.id}" aria-label="Difficulty of ${esc(t.title)}">
          ${[1, 2, 3].map((d) => `<option value="${d}" ${t.difficulty === d ? "selected" : ""}>${DIFFICULTY_LABEL[d]}</option>`).join("")}
        </select>
      </label>
      ${gap ? `<button class="btn-ghost btn-small" data-action="practise-topics" data-subject="${s.id}" data-ids="${t.id}">Practise</button>` : ""}
      <button class="btn-text" data-action="study-topic" data-id="${t.id}">${t.status === "new" ? "Study" : "Review"} now <span aria-hidden="true">→</span></button>
      <button class="btn-text btn-quiet" data-action="edit-topic" data-id="${t.id}">Edit</button>
      <button class="btn-delete" data-action="delete-topic" data-id="${t.id}" aria-label="Delete ${esc(t.title)}">✕</button>
    </div>
  </div>`;
}

function examInsights(s) {
  const exams = state.materials.filter((m) => m.subjectId === s.id && m.kind === "exam" && m.questions);
  if (!exams.length) return "";
  const questions = exams.flatMap((m) => m.questions);
  const top = s.topics
    .map((t) => ({ t, h: hitsOf(t.id) }))
    .filter((x) => x.h.count)
    .sort((a, b) => b.h.exams.size - a.h.exams.size || b.h.count - a.h.count)
    .slice(0, 6);
  const typeCounts = {};
  for (const q of questions) if (q.type !== "other") typeCounts[q.type] = (typeCounts[q.type] || 0) + 1;
  const types = Object.entries(typeCounts).sort((a, b) => b[1] - a[1]).slice(0, 6);
  const maxType = types.length ? types[0][1] : 1;
  const unmatched = questions.filter((q) => !q.topicId).length;

  return `<section class="insights">
    <h3>Past exam patterns</h3>
    <p class="small">${plural(questions.length, "question")} analysed from ${plural(exams.length, "exam")}. Frequently examined topics are reviewed more often in your plan.</p>
    <div class="insight-grid">
      <div>
        <h4>Most examined topics</h4>
        ${top.length ? `<ol>${top.map((x) => `<li>${esc(x.t.title)} <span class="small muted">· ${plural(x.h.count, "question")}${x.h.exams.size > 1 ? `, recurring in ${x.h.exams.size} exams` : ""}</span></li>`).join("")}</ol>` : `<p class="small">No questions linked to topics yet.</p>`}
      </div>
      <div>
        <h4>Question styles</h4>
        ${types.length ? `<ul class="type-bars">${types.map(([type, n]) => `<li><span>${esc(type[0].toUpperCase() + type.slice(1))}</span><span class="bar"><i style="width:${Math.round((n / maxType) * 100)}%"></i></span><span class="small">${n}</span></li>`).join("")}</ul>` : `<p class="small">Not enough data yet.</p>`}
      </div>
    </div>
    ${unmatched ? `<p class="small">${plural(unmatched, "question")} couldn't be linked to a topic yet. They still appear in practice exams, and you can link them by hand under <a href="#materials">Materials</a>.</p>` : ""}
  </section>`;
}

/* ---------- Materials ---------- */

const DOC_ACCEPT = ".pdf,.pptx,.docx,.txt,.md,.markdown";
const FORMAT_LABEL = { pdf: "PDF", pptx: "PPTX", docx: "DOCX", txt: "TXT", md: "MD" };

function fmtSize(bytes) {
  if (!bytes) return "";
  return bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}
function fmtAdded(m) {
  if (m.addedAt) {
    const d = new Date(m.addedAt);
    return `${fmtShort(fmtDate(d))}, ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  }
  return fmtShort(m.uploadedAt);
}

function viewMaterials() {
  const subjectOptions = state.subjects.map((s) => `<option value="${s.id}" ${s.id === ui.uploadSubject ? "selected" : ""}>${esc(s.name)}</option>`).join("");
  const pending = state.materials.filter((m) => m.pending);
  const working = ui.jobs.find((j) => j.status === "working");
  return `<section class="card">
    <h2>Add a document</h2>
    <p class="small">Add documents one at a time: each is saved to its subject's library as soon as it's read, so you can come back and add more whenever you like. Lecture slides (PDF, PPTX), notes and readings (PDF, DOCX, TXT, MD), past or practice exams, and formula sheets. Files are read on this device and stay in this browser.</p>
    <form class="upload-form" data-form="upload">
      <div class="field-row">
        <label class="field"><span>Subject</span>
          <select name="subject" data-change="upload-subject">${subjectOptions}<option value="__new" ${!state.subjects.length || ui.uploadSubject === "__new" ? "selected" : ""}>+ New subject…</option></select>
        </label>
        <label class="field"><span>Type of document</span>
          <select name="kind" data-change="upload-kind">
            ${Object.entries(KIND_LABEL).map(([k, v]) => `<option value="${k}" ${ui.uploadKind === k ? "selected" : ""}>${v}</option>`).join("")}
          </select>
        </label>
      </div>
      <div class="field-row new-subject">
        <label class="field"><span>New subject name</span><input name="newName" placeholder="e.g., Organic Chemistry" /></label>
        <label class="field"><span>Exam date</span><input type="date" name="newDate" /></label>
      </div>
      <label class="dropzone${working ? " is-busy" : ""}" data-dropzone>
        <input type="file" name="file" accept="${DOC_ACCEPT}" data-change="upload-file" ${working ? "disabled" : ""} />
        ${working
          ? `<span><strong>Reading ${esc(working.name)}…</strong></span><span class="small muted">You can add the next document when this one is saved.</span>`
          : `<span><strong>Choose a document</strong> or drop it here</span><span class="small muted">It's added to the library as soon as you choose it.</span>`}
      </label>
    </form>
  </section>

  ${pending.map(pendingReview).join("")}

  ${state.subjects.map(libraryHtml).join("")}`;
}

function libraryHtml(s) {
  const mats = state.materials.filter((m) => m.subjectId === s.id).sort((a, b) => String(b.addedAt || b.uploadedAt).localeCompare(String(a.addedAt || a.uploadedAt)));
  const jobs = ui.jobs.filter((j) => j.subjectId === s.id);
  const counts = {};
  for (const m of mats) counts[m.kind] = (counts[m.kind] || 0) + 1;
  const summary = Object.entries(counts).map(([k, n]) => `${n} ${(KIND_LABEL[k] || "document").split(" /")[0].toLowerCase()}`).join(" · ");
  return `<section class="card library" id="library-${s.id}">
    <div class="section-head">
      <h2>${esc(s.name)} <span class="count">${mats.length}</span></h2>
      <button class="btn-text" data-action="add-doc-for" data-id="${s.id}">Add document <span aria-hidden="true">→</span></button>
    </div>
    ${summary ? `<p class="small muted">${esc(summary)}</p>` : ""}
    <ul class="doc-list">
      ${jobs.map(jobRow).join("")}
      ${mats.map((m) => docRow(s, m)).join("")}
    </ul>
    ${!mats.length && !jobs.length ? `<p class="small">No documents yet. Add lecture slides, notes, past exams or a formula sheet, one at a time.</p>` : ""}
  </section>`;
}

function jobRow(j) {
  return `<li class="doc doc-job st-${j.status}" id="job-${j.id}">
    <span class="doc-type">${esc(FORMAT_LABEL[j.ext] || "FILE")}</span>
    <div class="doc-main">
      <strong class="doc-name">${esc(j.name)}</strong>
      <div class="doc-status" role="status">${j.status === "working" ? `<span class="spinner" aria-hidden="true"></span>${esc(j.message)}` : esc(j.message)}</div>
    </div>
    ${j.status === "error" ? `<div class="doc-actions"><button class="btn-ghost btn-small" data-action="dismiss-job" data-id="${j.id}">Dismiss</button></div>` : ""}
  </li>`;
}
function renderJob(j) {
  const el = document.getElementById(`job-${j.id}`);
  if (el) el.outerHTML = jobRow(j);
}

function docStatus(m) {
  if (m.pending) return ["review", "Needs your review: check the extracted topics above"];
  if (m.kind === "exam") {
    const qs = m.questions || [];
    const linked = qs.filter((q) => q.topicId).length;
    return ["ready", qs.length ? `Ready · ${plural(qs.length, "question")}, ${linked} linked to topics` : "Ready · no questions recognised"];
  }
  if (m.kind === "reference") return ["ready", "Ready · used as a reference when Realm checks your answers"];
  if (m.imported) return ["ready", m.imported.topics ? `Ready · ${plural(m.imported.topics, "topic")} in the syllabus` : "Ready · kept as study material"];
  return ["ready", "Ready"];
}

function docRow(s, m) {
  const unit = m.format === "pptx" ? "slide" : "page";
  const [st, statusText] = docStatus(m);
  const questions =
    m.kind === "exam" && m.questions && m.questions.length
      ? `<details class="questions"><summary class="small">Show questions</summary><ol>${m.questions
          .map(
            (q) => `<li><p>${esc(q.text.length > 320 ? q.text.slice(0, 320) + "…" : q.text)}</p>
            <label class="small">Topic:
              <select class="select-small" data-change="relink-question" data-material="${m.id}" data-id="${q.id}">
                <option value="">Not linked</option>
                ${s.topics.map((t) => `<option value="${t.id}" ${q.topicId === t.id ? "selected" : ""}>${esc(t.title)}</option>`).join("")}
              </select>
            </label>
            ${q.marks ? `<span class="small muted"> · ${q.marks} marks</span>` : ""}${q.type !== "other" ? `<span class="small muted"> · ${esc(q.type)}</span>` : ""}
          </li>`
          )
          .join("")}</ol></details>`
      : "";
  const meta = [KIND_LABEL[m.kind] || "Document", m.pageCount ? plural(m.pageCount, unit) : "", fmtSize(m.size), `added ${fmtAdded(m)}`].filter(Boolean);
  return `<li class="doc st-${st}">
    <span class="doc-type">${esc(FORMAT_LABEL[m.format] || (m.name.split(".").pop() || "file").toUpperCase())}</span>
    <div class="doc-main">
      <strong class="doc-name">${esc(m.name)}</strong>
      <div class="small muted">${meta.join(" · ")}</div>
      <div class="doc-status">${esc(statusText)}</div>
      ${questions}
    </div>
    <div class="doc-actions">
      <button class="btn-ghost btn-small" data-action="preview-doc" data-id="${m.id}">Preview</button>
      <button class="btn-ghost btn-small" data-action="open-file" data-id="${m.id}">Open</button>
      <button class="btn-delete" data-action="delete-material" data-id="${m.id}" aria-label="Delete ${esc(m.name)}">✕</button>
    </div>
  </li>`;
}

function pendingReview(m) {
  const s = subjectById(m.subjectId);
  const count = m.pending.chapters.reduce((n, c) => n + c.topics.length, 0);
  return `<section class="card review-import">
    <h2>Review extracted syllabus</h2>
    <p class="small">From <strong>${esc(m.name)}</strong> for ${esc(s ? s.name : "a deleted subject")}. Ticked topics are added to the syllabus; untick anything that isn't worth studying and fix names first. Topics with the same name as existing ones are merged.</p>
    <form data-form="import" data-id="${m.id}">
      ${m.pending.chapters
        .map(
          (c, ci) => `<fieldset class="import-chapter">
          <div class="import-head">
            <input type="checkbox" class="pick" checked data-change="import-chapter" data-ci="${ci}" aria-label="Include every topic in this chapter" />
            <label class="field"><span>Chapter</span><input name="c${ci}" value="${esc(c.title)}" /></label>
          </div>
          <ul>${c.topics
            .map(
              (t, ti) => `<li>
              <input type="checkbox" class="pick" name="u${ci}_${ti}" checked data-change="import-topic" aria-label="Include ${esc(t.title)}" />
              <input class="inline-input" name="t${ci}_${ti}" value="${esc(t.title)}" aria-label="Topic name" />
              <span class="small muted">${plural(t.keyPoints.length, "key point")} · ~${t.estMinutes} min${t.pages.length ? ` · ${m.format === "pptx" ? "slides" : "p."} ${pageRange(t.pages)}` : ""}</span>
            </li>`
            )
            .join("")}</ul>
        </fieldset>`
        )
        .join("")}
      <div class="row">
        <button type="submit" data-import-submit>Add ${plural(count, "topic")} to syllabus</button>
        <button type="button" class="btn-ghost" data-action="discard-import" data-id="${m.id}">Discard</button>
      </div>
    </form>
  </section>`;
}

/* Same file already in the library? SHA-256 of the contents where available. */
async function fileFingerprint(file) {
  try {
    if (window.crypto && crypto.subtle) {
      const digest = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
      return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
    }
  } catch (err) {}
  return `${file.name}|${file.size}|${file.lastModified}`;
}

/* Adds one document: subject + type come from the form, the file from the picker or a drop. */
async function addDocument(form, file) {
  if (!file) return;
  if (ui.jobs.some((j) => j.status === "working")) {
    toast("Wait until the current document is saved, then add the next one.");
    return;
  }
  const fd = new FormData(form);
  let subjectId = fd.get("subject");
  const kind = fd.get("kind");
  const ext = (file.name.split(".").pop() || "").toLowerCase();
  if (!DOC_ACCEPT.split(",").includes(`.${ext}`)) {
    toast("Realm can read PDF, PPTX, DOCX, TXT and MD files.");
    return;
  }
  if (subjectId === "__new") {
    const name = String(fd.get("newName") || "").trim();
    const date = fd.get("newDate");
    if (!name || !date) {
      toast("Give the new subject a name and an exam date first.");
      return;
    }
    const subject = makeSubject(name, date);
    state.subjects.push(subject);
    subjectId = subject.id;
    persist();
  }

  const hash = await fileFingerprint(file);
  const same = state.materials.filter((m) => m.hash === hash || (!m.hash && m.name === file.name && m.size === file.size));
  const here = same.find((m) => m.subjectId === subjectId);
  if (here) {
    toast(`“${file.name}” is already in ${subjectById(subjectId).name} (added ${fmtAdded(here)}).`);
    return;
  }
  if (same.length && !confirm(`“${file.name}” is already in ${subjectById(same[0].subjectId).name}. Add a copy to ${subjectById(subjectId).name} too?`)) return;

  ui.uploadSubject = subjectId;
  ui.uploadKind = kind;
  const job = { id: uid(), subjectId, name: file.name, ext, status: "working", message: "Reading the file…" };
  ui.jobs = ui.jobs.filter((j) => j.status !== "error" || j.subjectId !== subjectId);
  ui.jobs.unshift(job);
  render();
  try {
    const ex = await extractFile(file, (msg) => {
      job.message = msg;
      renderJob(job);
    });
    if (!ex.pages.some((p) => p.lines.length)) throw new Error("No selectable text found. If this is a scanned document, run it through OCR first.");
    job.message = "Analysing…";
    renderJob(job);
    const subject = subjectById(subjectId);
    const material = { id: uid(), subjectId, kind, name: file.name, size: file.size, format: ex.format, pageCount: ex.pages.length, uploadedAt: todayStr(), addedAt: new Date().toISOString(), hash };
    let note = "";
    if (kind === "exam") {
      material.questions = matchQuestions(subject, analyzeExam(ex));
      note = material.questions.length ? `Found ${plural(material.questions.length, "question")}.` : "No questions recognised, but the document is saved.";
    } else if (kind === "reference") {
      note = "Saved as a reference for answer checking.";
    } else {
      const outline = analyzeOutline(ex, file.name, kind);
      const topics = outline.chapters.reduce((n, c) => n + c.topics.length, 0);
      if (topics) {
        material.pending = outline;
        note = `Found ${plural(topics, "topic")}: review them before they're added.`;
      } else {
        material.imported = { topics: 0, at: todayStr() };
        note = "No study topics recognised; it's saved as study material.";
      }
    }
    await fileStore.put({ id: material.id, blob: file, type: file.type, pages: pagesToText(ex) });
    state.materials.push(material);
    ui.jobs = ui.jobs.filter((j) => j !== job);
    if (!persist()) {
      state.materials = state.materials.filter((m) => m !== material);
      await fileStore.delete(material.id).catch(() => {});
      throw new Error("Browser storage is full. Delete some documents and try again.");
    }
    toast(`Saved “${file.name}” to ${subject.name}. ${note}`);
  } catch (err) {
    console.error(err);
    job.status = "error";
    job.message = err && err.message ? err.message : "Something went wrong reading this file.";
  }
  render();
}

async function previewMaterial(id) {
  const m = state.materials.find((x) => x.id === id);
  if (!m) return;
  const rec = await fileStore.get(id).catch(() => null);
  const pages = rec && rec.pages ? rec.pages : [];
  const unit = m.format === "pptx" ? "Slide" : m.format === "pdf" ? "Page" : "Section";
  formEl.innerHTML = `<div class="doc-preview">
    <header class="session-head">
      <div>
        <div class="task-meta"><span>${esc(KIND_LABEL[m.kind] || "Document")}</span><span>${esc((subjectById(m.subjectId) || {}).name || "")}</span></div>
        <h2 id="form-title">${esc(m.name)}</h2>
      </div>
      <button type="button" class="btn-delete" data-action="close-form" aria-label="Close preview">✕</button>
    </header>
    <p class="small muted">${[FORMAT_LABEL[m.format], m.pageCount ? plural(m.pageCount, unit.toLowerCase()) : "", fmtSize(m.size), `added ${fmtAdded(m)}`].filter(Boolean).join(" · ")}</p>
    <div class="preview-pages">${
      pages.length
        ? pages.map((p) => `<section class="source-page"><span class="small muted">${unit} ${p.n}</span><p>${esc(p.text).replace(/\n/g, "<br>") || '<span class="muted">No text on this page.</span>'}</p></section>`).join("")
        : `<p>The text of this document isn't available on this device.</p>`
    }</div>
    <div class="row">
      ${rec && rec.blob ? `<button type="button" data-action="open-file" data-id="${m.id}">Open original</button>` : ""}
      <button type="button" class="btn-ghost" data-action="close-form">Close</button>
    </div>
  </div>`;
  formEl.showModal();
}

function handleImport(form) {
  const m = state.materials.find((x) => x.id === form.dataset.id);
  const s = m && subjectById(m.subjectId);
  if (!m || !s) {
    toast("That subject no longer exists.");
    return;
  }
  const fd = new FormData(form);
  let added = 0;
  let merged = 0;
  m.pending.chapters.forEach((c, ci) => {
    const chosen = c.topics
      .map((t, ti) => (fd.get(`u${ci}_${ti}`) ? { ...t, title: String(fd.get(`t${ci}_${ti}`) || "").trim() || t.title } : null))
      .filter(Boolean);
    if (!chosen.length) return;
    const chapterTitle = String(fd.get(`c${ci}`) || "").trim() || c.title;
    let chapter = s.chapters.find((x) => normTitle(x.title) === normTitle(chapterTitle));
    if (!chapter) {
      chapter = makeChapter(chapterTitle);
      s.chapters.push(chapter);
    }
    for (const t of chosen) {
      const source = { materialId: m.id, pages: t.pages };
      const existing = s.topics.find((x) => normTitle(x.title) === normTitle(t.title));
      if (existing) {
        existing.keyPoints = dedupe([...existing.keyPoints, ...t.keyPoints]).slice(0, 20);
        existing.subtopics = dedupe([...existing.subtopics, ...t.subtopics]).slice(0, 12);
        existing.sources.push(source);
        const known = new Set(existing.cards.map((card) => card.q));
        existing.cards.push(...generateCards(existing).filter((card) => !known.has(card.q)));
        merged++;
      } else {
        const topic = makeTopic({ title: t.title, chapterId: chapter.id, subtopics: t.subtopics, keyPoints: t.keyPoints, sources: [source], estMinutes: t.estMinutes });
        topic.cards = generateCards(topic);
        s.topics.push(topic);
        added++;
      }
    }
  });
  m.imported = { topics: added + merged, at: todayStr() };
  delete m.pending;
  rematchSubject(s);
  commit();
  toast(`Added ${plural(added, "topic")}${merged ? ` and updated ${merged}` : ""} in ${s.name}. Your plan has been updated.`);
}

async function openMaterial(id, page) {
  const rec = await fileStore.get(id).catch(() => null);
  if (!rec || !rec.blob) {
    toast("The original file isn't stored on this device (restored backups keep only the text).");
    return;
  }
  const url = URL.createObjectURL(rec.blob);
  window.open(page && rec.type === "application/pdf" ? `${url}#page=${page}` : url, "_blank", "noopener");
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

async function deleteMaterial(id) {
  const m = state.materials.find((x) => x.id === id);
  if (!m || !confirm(`Delete “${m.name}”? Topics already added to your syllabus are kept.`)) return;
  state.materials = state.materials.filter((x) => x.id !== id);
  for (const s of state.subjects) for (const t of s.topics) t.sources = t.sources.filter((src) => src.materialId !== id);
  await fileStore.delete(id).catch(() => {});
  commit();
}

/* ---------- Settings ---------- */

function viewSettings() {
  const S = state.settings;
  const dayName = (d) => fmtDay(addDays("2024-01-07", d), { weekday: "long" }); // 2024-01-07 was a Sunday
  return `<form class="card" data-form="settings">
    <h2>Study availability</h2>
    <p class="small">How many minutes can you study on each day of the week? Use 0 for rest days. The planner never schedules more than this unless an exam leaves no other option.</p>
    <div class="weekday-grid">
      ${[1, 2, 3, 4, 5, 6, 0].map((d) => `<label class="field"><span>${dayName(d)}</span><input type="number" name="w${d}" min="0" max="900" step="15" value="${S.weekdayMinutes[d]}" /></label>`).join("")}
    </div>
    <h3>Study hours</h3>
    <div class="field-row">
      <label class="field"><span>Preferred start time</span><input type="time" name="startTime" value="${esc(S.startTime)}" /></label>
      <label class="field"><span>Focus block (min)</span><input type="number" name="blockLength" min="15" max="180" step="5" value="${S.blockLength}" /></label>
      <label class="field"><span>Break between blocks (min)</span><input type="number" name="breakLength" min="0" max="60" step="5" value="${S.breakLength}" /></label>
      <label class="field"><span>Final revision days</span><input type="number" name="finalRevisionDays" min="0" max="14" value="${S.finalRevisionDays}" /></label>
    </div>
    <button type="submit">Save &amp; replan</button>
  </form>

  <section class="card">
    <h2>Days off</h2>
    <p class="small">Holidays, work shifts, trips: nothing is scheduled on these days.</p>
    <form data-form="block-date">
      <input type="date" name="date" aria-label="Day off" required />
      <button type="submit">Add day off</button>
    </form>
    <ul class="chip-list">
      ${S.blockedDates
        .filter((d) => d >= plan.today)
        .sort()
        .map((d) => `<li class="chip-removable">${fmtShort(d)}<button class="btn-delete" data-action="unblock-date" data-date="${d}" aria-label="Remove ${fmtShort(d)}">✕</button></li>`)
        .join("")}
    </ul>
  </section>

  <section class="card" id="ai-settings">
    <div class="section-head">
      <h2>AI feedback</h2>
      <span class="status ${realmAI.enabled() ? "status-ok" : ""}">${realmAI.enabled() ? "On" : "Off"}</span>
    </div>
    <p class="small">Realm can mark your answers with Claude: it explains what's right and wrong, checks photos of handwritten working step by step, and flags topics you keep struggling with so they come back sooner. It uses your own Anthropic API key.</p>
    <p class="small">Nothing is sent until you press <strong>Check my answer</strong>. Then the question, your answer, any photo you attached and the relevant pages of that subject's documents go to Anthropic to be marked. Each check is billed to your Anthropic account: usually a few cents, more when long documents are included.</p>
    ${realmAI.enabled()
      ? `<div class="row"><span class="small">Key saved in this browser: <code>${esc(realmAI.key().slice(0, 10))}…${esc(realmAI.key().slice(-4))}</code></span><button type="button" class="btn-ghost btn-small" data-action="ai-remove-key">Remove key</button></div>`
      : `<form data-form="ai-key" class="ai-key-form">
          <label class="field"><span>Anthropic API key</span><input type="password" name="key" placeholder="sk-ant-…" autocomplete="off" spellcheck="false" required /></label>
          <button type="submit">Save key</button>
        </form>
        <p class="small muted">Create a key in the Anthropic Console (console.anthropic.com → API keys). It's stored only in this browser, is never included in backups, and you can remove it at any time.</p>`}
  </section>

  <section class="card">
    <h2>Intro</h2>
    <form data-form="intro" class="intro-setting">
      <label class="check-row">
        <input type="checkbox" name="playIntro" ${S.playIntro !== false ? "checked" : ""} data-change="intro-toggle" />
        <span>Play the intro when I open Realm <span class="small muted">(once per browser tab; never with a direct link to a section)</span></span>
      </label>
      <button type="button" class="btn-ghost btn-small" data-action="replay-intro">Replay intro now</button>
    </form>
  </section>

  <section class="card">
    <h2>Your data</h2>
    <p class="small">Everything is saved in this browser on this device. Export a backup to move to another device or browser. Backups contain your syllabus, progress and the text of your materials, but not the original files.</p>
    <div class="row">
      <button class="btn-ghost" data-action="export">Export backup</button>
      <label class="btn-ghost button-like">Import backup<input type="file" accept="application/json,.json" data-change="import-backup" hidden /></label>
      <button class="btn-ghost btn-danger" data-action="reset">Delete all data</button>
    </div>
  </section>`;
}

async function exportBackup() {
  const files = (await fileStore.getAll().catch(() => [])).map((f) => ({ id: f.id, type: f.type, pages: f.pages }));
  const blob = new Blob([JSON.stringify({ app: "realm", version: STATE_VERSION, exportedAt: new Date().toISOString(), state, files })], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `realm-backup-${todayStr()}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}

async function importBackup(file) {
  try {
    const data = JSON.parse(await file.text());
    if (data.app !== "realm" || !data.state) throw new Error("not a backup");
    if (!confirm("Replace all current data with this backup?")) return;
    state = normalizeState(data.state);
    await fileStore.clear();
    for (const f of data.files || []) await fileStore.put({ id: f.id, type: f.type, pages: f.pages });
    ui.subjectId = null;
    commit();
    toast("Backup restored.");
  } catch (err) {
    toast("That file isn't a valid Realm backup.");
  }
}

/* ---------- Study sessions ---------- */

function examQuestionsFor(subject, topicId) {
  const out = [];
  for (const m of state.materials) {
    if (m.subjectId !== subject.id || m.kind !== "exam" || !m.questions) continue;
    for (const q of m.questions) if (q.topicId === topicId) out.push({ q, source: m.name });
  }
  return out;
}

function topicAnswerGuide(topic) {
  const pts = (topic.keyPoints.length ? topic.keyPoints : topic.subtopics).slice(0, 6);
  return pts.length ? pts.join("\n") : "Check your answer against your notes and slides for this topic.";
}

function pickTopicQuestions(subject, topic, count, isReview) {
  const pool = topic.cards.filter((c) => !(isReview && c.type === "recall"));
  if (isReview) pool.sort((a, b) => (a.lastGrade ?? 0) - (b.lastGrade ?? 0));
  const items = pool.map((c) => ({ q: c.q, a: c.a, kind: c.type, cardId: c.id, topicId: topic.id }));
  const exam = examQuestionsFor(subject, topic.id)
    .slice(0, isReview ? 2 : 1)
    .map(({ q, source }) => ({ q: q.text, a: topicAnswerGuide(topic), kind: "exam", marks: q.marks || null, topicId: topic.id, source }));
  return [...exam, ...items].slice(0, count);
}

function practiceQuestions(subject, count, includeNew, topicIds = null) {
  const today = todayStr();
  const pool = [];
  for (const m of state.materials) {
    if (m.subjectId !== subject.id || m.kind !== "exam" || !m.questions) continue;
    for (const q of m.questions) {
      if (topicIds && !topicIds.has(q.topicId)) continue;
      const t = q.topicId && subject.topics.find((x) => x.id === q.topicId);
      pool.push({ q: q.text, a: t ? topicAnswerGuide(t) : "Check your answer against your notes and slides.", kind: "exam", marks: q.marks || null, topicId: t ? t.id : null, source: m.name, weight: 4 + (t ? topicPriority(t, today, subject.examDate, hitsOf(t.id).count) : 0) });
    }
  }
  for (const t of subject.topics) {
    if (topicIds && !topicIds.has(t.id)) continue;
    if (t.status === "new" && !includeNew) continue;
    const w = topicPriority(t, today, subject.examDate, hitsOf(t.id).count);
    for (const c of t.cards) pool.push({ q: c.q, a: c.a, kind: c.type, cardId: c.id, topicId: t.id, weight: w });
  }
  // Weighted sampling without replacement, spreading questions across topics.
  const out = [];
  while (out.length < count && pool.length) {
    const total = pool.reduce((n, x) => n + Math.max(0.1, x.weight), 0);
    let r = Math.random() * total;
    let i = 0;
    while (i < pool.length - 1 && (r -= Math.max(0.1, pool[i].weight)) > 0) i++;
    const [pick] = pool.splice(i, 1);
    out.push(pick);
    for (const x of pool) if (x.topicId && x.topicId === pick.topicId) x.weight /= 2;
  }
  return out;
}

function startSession(task) {
  const subject = subjectById(task.subjectId);
  if (!subject) return;
  const topic = task.topicId ? subject.topics.find((t) => t.id === task.topicId) : null;
  if (task.topicId && !topic) return;
  const s = { task, subject, topic, step: "test", cards: [], idx: 0, revealed: false, grades: [], startedAt: Date.now(), recall: "", recallShown: false, answer: "", image: null, feedback: null, checking: null, aiError: "", checked: [] };
  if (task.type === "learn") {
    s.step = "study";
    s.cards = pickTopicQuestions(subject, topic, 4, false);
  } else if (task.type === "review" || task.type === "final") {
    s.step = "recall";
    s.cards = pickTopicQuestions(subject, topic, task.type === "final" ? 3 : 4, true);
  } else if (task.topicIds) {
    s.cards = practiceQuestions(subject, 12, true, new Set(task.topicIds));
  } else {
    s.cards = practiceQuestions(subject, task.type === "mock" ? 15 : 8, task.type === "mock");
  }
  ui.session = s;
  renderSession();
  if (!sessionEl.open) sessionEl.showModal();
  // showModal() focuses the first button (close); move focus to the step's main action.
  const focus = sessionEl.querySelector("[data-autofocus]");
  if (focus) focus.focus();
  clearInterval(startSession.timer);
  startSession.timer = setInterval(updateTimer, 1000);
  updateTimer();
}

function updateTimer() {
  const el = document.getElementById("session-timer");
  if (!el || !ui.session) return;
  const sec = Math.floor((Date.now() - ui.session.startedAt) / 1000);
  if (ui.session.task.type === "mock") {
    const left = ui.session.task.minutes * 60 - sec;
    el.textContent = left >= 0 ? `${mmss(left)} left` : `${mmss(-left)} over`;
  } else el.textContent = mmss(sec);
}

function sessionSteps(s) {
  const steps = s.task.type === "learn" ? ["study", "test", "rate"] : s.task.type === "review" || s.task.type === "final" ? ["recall", "test", "rate"] : ["test", "summary"];
  const names = { study: "Study", recall: "Recall", test: "Self-test", rate: "Rate", summary: "Results" };
  const at = steps.indexOf(s.step);
  return `<ol class="steps-bar">${steps.map((st, i) => `<li class="${i < at ? "is-done" : i === at ? "is-current" : ""}" ${i === at ? 'aria-current="step"' : ""}>${names[st]}</li>`).join("")}</ol>`;
}

function sourcesHtml(topic) {
  return topic.sources
    .map((src) => {
      const m = state.materials.find((x) => x.id === src.materialId);
      if (!m) return "";
      const range = pageRange(src.pages);
      return `<details class="source" data-material="${m.id}" data-pages="${(src.pages || []).join(",")}">
        <summary>From ${esc(m.name)}${range ? ` · ${m.format === "pptx" ? "slides" : "p."} ${range}` : ""}</summary>
        <div class="source-text">Loading…</div>
        <button class="btn-ghost btn-small" data-action="open-file" data-id="${m.id}" data-page="${(src.pages || [])[0] || ""}">Open original</button>
      </details>`;
    })
    .join("");
}

function renderSession() {
  const s = ui.session;
  const { task, subject, topic } = s;
  const chapter = topic && subject.chapters.find((c) => c.id === topic.chapterId);
  let body = "";

  if (s.step === "study") {
    body = `<p class="hint">Read actively: for each point, ask yourself <em>why</em> it's true and how it connects to what you already know. Then put your notes away and test yourself.</p>
      ${topic.subtopics.length ? `<h3>Subtopics</h3><ul class="chip-list">${topic.subtopics.map((x) => `<li class="chip-plain">${esc(x)}</li>`).join("")}</ul>` : ""}
      <h3>Key points</h3>
      ${topic.keyPoints.length ? `<ul class="points">${topic.keyPoints.map((p) => `<li>${esc(p)}</li>`).join("")}</ul>` : `<p>No key points were extracted for this topic. Study it from your material, then add key points via <em>Edit</em> for better questions.</p>`}
      ${sourcesHtml(topic)}
      <div class="session-actions"><button data-action="sess-next" data-autofocus>I've studied it, test me</button></div>`;
  } else if (s.step === "recall") {
    body = `<p class="hint">Without looking at your notes, write down or say out loud everything you remember about this topic. Pulling it from memory is what makes it stick.</p>
      <textarea id="recall-box" rows="6" placeholder="What do you remember?" aria-label="What you remember">${esc(s.recall)}</textarea>
      ${s.recallShown
        ? `<h3>Compare with the key points</h3>${topic.keyPoints.length || topic.subtopics.length ? `<ul class="points">${(topic.keyPoints.length ? topic.keyPoints : topic.subtopics).map((p) => `<li>${esc(p)}</li>`).join("")}</ul>` : `<p>No key points stored. Compare with your material:</p>`}${sourcesHtml(topic)}
           <div class="session-actions"><button data-action="sess-next" data-autofocus>Continue to questions</button></div>`
        : `<div class="session-actions"><button data-action="sess-show-recall" data-autofocus>Compare with key points</button></div>`}`;
  } else if (s.step === "test") {
    const card = s.cards[s.idx];
    if (!card) {
      body = `<p>${s.task.type === "practice" || s.task.type === "mock" ? "No questions available yet. Study some topics or upload past exams first." : "No questions for this topic yet. Add key points or your own questions via Edit."}</p>
        <div class="session-actions"><button data-action="sess-skip-test" data-autofocus>Continue</button></div>`;
    } else {
      const cardTopic = card.topicId && card.topicId !== (topic && topic.id) ? subject.topics.find((t) => t.id === card.topicId) : null;
      body = `<p class="small muted">Question ${s.idx + 1} of ${s.cards.length}${card.kind === "exam" ? ` · past exam${card.source ? `: ${esc(card.source)}` : ""}` : ""}${card.marks ? ` · ${card.marks} marks` : ""}${cardTopic ? ` · ${esc(cardTopic.title)}` : ""}</p>
        <div class="flashcard">
          <p class="q">${esc(card.q)}</p>
          ${s.revealed ? revealedHtml(s, card) : answerFormHtml(s)}
        </div>`;
    }
  } else if (s.step === "rate") {
    const graded = s.grades.map((x) => x.g);
    const suggested = graded.length ? Math.max(1, Math.min(4, Math.round(graded.reduce((a, b) => a + b, 0) / graded.length))) : 3;
    body = `<p>How well do you know <strong>${esc(topic.title)}</strong> now?${graded.length ? ` Based on your answers we suggest <strong>${GRADE_LABEL[suggested]}</strong>.` : ""}</p>
      <div class="rate-grid">${[1, 2, 3, 4]
        .map((g) => {
          const next = nextSrs(topic.srs, g, todayStr(), subject.examDate);
          return `<button class="rate ${GRADE_CLASS[g]}${g === suggested ? " is-suggested" : ""}" data-action="sess-finish" data-grade="${g}" ${g === suggested ? "data-autofocus" : ""}>
            <strong>${GRADE_LABEL[g]}</strong><small>${RATE_HINT[g]}</small><small>next review ${relDay(next.due)}</small>
          </button>`;
        })
        .join("")}</div>`;
  } else if (s.step === "summary") {
    const n = s.grades.length;
    const good = s.grades.filter((x) => x.g >= 3).length;
    const weak = new Map();
    for (const { g, item } of s.grades) if (g <= 2 && item.topicId) weak.set(item.topicId, (weak.get(item.topicId) || 0) + 1);
    const checked = s.checked.length;
    const right = s.checked.filter((r) => r === "correct").length;
    body = `<p class="score"><strong>${n ? Math.round((good / n) * 100) : 0}%</strong> answered well (${good} of ${n}).</p>
      ${checked ? `<p class="small">Realm checked ${plural(checked, "answer")}: ${right} correct, ${s.checked.filter((r) => r === "partially_correct").length} partially correct, ${s.checked.filter((r) => r === "incorrect").length} incorrect.</p>` : ""}
      ${weak.size ? `<h3>Needs more work</h3><ul class="points">${[...weak.keys()].map((id) => `<li>${esc((subject.topics.find((t) => t.id === id) || {}).title || "")}</li>`).join("")}</ul><p class="small">Topics you've already studied come back for review sooner; the others stay in your learning plan.</p>` : n ? `<p>Strong result: nothing flagged for extra review.</p>` : ""}
      <div class="session-actions"><button data-action="sess-finish-practice" data-autofocus>Finish</button></div>`;
  }

  sessionEl.innerHTML = `<header class="session-head">
      <div>
        <div class="task-meta"><span class="chip chip-${task.type}">${TASK_LABEL[task.type]}</span><span>${esc(subject.name)}${chapter ? ` · ${esc(chapter.title)}` : ""}</span></div>
        <h2 id="session-title">${esc(topic ? topic.title : taskTitle(task))}</h2>
        ${task.topicIds ? `<p class="small muted covers">Covers ${task.topicIds.map((id) => (subject.topics.find((t) => t.id === id) || {}).title).filter(Boolean).map(esc).join(", ")}</p>` : ""}
      </div>
      <div class="session-side">
        <span class="timer" id="session-timer" aria-label="Session time"></span>
        <button class="btn-delete" data-action="close-session" aria-label="Close session">✕</button>
      </div>
    </header>
    ${sessionSteps(s)}
    <div class="session-body">${body}</div>`;
  updateTimer();
  const focus = sessionEl.querySelector("[data-autofocus]");
  if (focus) focus.focus();
}

/* ---------- Answer checking (AI) ---------- */

function answerFormHtml(s) {
  const ai = realmAI.enabled();
  const busy = !!s.checking;
  return `<label class="field answer-field"><span>Your answer</span>
      <textarea id="answer-box" rows="4" placeholder="${ai ? "Type your answer or final result" : "Your answer (optional, but writing it helps)"}" ${busy ? "readonly" : ""}>${esc(s.answer)}</textarea>
    </label>
    <div class="attach">
      ${s.image
        ? `<figure class="attach-preview"><img src="${s.image.dataUrl}" alt="Photo of your working" /><figcaption class="small">${esc(s.image.name || "Photo of your working")}${busy ? "" : ` · <button type="button" class="btn-text" data-action="sess-remove-image">Remove</button>`}</figcaption></figure>`
        : `<label class="btn-ghost btn-small button-like attach-btn">Add a photo of your working<input type="file" accept="image/*" data-change="sess-image" hidden /></label>
           <span class="small muted">Optional. For calculations, Realm then checks every step.</span>`}
    </div>
    ${s.aiError ? `<div class="notice notice-warn" role="alert"><span>${esc(s.aiError)}</span></div>` : ""}
    ${busy
      ? `<div class="ai-loading" role="status"><span class="spinner" aria-hidden="true"></span><span>Checking your ${s.image ? "working and answer" : "answer"} against your course material…</span><button type="button" class="btn-text" data-action="sess-cancel-check">Cancel</button></div>`
      : `<div class="session-actions">
          ${ai
            ? `<button data-action="sess-check" data-autofocus>Check my answer</button><button class="btn-ghost" data-action="sess-reveal">Show the answer</button>`
            : `<button data-action="sess-reveal" data-autofocus>Show answer</button><span class="small muted">Want your answers marked and explained? <a href="#settings" data-action="ai-setup">Turn on AI feedback</a>.</span>`}
        </div>`}`;
}

function revealedHtml(s, card) {
  const suggested = s.feedback ? RESULT_GRADE[s.feedback.result] : null;
  return `${s.answer || s.image ? `<div class="your-answer"><span class="small muted">Your answer</span>${s.answer ? `<p>${esc(s.answer)}</p>` : ""}${s.image ? `<img class="your-working" src="${s.image.dataUrl}" alt="Photo of your working" />` : ""}</div>` : ""}
    ${s.feedback ? feedbackHtml(s.feedback, s.feedbackSources) : ""}
    <div class="answer"><span class="small muted">${card.kind === "exam" ? "Your notes to mark against" : "Reference answer"}</span>${formatAnswer(card.a)}</div>
    <p class="small">${s.feedback ? `How well did you know it? Based on the feedback, Realm suggests <strong>${GRADE_LABEL[suggested]}</strong>.` : "How well did you know it?"}</p>
    <div class="review-btns">${[1, 2, 3, 4].map((g) => `<button class="${GRADE_CLASS[g]}${g === suggested ? " is-suggested" : ""}" data-action="sess-grade" data-grade="${g}" ${g === (suggested || 3) ? "data-autofocus" : ""}>${GRADE_LABEL[g]} <kbd>${g}</kbd></button>`).join("")}</div>`;
}

const fbList = (items, tag = "ul") => `<${tag}>${items.map((x) => `<li>${esc(x)}</li>`).join("")}</${tag}>`;
const STEP_MARK = { correct: "✓", error: "✗", unclear: "?" };

function feedbackHtml(fb, sources) {
  return `<section class="feedback fb-${fb.result}" aria-label="Feedback on your answer">
    <header class="fb-head">
      <span class="fb-result">${RESULT_LABEL[fb.result]}</span>
      <span class="fb-score">${fb.score}<small>/100</small></span>
    </header>
    ${fb.summary ? `<p class="fb-summary">${esc(fb.summary)}</p>` : ""}
    ${fb.working_note ? `<p class="fb-note">${esc(fb.working_note)}</p>` : ""}
    ${fb.did_well.length ? `<div class="fb-block"><h4>What you did correctly</h4>${fbList(fb.did_well)}</div>` : ""}
    ${fb.mistakes.length ? `<div class="fb-block"><h4>Where you made a mistake</h4><ol class="fb-mistakes">${fb.mistakes
      .map((m) => `<li>
        ${m.where ? `<p class="fb-where">${esc(m.where)}</p>` : ""}
        <p>${esc(m.what)}</p>
        ${m.why ? `<p class="fb-why"><span>Why it happened</span>${esc(m.why)}</p>` : ""}
        ${m.fix ? `<p class="fb-fix"><span>How to fix it</span>${esc(m.fix)}</p>` : ""}
      </li>`)
      .join("")}</ol></div>` : ""}
    ${fb.working_steps.length ? `<div class="fb-block"><h4>Your working, step by step</h4><ol class="fb-steps">${fb.working_steps
      .map((st) => `<li class="st-${st.status}"><span class="st-mark" aria-label="${st.status}">${STEP_MARK[st.status]}</span><div><p class="st-step">${esc(st.step)}</p>${st.comment ? `<p class="small">${esc(st.comment)}</p>` : ""}</div></li>`)
      .join("")}</ol>
      ${fb.working_transcription ? `<details class="fb-read"><summary class="small">What Realm read from your photo</summary><pre>${esc(fb.working_transcription)}</pre></details>` : ""}</div>` : ""}
    ${fb.explanation.length ? `<div class="fb-block"><h4>Step-by-step explanation</h4>${fbList(fb.explanation, "ol")}</div>` : ""}
    ${fb.model_solution ? `<div class="fb-block"><h4>Correct solution</h4><div class="fb-solution">${esc(fb.model_solution)}</div></div>` : ""}
    ${fb.remember.length ? `<div class="fb-block fb-remember"><h4>Remember next time</h4>${fbList(fb.remember)}</div>` : ""}
    ${sources && sources.length ? `<p class="small muted fb-sources">Checked against ${sources.map(esc).join(" · ")}</p>` : ""}
  </section>`;
}

/* Course material sent with a check: the topic's own pages first, then the
 * subject's formula sheets / reference documents, up to AI_MATERIAL_CHARS. */
async function materialContext(subject, topic) {
  const out = [];
  let used = 0;
  const add = (label, text) => {
    const t = String(text || "").trim();
    if (!t || used >= AI_MATERIAL_CHARS) return;
    const room = AI_MATERIAL_CHARS - used;
    const clipped = t.length > room ? `${t.slice(0, room)}\n[…excerpt shortened]` : t;
    out.push({ label, text: clipped });
    used += clipped.length;
  };
  if (topic) {
    for (const src of topic.sources) {
      const m = state.materials.find((x) => x.id === src.materialId);
      const rec = m && (await fileStore.get(m.id).catch(() => null));
      if (!rec || !rec.pages) continue;
      const pages = src.pages && src.pages.length ? rec.pages.filter((p) => src.pages.includes(p.n)) : rec.pages.slice(0, 6);
      const range = pageRange(src.pages || []);
      add(`${m.name}${range ? ` (${m.format === "pptx" ? "slides" : "p."} ${range})` : ""}`, pages.map((p) => p.text).join("\n\n"));
    }
  }
  for (const m of state.materials.filter((x) => x.subjectId === subject.id && x.kind === "reference")) {
    const rec = await fileStore.get(m.id).catch(() => null);
    if (rec && rec.pages) add(m.name, rec.pages.map((p) => p.text).join("\n\n"));
  }
  return out;
}

async function checkAnswer() {
  const s = ui.session;
  const card = s && s.cards[s.idx];
  if (!card || s.checking) return;
  if (!s.answer.trim() && !s.image) {
    toast("Write your answer or add a photo of your working first.");
    const box = document.getElementById("answer-box");
    if (box) box.focus();
    return;
  }
  const topic = card.topicId ? s.subject.topics.find((t) => t.id === card.topicId) : s.topic;
  const chapter = topic && s.subject.chapters.find((c) => c.id === topic.chapterId);
  const controller = new AbortController();
  s.checking = controller;
  s.aiError = "";
  renderSession();
  try {
    const materials = await materialContext(s.subject, topic);
    const fb = await realmAI.evaluate(
      {
        subject: s.subject.name,
        chapter: chapter ? chapter.title : "",
        topic: topic ? topic.title : "",
        question: card.q,
        reference: card.a,
        kind: card.kind,
        marks: card.marks,
        answer: s.answer,
        image: s.image ? { media_type: s.image.media_type, data: s.image.data } : null,
        materials,
        keyPoints: topic ? topic.keyPoints.slice(0, 20) : [],
        priorGaps: topic ? [...new Set((topic.ai || []).flatMap((e) => e.gaps || []))].slice(-12) : [],
      },
      controller.signal
    );
    if (ui.session !== s) return;
    s.feedback = fb;
    s.feedbackSources = materials.map((m) => m.label);
    s.revealed = true;
    s.checked.push(fb.result);
    if (topic) recordCheck(topic, card, fb);
  } catch (err) {
    if (ui.session !== s || err.cancelled) return;
    s.aiError = err.message;
  } finally {
    if (ui.session === s) {
      s.checking = null;
      renderSession();
    }
  }
}

/* Logs a checked answer on its topic and tells the student when a knowledge
 * gap is newly detected (the planner then brings the topic back sooner). */
function recordCheck(topic, card, fb) {
  const before = !!knowledgeGap(topic);
  topic.ai = [...(topic.ai || []), { date: todayStr(), result: fb.result, score: fb.score, gaps: fb.gaps, q: card.q.slice(0, 140) }].slice(-30);
  persist();
  const gap = knowledgeGap(topic);
  if (gap && !before) toast(`Realm flagged a knowledge gap in “${topic.title}”${gap.concepts.length ? `: ${gap.concepts.join(", ")}` : ""}. It will come back sooner in your plan.`);
  else if (!gap && before) toast(`Nice: “${topic.title}” is no longer flagged as a knowledge gap.`);
}

/* Practice on chosen topics (from the syllabus selection or a flagged gap). */
function startTopicPractice(subjectId, ids) {
  const subject = subjectById(subjectId);
  if (!subject) return;
  const topics = subject.topics.filter((t) => ids.includes(t.id));
  if (!topics.length) return;
  const pool = poolFor(subject, new Set(topics.map((t) => t.id)));
  if (!pool.total) {
    toast("There are no questions for these topics yet. Add key points or your own questions via Edit.");
    return;
  }
  startSession({
    key: `custom:${uid()}`,
    type: "practice",
    subjectId,
    topicIds: topics.map((t) => t.id),
    title: topics.length === 1 ? `Practice: ${topics[0].title}` : `Practice: ${plural(topics.length, "topic")}`,
    minutes: Math.min(12, pool.total) * 3,
  });
}

function logTask(task, grade) {
  state.log.push({ date: todayStr(), key: task.key, type: task.type, subjectId: task.subjectId, topicId: task.topicId || null, minutes: task.minutes, grade: grade ?? null, ...(task.title ? { title: task.title } : {}) });
}

function closeSession() {
  clearInterval(startSession.timer);
  if (ui.session && ui.session.checking) ui.session.checking.abort();
  ui.session = null;
  if (sessionEl.open) sessionEl.close();
}

function finishTopicSession(grade) {
  const s = ui.session;
  applyReview(s.topic, grade, todayStr(), s.subject.examDate);
  logTask(s.task, grade);
  closeSession();
  commit();
  toast(`Saved. Next review of “${s.topic.title}”: ${relDay(s.topic.srs.due)}.`);
}

function finishPractice() {
  const s = ui.session;
  const today = todayStr();
  const worst = new Map();
  for (const { g, item } of s.grades) if (item.topicId) worst.set(item.topicId, Math.min(worst.get(item.topicId) ?? 4, g));
  // Practice feeds back into spaced repetition: weak answers bring a topic back sooner,
  // and a good answer counts as the review for topics that were due soon anyway.
  for (const [id, g] of worst) {
    const t = s.subject.topics.find((x) => x.id === id);
    if (!t || t.status === "new") continue;
    const dueSoon = t.srs.due && daysBetween(today, t.srs.due) <= 2;
    if (g <= 2 || dueSoon) applyReview(t, g, today, s.subject.examDate);
  }
  const avg = s.grades.length ? s.grades.reduce((n, x) => n + x.g, 0) / s.grades.length : null;
  logTask(s.task, avg);
  closeSession();
  commit();
  toast("Practice saved. Your plan has been updated.");
}

function studyTopicNow(topicId) {
  const { subject, topic } = findTopic(topicId);
  if (!topic) return;
  const type = topic.status === "new" ? "learn" : "review";
  const planned = (plan.byTopic.get(topicId) || []).find((t) => t.type === type);
  startSession(
    planned || {
      key: type === "learn" ? `learn:${topic.id}` : `review:${topic.id}:${todayStr()}`,
      type,
      subjectId: subject.id,
      topicId,
      minutes: type === "learn" ? learnMinutes(topic) : reviewMinutes(topic),
    }
  );
}

async function loadSource(details) {
  const box = details.querySelector(".source-text");
  if (!box || details.dataset.loaded) return;
  details.dataset.loaded = "1";
  const rec = await fileStore.get(details.dataset.material).catch(() => null);
  if (!rec) {
    box.textContent = "The text of this file isn't available on this device.";
    return;
  }
  const pages = details.dataset.pages ? details.dataset.pages.split(",").map(Number) : [];
  const chosen = pages.length ? rec.pages.filter((p) => pages.includes(p.n)) : rec.pages.slice(0, 3);
  box.innerHTML = chosen.map((p) => `<div class="source-page"><span class="small muted">${rec.type === "application/pdf" ? "Page" : "Section"} ${p.n}</span><p>${esc(p.text).replace(/\n/g, "<br>")}</p></div>`).join("") || "No text found.";
}

/* ---------- Edit topic ---------- */

function editTopic(topicId) {
  const { subject, topic } = findTopic(topicId);
  if (!topic) return;
  const custom = topic.cards.filter((c) => c.type === "custom").map((c) => `${c.q} :: ${c.a}`).join("\n");
  formEl.innerHTML = `<form data-form="edit-topic" data-id="${topic.id}">
    <header class="session-head"><h2 id="form-title">Edit topic</h2><button type="button" class="btn-delete" data-action="close-form" aria-label="Close">✕</button></header>
    <label class="field"><span>Title</span><input name="title" value="${esc(topic.title)}" required /></label>
    <div class="field-row">
      <label class="field"><span>Chapter</span><select name="chapter">${subject.chapters.map((c) => `<option value="${c.id}" ${c.id === topic.chapterId ? "selected" : ""}>${esc(c.title)}</option>`).join("")}</select></label>
      <label class="field"><span>First study time (min)</span><input type="number" name="est" min="5" max="240" step="5" value="${topic.estMinutes}" /></label>
      <label class="field"><span>Difficulty</span><select name="difficulty">${[1, 2, 3].map((d) => `<option value="${d}" ${topic.difficulty === d ? "selected" : ""}>${DIFFICULTY_LABEL[d]}</option>`).join("")}</select></label>
    </div>
    <label class="field"><span>Key points, one per line (used for study sessions and questions)</span><textarea name="keyPoints" rows="7">${esc(topic.keyPoints.join("\n"))}</textarea></label>
    <label class="field"><span>Your own questions, one per line as <code>question :: answer</code></span><textarea name="custom" rows="4" placeholder="What is the time complexity of merge sort? :: O(n log n)">${esc(custom)}</textarea></label>
    <div class="row"><button type="submit">Save</button><button type="button" class="btn-ghost" data-action="close-form">Cancel</button></div>
  </form>`;
  formEl.showModal();
}

function saveTopic(form) {
  const { subject, topic } = findTopic(form.dataset.id);
  if (!topic) return;
  const fd = new FormData(form);
  topic.title = String(fd.get("title")).trim() || topic.title;
  topic.chapterId = fd.get("chapter") || topic.chapterId;
  topic.estMinutes = Math.max(5, Number(fd.get("est")) || topic.estMinutes);
  topic.difficulty = Number(fd.get("difficulty")) || 2;
  topic.keyPoints = String(fd.get("keyPoints")).split("\n").map((l) => l.trim()).filter(Boolean);
  const previous = new Map(topic.cards.map((c) => [c.q, c]));
  const custom = String(fd.get("custom"))
    .split("\n")
    .map((l) => l.split("::"))
    .filter((p) => p.length >= 2 && p[0].trim())
    .map(([q, ...a]) => ({ id: uid(), type: "custom", q: q.trim(), a: a.join("::").trim(), lastGrade: null }));
  topic.cards = [...generateCards(topic), ...custom].map((c) => (previous.has(c.q) ? { ...c, id: previous.get(c.q).id, lastGrade: previous.get(c.q).lastGrade } : c));
  rematchSubject(subject);
  formEl.close();
  commit();
}

/* ---------- Events ---------- */

const actions = {
  "start-task": (el) => {
    const task = plan.tasks.find((t) => t.key === el.dataset.key);
    if (task) startSession(task);
  },
  "dismiss-missed": () => {
    ui.missed = null;
    render();
  },
  "open-subject": (el) => {
    ui.subjectId = el.dataset.id;
    if (ui.view !== "subjects") location.hash = "subjects";
    else render();
    requestAnimationFrame(() => {
      const target = document.getElementById("syllabus");
      if (target) target.scrollIntoView({ behavior: "smooth", block: "start" });
    });
  },
  "close-subject": () => {
    ui.subjectId = null;
    render();
  },
  "delete-subject": async (el) => {
    const s = subjectById(el.dataset.id);
    if (!s || !confirm(`Delete “${s.name}” with its syllabus, progress and uploaded materials?`)) return;
    const mats = state.materials.filter((m) => m.subjectId === s.id);
    state.subjects = state.subjects.filter((x) => x.id !== s.id);
    state.materials = state.materials.filter((m) => m.subjectId !== s.id);
    if (ui.subjectId === s.id) ui.subjectId = null;
    commit();
    for (const m of mats) await fileStore.delete(m.id).catch(() => {});
  },
  "delete-chapter": (el, e) => {
    e.preventDefault();
    const s = subjectById(el.dataset.subject);
    const c = s && s.chapters.find((x) => x.id === el.dataset.id);
    if (!c) return;
    const n = s.topics.filter((t) => t.chapterId === c.id).length;
    if (!confirm(`Delete chapter “${c.title}”${n ? ` and its ${plural(n, "topic")}` : ""}?`)) return;
    s.chapters = s.chapters.filter((x) => x.id !== c.id);
    s.topics = s.topics.filter((t) => t.chapterId !== c.id);
    rematchSubject(s);
    commit();
  },
  "delete-topic": (el) => {
    const { subject, topic } = findTopic(el.dataset.id);
    if (!topic || !confirm(`Delete “${topic.title}”?`)) return;
    subject.topics = subject.topics.filter((t) => t.id !== topic.id);
    rematchSubject(subject);
    commit();
  },
  "study-topic": (el) => studyTopicNow(el.dataset.id),
  "toggle-chapter": (el) => {
    const key = el.dataset.key;
    if (ui.collapsed.has(key)) ui.collapsed.delete(key);
    else ui.collapsed.add(key);
    render();
  },
  "pick-all": (el) => {
    const s = subjectById(el.dataset.subject);
    if (s) setSelection(s, s.topics.map((t) => t.id));
  },
  "pick-clear": (el) => {
    const s = subjectById(el.dataset.subject);
    if (s) setSelection(s, []);
  },
  "practise-selection": (el) => {
    const s = subjectById(el.dataset.subject);
    if (s) startTopicPractice(s.id, [...selectedIds(s)]);
  },
  "practise-topics": (el) => startTopicPractice(el.dataset.subject, el.dataset.ids.split(",")),
  "add-doc-for": (el) => {
    ui.uploadSubject = el.dataset.id;
    render();
    const input = viewEl.querySelector('[data-change="upload-file"]');
    window.scrollTo({ top: 0, behavior: "smooth" });
    if (input && !input.disabled) input.click();
  },
  "dismiss-job": (el) => {
    ui.jobs = ui.jobs.filter((j) => j.id !== el.dataset.id);
    render();
  },
  "preview-doc": (el) => previewMaterial(el.dataset.id),
  "ai-setup": (el, e) => {
    e.preventDefault();
    closeSession();
    location.hash = "settings";
    requestAnimationFrame(() => {
      const card = document.getElementById("ai-settings");
      if (card) card.scrollIntoView({ behavior: "smooth", block: "start" });
    });
  },
  "ai-remove-key": () => {
    realmAI.setKey("");
    render();
    toast("API key removed. Answers won't be sent anywhere.");
  },
  "edit-topic": (el) => editTopic(el.dataset.id),
  "close-form": () => formEl.close(),
  "cal-day": (el) => {
    ui.calDay = el.dataset.date;
    render();
  },
  "cal-month": (el) => {
    const delta = Number(el.dataset.delta);
    if (!delta) {
      ui.calMonth = null;
      ui.calDay = null;
    } else {
      const d = parseDate(`${ui.calMonth || plan.today.slice(0, 7)}-01`);
      d.setMonth(d.getMonth() + delta);
      ui.calMonth = fmtDate(d).slice(0, 7);
    }
    render();
  },
  "discard-import": (el) => {
    const m = state.materials.find((x) => x.id === el.dataset.id);
    if (!m) return;
    delete m.pending;
    m.imported = { topics: 0, at: todayStr() };
    commit();
  },
  "open-file": (el) => openMaterial(el.dataset.id, Number(el.dataset.page) || null),
  "delete-material": (el) => deleteMaterial(el.dataset.id),
  "unblock-date": (el) => {
    state.settings.blockedDates = state.settings.blockedDates.filter((d) => d !== el.dataset.date);
    commit();
  },
  export: () => exportBackup(),
  "replay-intro": () => {
    try {
      sessionStorage.removeItem("realm.entered");
    } catch (e) {}
    location.href = `${location.pathname}?intro`;
  },
  reset: async () => {
    if (!confirm("Delete all subjects, progress and uploaded materials from this browser? This can't be undone.")) return;
    localStorage.removeItem(STORE_KEY);
    localStorage.removeItem(LEGACY_KEY);
    await fileStore.clear().catch(() => {});
    state = normalizeState({});
    ui.subjectId = null;
    ui.jobs = [];
    commit();
  },
  "close-session": () => {
    if (ui.session && (ui.session.grades.length || ui.session.recall) && !confirm("Leave this session? Progress in it won't be saved.")) return;
    closeSession();
  },
  "sess-next": () => {
    const s = ui.session;
    s.step = "test";
    renderSession();
  },
  "sess-show-recall": () => {
    ui.session.recallShown = true;
    renderSession();
  },
  "sess-reveal": () => {
    ui.session.revealed = true;
    renderSession();
  },
  "sess-grade": (el) => {
    const s = ui.session;
    const g = Number(el.dataset.grade);
    const item = s.cards[s.idx];
    s.grades.push({ g, item });
    if (item.cardId) {
      const t = s.subject.topics.find((x) => x.id === item.topicId);
      const card = t && t.cards.find((c) => c.id === item.cardId);
      if (card) card.lastGrade = g;
    }
    s.idx += 1;
    s.revealed = false;
    s.answer = "";
    s.image = null;
    s.feedback = null;
    s.aiError = "";
    if (s.idx >= s.cards.length) s.step = s.topic ? "rate" : "summary";
    renderSession();
  },
  "sess-skip-test": () => {
    const s = ui.session;
    s.step = s.topic ? "rate" : "summary";
    renderSession();
  },
  "sess-check": () => checkAnswer(),
  "sess-cancel-check": () => {
    const s = ui.session;
    if (s && s.checking) {
      s.checking.abort();
      s.checking = null;
      renderSession();
    }
  },
  "sess-remove-image": () => {
    ui.session.image = null;
    renderSession();
  },
  "sess-finish": (el) => finishTopicSession(Number(el.dataset.grade)),
  "sess-finish-practice": () => finishPractice(),
};

const forms = {
  "add-subject": (form, fd) => {
    const s = makeSubject(String(fd.get("name")).trim(), fd.get("examDate"));
    state.subjects.push(s);
    ui.subjectId = s.id;
    commit();
  },
  "subject-meta": (form, fd) => {
    const s = subjectById(form.dataset.id);
    s.name = String(fd.get("name")).trim() || s.name;
    s.examDate = fd.get("examDate") || s.examDate;
    commit();
    toast("Saved. Your plan has been recalculated.");
  },
  "add-chapter": (form, fd) => {
    const s = subjectById(form.dataset.subject);
    s.chapters.push(makeChapter(String(fd.get("title")).trim()));
    commit();
  },
  "add-topic": (form, fd) => {
    const s = subjectById(form.dataset.subject);
    const topic = makeTopic({ title: String(fd.get("title")).trim(), chapterId: form.dataset.chapter });
    topic.cards = generateCards(topic);
    s.topics.push(topic);
    rematchSubject(s);
    commit();
  },
  upload: () => {}, // documents are added as soon as a file is chosen
  "ai-key": async (form, fd) => {
    const key = String(fd.get("key") || "").trim();
    if (!key) return;
    const btn = form.querySelector('button[type="submit"]');
    btn.disabled = true;
    btn.textContent = "Checking key…";
    try {
      await realmAI.verifyKey(key);
      realmAI.setKey(key);
      render();
      toast("AI feedback is on. Use “Check my answer” in any study session.");
    } catch (err) {
      btn.disabled = false;
      btn.textContent = "Save key";
      toast(err.message);
    }
  },
  import: (form) => handleImport(form),
  "edit-topic": (form) => saveTopic(form),
  settings: (form, fd) => {
    const S = state.settings;
    S.weekdayMinutes = [0, 1, 2, 3, 4, 5, 6].map((d) => Math.max(0, Number(fd.get(`w${d}`)) || 0));
    S.startTime = fd.get("startTime") || S.startTime;
    S.blockLength = Math.max(15, Number(fd.get("blockLength")) || S.blockLength);
    S.breakLength = Math.max(0, Number(fd.get("breakLength")) || 0);
    S.finalRevisionDays = Math.max(0, Math.min(14, Number(fd.get("finalRevisionDays")) || 0));
    commit();
    toast("Settings saved. Your plan has been recalculated.");
  },
  "block-date": (form, fd) => {
    const d = fd.get("date");
    if (d && !state.settings.blockedDates.includes(d)) state.settings.blockedDates.push(d);
    commit();
  },
};

const changes = {
  difficulty: (el) => {
    const { topic } = findTopic(el.dataset.id);
    if (!topic) return;
    topic.difficulty = Number(el.value);
    commit();
  },
  "relink-question": (el) => {
    const m = state.materials.find((x) => x.id === el.dataset.material);
    const q = m && m.questions.find((x) => x.id === el.dataset.id);
    if (!q) return;
    q.topicId = el.value || null;
    commit();
  },
  "pick-topic": (el) => {
    const s = subjectById(el.dataset.subject);
    if (!s) return;
    const ids = selectedIds(s);
    if (el.checked) ids.add(el.dataset.id);
    else ids.delete(el.dataset.id);
    setSelection(s, ids);
  },
  "pick-chapter": (el) => {
    const s = subjectById(el.dataset.subject);
    if (!s) return;
    const valid = new Set(s.chapters.map((c) => c.id));
    const inChapter = s.topics.filter((t) => (el.dataset.chapter ? t.chapterId === el.dataset.chapter : !valid.has(t.chapterId)));
    const ids = selectedIds(s);
    for (const t of inChapter) el.checked ? ids.add(t.id) : ids.delete(t.id);
    setSelection(s, ids);
  },
  "upload-subject": (el) => {
    ui.uploadSubject = el.value;
  },
  "upload-kind": (el) => {
    ui.uploadKind = el.value;
  },
  "upload-file": (el) => {
    const file = el.files[0];
    const form = el.closest("form");
    el.value = "";
    addDocument(form, file);
  },
  "import-chapter": (el) => {
    el.closest("fieldset").querySelectorAll('ul .pick').forEach((box) => (box.checked = el.checked));
    updateImportCount(el.closest("form"));
  },
  "import-topic": (el) => {
    const set = el.closest("fieldset");
    const boxes = [...set.querySelectorAll("ul .pick")];
    const head = set.querySelector(".import-head .pick");
    const n = boxes.filter((b) => b.checked).length;
    head.checked = n === boxes.length;
    head.indeterminate = n > 0 && n < boxes.length;
    updateImportCount(el.closest("form"));
  },
  "sess-image": async (el) => {
    const file = el.files[0];
    el.value = "";
    if (!file || !ui.session) return;
    try {
      ui.session.image = await prepareImage(file);
      ui.session.aiError = "";
    } catch (err) {
      ui.session.aiError = err.message;
    }
    renderSession();
  },
  "intro-toggle": (el) => {
    state.settings.playIntro = el.checked;
    persist();
    toast(el.checked ? "The intro will play when you open Realm." : "Realm will open straight to your dashboard.");
  },
  "import-backup": (el) => {
    if (el.files[0]) importBackup(el.files[0]);
    el.value = "";
  },
};

document.addEventListener("click", (e) => {
  const el = e.target.closest("[data-action]");
  if (el && actions[el.dataset.action]) actions[el.dataset.action](el, e);
});
document.addEventListener("submit", (e) => {
  const form = e.target.closest("form[data-form]");
  if (!form || !forms[form.dataset.form]) return;
  e.preventDefault();
  forms[form.dataset.form](form, new FormData(form));
});
document.addEventListener("change", (e) => {
  const el = e.target.closest("[data-change]");
  if (el && changes[el.dataset.change]) changes[el.dataset.change](el, e);
});
document.addEventListener("input", (e) => {
  if (!ui.session) return;
  if (e.target.id === "recall-box") ui.session.recall = e.target.value;
  if (e.target.id === "answer-box") ui.session.answer = e.target.value;
});
document.addEventListener(
  "toggle",
  (e) => {
    if (e.target.matches && e.target.matches("details.source") && e.target.open) loadSource(e.target);
  },
  true
);

function updateImportCount(form) {
  const n = form.querySelectorAll("ul .pick:checked").length;
  const btn = form.querySelector("[data-import-submit]");
  btn.textContent = n ? `Add ${plural(n, "topic")} to syllabus` : "Nothing selected";
  btn.disabled = !n;
}

// Drag & drop onto the upload zone
document.addEventListener("dragover", (e) => {
  const dz = e.target.closest && e.target.closest("[data-dropzone]");
  if (!dz) return;
  e.preventDefault();
  dz.classList.add("is-over");
});
document.addEventListener("dragleave", (e) => {
  const dz = e.target.closest && e.target.closest("[data-dropzone]");
  if (dz && !dz.contains(e.relatedTarget)) dz.classList.remove("is-over");
});
document.addEventListener("drop", (e) => {
  const dz = e.target.closest && e.target.closest("[data-dropzone]");
  if (!dz) return;
  e.preventDefault();
  dz.classList.remove("is-over");
  const files = Array.from(e.dataTransfer.files);
  if (!files.length) return;
  if (files.length > 1) toast(`Realm adds one document at a time. Adding “${files[0].name}” now; drop the next one when it's saved.`);
  addDocument(dz.closest("form"), files[0]);
});

// Keyboard shortcuts in sessions: Space/Enter reveals, 1–4 grades.
sessionEl.addEventListener("keydown", (e) => {
  if (!ui.session || e.target.tagName === "TEXTAREA" || e.ctrlKey || e.metaKey || e.altKey) return;
  const btn = /^[1-4]$/.test(e.key) && sessionEl.querySelector(`[data-action="sess-grade"][data-grade="${e.key}"], [data-action="sess-finish"][data-grade="${e.key}"]`);
  if (btn) {
    e.preventDefault();
    btn.click();
  }
});
sessionEl.addEventListener("cancel", (e) => {
  e.preventDefault();
  actions["close-session"]();
});
sessionEl.addEventListener("close", () => {
  // The close event arrives asynchronously: ignore it if a new session has opened since.
  if (sessionEl.open) return;
  clearInterval(startSession.timer);
  if (ui.session && ui.session.checking) ui.session.checking.abort();
  ui.session = null;
});

window.addEventListener("hashchange", () => {
  const v = location.hash.slice(1);
  if (!VIEWS.includes(v)) return;
  ui.view = v;
  render();
  viewEl.focus({ preventScroll: true });
});
// Re-plan when the day changes while the app stays open.
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && plan && plan.today !== todayStr()) render();
});

/* ---------- Boot ---------- */

(function boot() {
  const ls = state.lastSeen;
  if (ls && ls.date < todayStr() && ls.pending > 0) ui.missed = { count: ls.pending, date: ls.date };
  const v = location.hash.slice(1);
  ui.view = VIEWS.includes(v) ? v : "today";
  render();
})();
