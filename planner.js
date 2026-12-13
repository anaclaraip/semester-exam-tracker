/* Realm — study planner.
 *
 * The plan is a pure function of the saved state and today's date, so it
 * rebalances itself automatically: a missed session is simply still pending
 * (and moves to the next free slot), and work done early frees later days.
 *
 * For every subject with an upcoming exam the days before the exam are split
 * into a learning phase and a final revision phase:
 *
 *   today ── learning: first study of every new topic, spread evenly ──┐
 *            + each topic's next stage sessions + weekly mixed practice │
 *   learnBy ┘                                                           │
 *   final revision: one last review of every topic + a mock exam ───────┘ exam
 *
 * Every topic moves through LEARN → PRACTISE → MASTER (learning.js). Its chain
 * of future sessions follows its current stage: the LEARN sessions it still
 * needs, then PRACTISE sessions, then spaced MASTER reviews. How many sessions
 * a stage needs and how long they are comes from estimate.js, so the plan
 * changes as soon as assessments show the topic is understood or not.
 *
 * Each task has a preferred date and an allowed window [earliest, latest];
 * tasks are placed on the nearest day in the window that still has free
 * minutes (per-weekday availability from Settings), most urgent first.
 */

const TASK_ORDER = { review: 0, learn: 1, exercise: 2, final: 3, practice: 4, mock: 5 };
const TASK_LABEL = { learn: "Learn", exercise: "Practise", review: "Review", final: "Final review", practice: "Mixed practice", mock: "Mock exam" };
// The learning stage each kind of session belongs to.
const TASK_STAGE = { learn: "learn", exercise: "practise", practice: "practise", review: "master", final: "master", mock: "master" };

const roundTo5 = (n) => Math.max(5, Math.round(n / 5) * 5);
const learnMinutes = (topic, subject) => (subject ? sessionMinutes(topic, subject, "learn") : roundTo5(topic.estMinutes * [0.8, 1, 1.3][topic.difficulty - 1]));
const exerciseMinutes = (topic, subject) => sessionMinutes(topic, subject, "practise");
const reviewMinutes = (topic) => Math.min(20, Math.max(10, roundTo5(topic.estMinutes * 0.3)));
const timeToMinutes = (hhmm) => {
  const [h, m] = (hhmm || "17:00").split(":").map(Number);
  return h * 60 + (m || 0);
};

/* topicId -> { count, exams: Set(materialId) } built from analysed past exams */
function buildExamIndex(state) {
  const index = new Map();
  for (const m of state.materials) {
    if (m.kind !== "exam" || !m.questions) continue;
    for (const q of m.questions) {
      if (!q.topicId) continue;
      const entry = index.get(q.topicId) || { count: 0, exams: new Set() };
      entry.count += 1;
      entry.exams.add(m.id);
      index.set(q.topicId, entry);
    }
  }
  return index;
}

function buildPlan(state, examIndex, today = todayStr()) {
  const S = state.settings;
  const days = new Map();
  const tasks = [];
  const info = {};
  const warnings = [];
  const doneKeys = new Set(state.log.map((l) => l.key));
  const pace = personalPace(state).factor;
  const hits = (id) => (examIndex.get(id) || { count: 0 }).count;
  const usedToday = state.log.filter((l) => l.date === today).reduce((sum, l) => sum + (l.minutes || 0), 0);

  const day = (d) => {
    let entry = days.get(d);
    if (!entry) {
      const base = S.blockedDates.includes(d) ? 0 : Number(S.weekdayMinutes[weekday(d)]) || 0;
      entry = { date: d, base, capacity: d === today ? Math.max(0, base - usedToday) : base, used: 0, tasks: [] };
      days.set(d, entry);
    }
    return entry;
  };

  function place(task) {
    let window = [];
    for (let d = task.earliest; d <= task.latest; d = addDays(d, 1)) if (day(d).capacity > 0) window.push(d);
    if (!window.length) {
      for (let d = task.earliest; d < task.hardEnd; d = addDays(d, 1)) {
        if (day(d).capacity > 0) { window = [d]; break; }
      }
    }
    if (!window.length) window = [task.earliest];

    const first = window[0];
    const last = window[window.length - 1];
    const pref = task.preferred < first ? first : task.preferred > last ? last : task.preferred;
    const ranked = window.slice().sort((a, b) => Math.abs(daysBetween(pref, a)) - Math.abs(daysBetween(pref, b)) || (a < b ? -1 : 1));
    let chosen = ranked.find((d) => day(d).used + task.minutes <= day(d).capacity + 5);
    if (!chosen) {
      const load = (d) => (day(d).used + task.minutes) / Math.max(1, day(d).capacity);
      chosen = window.reduce((best, d) => (load(d) < load(best) ? d : best));
      task.overflow = true;
    }
    // Never stack two reviews of the same topic on one day (can happen when windows are squeezed).
    if (task.type === "review" && day(chosen).tasks.some((t) => t.topicId === task.topicId && t.type !== "learn")) return;
    task.date = chosen;
    day(chosen).used += task.minutes;
    day(chosen).tasks.push(task);
    tasks.push(task);
  }

  /* ---- 1. Phases per subject ---- */
  const contexts = [];
  for (const subj of state.subjects.filter((s) => s.examDate > today).sort((a, b) => (a.examDate < b.examDate ? -1 : 1))) {
    const studyDates = [];
    for (let d = today; d < subj.examDate; d = addDays(d, 1)) if (day(d).base > 0) studyDates.push(d);
    const n = studyDates.length;
    if (!n) {
      info[subj.id] = { status: "no-time", exam: subj.examDate, overflow: 0, overdue: 0 };
      warnings.push(`There are no study days left before the ${subj.name} exam. Add study time in Settings.`);
      continue;
    }
    // Final revision: up to `finalRevisionDays`, at most a quarter of the time left,
    // and at least the last day whenever there are two or more study days.
    const finalN = !S.finalRevisionDays || n < 2 ? 0 : n < 4 ? 1 : Math.min(S.finalRevisionDays, Math.max(1, Math.floor(n * 0.25)));
    const learnDates = studyDates.slice(0, n - finalN);
    const finalDates = studyDates.slice(n - finalN);
    const ctx = {
      subj,
      learnDates,
      finalDates,
      learnBy: learnDates[learnDates.length - 1],
      finalStart: finalDates[0] || subj.examDate,
      lastStudy: studyDates[n - 1],
      exam: subj.examDate,
    };
    contexts.push(ctx);
    info[subj.id] = {
      status: "on-track",
      exam: subj.examDate,
      learnBy: ctx.learnBy,
      finalStart: finalDates[0] || null,
      finalEnd: finalDates[finalN - 1] || null,
      studyDays: n,
      overflow: 0,
      overdue: 0,
    };
    if (n < 4) warnings.push(`The ${subj.name} exam is very close: all topics are packed into the remaining ${n} study day${n === 1 ? "" : "s"}.`);
  }

  /* ---- 2. Session chains per topic (the first is real, later ones are projections) ----
   * stagePlan = { learn: n, exercise: n }: LEARN and PRACTISE sessions the topic
   * still needs before it moves on to spaced MASTER reviews. */
  function reviewChain(ctx, topic, firstDue, srs, projected, stagePlan = { learn: 0, exercise: 0 }) {
    const cutoff = ctx.finalDates.length ? ctx.finalStart : ctx.exam;
    const lastOk = addDays(cutoff, -1);
    const weak = isWeak(topic, hits(topic.id));
    const out = [];
    let due = firstDue;
    let s = srs;
    let nLearn = stagePlan.learn;
    let nExercise = stagePlan.exercise;
    const opts = { pace, hits: hits(topic.id) };
    for (let guard = 0; due < cutoff && guard < 14; guard++) {
      const type = nLearn > 0 ? "learn" : nExercise > 0 ? "exercise" : "review";
      const overdue = due < today;
      const date = overdue ? today : due;
      let latest = addDays(date, type === "review" ? Math.max(1, Math.floor(s.interval * 0.3)) : 1);
      if (latest > lastOk) latest = lastOk;
      if (latest < date) latest = date;
      out.push({
        key: `${type}:${topic.id}:${date}`,
        type,
        stage: TASK_STAGE[type],
        subjectId: ctx.subj.id,
        topicId: topic.id,
        minutes: type === "learn" ? sessionMinutes(topic, ctx.subj, "learn", opts) : type === "exercise" ? sessionMinutes(topic, ctx.subj, "practise", opts) : reviewMinutes(topic),
        preferred: date,
        earliest: date,
        latest,
        deadline: latest,
        hardEnd: ctx.exam,
        projected,
        overdue,
        priority: topicPriority(topic, today, ctx.exam, hits(topic.id)),
      });
      if (type === "learn") {
        nLearn--;
        due = addDays(date, 1);
      } else if (type === "exercise") {
        nExercise--;
        due = addDays(date, weak ? 1 : 2);
        if (!nExercise) {
          s = nextSrs(s, GRADE.good, date, ctx.exam);
          due = s.due > due ? s.due : due;
        }
      } else {
        s = nextSrs(s, weak ? GRADE.hard : GRADE.good, date, ctx.exam);
        due = s.due;
      }
      projected = true;
    }
    return out;
  }

  const stagePlanFor = (t, subj, firstLearnDone = false) => {
    const opts = { pace, hits: hits(t.id) };
    if (t.stage === "master") return { learn: 0, exercise: 0 };
    const learn = t.stage === "learn" ? Math.max(firstLearnDone ? 0 : 1, sessionsLeft(t, subj, "learn", opts)) : 0;
    return { learn: Math.max(0, learn - (firstLearnDone ? 1 : 0)), exercise: Math.max(1, sessionsLeft(t, subj, "practise", opts)) };
  };

  const projectedReviews = [];
  const dueNow = [];
  for (const ctx of contexts) {
    for (const t of ctx.subj.topics) {
      if (t.status === "new" || !t.srs.due) continue;
      // Topics still in LEARN or PRACTISE come back within a day or two, not at the SRS interval.
      let first = t.srs.due;
      if (t.stage !== "master" && t.srs.last) {
        const soon = addDays(t.srs.last, t.stage === "learn" ? 1 : 2);
        if (soon < first) first = soon;
      }
      const chain = reviewChain(ctx, t, first, t.srs, false, stagePlanFor(t, ctx.subj));
      if (chain.length) {
        dueNow.push(chain[0]);
        projectedReviews.push(...chain.slice(1));
      }
    }
  }
  dueNow.sort((a, b) => (a.latest < b.latest ? -1 : a.latest > b.latest ? 1 : b.priority - a.priority)).forEach(place);
  for (const t of dueNow) if (t.overdue && info[t.subjectId]) info[t.subjectId].overdue++;

  /* ---- 3. First-time learning, spread evenly through the learning phase ---- */
  const learnTasks = [];
  for (const ctx of contexts) {
    const chapterOrder = new Map(ctx.subj.chapters.map((c, i) => [c.id, i]));
    const fresh = ctx.subj.topics
      .map((t, i) => ({ t, i }))
      .filter((x) => x.t.status === "new")
      .sort((a, b) => (chapterOrder.get(a.t.chapterId) ?? 1e3) - (chapterOrder.get(b.t.chapterId) ?? 1e3) || a.i - b.i)
      .map((x) => x.t);
    const L = ctx.learnDates.length;
    // Finish new material a little before the end of the phase so the last topics still get reviewed.
    const span = L >= 5 ? Math.max(1, Math.round(L * 0.85)) : L;
    fresh.forEach((t, i) => {
      learnTasks.push({
        key: `learn:${t.id}`,
        type: "learn",
        stage: "learn",
        subjectId: ctx.subj.id,
        topicId: t.id,
        minutes: sessionMinutes(t, ctx.subj, "learn", { pace, hits: hits(t.id) }),
        preferred: ctx.learnDates[Math.min(L - 1, Math.floor((i * span) / fresh.length))],
        earliest: today,
        latest: ctx.learnBy,
        hardEnd: ctx.exam,
        priority: topicPriority(t, today, ctx.exam, hits(t.id)),
        ctx,
        topic: t,
      });
    });
  }
  learnTasks.sort((a, b) => (a.latest < b.latest ? -1 : a.latest > b.latest ? 1 : a.preferred < b.preferred ? -1 : 1));
  for (const task of learnTasks) {
    place(task);
    // Deadline to stay on track: two days of slack, never past the end of the learning phase.
    const slack = addDays(task.date > task.preferred ? task.date : task.preferred, 2);
    task.deadline = slack < task.ctx.learnBy ? slack : task.ctx.learnBy;
    // Project this topic's next sessions (rest of LEARN, PRACTISE, reviews) from its planned learning day.
    const firstSrs = nextSrs(task.topic.srs, GRADE.good, task.date, task.ctx.exam);
    projectedReviews.push(...reviewChain(task.ctx, task.topic, firstSrs.due, firstSrs, true, stagePlanFor(task.topic, task.ctx.subj, true)));
    delete task.ctx;
    delete task.topic;
  }

  /* ---- 4. Final revision, practice exam, weekly mixed practice ---- */
  const extras = [];
  for (const ctx of contexts) {
    const subj = ctx.subj;
    const F = ctx.finalDates.length;
    if (F) {
      const finals = subj.topics
        .filter((t) => !doneKeys.has(`final:${t.id}`))
        .sort((a, b) => topicPriority(a, today, ctx.exam, hits(a.id)) - topicPriority(b, today, ctx.exam, hits(b.id)));
      // Strongest topics first, weakest closest to the exam.
      finals.forEach((t, j) => {
        extras.push({
          key: `final:${t.id}`, type: "final", stage: "master", subjectId: subj.id, topicId: t.id, minutes: 10,
          preferred: ctx.finalDates[Math.floor((j * F) / finals.length)],
          earliest: ctx.finalStart, latest: ctx.lastStudy, deadline: ctx.lastStudy, hardEnd: ctx.exam,
        });
      });
      if (!doneKeys.has(`mock:${subj.id}`)) {
        const hasPastPapers = state.materials.some((m) => m.subjectId === subj.id && m.kind === "exam" && m.questions && m.questions.length);
        extras.push({
          key: `mock:${subj.id}`, type: "mock", stage: "master", subjectId: subj.id, minutes: (subj.examFormat && subj.examFormat.minutes) || examStyleOf(subj, state).minutes || (hasPastPapers ? 90 : 60),
          preferred: ctx.finalDates[Math.floor((F - 1) / 2)],
          earliest: ctx.finalStart, latest: ctx.lastStudy, deadline: ctx.lastStudy, hardEnd: ctx.exam,
        });
      }
    }
    if (subj.topics.length >= 3) {
      for (let k = 1; k < 60; k++) {
        const target = addDays(subj.createdOn, 7 * k - 1);
        if (target > ctx.learnBy) break;
        if (target < today) continue;
        // A practice on hand-picked topics doesn't replace the weekly mixed practice of the whole subject.
        const doneThisWeek = state.log.some((l) => l.type === "practice" && !l.custom && !String(l.key).startsWith("custom:") && l.subjectId === subj.id && daysBetween(l.date, target) >= 0 && daysBetween(l.date, target) < 7);
        if (doneThisWeek) continue;
        const first = ctx.learnDates.find((d) => d >= target);
        if (!first) break;
        const latest = addDays(first, 2) < ctx.learnBy ? addDays(first, 2) : ctx.learnBy;
        extras.push({
          key: `practice:${subj.id}:${target}`, type: "practice", stage: "practise", subjectId: subj.id, minutes: 30,
          preferred: first, earliest: first, latest, deadline: latest, hardEnd: ctx.exam,
        });
      }
    }
  }
  extras.filter((t) => t.type === "mock").forEach(place);
  projectedReviews.sort((a, b) => (a.preferred < b.preferred ? -1 : 1)).forEach(place);
  extras.filter((t) => t.type !== "mock").sort((a, b) => (a.preferred < b.preferred ? -1 : 1)).forEach(place);

  /* ---- 5. Order each day and give it clock times ---- */
  const nowMinutes = (() => {
    const now = new Date();
    return Math.ceil((now.getHours() * 60 + now.getMinutes()) / 5) * 5;
  })();
  for (const e of days.values()) {
    e.tasks.sort((a, b) => TASK_ORDER[a.type] - TASK_ORDER[b.type] || (b.priority || 0) - (a.priority || 0));
    let t = timeToMinutes(S.startTime);
    if (e.date === today) t = Math.max(t, nowMinutes);
    let block = 0;
    for (const task of e.tasks) {
      if (block > 0 && block + task.minutes > S.blockLength) {
        t += S.breakLength;
        block = 0;
      }
      task.start = t;
      task.end = t + task.minutes;
      t = task.end;
      block += task.minutes;
    }
  }

  /* ---- 6. Health checks ---- */
  let extra = 0;
  let heavyDays = 0;
  for (const e of days.values()) {
    if (e.tasks.length && e.used > e.capacity + 5) {
      heavyDays++;
      extra += e.used - e.capacity;
    }
  }
  for (const t of tasks) if (t.overflow && info[t.subjectId]) info[t.subjectId].overflow++;
  for (const id in info) {
    if (info[id].status !== "on-track") continue;
    if (info[id].overflow) info[id].status = "tight";
    else if (info[id].overdue >= 3) info[id].status = "behind";
  }
  if (heavyDays) {
    warnings.push(`Your plan needs about ${Math.round(extra / 6) / 10} h more than your available time across ${heavyDays} day${heavyDays === 1 ? "" : "s"}. Add study time in Settings, or expect some heavier days.`);
  }

  const byTopic = new Map();
  for (const t of tasks) {
    if (!t.topicId) continue;
    if (!byTopic.has(t.topicId)) byTopic.set(t.topicId, []);
    byTopic.get(t.topicId).push(t);
  }
  for (const list of byTopic.values()) list.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));

  return { today, days, tasks, info, warnings, byTopic };
}
