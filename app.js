/* Realm — interface.
 *
 * Views: Today · Calendar · Subjects (syllabus) · Materials (uploads) · Settings.
 * The whole UI is re-rendered from `state` after every change; the study plan
 * is recomputed at the same time (see planner.js), so it always reflects what
 * has actually been done.
 *
 * Modules: store (data) · srs · learning (objectives, stages) · methods ·
 * estimate · planner · materials (reading files) · ai · assess · app (views) ·
 * session (study sessions) · mock (mock exams) · main (start-up).
 */

let state = loadState();
let plan = null;
let examIndex = new Map();

const VIEWS = ["today", "calendar", "subjects", "materials", "settings"];
const ui = { view: "today", subjectId: null, calMonth: null, calDay: null, jobs: [], busy: false, missed: null, session: null, uploadSubject: null, uploadKind: "slides", collapsed: new Set(), openTopics: new Set() };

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
  const tt = t.topicId && findTopic(t.topicId).topic;
  if (tt && !t.done) {
    const goals = objectivesFor(tt, TASK_STAGE[t.type] || tt.stage).length;
    if (goals) notes.push(plural(goals, "goal"));
  }
  if (t.done) notes.push(t.grade ? `done · rated ${GRADE_LABEL[Math.round(t.grade)].toLowerCase()}` : "done");
  else {
    notes.push(`deadline ${relDay(t.deadline)}`);
    if (t.overdue) notes.push("overdue");
    if (t.overflow) notes.push("over your daily time");
  }
  return `<li class="task${t.done ? " is-done" : ""}${t.overdue ? " is-overdue" : ""}">
    <div class="task-time">${time}</div>
    <div class="task-main">
      <div class="task-meta"><span class="chip chip-${t.type}">${TASK_LABEL[t.type] || "Session"}</span>${TASK_STAGE[t.type] && STAGE_LABEL[TASK_STAGE[t.type]] !== TASK_LABEL[t.type] ? `<span class="stage-chip stage-${TASK_STAGE[t.type]}">${STAGE_LABEL[TASK_STAGE[t.type]]}</span>` : ""}<span>${esc(subject ? subject.name : "Deleted subject")}</span>${when ? `<span>${when}</span>` : ""}</div>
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
  return { learned: studied.length, total: s.topics.length, memory, info: plan.info[s.id], ready: readiness(s, hitsOf), stages: stageCounts(s) };
}

/* LEARN / PRACTISE / MASTER: how many topics are in each stage. */
function stageStrip(c) {
  if (!c.total) return "";
  return `<div class="stage-strip" role="img" aria-label="${c.learn} topics in Learn, ${c.practise} in Practise, ${c.master} in Master, ${c.mastered} mastered">
    <div class="stage-strip-bar">${STAGES.map((st) => (c[st] ? `<i class="seg-${st}" style="flex:${c[st]}"></i>` : "")).join("")}</div>
    <div class="stage-strip-legend small">${STAGES.map((st) => `<span><i class="seg-${st}"></i>${STAGE_LABEL[st]} ${c[st]}</span>`).join("")}${c.mastered ? `<span>· ${c.mastered} mastered</span>` : ""}</div>
  </div>`;
}

function subjectCard(s) {
  const { learned, total, memory, info, ready, stages } = subjectStats(s);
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
    ${meter("Exam readiness", ready, total ? `${Math.round(ready * 100)}%` : "–")}
    ${stageStrip(stages)}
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
  if (state.migratedFrom) {
    notices += `<div class="notice"><span><strong>Realm has a new learning system.</strong> Every topic now moves through Learn → Practise → Master, with measurable goals for each session and a short assessment at the end. Your topics, documents and history were kept, and your progress so far was carried over.</span><button class="btn-ghost btn-small" data-action="dismiss-upgrade">Got it</button></div>`;
  }

  if (!state.subjects.length) {
    return `${notices}
    <section class="card due-section">
      <h2>Get started</h2>
      <ol class="steps">
        <li><a href="#subjects">Add a subject</a> and its exam date.</li>
        <li><a href="#materials">Upload your slides, notes and past exams</a>. Realm turns them into a syllabus of study topics with learning goals.</li>
        <li><a href="#settings">Set how much time you can study</a> on each day.</li>
      </ol>
      <p>Realm then estimates how much time you need, and plans every topic through three stages: <strong>Learn</strong> (understand it), <strong>Practise</strong> (apply it on your own) and <strong>Master</strong> (remember it under exam conditions).</p>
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
          <ul>${e.tasks.map((t) => `<li><span class="chip chip-${t.type}">${TASK_LABEL[t.type] || "Session"}</span> ${esc(taskTitle(t))}</li>`).join("")}</ul>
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
  const fmt = s.examFormat || {};

  const picked = selectedIds(s);
  return `<section class="card syllabus" id="syllabus">
    <div class="section-head">
      <h2>${esc(s.name)}: syllabus</h2>
      <button class="btn-delete" data-action="close-subject" aria-label="Close syllabus">✕</button>
    </div>
    <form class="subject-meta" data-form="subject-meta" data-id="${s.id}">
      <label class="field"><span>Name</span><input name="name" value="${esc(s.name)}" required /></label>
      <label class="field"><span>Exam date</span><input type="date" name="examDate" value="${s.examDate}" required /></label>
      <label class="field field-narrow"><span>Exam length (min)</span><input type="number" name="examMinutes" min="0" max="600" step="5" value="${fmt.minutes || ""}" placeholder="${examStyleOf(s, state).minutes || "e.g. 90"}" /></label>
      <label class="field field-narrow"><span>Total marks</span><input type="number" name="examMarks" min="0" max="1000" value="${fmt.marks || ""}" placeholder="${examStyleOf(s, state).marks || "optional"}" /></label>
      <label class="field"><span>What you already know</span><select name="priorKnowledge">${Object.entries(PRIOR_LABEL).map(([k, v]) => `<option value="${k}" ${s.priorKnowledge === k ? "selected" : ""}>${v}</option>`).join("")}</select></label>
      <button type="submit" class="btn-ghost">Save</button>
    </form>

    ${s.topics.length ? workloadPanel(s) : ""}
    ${s.topics.length ? methodPanel(s) : ""}
    ${examInsights(s)}
    ${mockPanel(s)}

    <h3 class="syllabus-title">Topics</h3>
    ${chapters.length ? `<p class="small syllabus-help">Every topic moves through <span class="stage-chip stage-learn">Learn</span> understand it, <span class="stage-chip stage-practise">Practise</span> apply it on your own, <span class="stage-chip stage-master">Master</span> remember it under exam conditions. Tick topics, or a chapter to take all of its topics, to build a practice session or mock exam from just those; open a topic to focus on single subtopics.</p>` : `<p>No topics yet. <a href="#materials">Upload slides or notes</a> to build the syllabus automatically, or add chapters and topics by hand below.</p>`}
    ${chapters
      .map((c) => {
        const studied = c.topics.filter((t) => t.status !== "new").length;
        const key = c.id || `loose-${s.id}`;
        const collapsed = ui.collapsed.has(key);
        const nPicked = c.topics.filter((t) => picked.has(t.id)).length;
        const all = c.topics.length > 0 && nPicked === c.topics.length;
        const mastered = c.topics.filter((t) => t.masteredOn).length;
        return `<div class="chapter${collapsed ? " is-collapsed" : ""}">
        <div class="chapter-head">
          ${c.topics.length ? `<input type="checkbox" class="pick" id="pickc-${key}" data-change="pick-chapter" data-subject="${s.id}" data-chapter="${c.id}" ${all ? "checked" : ""} ${nPicked && !all ? "data-indeterminate" : ""} aria-label="Select all ${plural(c.topics.length, "topic")} in ${esc(c.title)}" />` : `<span class="pick-spacer"></span>`}
          <button type="button" class="chapter-toggle" data-action="toggle-chapter" data-key="${key}" aria-expanded="${!collapsed}">
            <span class="chapter-title">${esc(c.title)}</span>
            <span class="small muted">${nPicked ? `<span class="picked-count">${nPicked} selected</span> · ` : ""}${studied}/${c.topics.length} started${mastered ? ` · ${mastered} mastered` : ""}</span>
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

/* ---------- Workload estimate ---------- */

function workloadPanel(s) {
  if (s.examDate <= plan.today) return "";
  const e = subjectEstimate(s, state, examIndex, plan.today);
  const type = SUBJECT_TYPES[subjectType(s)];
  const cell = (label, sub, total, left) => `<div class="wl-cell">
      <span class="wl-label">${label}</span><span class="small muted">${sub}</span>
      <strong class="wl-num">${fmtHours(total)}</strong>
      <span class="small">${left ? `${fmtHours(left)} left` : "done"}</span>
    </div>`;
  const dayName = (d) => fmtDay(addDays("2024-01-07", d), { weekday: "short" });
  const status = e.sufficient
    ? `<p class="wl-verdict is-ok"><strong>Enough time.</strong> About ${fmtHours(e.remainingMinutes)} of work left and ${fmtHours(e.availableForSubject)} of your study time before the exam${e.competing > 1 ? ` (your time is shared with ${plural(e.competing - 1, "other exam")} on or before this date)` : ""}.</p>`
    : `<p class="wl-verdict is-short"><strong>Not enough time at your current availability.</strong> All exams up to this one need about ${fmtHours(e.demand)}, but you have ${fmtHours(e.available)} of study time before ${fmtShort(s.examDate)}: about ${fmtHours(e.shortfall)} short.</p>`;
  const tips = [
    `about <strong>${fmtHours(e.perDay)}</strong> for this subject per study day`,
    `<strong>${e.daysPerWeek}</strong> study day${e.daysPerWeek === 1 ? "" : "s"} a week`,
    `<strong>${e.studyDaysNeeded}</strong> study day${e.studyDaysNeeded === 1 ? "" : "s"} to finish the remaining work`,
  ];
  return `<section class="workload" aria-labelledby="wl-${s.id}">
    <div class="section-head"><h3 id="wl-${s.id}">Study time needed</h3><span class="small muted">${fmtHours(e.totalMinutes)} in total · ${fmtHours(e.remainingMinutes)} left · ${plural(e.daysLeft, "day")} to the exam</span></div>
    <div class="wl-grid">
      ${cell("Learn", "Theory and concepts", e.total.learn, e.remaining.learn)}
      ${cell("Practise", type.label === "Concepts and theory" ? "Application and cases" : "Exercises and application", e.total.practise, e.remaining.practise)}
      ${cell("Master", "Revision and retention", e.total.master, e.remaining.master)}
      ${cell("Mock exams", e.mocks.count ? `${plural(e.mocks.count, "paper")} to sit` : "None left to sit", e.mocks.minutes, e.mocks.minutes)}
    </div>
    ${status}
    <p class="small">Recommended: ${tips.join(", ")}.</p>
    ${e.schedule ? `<div class="wl-schedule"><p class="small"><strong>A weekly schedule that would fit:</strong> ${[1, 2, 3, 4, 5, 6, 0].map((d) => `${dayName(d)} ${e.schedule[d] ? fmtHours(e.schedule[d]) : "rest"}`).join(" · ")}</p><button type="button" class="btn-ghost btn-small" data-action="apply-schedule" data-subject="${s.id}">Use this weekly schedule</button></div>` : ""}
    ${e.strategy ? `<div class="wl-strategy"><h4>Prioritised plan if you can't add time</h4>
      ${e.strategy.full.length ? `<p class="small"><strong>Take through all three stages</strong> (examined most, or weakest): ${e.strategy.full.map((t) => esc(t.title)).join(", ")}</p>` : ""}
      ${e.strategy.essentials.length ? `<p class="small"><strong>Learn the essentials only:</strong> ${e.strategy.essentials.map((t) => esc(t.title)).join(", ")}</p>` : ""}
      ${e.strategy.later.length ? `<p class="small"><strong>Only if time frees up:</strong> ${e.strategy.later.map((t) => esc(t.title)).join(", ")}</p>` : ""}
    </div>` : ""}
    <details class="wl-details"><summary class="small">Time per topic</summary>
      <table class="topic-table"><thead><tr><th>Topic</th><th>Learn</th><th>Practise</th><th>Master</th><th>Left</th></tr></thead><tbody>
      ${e.topics.map(({ t, e: te }) => `<tr><td>${esc(t.title)}</td><td>${fmtHours(te.total.learn)}</td><td>${fmtHours(te.total.practise)}</td><td>${fmtHours(te.total.master)}</td><td>${te.left ? fmtHours(te.left) : "–"}</td></tr>`).join("")}
      </tbody></table>
    </details>
    <p class="small muted">These are adaptive estimates, not guarantees. They come from the size and difficulty of your material, the ${esc(type.label.toLowerCase())} method, what you already know, your assessment results${e.pace.sessions >= 3 ? ` and your measured pace (you take about ${Math.round(e.pace.factor * 100)}% of the planned time)` : ""}, and they update as you study.</p>
  </section>`;
}

/* ---------- Learning method ---------- */

function methodPanel(s) {
  const p = subjectProfile(s);
  const source = p.source === "user" ? "Chosen by you" : p.source === "ai" ? "Recommended from the AI analysis of your documents" : "Detected from your subject and materials";
  return `<section class="method-panel" aria-labelledby="mp-${s.id}">
    <div class="section-head">
      <h3 id="mp-${s.id}">How to study it</h3>
      <label class="diff"><span>Method</span>
        <select class="select-small" data-change="subject-type" data-id="${s.id}" aria-label="Learning method for ${esc(s.name)}">
          <option value="auto" ${p.source !== "user" ? "selected" : ""}>Automatic${p.source !== "user" ? ` (${esc(p.label)})` : ""}</option>
          ${Object.entries(SUBJECT_TYPES).map(([k, v]) => `<option value="${k}" ${p.source === "user" && p.type === k ? "selected" : ""}>${esc(v.label)}</option>`).join("")}
        </select>
      </label>
    </div>
    <p><strong>${esc(p.label)}</strong> <span class="small muted">· ${source}</span></p>
    <p class="small">Why: ${esc(p.reason)}</p>
    <div class="stage-methods">${STAGES.map((st) => `<div><span class="stage-chip stage-${st}">${STAGE_LABEL[st]}</span><p class="small">${esc(p.stages[st])}</p></div>`).join("")}</div>
    <details class="wl-details"><summary class="small">Recommended methods and why they work</summary>
      <ul class="method-list">${p.methods.map(([m, why]) => `<li><strong>${esc(m)}</strong><span class="small">${esc(why)}</span></li>`).join("")}</ul>
    </details>
  </section>`;
}

/* ---------- Topic selection ---------- */

function selectedIds(s) {
  const valid = new Set(s.topics.map((t) => t.id));
  return new Set((state.selection[s.id] || []).filter((id) => valid.has(id)));
}
function setSelection(s, ids) {
  state.selection[s.id] = [...ids];
  for (const t of s.topics) if (!ids.has(t.id)) delete state.subSelection[t.id];
  persist();
  render();
}
const subFocus = (t) => (state.subSelection[t.id] || []).filter((x) => t.subtopics.includes(x));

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
      <p class="pick-summary"><strong>No topics selected.</strong> <span class="muted">Scheduled sessions cover the whole subject; select topics to practise just those.</span></p>
      <div class="row"><button type="button" class="btn-ghost btn-small" data-action="pick-all" data-subject="${s.id}">Select all topics</button></div>
    </div>`;
  }
  const chosen = s.topics.filter((t) => picked.has(t.id));
  const pool = poolFor(s, picked);
  const ai = realmAI.enabled();
  const n = Math.min(pool.total, 12);
  const focus = chosen.flatMap((t) => subFocus(t).map((x) => `${x}`));
  const names = chosen.slice(0, 3).map((t) => esc(t.title)).join(", ") + (chosen.length > 3 ? ` and ${chosen.length - 3} more` : "");
  const goals = chosen.reduce((k, t) => k + t.objectives.length, 0);
  const what = ai
    ? `Realm writes 8 new questions from these topics' documents and ${plural(goals, "learning goal")}${pool.exam ? `, in the style of ${plural(pool.exam, "linked past-exam question")}` : ""}, and marks your answers.`
    : pool.total
      ? `${plural(pool.total, "question")} available: ${pool.cards} from your topics${pool.exam ? `, ${pool.exam} from past exams` : ""}. A session asks ${n}.`
      : "No questions for these topics yet. Add key points or your own questions via Edit, upload a past exam, or turn on AI to have questions written for you.";
  return `<div class="pick-bar is-active" role="region" aria-label="Practice selection" aria-live="polite">
    <div class="pick-summary">
      <p><strong>${plural(chosen.length, "topic")} selected</strong> · ${names}</p>
      ${focus.length ? `<p class="small">Focus: ${focus.slice(0, 4).map(esc).join(", ")}${focus.length > 4 ? ` and ${focus.length - 4} more subtopics` : ""}</p>` : ""}
      <p class="small">${what}</p>
    </div>
    <div class="row">
      <button type="button" data-action="practise-selection" data-subject="${s.id}" ${pool.total || ai ? "" : "disabled"}>Practise ${ai ? "selected topics" : pool.total ? plural(n, "question") : "selected"}</button>
      ${ai ? `<button type="button" class="btn-ghost btn-small" data-action="mock-generate" data-subject="${s.id}">Mock exam</button>` : ""}
      <button type="button" class="btn-ghost btn-small" data-action="pick-clear" data-subject="${s.id}">Clear</button>
    </div>
  </div>`;
}

const RELEVANCE_LABEL = { supporting: "Supporting", supplementary: "Supplementary" };

function topicRow(s, t, isPicked) {
  const tasks = plan.byTopic.get(t.id) || [];
  const next = tasks[0];
  const hits = hitsOf(t.id);
  const gap = knowledgeGap(t);
  const est = topicEstimate(t, s, { pace: personalPace(state).factor, hits: hits.count });
  const p = est.progress;
  const focus = subFocus(t);
  const meta = [];
  if (t.masteredOn) meta.push(`Mastered ${fmtShort(t.masteredOn)}`);
  if (next) meta.push(`next: ${TASK_LABEL[next.type].toLowerCase()} <strong>${relDay(next.date)}</strong>`);
  else if (t.status === "new" && s.examDate > plan.today) meta.push("Not scheduled yet");
  if (t.status !== "new") meta.push(`recall ${Math.round(retention(t, plan.today) * 100)}%`);
  meta.push(est.left ? `~${fmtHours(est.left)} left` : "no time left needed");
  if (t.srs.lapses) meta.push(`forgotten ${plural(t.srs.lapses, "time")}`);
  if (hits.count) meta.push(`<span class="exam-hit">★ ${plural(hits.count, "past-exam question")}${hits.exams.size > 1 ? ` in ${hits.exams.size} exams` : ""}</span>`);
  const primary = { learn: "Learn now", practise: "Practise now", master: "Review now" }[t.stage];
  const open = ui.openTopics.has(t.id);

  return `<div class="topic-item${isPicked ? " is-picked" : ""}${gap ? " has-gap" : ""}">
    <input type="checkbox" class="pick" id="pick-${t.id}" data-change="pick-topic" data-subject="${s.id}" data-id="${t.id}" ${isPicked ? "checked" : ""} ${isPicked && focus.length ? 'data-indeterminate aria-describedby="focus-' + t.id + '"' : ""} />
    <label class="topic-main" for="pick-${t.id}">
      <span class="topic-title"><span class="stage-chip stage-${t.stage}${t.masteredOn ? " is-mastered" : ""}">${t.masteredOn ? "Mastered" : STAGE_LABEL[t.stage]}</span>${esc(t.title)}${t.relevance && t.relevance !== "core" ? `<span class="rel-tag">${RELEVANCE_LABEL[t.relevance]}</span>` : ""}</span>
      <span class="mini-stages" aria-label="Learn ${Math.round(p.learn * 100)}%, Practise ${Math.round(p.practise * 100)}%, Master ${Math.round(p.master * 100)}%">${STAGES.map((st) => `<span class="mini-stage" title="${STAGE_LABEL[st]} ${Math.round(p[st] * 100)}%"><i style="width:${Math.round(p[st] * 100)}%"></i></span>`).join("")}</span>
      <small class="muted">${meta.join(" · ")}</small>
      ${focus.length ? `<span class="small focus-note" id="focus-${t.id}">Focus: ${focus.map(esc).join(", ")}</span>` : ""}
      ${gap ? `<span class="gap-flag">Knowledge gap${gap.concepts.length ? `: ${gap.concepts.map(esc).join(", ")}` : ""}</span>` : ""}
      ${trendStrip(t)}
    </label>
    <div class="topic-actions">
      <label class="diff"><span>Difficulty</span>
        <select class="select-small" data-change="difficulty" data-id="${t.id}" aria-label="Difficulty of ${esc(t.title)}">
          ${[1, 2, 3].map((d) => `<option value="${d}" ${t.difficulty === d ? "selected" : ""}>${DIFFICULTY_LABEL[d]}</option>`).join("")}
        </select>
      </label>
      ${gap ? `<button class="btn-ghost btn-small" data-action="practise-topics" data-subject="${s.id}" data-ids="${t.id}">Practise gap</button>` : ""}
      <button class="btn-text" data-action="study-topic" data-id="${t.id}">${primary} <span aria-hidden="true">→</span></button>
      <button class="btn-text btn-quiet" data-action="edit-topic" data-id="${t.id}">Edit</button>
      <button class="btn-delete" data-action="delete-topic" data-id="${t.id}" aria-label="Delete ${esc(t.title)}">✕</button>
    </div>
    <details class="topic-more" data-topic="${t.id}" ${open ? "open" : ""}>
      <summary class="small">Goals, subtopics and time</summary>
      <div class="topic-more-body">
        ${t.summary ? `<p class="small">${esc(t.summary)}</p>` : ""}
        ${t.subtopics.length ? `<div class="sub-picks"><h4>Subtopics <span class="small muted">· tick to focus practice on them</span></h4><ul>${t.subtopics
          .map((x, i) => `<li><label class="check-row"><input type="checkbox" class="pick" id="sub-${t.id}-${i}" data-change="pick-sub" data-subject="${s.id}" data-topic="${t.id}" data-index="${i}" ${focus.includes(x) ? "checked" : ""} /><span>${esc(x)}</span></label></li>`)
          .join("")}</ul></div>` : ""}
        <div class="topic-goals">${STAGES.map((st) => `<div class="goal-stage"><div class="goal-stage-head"><span class="stage-chip stage-${st}">${STAGE_LABEL[st]}</span><span class="small muted">${Math.round(p[st] * 100)}% · ${est.remaining[st] ? `${fmtHours(est.remaining[st])} of ${fmtHours(est.total[st])} left` : `${fmtHours(est.total[st])}, done`}</span><button type="button" class="btn-text" data-action="start-stage" data-id="${t.id}" data-stage="${st}">${st === t.stage ? "Start" : STAGES.indexOf(st) < STAGES.indexOf(t.stage) ? "Revisit" : "Try now"} <span aria-hidden="true">→</span></button></div>${objectivesHtml(t, st)}</div>`).join("")}</div>
        ${t.stage === "master" ? `<p class="small muted">Mastered when you've recalled it correctly on at least three separate days over a week or more, and answered exam-style questions well${p.retention.hits ? ` (${p.retention.hits} of 3 so far)` : ""}.</p>` : ""}
      </div>
    </details>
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
  if (m.imported && m.analysedBy === "ai") return ["ready", m.imported.topics ? `Ready · organised by AI, ${plural(m.imported.topics, "topic")} in the syllabus` : "Ready · kept as study material"];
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
      ${realmAI.enabled() && m.kind !== "reference" ? `<button class="btn-ghost btn-small" data-action="ai-analyse-doc" data-id="${m.id}" title="Have Claude organise this document's content">${m.analysedBy === "ai" ? "Re-analyse" : "Analyse with AI"}</button>` : ""}
      <button class="btn-delete" data-action="delete-material" data-id="${m.id}" aria-label="Delete ${esc(m.name)}">✕</button>
    </div>
  </li>`;
}

function pendingReview(m) {
  const s = subjectById(m.subjectId);
  const p = m.pending;
  const count = p.chapters.reduce((n, c) => n + c.topics.filter((t) => t.relevance !== "supplementary").length, 0);
  const topicName = (id) => {
    const t = s && s.topics.find((x) => x.id === id);
    return t ? t.title : "";
  };
  const chapterName = (id) => {
    const c = s && s.chapters.find((x) => x.id === id);
    return c ? c.title : "";
  };
  const unit = m.format === "pptx" ? "slides" : "p.";
  return `<section class="card review-import">
    <h2>Review extracted syllabus</h2>
    <p class="small">From <strong>${esc(m.name)}</strong> for ${esc(s ? s.name : "a deleted subject")}. ${p.ai ? "Organised by AI. " : ""}Ticked topics are added to the syllabus; untick anything that isn't worth studying and fix names first. ${p.ai ? "Topics marked “merges into” add their content to a topic you already have instead of duplicating it." : "Topics with the same name as existing ones are merged."}</p>
    ${p.summary ? `<p class="small">${esc(p.summary)}</p>` : ""}
    ${p.subjectType && SUBJECT_TYPES[p.subjectType] ? `<p class="small">Suggested study method for ${esc(s ? s.name : "this subject")}: <strong>${esc(SUBJECT_TYPES[p.subjectType].label)}</strong>${p.subjectTypeReason ? `: ${esc(p.subjectTypeReason)}` : ""}</p>` : ""}
    <form data-form="import" data-id="${m.id}">
      ${p.chapters
        .map((c, ci) => {
          const into = c.existingId && chapterName(c.existingId);
          return `<fieldset class="import-chapter">
          <div class="import-head">
            <input type="checkbox" class="pick" ${c.topics.some((t) => t.relevance !== "supplementary") ? "checked" : ""} data-change="import-chapter" data-ci="${ci}" aria-label="Include every topic in this chapter" />
            <label class="field"><span>Chapter${into ? ` · adds to “${esc(into)}”` : ""}</span><input name="c${ci}" value="${esc(into || c.title)}" /></label>
          </div>
          <ul>${c.topics
            .map((t, ti) => {
              const merge = t.existingId && topicName(t.existingId);
              const bits = [
                t.relevance && t.relevance !== "core" ? `<span class="rel-tag">${RELEVANCE_LABEL[t.relevance]}</span>` : "",
                merge ? `<span class="merge-tag">merges into “${esc(merge)}”</span>` : "",
              ].join("");
              const facts = [
                plural(t.keyPoints.length, "key point"),
                t.definitions && t.definitions.length ? plural(t.definitions.length, "definition") : "",
                t.formulas && t.formulas.length ? plural(t.formulas.length, "formula") : "",
                t.objectives && t.objectives.length ? plural(t.objectives.length, "goal") : "",
                `~${t.estMinutes} min`,
                t.pages.length ? `${unit} ${pageRange(t.pages)}` : "",
              ].filter(Boolean);
              return `<li>
              <input type="checkbox" class="pick" name="u${ci}_${ti}" ${t.relevance === "supplementary" ? "" : "checked"} data-change="import-topic" aria-label="Include ${esc(t.title)}" />
              <input class="inline-input" name="t${ci}_${ti}" value="${esc(merge || t.title)}" aria-label="Topic name" />
              <span class="small muted">${bits}${facts.join(" · ")}</span>
              ${t.summary ? `<span class="small import-summary">${esc(t.summary)}</span>` : ""}
            </li>`;
            })
            .join("")}</ul>
        </fieldset>`;
        })
        .join("")}
      ${p.excluded && p.excluded.length ? `<details class="wl-details"><summary class="small">Left out as not learning content (${p.excluded.length})</summary><ul class="small excluded-list">${p.excluded.map((e) => `<li>${e.pages.length ? `${unit} ${pageRange(e.pages)}: ` : ""}${esc(e.what)}</li>`).join("")}</ul></details>` : ""}
      ${p.notes ? `<p class="small muted">Note from the analysis: ${esc(p.notes)}</p>` : ""}
      <div class="row">
        <button type="submit" data-import-submit ${count ? "" : "disabled"}>${count ? `Add ${plural(count, "topic")} to syllabus` : "Nothing selected"}</button>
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

const AI_PDF_LIMIT = 20 * 1024 * 1024; // keeps the request under the API's 32 MB limit after base64

function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(",")[1] || "");
    r.onerror = () => reject(r.error);
    r.readAsDataURL(blob);
  });
}

/* Time estimate for a topic found by the AI (the local analyser computes its own). */
function aiTopicMinutes(t) {
  const words = [...t.keyPoints, ...t.subtopics, t.summary, ...t.examples, ...t.definitions.map((d) => d.definition)].join(" ").split(/\s+/).length;
  const base = 15 + words / 25 + t.formulas.length * 5;
  return Math.min(90, Math.max(20, Math.round((base * DIFF_FACTOR[t.difficulty - 1]) / 5) * 5));
}

function syllabusForAI(s) {
  const valid = new Set(s.chapters.map((c) => c.id));
  const out = s.chapters.map((c) => ({ id: c.id, title: c.title, topics: s.topics.filter((t) => t.chapterId === c.id).map((t) => ({ id: t.id, title: t.title })) }));
  const loose = s.topics.filter((t) => !valid.has(t.chapterId));
  if (loose.length) out.push({ id: "none", title: "Other topics", topics: loose.map((t) => ({ id: t.id, title: t.title })) });
  return out;
}

/* Claude organises the document. Returns { pending } for slides/notes or
 * { questions, examStyle } for exams. Throws on any failure (caller falls back). */
async function aiAnalyse(material, subject, pages, blob, onProgress) {
  const hasText = pages && pages.some((p) => p.text.trim());
  let pdf = null;
  if (!hasText) {
    if (material.format !== "pdf" || !blob) throw new Error("No text to analyse.");
    if (blob.size > AI_PDF_LIMIT) throw new Error("This scanned PDF is over 20 MB: too large to send for AI reading.");
    onProgress("Sending the scanned pages to AI…");
    pdf = await blobToBase64(blob);
  }
  const unit = material.format === "pptx" ? "Slide" : material.format === "pdf" ? "Page" : "Section";
  if (material.kind === "exam") {
    onProgress("Reading the exam questions with AI…");
    const r = await realmAI.analyzeExam({ subject: subject.name, fileName: material.name, topics: subject.topics.map((t) => ({ id: t.id, title: t.title })), pages: hasText ? pages : null, pdf });
    const questions = r.questions.map((q) => ({ id: uid(), ...q, pinned: !!q.topicId }));
    // Questions the AI could not link still get the local vocabulary match.
    return { questions: matchQuestions(subject, questions), examStyle: r.style };
  }
  const r = await realmAI.analyzeDocument({ subject: subject.name, kind: material.kind, fileName: material.name, unit, syllabus: syllabusForAI(subject), pages: hasText ? pages : null, pdf }, undefined, onProgress);
  const topicIds = new Set(subject.topics.map((t) => t.id));
  const chapterIds = new Set(subject.chapters.map((c) => c.id));
  return {
    pending: {
      ai: true,
      summary: r.summary,
      subjectType: r.subjectType,
      subjectTypeReason: r.subjectTypeReason,
      excluded: r.excluded,
      notes: r.notes,
      chapters: r.chapters.map((c) => ({
        title: c.title,
        existingId: chapterIds.has(c.existingId) ? c.existingId : "",
        topics: c.topics.map((t) => ({ ...t, existingId: topicIds.has(t.existingId) ? t.existingId : "", estMinutes: aiTopicMinutes(t) })),
      })),
    },
  };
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
  if (same.length && !confirm(`“${file.name}” is already in ${subjectById(subjectId).name}. Add a copy to ${subjectById(subjectId).name} too?`)) return;

  ui.uploadSubject = subjectId;
  ui.uploadKind = kind;
  const job = { id: uid(), subjectId, name: file.name, ext, status: "working", message: "Reading the file…" };
  ui.jobs = ui.jobs.filter((j) => j.status !== "error" || j.subjectId !== subjectId);
  ui.jobs.unshift(job);
  render();
  const progress = (msg) => {
    job.message = msg;
    renderJob(job);
  };
  try {
    const ex = await extractFile(file, progress);
    const hasText = ex.pages.some((p) => p.lines.length);
    const ai = realmAI.enabled() && kind !== "reference";
    if (!hasText && !(ai && ex.format === "pdf")) {
      throw new Error(ex.format === "pdf" ? "No selectable text found. This looks like a scanned PDF: turn on AI in Settings to read it, or run it through OCR first." : "No text found in this document.");
    }
    progress("Analysing…");
    const subject = subjectById(subjectId);
    const material = { id: uid(), subjectId, kind, name: file.name, size: file.size, format: ex.format, pageCount: ex.pages.length, uploadedAt: todayStr(), addedAt: new Date().toISOString(), hash };
    const pages = pagesToText(ex);
    let note = "";
    let aiResult = null;
    if (ai) {
      try {
        aiResult = await aiAnalyse(material, subject, pages, file, progress);
        material.analysedBy = "ai";
      } catch (err) {
        console.warn("AI analysis failed", err);
        if (!hasText) throw new Error(`AI couldn't read this scanned PDF: ${errText(err)}`);
        note = `AI analysis didn't work (${errText(err)}), so Realm used its built-in reader. `;
      }
    }
    if (kind === "exam") {
      if (aiResult) {
        material.questions = aiResult.questions;
        material.examStyle = aiResult.examStyle;
      } else material.questions = matchQuestions(subject, analyzeExam(ex));
      note += material.questions.length ? `Found ${plural(material.questions.length, "question")}.` : "No questions recognised, but the document is saved.";
    } else if (kind === "reference") {
      note = "Saved as a reference for answer checking.";
    } else {
      const outline = aiResult ? aiResult.pending : analyzeOutline(ex, file.name, kind);
      const topics = outline.chapters.reduce((n, c) => n + c.topics.length, 0);
      if (topics) {
        material.pending = outline;
        note += `Found ${plural(topics, "topic")}: review them before they're added.`;
      } else {
        material.imported = { topics: 0, at: todayStr() };
        note += outline.notes ? outline.notes : "No study topics recognised; it's saved as study material.";
      }
    }
    await fileStore.put({ id: material.id, blob: file, type: file.type, pages });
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

/* Re-analyse a document already in the library with AI (e.g. added before AI was on). */
async function reanalyseMaterial(id) {
  const m = state.materials.find((x) => x.id === id);
  const s = m && subjectById(m.subjectId);
  if (!m || !s) return;
  if (!realmAI.enabled()) {
    toast("Add your Anthropic API key in Settings → AI first.");
    return;
  }
  if (ui.jobs.some((j) => j.status === "working")) {
    toast("Wait until the current document is finished.");
    return;
  }
  if (m.pending && !confirm("This document already has topics waiting for review. Replace them with the AI analysis?")) return;
  const job = { id: uid(), subjectId: s.id, name: m.name, ext: m.format, status: "working", message: "Loading the document…" };
  ui.jobs.unshift(job);
  render();
  try {
    const rec = await fileStore.get(id).catch(() => null);
    if (!rec || (!(rec.pages || []).some((p) => p.text.trim()) && !rec.blob)) throw new Error("This document's contents aren't stored on this device.");
    const r = await aiAnalyse(m, s, rec.pages || [], rec.blob, (msg) => {
      job.message = msg;
      renderJob(job);
    });
    m.analysedBy = "ai";
    let note;
    if (m.kind === "exam") {
      const before = new Map((m.questions || []).filter((q) => q.pinned).map((q) => [normTitle(q.text).slice(0, 80), q.topicId]));
      for (const q of r.questions) {
        const kept = before.get(normTitle(q.text).slice(0, 80));
        if (kept) Object.assign(q, { topicId: kept, pinned: true }); // keep the links you set by hand
      }
      m.questions = r.questions;
      m.examStyle = r.examStyle;
      note = `Found ${plural(m.questions.length, "question")} and the exam's style.`;
    } else {
      const n = r.pending.chapters.reduce((k, c) => k + c.topics.length, 0);
      if (n) {
        m.pending = r.pending;
        note = `Found ${plural(n, "topic")}: review them at the top of this page.`;
      } else note = r.pending.notes || "No study topics found.";
    }
    ui.jobs = ui.jobs.filter((j) => j !== job);
    commit();
    toast(`${m.name}: ${note}`);
  } catch (err) {
    job.status = "error";
    job.message = `AI analysis failed: ${err && err.name === "AbortError" ? "cancelled" : errText(err)}`;
    render();
  }
}

const errText = (err) => (err && err.message) || "unknown error";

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
  const p = m.pending;
  let added = 0;
  let merged = 0;
  const byKey = (list, key) => {
    const seen = new Set();
    return list.filter((x) => {
      const k = normTitle(x[key] || "");
      if (!k || seen.has(k)) return false;
      seen.add(k);
      return true;
    });
  };
  p.chapters.forEach((c, ci) => {
    const chosen = c.topics
      .map((t, ti) => (fd.get(`u${ci}_${ti}`) ? { ...t, title: String(fd.get(`t${ci}_${ti}`) || "").trim() || t.title } : null))
      .filter(Boolean);
    if (!chosen.length) return;
    const chapterTitle = String(fd.get(`c${ci}`) || "").trim() || c.title;
    let chapter = (c.existingId && s.chapters.find((x) => x.id === c.existingId)) || s.chapters.find((x) => normTitle(x.title) === normTitle(chapterTitle));
    if (!chapter) {
      chapter = makeChapter(chapterTitle);
      s.chapters.push(chapter);
    } else if (normTitle(chapter.title) !== normTitle(chapterTitle)) chapter.title = chapterTitle;
    for (const t of chosen) {
      const source = { materialId: m.id, pages: t.pages };
      const existing = (t.existingId && s.topics.find((x) => x.id === t.existingId)) || s.topics.find((x) => normTitle(x.title) === normTitle(t.title));
      const extra = {
        definitions: t.definitions || [],
        formulas: t.formulas || [],
        examples: t.examples || [],
      };
      if (existing) {
        existing.keyPoints = dedupe([...existing.keyPoints, ...t.keyPoints]).slice(0, 20);
        existing.subtopics = dedupe([...existing.subtopics, ...t.subtopics]).slice(0, 12);
        existing.sources.push(source);
        existing.definitions = byKey([...existing.definitions, ...extra.definitions], "term").slice(0, 20);
        existing.formulas = byKey([...existing.formulas, ...extra.formulas], "formula").slice(0, 20);
        existing.examples = dedupe([...existing.examples, ...extra.examples]).slice(0, 10);
        if (!existing.summary && t.summary) existing.summary = t.summary;
        if (t.relevance === "core") existing.relevance = "core"; // never downgrade what you already study
        if (t.existingId && normTitle(existing.title) !== normTitle(t.title)) existing.title = t.title; // renamed in the review
        // AI goals replace automatic ones (evidence carries over); goals you wrote are kept.
        if (t.objectives && t.objectives.length && !existing.objectives.some((o) => o.origin === "user")) {
          const keepAi = existing.objectives.filter((o) => o.origin === "ai");
          replaceObjectives(existing, byKey([...keepAi, ...t.objectives], "text").slice(0, 12), "ai");
        }
        const known = new Set(existing.cards.map((card) => card.q));
        existing.cards.push(...generateCards(existing).filter((card) => !known.has(card.q)));
        merged++;
      } else {
        const topic = makeTopic({
          title: t.title,
          chapterId: chapter.id,
          subtopics: t.subtopics,
          keyPoints: t.keyPoints,
          sources: [source],
          estMinutes: t.estMinutes,
          difficulty: t.difficulty || 2,
          relevance: t.relevance || "core",
          summary: t.summary || "",
          ...extra,
        });
        topic.cards = generateCards(topic);
        ensureLearning(topic, s);
        if (t.objectives && t.objectives.length) replaceObjectives(topic, t.objectives, "ai");
        s.topics.push(topic);
        added++;
      }
    }
  });
  if (p.subjectType && SUBJECT_TYPES[p.subjectType] && !(s.profile && s.profile.source === "user")) {
    s.profile = { type: p.subjectType, source: "ai", reason: p.subjectTypeReason || `Recommended from the analysis of ${m.name}.` };
  }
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
  pageCache.delete(id);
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
      <h2>AI</h2>
      <span class="status ${realmAI.enabled() ? "status-ok" : ""}">${realmAI.enabled() ? "On" : "Off"}</span>
    </div>
    <p class="small">With your own Anthropic API key, Realm uses Claude to organise uploaded documents into chapters, topics and goals (scanned PDFs included), analyse past exams, write lessons and worked examples from your material, set and mark the quiz after every session, mark photos of handwritten working, and write mock exams in the style of your past papers. Without a key everything still works with Realm's built-in reader, questions and self-marking.</p>
    <p class="small">What is sent: the document, question or answer being worked on, plus the relevant pages of that subject's documents. Requests go straight from this browser to Anthropic and are billed to your Anthropic account. Results are cached on this device so the same lesson or analysis isn't paid for twice.</p>
    ${realmAI.enabled()
      ? `<div class="row"><span class="small">Key saved in this browser: <code>${esc(realmAI.key().slice(0, 10))}…${esc(realmAI.key().slice(-4))}</code></span><button type="button" class="btn-ghost btn-small" data-action="ai-remove-key">Remove key</button></div>`
      : `<form data-form="ai-key" class="ai-key-form">
          <label class="field"><span>Anthropic API key</span><input type="password" name="key" placeholder="sk-ant-…" autocomplete="off" spellcheck="false" required /></label>
          <button type="submit">Save key</button>
        </form>
        <p class="small muted">Create a key in the Anthropic Console (console.anthropic.com → API keys). It's stored only in this browser, is never included in backups, and you can remove it at any time.</p>`}
    ${aiUsageHtml()}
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
    <p class="small">Everything is saved in this browser on this device. Export a backup to move to another device or browser. A backup contains your syllabus, goals, progress, study history, mock exams, your documents (original files and their text) and your answers to past assessments. Your API key and cached AI results are not included.</p>
    <div class="row">
      <button class="btn-ghost" data-action="export">Export backup</button>
      <label class="btn-ghost button-like">Import backup<input type="file" accept="application/json,.json" data-change="import-backup" hidden /></label>
      <button class="btn-ghost btn-danger" data-action="reset">Delete all data</button>
    </div>
  </section>`;
}

const AI_TASK_LABEL = { analyse: "Document analysis", "exam-analysis": "Past-exam analysis", objectives: "Learning goals", lesson: "Lessons", quiz: "Quizzes", marking: "Quiz marking", "mock-marking": "Mock-exam marking", check: "Answer checks", mock: "Mock exams", verify: "Key check" };

function aiUsageHtml() {
  const u = realmAI.usage();
  const limit = realmAI.limit();
  const used = limit > 0 ? Math.min(1, u.cost / limit) : 1;
  const month = fmtDay(`${u.month}-01`, { month: "long", year: "numeric" });
  const tasks = Object.entries(u.byTask || {}).sort((a, b) => b[1].cost - a[1].cost);
  return `<h3>Usage and spending limit</h3>
    ${meter(`Spent in ${month}`, used, `US$${u.cost.toFixed(2)} of US$${limit.toFixed(2)}`)}
    <p class="small muted">${plural(u.requests, "request")} this month${u.cacheRead ? ` · ${Math.round(u.cacheRead / 1000)}k tokens reused from Anthropic's prompt cache` : ""}. Costs are estimated on this device from the token counts Anthropic returns (Claude Opus 5.5: US$4 per million input tokens, US$20 per million output tokens); your Anthropic Console shows the exact bill.</p>
    ${tasks.length ? `<details class="wl-details"><summary class="small">By feature</summary><ul class="small usage-list">${tasks.map(([k, v]) => `<li><span>${esc(AI_TASK_LABEL[k] || k)}</span><span>${plural(v.requests, "request")} · US$${v.cost.toFixed(2)}</span></li>`).join("")}</ul></details>` : ""}
    <form data-form="ai-limit" class="ai-key-form">
      <label class="field field-narrow"><span>Monthly limit (US$)</span><input type="number" name="limit" min="0" max="1000" step="0.5" value="${limit}" /></label>
      <button type="submit" class="btn-ghost">Save limit</button>
    </form>
    <p class="small muted">When the limit is reached, AI requests stop until next month and Realm carries on without AI. Set it to 0 to switch AI off without removing your key.</p>
    <div class="row"><button type="button" class="btn-ghost btn-small" data-action="ai-clear-cache">Clear saved AI results</button><span class="small muted">Lessons, analyses and goals are kept on this device to avoid paying for them twice.</span></div>`;
}

/* Data URL <-> Blob for backups that include the original files. */
const blobToDataUrl = (blob) =>
  new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(r.error);
    r.readAsDataURL(blob);
  });
async function dataUrlToBlob(url) {
  return (await fetch(url)).blob();
}

async function exportBackup() {
  toast("Preparing your backup…");
  const files = [];
  for (const f of await fileStore.getAll().catch(() => [])) {
    let data = null;
    if (f.blob) data = await blobToDataUrl(f.blob).catch(() => null);
    files.push({ id: f.id, type: f.type, pages: f.pages, data });
  }
  const vaultEntries = (await vault.all().catch(() => [])).filter((r) => !r.key.startsWith("aicache:"));
  const blob = new Blob([JSON.stringify({ app: "realm", version: STATE_VERSION, exportedAt: new Date().toISOString(), state, files, vault: vaultEntries })], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `realm-backup-${todayStr()}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}

/* Restores v1–v3 backups: older ones simply have no original files or vault entries. */
async function importBackup(file) {
  let data;
  try {
    data = JSON.parse(await file.text());
    if (data.app !== "realm" || !data.state) throw new Error("not a backup");
  } catch (err) {
    toast("That file isn't a valid Realm backup.");
    return;
  }
  if (!confirm("Replace all current data with this backup?")) return;
  try {
    const next = normalizeState(data.state);
    const files = [];
    for (const f of data.files || []) {
      const rec = { id: f.id, type: f.type, pages: f.pages };
      if (f.data) rec.blob = await dataUrlToBlob(f.data).catch(() => null);
      if (!rec.blob) delete rec.blob;
      files.push(rec);
    }
    await fileStore.clear();
    for (const rec of files) await fileStore.put(rec);
    await vault.clear().catch(() => {});
    for (const r of data.vault || []) if (r && typeof r.key === "string" && !r.key.startsWith("aicache:")) await vault.set(r.key, r.value);
    pageCache.clear();
    state = next;
    ui.subjectId = null;
    commit();
    toast(next.migratedFrom ? "Backup restored and upgraded to the new learning system." : "Backup restored.");
  } catch (err) {
    console.error(err);
    toast("The backup couldn't be restored completely. Export a backup of the current data before trying again.");
  }
}

/* Study sessions: session.js · retrieval and assessments: assess.js · mock exams: mock.js */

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
    <div class="field-row">
      <label class="field"><span>Importance</span><select name="relevance">${[["core", "Core: examined content"], ["supporting", "Supporting"], ["supplementary", "Supplementary: optional"]].map(([k, v]) => `<option value="${k}" ${topic.relevance === k ? "selected" : ""}>${v}</option>`).join("")}</select></label>
    </div>
    <label class="field"><span>Subtopics, one per line</span><textarea name="subtopics" rows="3">${esc(topic.subtopics.join("\n"))}</textarea></label>
    <label class="field"><span>Key points, one per line (used for study sessions and questions)</span><textarea name="keyPoints" rows="7">${esc(topic.keyPoints.join("\n"))}</textarea></label>
    <fieldset class="goal-edit">
      <legend>Learning goals, one per line</legend>
      <p class="small muted">Each session is built around these goals and the quiz afterwards tests them. Goals you keep keep their results; new or reworded goals start untested.</p>
      ${OBJECTIVE_KINDS.map((k) => `<label class="field"><span><span class="stage-chip stage-${KIND_STAGE[k]}">${STAGE_LABEL[KIND_STAGE[k]]}</span> ${KIND_LABEL_OBJ[k]}</span><textarea name="obj-${k}" rows="2">${esc(topic.objectives.filter((o) => o.kind === k).map((o) => o.text).join("\n"))}</textarea></label>`).join("")}
    </fieldset>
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
  topic.subtopics = dedupe(String(fd.get("subtopics") || "").split("\n").map((l) => l.trim()).filter(Boolean)).slice(0, 20);
  if (["core", "supporting", "supplementary"].includes(fd.get("relevance"))) topic.relevance = fd.get("relevance");
  saveObjectives(topic, subject, fd);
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

/* Goals edited by hand: unchanged lines keep their evidence and origin; a stage
 * left with no goals gets automatic ones again so it can still be assessed. */
function saveObjectives(topic, subject, fd) {
  const old = new Map(topic.objectives.map((o) => [`${o.kind}|${normTitle(o.text)}`, o]));
  const next = [];
  for (const kind of OBJECTIVE_KINDS) {
    const lines = dedupe(String(fd.get(`obj-${kind}`) || "").split("\n").map((l) => l.trim()).filter(Boolean)).slice(0, 8);
    for (const text of lines) next.push(old.get(`${kind}|${normTitle(text)}`) || makeObjective(text, kind, "user"));
  }
  for (const stage of STAGES) {
    if (next.some((o) => KIND_STAGE[o.kind] === stage)) continue;
    next.push(...autoObjectives(topic, subject).filter((o) => KIND_STAGE[o.kind] === stage));
  }
  topic.objectives = next;
  for (const k of [...state.subSelection[topic.id] || []]) if (!topic.subtopics.includes(k)) state.subSelection[topic.id] = state.subSelection[topic.id].filter((x) => x !== k);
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
  "dismiss-upgrade": () => {
    state.migratedFrom = null;
    commit();
  },
  "apply-schedule": (el) => {
    const s = subjectById(el.dataset.subject);
    if (!s) return;
    const e = subjectEstimate(s, state, examIndex, plan.today);
    if (!e.schedule) return;
    const before = state.settings.weekdayMinutes.slice();
    state.settings.weekdayMinutes = e.schedule.slice();
    commit();
    toast(`Weekly study time updated (was ${fmtHours(before.reduce((a, b) => a + Number(b || 0), 0))}, now ${fmtHours(e.schedule.reduce((a, b) => a + b, 0))} a week). Change it any time in Settings.`);
  },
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
  "ai-analyse-doc": (el) => reanalyseMaterial(el.dataset.id),
  "ai-setup": (el, e) => {
    e.preventDefault();
    closeSession();
    location.hash = "settings";
    requestAnimationFrame(() => {
      const card = document.getElementById("ai-settings");
      if (card) card.scrollIntoView({ behavior: "smooth", block: "start" });
    });
  },
  "ai-clear-cache": async () => {
    await vault.delPrefix("aicache:").catch(() => {});
    toast("Saved AI results cleared. They'll be fetched again when needed.");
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
    await vault.clear().catch(() => {});
    pageCache.clear();
    state = normalizeState({});
    ui.subjectId = null;
    ui.jobs = [];
    commit();
  },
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
    const minutes = Math.max(0, Math.round(Number(fd.get("examMinutes")) || 0));
    const marks = Math.max(0, Math.round(Number(fd.get("examMarks")) || 0));
    s.examFormat = minutes || marks ? { minutes: minutes || null, marks: marks || null } : null;
    if (PRIOR_FACTOR[fd.get("priorKnowledge")] != null) s.priorKnowledge = fd.get("priorKnowledge");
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
  "ai-limit": (form, fd) => {
    const n = Number(fd.get("limit"));
    state.settings.aiMonthlyLimit = Number.isFinite(n) ? Math.max(0, Math.min(1000, Math.round(n * 100) / 100)) : 5;
    commit();
    toast(state.settings.aiMonthlyLimit ? `AI spending limit set to US$${state.settings.aiMonthlyLimit.toFixed(2)} a month.` : "AI is paused: the spending limit is 0.");
  },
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
    q.pinned = true; // a link you set by hand is kept when the syllabus changes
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
  "pick-sub": (el) => {
    const s = subjectById(el.dataset.subject);
    const t = s && s.topics.find((x) => x.id === el.dataset.topic);
    if (!t) return;
    const name = t.subtopics[Number(el.dataset.index)];
    const focus = new Set(subFocus(t));
    if (el.checked) focus.add(name);
    else focus.delete(name);
    ui.openTopics.add(t.id);
    const ids = selectedIds(s);
    if (focus.size) {
      state.subSelection[t.id] = [...focus];
      ids.add(t.id); // focusing on a subtopic selects its topic
    } else delete state.subSelection[t.id];
    state.selection[s.id] = [...ids];
    persist();
    render();
  },
  "subject-type": (el) => {
    const s = subjectById(el.dataset.id);
    if (!s) return;
    if (el.value === "auto") s.profile = s.profile && s.profile.source === "ai" ? s.profile : null;
    else s.profile = { type: el.value, source: "user", reason: "You chose this method." };
    commit();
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
    if (e.target.matches && e.target.matches("details.topic-more")) {
      const id = e.target.dataset.topic;
      if (e.target.open) ui.openTopics.add(id);
      else ui.openTopics.delete(id);
    }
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
  closeSession();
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
