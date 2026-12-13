/* Logic tests: migration, stages, estimates, planner, assessments, AI layer.
 * They call the app's own functions inside the iframe (see harness.js). */

const iso = (d) => d.toISOString().slice(0, 10);
const daysFromNow = (n) => {
  const d = new Date();
  d.setDate(d.getDate() + n);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

/* Data exactly as Realm v2 (commit 76462be) saved it. */
function v2State() {
  const srs = (o = {}) => ({ ease: 2.5, interval: 0, reps: 0, lapses: 0, due: null, last: null, ...o });
  const card = (q, a) => ({ id: q.slice(0, 6) + Math.random().toString(36).slice(2, 6), type: "definition", q, a, lastGrade: null });
  return {
    version: 2,
    subjects: [
      {
        id: "s1",
        name: "Data Structures",
        examDate: daysFromNow(30),
        chapters: [{ id: "c1", title: "Sorting" }, { id: "c2", title: "Hashing" }],
        topics: [
          { id: "t1", title: "Merge sort", chapterId: "c1", subtopics: ["Divide", "Merge"], keyPoints: ["Merge sort is a divide and conquer algorithm", "It runs in O(n log n)"], sources: [{ materialId: "m1", pages: [2] }], cards: [card("What is merge sort?", "A divide and conquer sort")], estMinutes: 40, difficulty: 2, status: "new", learnedOn: null, srs: srs(), history: [], ai: [] },
          { id: "t2", title: "Quicksort", chapterId: "c1", subtopics: [], keyPoints: ["Quicksort partitions around a pivot"], sources: [], cards: [card("What does quicksort partition around?", "A pivot")], estMinutes: 30, difficulty: 3, status: "learning", learnedOn: daysFromNow(-6), srs: srs({ reps: 1, interval: 3, due: daysFromNow(1), last: daysFromNow(-2) }), history: [{ date: daysFromNow(-6), grade: 3 }, { date: daysFromNow(-2), grade: 2 }], ai: [{ date: daysFromNow(-2), result: "partially_correct", score: 55, gaps: ["pivot choice"], q: "Explain partitioning" }] },
          { id: "t3", title: "Hash tables", chapterId: "c2", subtopics: ["Collisions"], keyPoints: ["A hash function maps keys to buckets"], sources: [], cards: [card("What does a hash function do?", "Maps keys to buckets")], estMinutes: 30, difficulty: 2, status: "strong", learnedOn: daysFromNow(-20), srs: srs({ reps: 4, interval: 20, due: daysFromNow(10), last: daysFromNow(-10) }), history: [{ date: daysFromNow(-20), grade: 4 }, { date: daysFromNow(-15), grade: 4 }, { date: daysFromNow(-10), grade: 4 }], ai: [] },
        ],
      },
    ],
    materials: [
      { id: "m1", subjectId: "s1", kind: "slides", name: "sorting.pptx", format: "pptx", pageCount: 6, uploadedAt: daysFromNow(-21), imported: { topics: 2, at: daysFromNow(-21) } },
      { id: "m2", subjectId: "s1", kind: "exam", name: "exam.pdf", format: "pdf", pageCount: 2, uploadedAt: daysFromNow(-21), questions: [{ id: "q1", text: "Explain how merge sort works.", marks: 10, type: "explain", topicId: "t1" }, { id: "q2", text: "Describe hash collisions.", marks: 10, type: "describe", topicId: "t3" }] },
    ],
    log: [
      { date: daysFromNow(-6), key: "learn:t2", type: "learn", subjectId: "s1", topicId: "t2", minutes: 30, grade: 3 },
      { date: daysFromNow(-2), key: `review:t2:${daysFromNow(-2)}`, type: "review", subjectId: "s1", topicId: "t2", minutes: 10, grade: 2 },
      { date: daysFromNow(-3), key: "custom:s1:x", type: "practice", subjectId: "s1", minutes: 20, custom: true },
    ],
    settings: { weekdayMinutes: [60, 90, 90, 90, 90, 90, 60], startTime: "17:00", blockLength: 50, breakLength: 10, finalRevisionDays: 3, blockedDates: [], playIntro: false },
    selection: { s1: ["t1"] },
    lastSeen: null,
  };
}

/* A fresh topic inside the app, with its objectives. */
function freshTopic(subject, fields = {}) {
  const t = G("makeTopic")({ title: "Binary search", keyPoints: ["Binary search halves the range each step"], ...fields });
  G("ensureLearning")(t, subject);
  subject.topics.push(t);
  return t;
}
function evidenceFor(topic, stage, score, date) {
  const items = G("objectivesFor")(topic, stage).map((o) => ({ objectiveId: o.id, score, mode: "ai", stage }));
  return G("recordEvidence")(topic, items, date);
}

const unitSuite = suite("logic", {
  async "v2 data migrates to v3 without losing anything"() {
    const before = v2State();
    await loadApp("today", { seed: { realmState: before } });
    const st = G("state");
    eq(st.version, 3, "state version");
    eq(st.migratedFrom, 2, "migration recorded");
    const s = st.subjects[0];
    eq(s.topics.length, 3, "topics kept");
    eq(s.chapters.length, 2, "chapters kept");
    eq(st.materials.length, 2, "materials kept");
    eq(st.log.length, 3, "log kept");
    eq(st.selection, { s1: ["t1"] }, "selection kept");
    for (const t of s.topics) {
      const orig = before.subjects[0].topics.find((x) => x.id === t.id);
      eq(t.cards.length, orig.cards.length, `${t.title}: cards kept`);
      eq(t.history, orig.history, `${t.title}: history kept`);
      eq(t.srs, orig.srs, `${t.title}: SRS state kept`);
      eq(t.keyPoints, orig.keyPoints, `${t.title}: key points kept`);
      for (const st2 of ["learn", "practise", "master"]) check(G("objectivesFor")(t, st2).length > 0, `${t.title}: has ${st2} objectives`);
    }
    eq(s.topics.map((t) => t.stage), ["learn", "practise", "master"], "stage derived from status");
    const qs = s.topics[1];
    check(qs.objectives.some((o) => o.evidence.some((e) => e.m === "ai")), "AI-checked answers became evidence");
    check(qs.objectives.some((o) => o.evidence.some((e) => e.m === "self")), "review history became evidence");
    eq(s.topics[0].objectives.every((o) => !o.evidence.length), true, "untouched topic has no evidence");
    // Saved back as v3 on boot, and migrating again changes nothing.
    eq(saved().version, 3, "persisted as v3");
    const ids = saved().subjects[0].topics.map((t) => t.objectives.map((o) => o.id).join());
    const again = G("normalizeState")(saved());
    eq(again.subjects[0].topics.map((t) => t.objectives.map((o) => o.id).join()), ids, "second normalisation keeps objectives");
    check(D.body.textContent.includes("Realm has a new learning system"), "upgrade notice shown");
  },

  async "v1 legacy data still migrates"() {
    await loadApp("today", { seed: { examTrackerData: [{ id: "1", name: "Legacy Subject", examDate: daysFromNow(20), topics: [{ id: "9", title: "Old topic", nextReview: daysFromNow(0), interval: 3 }] }] } });
    const s = G("state").subjects[0];
    eq(s.name, "Legacy Subject", "legacy subject kept");
    eq(s.topics[0].title, "Old topic", "legacy topic kept");
    check(s.topics[0].objectives.length, "legacy topic has objectives");
  },

  async "stages advance on evidence, never on time"() {
    await loadApp("today");
    const s = G("makeSubject")("Algorithms", daysFromNow(40));
    G("state").subjects.push(s);
    const t = freshTopic(s);
    t.spent = { learn: 900, practise: 0, master: 0 };
    eq(G("updateStage")(t), null, "time spent alone does not move a stage");
    eq(t.stage, "learn", "still learn");
    const ch = evidenceFor(t, "learn", 0.95, daysFromNow(0));
    eq(ch && ch.to, "practise", "strong learn evidence moves to practise");
    evidenceFor(t, "practise", 0.95, daysFromNow(0));
    eq(t.stage, "practise", "one practise result is not enough to reach master");
    evidenceFor(t, "practise", 0.9, daysFromNow(0));
    eq(t.stage, "master", "two strong practise results reach master");
    eq(t.masteredOn, null, "not mastered without retention over time");
    evidenceFor(t, "master", 1, daysFromNow(-10));
    evidenceFor(t, "master", 1, daysFromNow(-5));
    eq(t.masteredOn, null, "two retention days are not enough");
    const m = evidenceFor(t, "master", 1, daysFromNow(0));
    check(m && m.mastered === true && t.masteredOn, "three successful recalls over 10 days: mastered");
    // Revisit: failing practise from master goes back.
    evidenceFor(t, "practise", 0.1, daysFromNow(0));
    evidenceFor(t, "practise", 0.1, daysFromNow(0));
    evidenceFor(t, "practise", 0.1, daysFromNow(0));
    evidenceFor(t, "practise", 0.1, daysFromNow(0));
    eq(t.stage, "practise", "clear practise failure in master returns to practise");
    eq(t.masteredOn, null, "mastery withdrawn");
  },

  async "a failing learn objective blocks progression"() {
    await loadApp("today");
    const s = G("makeSubject")("Algorithms", daysFromNow(40));
    G("state").subjects.push(s);
    const t = freshTopic(s);
    const learn = G("objectivesFor")(t, "learn");
    if (learn.length < 2) G("replaceObjectives")(t, [{ text: "Define A", kind: "theory" }, { text: "Define B", kind: "theory" }, { text: "Apply", kind: "application" }, { text: "Exam", kind: "exam" }], "user");
    const [a, b] = G("objectivesFor")(t, "learn");
    G("recordEvidence")(t, [{ objectiveId: a.id, score: 1, mode: "ai", stage: "learn" }, { objectiveId: b.id, score: 0.2, mode: "ai", stage: "learn" }]);
    eq(t.stage, "learn", "stays in learn while one goal fails");
  },

  async "study-time estimates follow subject type, prior knowledge and availability"() {
    await loadApp("today");
    const st = G("state");
    const s = G("makeSubject")("Mathematics", daysFromNow(30));
    st.subjects.push(s);
    for (let i = 0; i < 6; i++) freshTopic(s, { title: `Integration ${i}`, keyPoints: ["Use the formula F(x) = ∫ f(x) dx", "Substitute u = g(x)"], estMinutes: 40 });
    s.profile = { type: "quantitative", source: "user", reason: "test" };
    const e1 = G("topicEstimate")(s.topics[0], s, {});
    check(e1.total.practise > e1.total.learn, "quantitative: practise needs more time than learn");
    s.profile = { type: "memorisation", source: "user", reason: "test" };
    const e2 = G("topicEstimate")(s.topics[0], s, {});
    check(e2.total.master > e2.total.practise, "memorisation: master needs more time than practise");
    s.priorKnowledge = "good";
    const e3 = G("topicEstimate")(s.topics[0], s, {});
    check(e3.sum < e2.sum, "prior knowledge lowers the estimate");
    s.priorKnowledge = "none";
    const ok = G("subjectEstimate")(s, st, G("buildExamIndex")(st));
    check(ok.sufficient, "default availability is enough for 6 topics in 30 days");
    check(ok.perDay > 0 && ok.daysPerWeek >= 1 && ok.studyDaysNeeded >= 1, "per-day and per-week recommendations");
    st.settings.weekdayMinutes = [0, 15, 0, 0, 0, 0, 0];
    const short = G("subjectEstimate")(s, st, G("buildExamIndex")(st));
    check(!short.sufficient && short.shortfall > 0, "too little availability is detected");
    check(short.schedule && short.schedule.reduce((a, b) => a + b, 0) > 15, "a schedule is proposed");
    const ranked = short.strategy.full.length + short.strategy.essentials.length + short.strategy.later.length;
    eq(ranked, s.topics.length, "every topic is placed in the prioritised strategy");
  },

  async "planner schedules practise and master sessions by stage"() {
    await loadApp("today", { seed: { realmState: v2State() } });
    const plan = G("plan");
    const types = new Set(plan.tasks.map((t) => t.type));
    check(types.has("learn"), "learn task for the new topic");
    check(types.has("exercise"), "practise task for the topic in practise");
    check(plan.tasks.every((t) => ["learn", "practise", "master"].includes(t.stage)), "every task carries its stage");
    eq(new Set(plan.tasks.map((t) => t.key)).size, plan.tasks.length, "task keys are unique");
    const ex = plan.tasks.find((t) => t.type === "exercise");
    eq(ex.topicId, "t2", "practise task is for Quicksort");
    eq(G("TASK_LABEL").exercise, "Practise", "label");
  },

  async "weekly mixed practice is not cancelled by a custom practice session"() {
    await loadApp("today", { seed: { realmState: v2State() } });
    const custom = G("state").log.find((l) => l.custom);
    check(custom, "custom log entry present");
    // doneThisWeek must ignore it: the mixed practice task stays scheduled when due.
    const plan = G("plan");
    const practice = plan.tasks.filter((t) => t.type === "practice");
    check(practice.length >= 1, "mixed practice still planned");
  },

  async "assessment marking: choices are auto-marked and results become evidence"() {
    await loadApp("today", { seed: { realmState: v2State() } });
    const s = G("state").subjects[0];
    const t = s.topics[0];
    const o = G("objectivesFor")(t, "learn")[0];
    const item = { id: "i1", objectiveId: o.id, topicId: t.id, format: "multiple_choice", question: "Q", options: ["A", "B"], correct: 1, marks: 1, stage: "learn" };
    eq(G("isAutoMarked")(item), true, "MCQ is auto-marked");
    eq(G("autoMark")(item, 1).score, 100, "right choice scores 100");
    eq(G("autoMark")(item, 0).score, 0, "wrong choice scores 0");
    eq(G("autoMark")(item, "").result, "incorrect", "no choice is incorrect");
    const marked = [{ item, mark: G("autoMark")(item, 0) }];
    const before = o.evidence.length;
    await G("applyAssessment")(s, marked);
    eq(o.evidence.length, before + 1, "evidence recorded on the tested objective");
    const missed = await G("vault").get(`missed:${t.id}`);
    check(missed && missed.length, "missed question stored for later revision");
  },

  async "AI layer: request shape, usage tracking, caching and spending limit"() {
    await loadApp("today", { seed: { realmState: v2State() }, key: "sk-ant-test-key-123456" });
    installAI();
    aiLog.length = 0;
    const ai = G("realmAI");
    const s = G("state").subjects[0];
    const input = { subject: s.name, topic: "Merge sort", stage: "learn", materials: [], cacheKey: "lesson:test" };
    const r1 = await ai.run({ task: "lesson", content: [{ type: "text", text: "x" }], schema: G("LESSON_SCHEMA"), cacheKey: "unit-test" });
    check(r1.overview, "reply parsed");
    const p = aiLog[0].params;
    eq(p.model, "claude-opus-5-5", "model");
    eq(p.fallbacks, "default", "server-side fallback enabled");
    check(p.betas.includes("server-side-fallback-2026-07-01"), "fallback beta");
    eq(p.system[0].cache_control, { type: "ephemeral" }, "system prompt cached");
    eq(p.output_config.format.type, "json_schema", "structured output");
    const u = ai.usage();
    eq(u.requests, 1, "one request tracked");
    check(Math.abs(u.cost - (20000 * 4 + 2000 * 20 + 5000 * 0.2) / 1e6) < 1e-9, "cost estimated from token counts");
    await ai.run({ task: "lesson", content: [{ type: "text", text: "x" }], schema: G("LESSON_SCHEMA"), cacheKey: "unit-test" });
    eq(aiLog.length, 1, "second identical request served from the cache");
    G("state").settings.aiMonthlyLimit = 0.05;
    let blocked = "";
    try {
      await ai.run({ task: "lesson", content: [{ type: "text", text: "y" }], schema: G("LESSON_SCHEMA") });
    } catch (e) {
      blocked = e.message;
    }
    check(/spending limit/.test(blocked), "request blocked once the monthly limit is reached");
    eq(aiLog.length, 1, "no request sent over the limit");
    G("state").settings.aiMonthlyLimit = 5;
    installAI({ refuse: true });
    let refused = "";
    try {
      await ai.run({ task: "lesson", content: [{ type: "text", text: "z" }], schema: G("LESSON_SCHEMA") });
    } catch (e) {
      refused = e.message;
    }
    check(/declined/.test(refused), "refusal reported clearly");
    void input;
  },

  async "AI replies are normalised defensively"() {
    await loadApp("today");
    const it = G("normalizeItem")({ question: "Pick", format: "multiple_choice", options: ["a", "b"], correct_option: 7, model_answer: "a" }, new Set());
    eq(it.format, "short_answer", "MCQ without a valid answer becomes a written question");
    eq(G("normalizeItem")({ question: "  " }, new Set()), null, "empty question dropped");
    const a = G("normalizeAnalysis")({ chapters: [{ title: "C", topics: [{ title: "T", relevance: "weird", difficulty: 9, objectives: [{ text: "x", kind: "nope" }] }] }] });
    eq(a.chapters[0].topics[0].relevance, "supporting", "unknown relevance becomes supporting (kept, not dropped)");
    eq(a.chapters[0].topics[0].difficulty, 3, "difficulty clamped");
    eq(a.chapters[0].topics[0].objectives[0].kind, "theory", "unknown objective kind defaults to theory");
  },
});
