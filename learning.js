/* Realm — the learning model: objectives, LEARN → PRACTISE → MASTER, readiness.
 *
 * One chain of data drives everything:
 *   topic → objectives → evidence (assessed answers) → stage progress → stage
 *         → planner (what to schedule) → readiness (how prepared the student is)
 *
 * Objectives
 *   Every topic has measurable objectives of four kinds. Each kind belongs to a
 *   stage:  theory → LEARN · application, problem → PRACTISE · exam → MASTER.
 *   Objectives come from the AI (document analysis or on demand) or, without
 *   AI, are derived from the topic's own content so the model always works.
 *
 * Evidence
 *   Every assessed answer adds { d: date, s: score 0..1, m: mode, st: stage }
 *   to the objective it tested. mode: "ai" (marked by Claude), "auto" (multiple
 *   choice / true-false checked exactly), "self" (student marked it against the
 *   reference answer). Self-marked evidence counts slightly less.
 *
 * Stages (topic.stage) only change through updateStage(), after evidence:
 *   LEARN → PRACTISE  theory objectives demonstrated (≥ 85% progress, none failing)
 *   PRACTISE → MASTER application/problem objectives demonstrated independently
 *   mastered          retention shown on ≥ 3 separate days spanning ≥ 7 days,
 *                     plus exam-style objectives achieved
 *   Clear failures move a topic back a stage so the student revisits it.
 *   Time spent never advances a stage on its own.
 */

const STAGES = ["learn", "practise", "master"];
const STAGE_LABEL = { learn: "Learn", practise: "Practise", master: "Master" };
const STAGE_GOAL = {
  learn: "Understand the content",
  practise: "Apply it independently",
  master: "Retain it and perform under exam conditions",
};
const OBJECTIVE_KINDS = ["theory", "application", "problem", "exam"];
const KIND_STAGE = { theory: "learn", application: "practise", problem: "practise", exam: "master" };
const KIND_LABEL_OBJ = {
  theory: "Theoretical understanding",
  application: "Practical application",
  problem: "Independent problem-solving",
  exam: "Examination preparation",
};
const ACHIEVED = 0.7; // score an objective needs to count as achieved
const SELF_SCORE = { 1: 0, 2: 0.4, 3: 0.75, 4: 1 }; // self-rating -> evidence score
const MAX_EVIDENCE = 12;

/* ---------- Objectives ---------- */

function makeObjective(text, kind, origin = "auto") {
  return { id: uid(), text: String(text).trim(), kind: OBJECTIVE_KINDS.includes(kind) ? kind : "theory", origin, evidence: [] };
}

const lowerFirst = (s) => (s && /^[A-Z][a-z]/.test(s) ? s[0].toLowerCase() + s.slice(1) : s);

/* Objectives derived from the topic's own content (used without AI, and as a
 * starting point the AI later replaces). Phrased as observable actions. */
function autoObjectives(topic, subject) {
  const type = subjectType(subject);
  const title = topic.title;
  const out = [];
  out.push(makeObjective(`Explain ${title} in your own words, covering its key ideas`, "theory"));
  const defs = (topic.definitions || []).slice(0, 2).map((d) => d.term);
  const defCards = topic.cards.filter((c) => c.type === "define").slice(0, 3).map((c) => c.q.replace(/^Define:\s*|^What (is|are)\s*|\?$/g, "").trim());
  const terms = [...new Set([...defs, ...defCards])].slice(0, 3);
  if (terms.length) out.push(makeObjective(`Define ${terms.join(", ")} precisely`, "theory"));
  if (topic.subtopics.length >= 3) out.push(makeObjective(`Name and distinguish the main parts of ${title}: ${topic.subtopics.slice(0, 4).join(", ")}`, "theory"));
  if ((topic.formulas || []).length) out.push(makeObjective(`State what each formula for ${title} means and when to use it`, "theory"));
  if (type === "quantitative") {
    out.push(makeObjective(`Choose and apply the right method for a ${lowerFirst(title)} problem with new numbers`, "application"));
    out.push(makeObjective(`Solve ${lowerFirst(title)} exercises without notes, showing every step`, "problem"));
  } else if (type === "programming") {
    out.push(makeObjective(`Trace and explain code that uses ${lowerFirst(title)}`, "application"));
    out.push(makeObjective(`Write and debug a short program using ${lowerFirst(title)} without help`, "problem"));
  } else if (type === "memorisation") {
    out.push(makeObjective(`Recall every key term of ${title} from memory without prompts`, "application"));
    out.push(makeObjective(`Use ${title} correctly in a new example or context`, "problem"));
  } else {
    out.push(makeObjective(`Apply ${title} to a practical example or case`, "application"));
    out.push(makeObjective(`Compare ${title} with related concepts and justify your reasoning`, "problem"));
  }
  out.push(makeObjective(`Answer exam-style questions on ${title} from memory, within the time an exam allows`, "exam"));
  return out;
}

/* Replaces a topic's objectives (e.g. with AI-written ones) without losing what
 * the student has already demonstrated: each new objective inherits the
 * evidence of the old objectives of the same kind. */
function replaceObjectives(topic, list, origin) {
  const old = topic.objectives || [];
  const byKind = {};
  for (const o of old) (byKind[o.kind] = byKind[o.kind] || []).push(...o.evidence);
  const fresh = list
    .filter((o) => o && String(o.text || "").trim())
    .map((o) => {
      const obj = makeObjective(o.text, o.kind, origin);
      obj.evidence = (byKind[obj.kind] || []).slice().sort((a, b) => (a.d < b.d ? -1 : 1)).slice(-MAX_EVIDENCE);
      return obj;
    });
  // Never leave a stage without an objective.
  for (const kind of ["theory", "application", "exam"]) {
    const stage = KIND_STAGE[kind];
    if (!fresh.some((o) => KIND_STAGE[o.kind] === stage)) {
      const keep = old.find((o) => KIND_STAGE[o.kind] === stage);
      if (keep) fresh.push(keep);
    }
  }
  if (fresh.length) topic.objectives = fresh;
}

const objectivesFor = (topic, stage) => (topic.objectives || []).filter((o) => KIND_STAGE[o.kind] === stage);

/* Adds missing v3 fields. For topics saved before v3 the stage is derived from
 * the existing review history, and that history becomes evidence, so nobody
 * loses progress in the upgrade. Runs once per topic (objectives then exist). */
function ensureLearning(topic, subject) {
  if (!Array.isArray(topic.objectives)) topic.objectives = [];
  if (!STAGES.includes(topic.stage)) topic.stage = "learn";
  if (!Array.isArray(topic.stageLog)) topic.stageLog = [];
  if (topic.objectives.length) return topic;
  topic.objectives = autoObjectives(topic, subject);
  const history = (topic.history || []).filter((h) => h && h.date);
  if (history.length || (topic.ai || []).length) {
    const theory = topic.objectives.filter((o) => o.kind === "theory");
    const practise = topic.objectives.filter((o) => KIND_STAGE[o.kind] === "practise");
    const exam = topic.objectives.filter((o) => o.kind === "exam");
    history.forEach((h, i) => {
      const e = { d: h.date, s: SELF_SCORE[h.grade] ?? 0.5, m: "self", st: i === 0 ? "learn" : "master" };
      for (const o of theory) o.evidence.push(e);
      if (i > 0) for (const o of [...practise, ...exam]) o.evidence.push({ ...e, st: "master" });
    });
    for (const a of topic.ai || []) {
      const e = { d: a.date, s: Math.max(0, Math.min(1, (a.score || 0) / 100)), m: "ai", st: "practise" };
      for (const o of [...theory, ...practise]) o.evidence.push(e);
    }
    for (const o of topic.objectives) o.evidence = o.evidence.sort((a, b) => (a.d < b.d ? -1 : 1)).slice(-MAX_EVIDENCE);
    const from = topic.status === "strong" ? "master" : topic.status === "learning" ? "practise" : "learn";
    topic.stage = from;
    if (from !== "learn") topic.stageLog.push({ date: todayStr(), from: "learn", to: from, migrated: true });
  }
  return topic;
}

/* ---------- Scores and progress ---------- */

/* Recency-weighted score of one objective: the last four pieces of evidence,
 * newest counting most; self-marked evidence weighs less. */
function objectiveScore(o) {
  const ev = (o.evidence || []).slice(-4);
  if (!ev.length) return { score: 0, n: 0 };
  let sum = 0;
  let w = 0;
  ev.forEach((e, i) => {
    const weight = (i + 1) * (e.m === "self" ? 0.75 : 1);
    sum += e.s * weight;
    w += weight;
  });
  return { score: sum / w, n: (o.evidence || []).length };
}
const isAchieved = (o) => {
  const { score, n } = objectiveScore(o);
  return n > 0 && score >= ACHIEVED;
};
const objectiveState = (o) => {
  const { score, n } = objectiveScore(o);
  return !n ? "untested" : score >= ACHIEVED ? "achieved" : score >= 0.4 ? "partial" : "missed";
};

const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
const objProgress = (o) => {
  const { score, n } = objectiveScore(o);
  return n ? Math.min(1, score / ACHIEVED) : 0;
};

/* Retention: successful MASTER-stage recalls on separate days at least two
 * days apart (a failure takes one back), and how many days they span. */
function retentionEvidence(topic) {
  const events = [];
  for (const o of topic.objectives || []) for (const e of o.evidence) if (e.st === "master") events.push(e);
  const byDay = new Map();
  for (const e of events) {
    const day = byDay.get(e.d) || [];
    day.push(e.s);
    byDay.set(e.d, day);
  }
  const days = [...byDay.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1));
  let hits = [];
  for (const [d, scores] of days) {
    const s = mean(scores);
    if (s >= ACHIEVED) {
      if (!hits.length || daysBetween(hits[hits.length - 1], d) >= 2) hits.push(d);
    } else if (s < 0.5) hits = hits.slice(0, -1);
  }
  return { hits: hits.length, span: hits.length > 1 ? daysBetween(hits[0], hits[hits.length - 1]) : 0 };
}

/* 0..1 per stage, from demonstrated performance only. */
function stageProgress(topic) {
  const learn = mean(objectivesFor(topic, "learn").map(objProgress));
  const practise = mean(objectivesFor(topic, "practise").map(objProgress));
  const exam = objectivesFor(topic, "master");
  const ret = retentionEvidence(topic);
  const retention = Math.min(1, ret.hits / 3) * (ret.span >= 7 || ret.hits < 3 ? 1 : 0.85);
  const examScore = exam.length ? mean(exam.map(objProgress)) : retention;
  return { learn, practise, master: 0.6 * retention + 0.4 * examScore, retention: ret };
}

function weakestObjectives(topic, stage, n = 3) {
  return objectivesFor(topic, stage)
    .map((o) => ({ o, ...objectiveScore(o) }))
    .filter((x) => x.n && x.score < ACHIEVED)
    .sort((a, b) => a.score - b.score)
    .slice(0, n)
    .map((x) => x.o);
}

/* Moves the topic between stages after new evidence. Returns the change, if any. */
function updateStage(topic, date = todayStr()) {
  const p = stageProgress(topic);
  const from = topic.stage;
  const failing = (stage) => objectivesFor(topic, stage).some((o) => objectiveScore(o).n && objectiveScore(o).score < 0.4);
  // Independent application shown more than once: some PRACTISE goal tested at least twice.
  const practiseEvidence = Math.max(0, ...objectivesFor(topic, "practise").map((o) => o.evidence.length));
  let to = from;
  if (from === "learn" && p.learn >= 0.85 && !failing("learn")) to = "practise";
  if ((from === "practise" || to === "practise") && p.practise >= 0.85 && practiseEvidence >= 2 && !failing("practise")) to = "master";
  // Clear failure in an earlier stage's objectives (judged on what was actually
  // tested recently): revisit that stage.
  const tested = (stage) => {
    const xs = objectivesFor(topic, stage).map(objectiveScore).filter((x) => x.n);
    return xs.length ? mean(xs.map((x) => x.score)) : 1;
  };
  if (from === "practise" && tested("learn") < 0.4) to = "learn";
  if (from === "master" && tested("practise") < 0.4) to = tested("learn") < 0.4 ? "learn" : "practise";

  let mastered = null;
  if (to === "master" && !topic.masteredOn && p.master >= 0.9 && p.retention.hits >= 3 && p.retention.span >= 7) {
    topic.masteredOn = date;
    mastered = true;
  } else if (topic.masteredOn && (to !== "master" || p.master < 0.75)) {
    topic.masteredOn = null;
    mastered = false;
  }
  if (to !== from) {
    topic.stage = to;
    topic.stageLog = [...(topic.stageLog || []), { date, from, to }].slice(-30);
  }
  return to !== from || mastered !== null ? { from, to, mastered, progress: p } : null;
}

/* Records assessed answers. items: [{ objectiveId?, score 0..1, mode, stage }]
 * Unmapped items count towards the session stage's objectives. */
function recordEvidence(topic, items, date = todayStr()) {
  for (const it of items) {
    let targets = it.objectiveId ? topic.objectives.filter((o) => o.id === it.objectiveId) : [];
    if (!targets.length) {
      const pool = objectivesFor(topic, it.stage || topic.stage);
      // Spread unmapped evidence: the least-tested objective of the stage first.
      targets = pool.slice().sort((a, b) => a.evidence.length - b.evidence.length).slice(0, 1);
    }
    for (const o of targets) {
      o.evidence.push({ d: date, s: Math.max(0, Math.min(1, it.score)), m: it.mode || "self", st: it.stage || topic.stage });
      if (o.evidence.length > MAX_EVIDENCE) o.evidence.splice(0, o.evidence.length - MAX_EVIDENCE);
    }
  }
  return updateStage(topic, date);
}

const isMastered = (topic) => !!topic.masteredOn;

/* ---------- Subject level ---------- */

/* Examination readiness 0..1: demonstrated knowledge across all topics,
 * weighted by how often a topic appears in past exams. Mastery counts most. */
function readiness(subject, hitsOf = () => ({ count: 0 })) {
  const topics = subject.topics.filter((t) => t.relevance !== "supplementary");
  if (!topics.length) return 0;
  let sum = 0;
  let w = 0;
  for (const t of topics) {
    const p = stageProgress(t);
    const weight = 1 + Math.min(4, hitsOf(t.id).count || 0) * 0.5 + (t.relevance === "supporting" ? -0.4 : 0);
    sum += weight * (0.25 * p.learn + 0.35 * p.practise + 0.4 * p.master);
    w += weight;
  }
  return w ? sum / w : 0;
}

function stageCounts(subject) {
  const c = { learn: 0, practise: 0, master: 0, mastered: 0, total: subject.topics.length };
  for (const t of subject.topics) {
    c[t.stage] += 1;
    if (t.masteredOn) c.mastered += 1;
  }
  return c;
}
