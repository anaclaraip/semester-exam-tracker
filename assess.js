/* Realm — course material retrieval, question pools and assessments.
 *
 * Shared by study sessions (session.js) and mock exams (mock.js):
 *   materialContext()  the relevant pages of a subject's documents for one or
 *                      more topics: the topics' own source pages, the pages
 *                      that best match the topics' vocabulary across every
 *                      document of the subject, and formula sheets
 *   localQuiz()        questions from the topic's own cards and past exams
 *                      (works without AI; marked by the student)
 *   aiQuiz()           questions written by Claude for the session's objectives
 *   applyAssessment()  turns marked answers into objective evidence, knowledge
 *                      gaps and missed-question records, and moves stages
 */

/* ---------- Course material ---------- */

const pageCache = new Map(); // materialId -> pages, for this page load
async function docPages(materialId) {
  if (pageCache.has(materialId)) return pageCache.get(materialId);
  const rec = await fileStore.get(materialId).catch(() => null);
  const pages = rec && rec.pages ? rec.pages : [];
  pageCache.set(materialId, pages);
  return pages;
}

function topicNotes(topic) {
  const lines = [];
  if (topic.summary) lines.push(topic.summary);
  if (topic.keyPoints.length) lines.push(...topic.keyPoints.map((p) => `- ${p}`));
  for (const d of topic.definitions || []) lines.push(`${d.term}: ${d.definition}`);
  for (const f of topic.formulas || []) lines.push(`${f.formula}${f.meaning ? ` (${f.meaning})` : ""}`);
  for (const e of topic.examples || []) lines.push(`Example: ${e}`);
  return lines.join("\n");
}

/* topics: one topic or a list. opts: { focus: [subtopic], limit: chars } */
async function materialContext(subject, topics, opts = {}) {
  const list = (Array.isArray(topics) ? topics : [topics]).filter(Boolean);
  const limit = opts.limit || AI_MATERIAL_CHARS;
  const out = [];
  const seen = new Set();
  let used = 0;
  const add = (label, text, key) => {
    const t = String(text || "").trim();
    if (!t || used >= limit || (key && seen.has(key))) return;
    if (key) seen.add(key);
    const room = limit - used;
    const clipped = t.length > room ? `${t.slice(0, room)}\n[…excerpt shortened]` : t;
    out.push({ label, text: clipped });
    used += clipped.length;
  };
  const docs = state.materials.filter((m) => m.subjectId === subject.id);
  const unitOf = (m) => (m.format === "pptx" ? "slides" : "p.");

  // 1. Each topic's own source pages.
  for (const topic of list) {
    for (const src of topic.sources) {
      const m = docs.find((x) => x.id === src.materialId);
      if (!m) continue;
      const pages = await docPages(m.id);
      const chosen = src.pages && src.pages.length ? pages.filter((p) => src.pages.includes(p.n)) : pages.slice(0, 6);
      const range = pageRange(src.pages || []);
      chosen.forEach((p) => seen.add(`${m.id}:${p.n}`));
      add(`${m.name}${range ? ` (${unitOf(m)} ${range})` : ""}`, chosen.map((p) => p.text).join("\n\n"));
    }
    // Notes the syllabus holds for the topic (the only text for scanned documents).
    if (topic.summary || (topic.definitions || []).length || (topic.formulas || []).length || !topic.sources.length) add(`Syllabus notes: ${topic.title}`, topicNotes(topic), `notes:${topic.id}`);
  }

  // 2. Best-matching pages anywhere in the subject's documents.
  const query = new Set(tokens(list.map((t) => [t.title, t.title, ...t.subtopics, ...t.keyPoints.slice(0, 8)].join(" ")).join(" ") + " " + (opts.focus || []).join(" ")));
  if (query.size) {
    const candidates = [];
    for (const m of docs.filter((x) => x.kind !== "exam" && x.kind !== "reference")) {
      for (const p of await docPages(m.id)) if (!seen.has(`${m.id}:${p.n}`)) candidates.push({ m, p, toks: new Set(tokens(p.text)) });
    }
    const df = new Map();
    for (const c of candidates) for (const t of c.toks) if (query.has(t)) df.set(t, (df.get(t) || 0) + 1);
    const scored = candidates
      .map((c) => {
        let score = 0;
        for (const t of query) if (c.toks.has(t)) score += Math.log((candidates.length + 1) / (df.get(t) + 0.5));
        return { ...c, score };
      })
      .filter((c) => c.score > 3)
      .sort((a, b) => b.score - a.score)
      .slice(0, 8);
    for (const c of scored) add(`${c.m.name} (${unitOf(c.m)} ${c.p.n}, related)`, c.p.text, `${c.m.id}:${c.p.n}`);
  }

  // 3. Formula sheets and reference documents.
  for (const m of docs.filter((x) => x.kind === "reference")) add(m.name, (await docPages(m.id)).map((p) => p.text).join("\n\n"), m.id);
  return out;
}

/* ---------- Question pools (no AI needed) ---------- */

function examQuestionsFor(subject, topicId) {
  const out = [];
  for (const m of state.materials) {
    if (m.subjectId !== subject.id || m.kind !== "exam" || !m.questions) continue;
    for (const q of m.questions) if (q.topicId === topicId) out.push({ q, source: m.name });
  }
  return out;
}

function topicAnswerGuide(topic, q) {
  if (q && q.answerStructure) return q.answerStructure;
  const pts = (topic.keyPoints.length ? topic.keyPoints : topic.subtopics).slice(0, 6);
  return pts.length ? pts.join("\n") : "Check your answer against your notes and slides for this topic.";
}

function pickTopicQuestions(subject, topic, count, isReview) {
  const pool = topic.cards.filter((c) => !(isReview && c.type === "recall"));
  if (isReview) pool.sort((a, b) => (a.lastGrade ?? 0) - (b.lastGrade ?? 0));
  const items = pool.map((c) => ({ q: c.q, a: c.a, kind: c.type, cardId: c.id, topicId: topic.id }));
  const exam = examQuestionsFor(subject, topic.id)
    .slice(0, isReview ? 2 : 1)
    .map(({ q, source }) => ({ q: q.text, a: topicAnswerGuide(topic, q), kind: "exam", marks: q.marks || null, topicId: topic.id, source }));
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
      pool.push({ q: q.text, a: t ? topicAnswerGuide(t, q) : q.answerStructure || "Check your answer against your notes and slides.", kind: "exam", marks: q.marks || null, topicId: t ? t.id : null, source: m.name, weight: 4 + (t ? topicPriority(t, today, subject.examDate, hitsOf(t.id).count) : 0) });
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

/* Which objective a locally generated question tests. */
function objectiveForCard(topic, kind, stage) {
  const pool = objectivesFor(topic, stage);
  if (!pool.length) return null;
  if (kind === "define") return (pool.find((o) => /^define/i.test(o.text)) || pool[0]).id;
  if (kind === "list") return (pool.find((o) => /^name/i.test(o.text)) || pool[0]).id;
  if (kind === "recall") return (pool.find((o) => /^explain/i.test(o.text)) || pool[0]).id;
  return null; // spread across the stage's objectives
}

/* Questions without AI: the topic's cards and linked past-exam questions,
 * marked by the student against the reference answer. */
function localQuiz(subject, topics, stage, count) {
  const ids = new Set(topics.map((t) => t.id));
  let raw;
  if (topics.length === 1) {
    const t = topics[0];
    raw = stage === "learn" ? pickTopicQuestions(subject, t, count, false) : pickTopicQuestions(subject, t, count, true);
    // PRACTISE favours application: past-exam questions and the student's own questions first.
    if (stage === "practise") raw.sort((a, b) => (b.kind === "exam" || b.kind === "custom") - (a.kind === "exam" || a.kind === "custom"));
  } else raw = practiceQuestions(subject, count, true, ids);
  return raw.map((x) => {
    const t = subject.topics.find((y) => y.id === x.topicId);
    return { ...x, id: uid(), format: "self", objectiveId: t ? objectiveForCard(t, x.kind, stage) : null, stage };
  });
}

/* Session size and difficulty by stage and progress. */
function quizPlan(stage, topic, type) {
  const p = topic ? stageProgress(topic) : null;
  if (stage === "learn") return { count: 4, level: "mostly 1-2: check understanding of each theory objective", brief: "Check theoretical understanding: the student explains, defines and recognises correct reasoning. Include one small application if the topic has a method." };
  if (stage === "practise") {
    const lvl = p && p.practise >= 0.6 ? "2-3, harder than before: unseen variations and combined steps" : p && p.practise >= 0.3 ? "2, some 3" : "1-2 rising to 2";
    return { count: type === "quantitative" || type === "programming" ? 3 : 4, level: lvl, brief: "Check independent application: unseen problems, cases or code the student must solve without guidance. No pure recall items." };
  }
  return { count: 5, level: "exam level (2-3), as in the past papers", brief: "Check retention and exam readiness: mixed recall and exam-style questions answered from memory, including the ideas the student missed before." };
}

/* Questions written by Claude for the session's objectives (a single topic or a selection). */
async function aiQuiz(subject, topics, stage, opts = {}) {
  const type = subjectType(subject);
  const profile = SUBJECT_TYPES[type];
  const main = topics[0];
  const plan = quizPlan(stage, topics.length === 1 ? main : null, type);
  const objectives = topics.flatMap((t) => (stage === "mixed" ? t.objectives : objectivesFor(t, stage)).map((o) => ({ id: o.id, kind: o.kind, text: topics.length > 1 ? `${o.text} (${t.title})` : o.text, topicId: t.id })));
  // Weakest objectives first, so the quiz targets what isn't achieved yet.
  objectives.sort((a, b) => objectiveScore(findObjective(topics, a.id)).score - objectiveScore(findObjective(topics, b.id)).score);
  const missed = [];
  for (const t of topics) missed.push(...((await vault.get(`missed:${t.id}`).catch(() => null)) || []).slice(-3).map((m) => m.q));
  const examples = topics.flatMap((t) => examQuestionsFor(subject, t.id).map(({ q }) => q.text.slice(0, 400))).slice(0, 4);
  const items = await realmAI.quiz(
    {
      subject: subject.name,
      subjectType: profile.label,
      topic: main.title,
      topics: topics.map((t) => t.title),
      focus: opts.focus,
      keyPoints: topics.length === 1 ? main.keyPoints.slice(0, 15) : [],
      materials: opts.materials || [],
      objectives,
      stage: stage === "mixed" ? "practise" : stage,
      stageBrief: stage === "mixed" ? "Mixed practice across the selected topics: application and exam-style questions." : plan.brief,
      formats: profile.formats,
      level: plan.level,
      count: opts.count || plan.count,
      examples: stage === "learn" ? [] : examples,
      missed: stage === "learn" ? [] : missed,
    },
    opts.signal
  );
  const byId = new Map(objectives.map((o) => [o.id, o.topicId]));
  return items.map((it) => ({ ...it, id: uid(), topicId: byId.get(it.objectiveId) || main.id, stage: stage === "mixed" ? "practise" : stage, kind: it.format }));
}

function findObjective(topics, id) {
  for (const t of topics) {
    const o = t.objectives.find((x) => x.id === id);
    if (o) return o;
  }
  return { evidence: [] };
}

/* Multiple choice and true/false are marked exactly; everything else needs Claude or the student. */
const isAutoMarked = (item) => CHOICE_FORMATS.includes(item.format);
function autoMark(item, answer) {
  const chosen = answer === "" || answer == null ? -1 : Number(answer);
  const ok = chosen === item.correct;
  return {
    score: ok ? 100 : 0,
    marksAwarded: ok ? item.marks || 1 : 0,
    result: ok ? "correct" : "incorrect",
    feedback: chosen < 0 ? "No option chosen." : ok ? "Correct." : `Not quite: the answer is “${item.options[item.correct]}”.`,
    did_well: [],
    mistakes: [],
    working_note: "",
    model_solution: item.answer,
    gaps: [],
    mode: "auto",
  };
}

/* Records marked items. items: [{ item, mark: { score 0-100, result, gaps, mode } }]
 * Returns the stage changes and which objectives were achieved. */
async function applyAssessment(subject, marked, date = todayStr()) {
  const byTopic = new Map();
  for (const x of marked) {
    if (!x.item.topicId) continue;
    if (!byTopic.has(x.item.topicId)) byTopic.set(x.item.topicId, []);
    byTopic.get(x.item.topicId).push(x);
  }
  const changes = [];
  for (const [topicId, list] of byTopic) {
    const topic = subject.topics.find((t) => t.id === topicId);
    if (!topic) continue;
    const change = recordEvidence(
      topic,
      list.map(({ item, mark }) => ({ objectiveId: item.objectiveId, score: mark.score / 100, mode: mark.mode || "ai", stage: item.stage || topic.stage })),
      date
    );
    // Claude-marked answers also feed knowledge-gap detection (srs.js).
    const gapsBefore = !!knowledgeGap(topic);
    for (const { item, mark } of list) {
      if (mark.mode !== "ai") continue;
      topic.ai = [...(topic.ai || []), { date, result: mark.result, score: mark.score, gaps: mark.gaps || [], q: String(item.question || item.q || "").slice(0, 140) }].slice(-30);
    }
    const gap = knowledgeGap(topic);
    // Missed questions come back in later MASTER checks; answered-well ones drop out.
    const key = `missed:${topic.id}`;
    let missed = (await vault.get(key).catch(() => null)) || [];
    for (const { item, mark } of list) {
      const q = String(item.question || item.q || "");
      missed = missed.filter((m) => m.q !== q);
      if (mark.score < 60) missed.push({ q, a: item.answer || item.a || "", objectiveId: item.objectiveId || null, date });
    }
    await vault.set(key, missed.slice(-20)).catch(() => {});
    changes.push({ topic, change, gapNew: gap && !gapsBefore, gapCleared: !gap && gapsBefore });
  }
  return changes;
}

/* Objectives covered by a set of marked items, with the result for each. */
function objectiveResults(subject, marked) {
  const map = new Map();
  for (const { item, mark } of marked) {
    const topic = subject.topics.find((t) => t.id === item.topicId);
    if (!topic) continue;
    const ids = item.objectiveId ? [item.objectiveId] : objectivesFor(topic, item.stage || topic.stage).map((o) => o.id).slice(0, 1);
    for (const id of ids) {
      const o = topic.objectives.find((x) => x.id === id);
      if (!o) continue;
      const entry = map.get(id) || { o, topic, scores: [] };
      entry.scores.push(mark.score / 100);
      map.set(id, entry);
    }
  }
  return [...map.values()].map((e) => ({ ...e, score: mean(e.scores), achieved: mean(e.scores) >= ACHIEVED }));
}

/* Actual minutes of a session (capped, so a tab left open doesn't count as study). */
function actualMinutes(startedAt, planned) {
  const min = Math.round((Date.now() - startedAt) / 60000);
  return Math.max(1, Math.min(min, Math.max(30, (planned || 30) * 3)));
}
