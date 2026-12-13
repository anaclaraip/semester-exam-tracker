/* Realm — adaptive study-time estimates.
 *
 * Per topic and stage:
 *   base     = the topic's content volume (estMinutes, from the length of its
 *              material; editable) × difficulty
 *   LEARN    = base × subject-type factor × prior-knowledge factor
 *   PRACTISE = base × subject-type factor (+25% while a knowledge gap is open,
 *              +10% for topics that recur in past exams)
 *   MASTER   = base × subject-type factor (spaced reviews, exam questions)
 *   remaining = total × (1 − demonstrated progress in that stage)
 * Everything is scaled by the student's measured pace (actual session time vs
 * planned, once there are a few sessions), so estimates adapt as they study.
 *
 * Per subject: the sum over topics, plus mock exams, compared with the study
 * time available before the exam (shared with other subjects' exams).
 * These are estimates to plan with, not guarantees.
 */

const PRIOR_FACTOR = { none: 1, some: 0.75, good: 0.5 };
const PRIOR_LABEL = { none: "New to me", some: "Some background", good: "Already know a lot" };
const round5 = (n) => Math.max(0, Math.round(n / 5) * 5);
const DIFF_FACTOR = [0.8, 1, 1.3];

/* Measured pace: median of actual ÷ planned minutes over recent sessions. */
function personalPace(state) {
  const ratios = state.log
    .filter((l) => l.actual > 0 && l.minutes > 0 && ["learn", "exercise", "review"].includes(l.type))
    .slice(-12)
    .map((l) => l.actual / l.minutes)
    .sort((a, b) => a - b);
  if (ratios.length < 3) return { factor: 1, sessions: ratios.length };
  const mid = ratios[Math.floor(ratios.length / 2)];
  return { factor: Math.max(0.7, Math.min(1.5, mid)), sessions: ratios.length };
}

function topicEstimate(topic, subject, opts = {}) {
  const profile = SUBJECT_TYPES[subjectType(subject)];
  const pace = opts.pace || 1;
  const hits = opts.hits || 0;
  const base = Math.max(10, topic.estMinutes || 30) * DIFF_FACTOR[(topic.difficulty || 2) - 1];
  const gap = typeof knowledgeGap === "function" && knowledgeGap(topic) ? 1.25 : 1;
  const total = {
    learn: round5(Math.max(15, base * profile.split.learn * (PRIOR_FACTOR[subject.priorKnowledge] || 1)) * pace),
    practise: round5(Math.max(15, base * profile.split.practise * gap * (hits ? 1.1 : 1)) * pace),
    master: round5(Math.max(15, base * profile.split.master) * pace),
  };
  const p = stageProgress(topic);
  // A stage already passed needs no more of its own time.
  const order = STAGES.indexOf(topic.stage);
  const left = (stage, frac) => (STAGES.indexOf(stage) < order ? 0 : round5(total[stage] * (1 - Math.min(1, frac))));
  const remaining = {
    learn: left("learn", p.learn),
    practise: left("practise", p.practise),
    master: topic.masteredOn ? 0 : round5(total.master * (1 - Math.min(1, p.master))),
  };
  return { total, remaining, progress: p, sum: total.learn + total.practise + total.master, left: remaining.learn + remaining.practise + remaining.master };
}

/* Length of the next session of a stage: whole stage if short, else ~45–60 min chunks. */
function sessionMinutes(topic, subject, stage, opts) {
  const est = topicEstimate(topic, subject, opts);
  const remaining = est.remaining[stage] || 0;
  const chunk = stage === "learn" ? 60 : 45;
  if (stage === "master") return Math.min(20, Math.max(10, round5((topic.estMinutes || 30) * 0.3)));
  const sessions = Math.max(1, Math.ceil(remaining / chunk));
  return Math.max(15, Math.min(90, round5(remaining / sessions) || 15));
}
function sessionsLeft(topic, subject, stage, opts) {
  const est = topicEstimate(topic, subject, opts);
  const remaining = est.remaining[stage] || 0;
  if (!remaining) return 0;
  return Math.max(1, Math.ceil(remaining / (stage === "learn" ? 60 : 45)));
}

/* Study minutes available per day between two dates (exclusive end). */
function capacityBetween(settings, from, to, usedToday = 0) {
  let minutes = 0;
  let days = 0;
  for (let d = from; d < to; d = addDays(d, 1)) {
    const base = settings.blockedDates.includes(d) ? 0 : Number(settings.weekdayMinutes[weekday(d)]) || 0;
    const cap = d === from ? Math.max(0, base - usedToday) : base;
    if (cap > 0) days++;
    minutes += cap;
  }
  return { minutes, days };
}

function mockPlan(subject, state) {
  const pastPapers = state.materials.filter((m) => m.subjectId === subject.id && m.kind === "exam").length;
  if (subject.topics.length < 3) return { count: 0, minutes: 0 };
  const minutes = (subject.examFormat && subject.examFormat.minutes) || examStyleOf(subject, state).minutes || 90;
  const done = (state.mocks || []).filter((m) => m.subjectId === subject.id && m.status === "done").length;
  const count = Math.max(0, (pastPapers ? 2 : 1) - done);
  return { count, minutes: count * (minutes + 20) }; // + time to go through the marked paper
}

/* Exam format learned from analysed past papers (AI analysis or local). */
function examStyleOf(subject, state) {
  const exams = state.materials.filter((m) => m.subjectId === subject.id && m.kind === "exam" && m.questions && m.questions.length);
  const style = { minutes: 0, marks: 0, questions: 0, papers: exams.length };
  if (!exams.length) return style;
  const mins = exams.map((m) => (m.examStyle && m.examStyle.duration_minutes) || 0).filter(Boolean);
  const marks = exams.map((m) => (m.examStyle && m.examStyle.total_marks) || m.questions.reduce((n, q) => n + (q.marks || 0), 0)).filter(Boolean);
  style.minutes = mins.length ? Math.round(mean(mins)) : 0;
  style.marks = marks.length ? Math.round(mean(marks)) : 0;
  style.questions = Math.round(mean(exams.map((m) => m.questions.length)));
  return style;
}

function subjectEstimate(subject, state, examIndex, today = todayStr()) {
  const pace = personalPace(state);
  const hits = (id) => (examIndex.get(id) || { count: 0 }).count;
  const topics = subject.topics.map((t) => ({ t, e: topicEstimate(t, subject, { pace: pace.factor, hits: hits(t.id) }) }));
  const total = { learn: 0, practise: 0, master: 0 };
  const remaining = { learn: 0, practise: 0, master: 0 };
  for (const { e } of topics) for (const st of STAGES) {
    total[st] += e.total[st];
    remaining[st] += e.remaining[st];
  }
  const mocks = mockPlan(subject, state);
  const remainingAll = remaining.learn + remaining.practise + remaining.master + mocks.minutes;
  const usedToday = state.log.filter((l) => l.date === today).reduce((n, l) => n + (l.actual || l.minutes || 0), 0);

  // Time is shared with every subject whose exam comes first or on the same day.
  const examDate = subject.examDate;
  const competing = state.subjects.filter((s) => s.examDate > today && s.examDate <= examDate);
  let demand = 0;
  for (const s of competing) {
    if (s.id === subject.id) demand += remainingAll;
    else {
      const other = s.topics.reduce((n, t) => n + topicEstimate(t, s, { pace: pace.factor, hits: hits(t.id) }).left, 0);
      demand += other + mockPlan(s, state).minutes;
    }
  }
  const cap = examDate > today ? capacityBetween(state.settings, today, examDate, usedToday) : { minutes: 0, days: 0 };
  const daysLeft = Math.max(0, daysBetween(today, examDate));
  const weeksLeft = Math.max(1, daysLeft / 7);
  const weekdayMins = state.settings.weekdayMinutes.map(Number);
  const studyWeekdays = weekdayMins.filter((m) => m > 0);
  const avgDay = studyWeekdays.length ? mean(studyWeekdays) : 90;
  const share = demand ? remainingAll / demand : 1;

  const est = {
    pace,
    topics,
    total,
    remaining,
    mocks,
    totalMinutes: total.learn + total.practise + total.master + mocks.minutes,
    remainingMinutes: remainingAll,
    demand,
    available: cap.minutes,
    availableForSubject: Math.round(cap.minutes * share),
    studyDays: cap.days,
    daysLeft,
    sufficient: demand <= cap.minutes,
    shortfall: Math.max(0, demand - cap.minutes),
    perDay: cap.days ? round5(remainingAll / cap.days) : remainingAll,
    perStudyDayAll: cap.days ? round5(demand / cap.days) : demand,
    daysPerWeek: Math.max(1, Math.min(7, Math.ceil(demand / Math.max(60, avgDay) / weeksLeft))),
    studyDaysNeeded: Math.ceil(remainingAll / Math.max(30, avgDay)),
    competing: competing.length,
  };
  est.schedule = est.sufficient ? null : proposeSchedule(state.settings, demand, cap.minutes);
  est.strategy = est.sufficient ? null : prioritise(subject, topics, est.availableForSubject, hits);
  return est;
}

/* Weekly availability that would cover the demand with a 10% buffer. */
function proposeSchedule(settings, demand, available) {
  const current = settings.weekdayMinutes.map((m) => Number(m) || 0);
  if (!available) {
    // No study time at all: suggest 90 min on weekdays, 60 at weekends as a start.
    return [60, 90, 90, 90, 90, 90, 60];
  }
  const factor = (demand * 1.1) / available;
  let next = current.map((m) => Math.min(360, Math.ceil((m * factor) / 15) * 15));
  // If the busiest day would exceed 6 h, open rest days instead of stacking.
  if (current.some((m) => m * factor > 360)) next = next.map((m, i) => (current[i] === 0 ? 90 : m));
  return next;
}

/* Not enough time: which topics to take through all three stages, which to
 * cover essentials only (LEARN), and which to leave unless time frees up. */
function prioritise(subject, topics, budget, hits) {
  const rel = { core: 1, supporting: 0.6, supplementary: 0.3 };
  const ranked = topics
    .map(({ t, e }) => ({ t, e, value: ((1 + hits(t.id) * 0.75) * (rel[t.relevance] || 1) * (knowledgeGap(t) ? 1.3 : 1)) / Math.max(15, e.left) }))
    .sort((a, b) => b.value - a.value);
  const full = [];
  const essentials = [];
  const later = [];
  let left = budget;
  for (const x of ranked) {
    if (x.e.left <= left) {
      full.push(x.t);
      left -= x.e.left;
    } else if (x.e.remaining.learn && x.e.remaining.learn <= left) {
      essentials.push(x.t);
      left -= x.e.remaining.learn;
    } else later.push(x.t);
  }
  return { full, essentials, later };
}

const fmtHours = (min) => {
  const h = min / 60;
  return h >= 10 ? `${Math.round(h)} h` : h >= 1 ? `${Math.round(h * 2) / 2} h` : `${round5(min)} min`;
};
