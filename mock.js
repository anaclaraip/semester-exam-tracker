/* Realm — AI mock examinations.
 *
 *   exam profile   built from the analysed past papers: duration, marks,
 *                  formats, phrasing, frequently examined topics
 *   generate       Claude writes an original paper in that style, weighted
 *                  towards frequently examined and weak topics, with model
 *                  answers and mark schemes (never copies of past questions)
 *   sit            timed, answers autosaved (a closed tab can be resumed)
 *   mark           Claude marks every answer against the mark scheme;
 *                  multiple choice is marked exactly
 *   results        score, performance by topic, mistakes, knowledge gaps and
 *                  recommendations; evidence goes to the MASTER stage
 *
 * Without AI the scheduled "Mock exam" task still runs as a timed set of
 * past-exam questions (session.js).
 * Full papers and answers live in the vault (mock:<id>); state.mocks keeps a
 * summary for the dashboard, planner and estimates.
 */

function examProfileText(subject) {
  const style = examStyleOf(subject, state);
  const exams = state.materials.filter((m) => m.subjectId === subject.id && m.kind === "exam" && m.questions && m.questions.length);
  const lines = [];
  lines.push(`Past papers analysed: ${exams.length}`);
  if (style.minutes) lines.push(`Duration: ${style.minutes} minutes`);
  if (style.marks) lines.push(`Total marks: about ${style.marks}`);
  if (style.questions) lines.push(`Questions per paper: about ${style.questions}`);
  const types = {};
  for (const m of exams) for (const q of m.questions) types[q.type] = (types[q.type] || 0) + 1;
  const typeLine = Object.entries(types).filter(([k]) => k !== "other").sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k} ${n}`).join(", ");
  if (typeLine) lines.push(`Question formats seen: ${typeLine}`);
  for (const m of exams) {
    const st = m.examStyle;
    if (!st) continue;
    for (const [label, v] of [["Formats", st.formats_summary], ["Phrasing", st.phrasing], ["Theory vs practice", st.theory_vs_practice], ["Difficulty", st.difficulty]]) if (v) lines.push(`${label} (${m.name}): ${v}`);
    if (st.recurring_concepts && st.recurring_concepts.length) lines.push(`Recurring concepts (${m.name}): ${st.recurring_concepts.join(", ")}`);
    if (st.calculation_methods && st.calculation_methods.length) lines.push(`Calculation methods (${m.name}): ${st.calculation_methods.join(", ")}`);
  }
  const marks = exams.flatMap((m) => m.questions.map((q) => q.marks).filter(Boolean));
  if (marks.length) lines.push(`Marks per question range from ${Math.min(...marks)} to ${Math.max(...marks)}`);
  return lines.join("\n");
}

function mockDefaults(subject) {
  const style = examStyleOf(subject, state);
  const minutes = (subject.examFormat && subject.examFormat.minutes) || style.minutes || 90;
  return {
    minutes,
    marks: (subject.examFormat && subject.examFormat.marks) || style.marks || 0,
    // Within the form's 3–40 range, or the form can't be submitted.
    questions: Math.max(3, Math.min(40, style.questions || Math.max(5, Math.min(15, Math.round(minutes / 12))))),
    papers: style.papers,
  };
}

/* ---------- Setup and generation ---------- */

function openMockSetup(subjectId, task = null) {
  const subject = subjectById(subjectId);
  if (!subject) return;
  const d = mockDefaults(subject);
  const picked = selectedIds(subject);
  const open = (state.mocks || []).filter((m) => m.subjectId === subject.id && m.status !== "done");
  formEl.innerHTML = `<form data-form="mock-setup" data-subject="${subject.id}" data-task="${task ? esc(task.key) : ""}" class="mock-setup">
    <header class="session-head"><div><div class="task-meta"><span class="chip chip-mock">Mock exam</span><span>${esc(subject.name)}</span></div><h2 id="form-title">Generate a mock exam</h2></div><button type="button" class="btn-delete" data-action="close-form" aria-label="Close">✕</button></header>
    ${open.length ? `<div class="notice"><span>You have ${plural(open.length, "unfinished mock exam")}. <button type="button" class="btn-text" data-action="mock-resume" data-id="${open[0].id}">Continue “${esc(open[0].title)}”</button></span></div>` : ""}
    <p class="small">${d.papers
      ? `Realm writes a new paper in the style of your ${plural(d.papers, "past exam")}: the same kind of questions, mark distribution and difficulty, with new numbers and scenarios. Frequently examined topics and your weaker topics get more weight.`
      : "No past exams uploaded yet, so the paper is modelled on your syllabus and learning goals. Upload past exams under Materials to match your lecturer's style."}
      It's practice: no one can predict the actual questions of your exam.</p>
    <div class="field-row">
      <label class="field"><span>Time limit (min)</span><input type="number" name="minutes" min="10" max="360" step="5" value="${d.minutes}" required /></label>
      <label class="field"><span>Questions (about)</span><input type="number" name="questions" min="3" max="40" value="${d.questions}" required /></label>
      <label class="field"><span>Total marks (optional)</span><input type="number" name="marks" min="0" max="500" value="${d.marks || ""}" /></label>
    </div>
    <fieldset class="field-set"><legend class="small">Topics</legend>
      <label class="check-row"><input type="radio" class="pick pick-radio" name="coverage" value="all" checked /> <span>Whole syllabus (${plural(subject.topics.length, "topic")})</span></label>
      <label class="check-row"><input type="radio" class="pick pick-radio" name="coverage" value="selected" ${picked.size ? "" : "disabled"} /> <span>Only the topics selected in the syllabus${picked.size ? ` (${picked.size})` : " (none selected)"}</span></label>
    </fieldset>
    <p class="small muted">Generating takes a minute or two and costs roughly US$0.30–1.00 on your Anthropic account; marking costs about the same.</p>
    <div class="row"><button type="submit">Generate mock exam</button><button type="button" class="btn-ghost" data-action="mock-quick" data-subject="${subject.id}" data-task="${task ? esc(task.key) : ""}">Past-exam questions instead (no AI)</button></div>
  </form>`;
  formEl.showModal();
}

async function generateMock(form) {
  const subject = subjectById(form.dataset.subject);
  if (!subject) return;
  const fd = new FormData(form);
  const minutes = Math.max(10, Number(fd.get("minutes")) || 90);
  const questions = Math.max(3, Number(fd.get("questions")) || 8);
  const marks = Number(fd.get("marks")) || 0;
  const picked = selectedIds(subject);
  const topics = (fd.get("coverage") === "selected" && picked.size ? subject.topics.filter((t) => picked.has(t.id)) : subject.topics).filter((t) => t.relevance !== "supplementary");
  if (!topics.length) {
    toast("Add topics to the syllabus first.");
    return;
  }
  const btn = form.querySelector('button[type="submit"]');
  const controller = new AbortController();
  btn.disabled = true;
  btn.insertAdjacentHTML("afterend", `<div class="ai-loading" role="status" id="mock-progress"><span class="spinner" aria-hidden="true"></span><span>Writing your mock exam from your past papers and documents…</span><button type="button" class="btn-text" id="mock-cancel">Cancel</button></div>`);
  document.getElementById("mock-cancel").onclick = () => controller.abort();
  try {
    const weighted = topics
      .map((t) => {
        const p = stageProgress(t);
        return { t, weight: Math.round((1 + Math.min(4, hitsOf(t.id).count) + (knowledgeGap(t) ? 1 : 0) + (1 - p.master)) * 10) / 10 };
      })
      .sort((a, b) => b.weight - a.weight);
    const materials = await materialContext(subject, weighted.slice(0, 8).map((x) => x.t), { limit: 80000 });
    const pastQuestions = state.materials
      .filter((m) => m.subjectId === subject.id && m.kind === "exam" && m.questions)
      .flatMap((m) => m.questions.map((q) => `${q.marks ? `[${q.marks} marks] ` : ""}${q.text.slice(0, 500)}`))
      .slice(0, 40);
    const paper = await realmAI.mockExam(
      {
        subject: subject.name,
        profile: examProfileText(subject),
        pastQuestions,
        topics: weighted.map(({ t, weight }) => ({ id: t.id, title: t.title, weight, objectives: t.objectives.map((o) => ({ id: o.id, text: o.text })) })),
        materials,
        minutes,
        questions,
        marks,
      },
      controller.signal
    );
    if (!paper.sections.length) throw new Error("The mock exam came back empty. Try again.");
    paper.minutes = minutes;
    const id = uid();
    const record = { id, subjectId: subject.id, paper, answers: {}, marks: null, startedAt: null, sources: materials.map((m) => m.label) };
    await vault.set(`mock:${id}`, record);
    state.mocks.push({ id, subjectId: subject.id, title: paper.title, created: todayStr(), minutes, totalMarks: paper.totalMarks, questions: paper.sections.reduce((n, s) => n + s.questions.length, 0), status: "ready", taskKey: form.dataset.task || null, pastPapers: pastQuestions.length > 0 });
    persist();
    formEl.close();
    render();
    takeMock(id);
  } catch (err) {
    const prog = document.getElementById("mock-progress");
    if (prog) prog.remove();
    btn.disabled = false;
    if (!err.cancelled) toast(err.message);
  }
}

/* ---------- Sitting the exam ---------- */

async function takeMock(id) {
  const summary = state.mocks.find((m) => m.id === id);
  const rec = await vault.get(`mock:${id}`).catch(() => null);
  const subject = summary && subjectById(summary.subjectId);
  if (!rec || !subject) {
    toast("This mock exam isn't stored on this device any more.");
    return;
  }
  if (!rec.startedAt) {
    rec.startedAt = Date.now();
    summary.status = "in-progress";
    await vault.set(`mock:${id}`, rec);
    persist();
  }
  if (sessionEl.open) closeSession();
  const items = rec.paper.sections.flatMap((s) => s.questions);
  ui.session = {
    mock: rec,
    summary,
    subject,
    topics: subject.topics,
    items,
    task: { key: summary.taskKey || `mock-ai:${id}`, type: "mock", subjectId: subject.id, minutes: rec.paper.minutes, title: rec.paper.title },
    startedAt: rec.startedAt,
    step: rec.marks ? "results" : "exam",
    answers: rec.answers || {},
    marking: null,
    markError: "",
    controllers: new Set(),
    grades: [],
  };
  renderMock();
  if (!sessionEl.open) sessionEl.showModal();
  clearInterval(startSession.timer);
  startSession.timer = setInterval(updateTimer, 1000);
  updateTimer();
}

function saveMockAnswers(s) {
  if (!s || !s.mock) return Promise.resolve();
  s.mock.answers = s.answers;
  return vault.set(`mock:${s.mock.id}`, s.mock).catch(() => {});
}

function mockQuestionHtml(s, q) {
  const a = s.answers[q.id] || {};
  const mark = s.mock.marks && s.mock.marks[q.id];
  const locked = !!mark || !!s.marking;
  const topic = q.topicId && s.subject.topics.find((t) => t.id === q.topicId);
  let input;
  if (CHOICE_FORMATS.includes(q.format)) {
    input = `<div class="options">${q.options.map((o, k) => `<label class="option${mark ? (k === q.correct ? " is-right" : String(a.choice) === String(k) ? " is-wrong" : "") : ""}"><input type="radio" class="pick pick-radio" name="m-${q.id}" value="${k}" data-mock-q="${q.id}" ${String(a.choice) === String(k) ? "checked" : ""} ${locked ? "disabled" : ""} /><span>${esc(o)}</span></label>`).join("")}</div>`;
  } else {
    input = `<textarea rows="${q.marks >= 6 ? 8 : 4}" data-mock-q="${q.id}" class="${q.format === "code" ? "mono" : ""}" aria-label="Your answer to question ${esc(q.number)}" ${locked ? "readonly" : ""}>${esc(a.text || "")}</textarea>
      <div class="attach">${a.image ? `<figure class="attach-preview"><img src="${a.image.dataUrl}" alt="Your working" /><figcaption class="small">${esc(a.image.name || "Photo")}${locked ? "" : ` · <button type="button" class="btn-text" data-action="mock-remove-image" data-id="${q.id}">Remove</button>`}</figcaption></figure>` : locked ? "" : `<label class="btn-ghost btn-small button-like attach-btn">Add a photo of your working<input type="file" accept="image/*" data-change="mock-image" data-id="${q.id}" hidden /></label>`}</div>`;
  }
  return `<li class="quiz-item${mark ? ` is-marked mk-${mark.result}` : ""}">
    <p class="small muted">Question ${esc(q.number)} · ${plural(q.marks, "mark")}${topic && mark ? ` · ${esc(topic.title)}` : ""}</p>
    <p class="q">${esc(q.text)}</p>
    ${input}
    ${mark ? `${itemFeedbackHtml({ marks: q.marks }, mark)}${q.scheme.length ? `<details class="fb-read"><summary class="small">Mark scheme</summary>${fbList(q.scheme)}</details>` : ""}` : ""}
  </li>`;
}

function mockResultsHtml(s) {
  const r = s.mock.result;
  const pct = r.total ? Math.round((r.got / r.total) * 100) : 0;
  const rows = Object.entries(r.byTopic)
    .map(([id, v]) => ({ t: s.subject.topics.find((x) => x.id === id), ...v }))
    .filter((x) => x.t)
    .sort((a, b) => a.got / a.max - b.got / b.max);
  const weak = rows.filter((x) => x.got / x.max < 0.6);
  return `<section class="mock-result">
    <p class="score"><strong>${r.got} / ${r.total}</strong> marks · ${pct}%</p>
    ${r.overall ? `<p>${esc(r.overall)}</p>` : ""}
    <h3>Performance by topic</h3>
    <table class="topic-table"><thead><tr><th>Topic</th><th>Marks</th><th>%</th></tr></thead><tbody>${rows.map((x) => `<tr class="${x.got / x.max < 0.6 ? "is-weak" : ""}"><td>${esc(x.t.title)}</td><td>${x.got}/${x.max}</td><td><span class="mini-bar"><i style="width:${Math.round((x.got / x.max) * 100)}%"></i></span> ${Math.round((x.got / x.max) * 100)}%</td></tr>`).join("")}</tbody></table>
    ${r.gaps.length ? `<h3>Knowledge gaps</h3><ul class="points">${r.gaps.map((g) => `<li>${esc(g)}</li>`).join("")}</ul>` : ""}
    <div class="method-note"><h4>Recommendations</h4>
      ${weak.length ? `<p>Revise these before your next mock; they now come back sooner in your plan:</p><ul>${weak.map((x) => `<li>${esc(x.t.title)} (${Math.round((x.got / x.max) * 100)}%) <button type="button" class="btn-text" data-action="mock-practise" data-subject="${s.subject.id}" data-ids="${x.t.id}">Practise now →</button></li>`).join("")}</ul>` : `<p>No topic below 60%. Keep your spaced reviews going and try another mock closer to the exam.</p>`}
      <p class="small muted">Mock results count towards the MASTER stage of each topic. They show how you'd do on a paper like this one, not what the real exam will ask.</p>
    </div>
  </section>`;
}

function renderMock() {
  const s = ui.session;
  if (!s || !s.mock) return;
  const p = s.mock.paper;
  const answered = s.items.filter((q) => {
    const a = s.answers[q.id] || {};
    return (a.text || "").trim() || a.image || (a.choice != null && a.choice !== "");
  }).length;
  let body;
  if (s.step === "results") {
    body = `${mockResultsHtml(s)}<h3>Your paper, marked</h3>${p.sections.map((sec) => `${sec.title ? `<h4 class="mock-section">${esc(sec.title)}</h4>` : ""}<ol class="quiz">${sec.questions.map((q) => mockQuestionHtml(s, q)).join("")}</ol>`).join("")}
      <div class="session-actions"><button data-action="mock-done" data-autofocus>Done</button></div>`;
  } else {
    body = `${p.instructions ? `<div class="mock-rubric">${richText(p.instructions)}</div>` : ""}
      ${p.coverage ? `<p class="small muted">${esc(p.coverage)}</p>` : ""}
      ${p.sections.map((sec) => `${sec.title ? `<h4 class="mock-section">${esc(sec.title)}</h4>` : ""}<ol class="quiz">${sec.questions.map((q) => mockQuestionHtml(s, q)).join("")}</ol>`).join("")}
      ${s.markError ? `<div class="notice notice-warn" role="alert"><span>${esc(s.markError)}</span></div>` : ""}
      ${s.marking
        ? `<div class="ai-loading" role="status"><span class="spinner" aria-hidden="true"></span><span id="mock-mark-status">Marking your paper…</span><button type="button" class="btn-text" data-action="mock-cancel-marking">Cancel</button></div>`
        : `<div class="session-actions"><button data-action="mock-submit">Hand in for marking</button><span class="small muted">${answered} of ${s.items.length} answered · answers are saved as you type</span></div>`}`;
  }
  const scroll = sessionEl.scrollTop;
  sessionEl.innerHTML = `<header class="session-head">
      <div>
        <div class="task-meta"><span class="chip chip-mock">Mock exam</span><span class="stage-chip stage-master">Master</span><span>${esc(s.subject.name)}</span></div>
        <h2 id="session-title">${esc(p.title)}</h2>
        <p class="small muted">${p.minutes} minutes · ${plural(p.totalMarks, "mark")} · ${plural(s.items.length, "question")}</p>
      </div>
      <div class="session-side">
        ${s.step === "results" ? "" : `<span class="timer" id="session-timer" aria-label="Time left"></span>`}
        <button class="btn-delete" data-action="mock-close" aria-label="Close mock exam">✕</button>
      </div>
    </header>
    <div class="session-body">${body}</div>`;
  sessionEl.scrollTop = scroll;
  updateTimer();
}

/* ---------- Marking ---------- */

async function markMock() {
  const s = ui.session;
  if (!s || !s.mock || s.marking) return;
  const unanswered = s.items.length - s.items.filter((q) => {
    const a = s.answers[q.id] || {};
    return (a.text || "").trim() || a.image || (a.choice != null && a.choice !== "");
  }).length;
  if (unanswered && !confirm(`${plural(unanswered, "question")} unanswered. Hand in anyway? Unanswered questions get 0 marks.`)) return;
  await saveMockAnswers(s);
  const marks = { ...(s.mock.marks || {}) };
  const open = [];
  for (const q of s.items) {
    const a = s.answers[q.id] || {};
    const item = { marks: q.marks, options: q.options, correct: q.correct, answer: q.answer, format: q.format };
    if (CHOICE_FORMATS.includes(q.format)) marks[q.id] = autoMark(item, a.choice);
    else if (!(a.text || "").trim() && !a.image) marks[q.id] = { score: 0, marksAwarded: 0, result: "incorrect", feedback: "Not answered.", did_well: [], mistakes: [], working_note: "", model_solution: q.answer, gaps: [], mode: "auto" };
    else if (!marks[q.id]) open.push(q);
  }
  const c = new AbortController();
  s.controllers.add(c);
  s.marking = c;
  s.markError = "";
  renderMock();
  try {
    const materials = await materialContext(s.subject, [...new Set(open.map((q) => q.topicId).filter(Boolean))].map((id) => s.subject.topics.find((t) => t.id === id)).filter(Boolean).slice(0, 6), { limit: 50000 });
    for (let i = 0; i < open.length; i += 8) {
      const batch = open.slice(i, i + 8);
      const status = document.getElementById("mock-mark-status");
      if (status) status.textContent = open.length > 8 ? `Marking questions ${i + 1}–${Math.min(open.length, i + 8)} of ${open.length}…` : "Marking your paper…";
      const res = await realmAI.mark(
        {
          subject: s.subject.name,
          exam: true,
          materials,
          items: batch.map((q) => ({ question: q.text, format: q.format, model_answer: q.answer, marking_guide: q.scheme, marks: q.marks, answer: (s.answers[q.id] || {}).text || "", image: (s.answers[q.id] || {}).image })),
        },
        c.signal
      );
      batch.forEach((q, k) => (marks[q.id] = { ...res.results[k], mode: "ai" }));
      if (res.overall) s.overall = res.overall;
      s.mock.marks = marks; // keep partial progress if a later batch fails
      await vault.set(`mock:${s.mock.id}`, s.mock).catch(() => {});
    }
    await finishMock(s, marks);
  } catch (err) {
    if (err.cancelled) return;
    s.markError = `${err.message} Your answers are saved; hand in again to finish marking.`;
  } finally {
    s.marking = null;
    if (ui.session === s) renderMock();
  }
}

async function finishMock(s, marks) {
  const subject = s.subject;
  const byTopic = {};
  const gaps = new Set();
  let got = 0;
  let total = 0;
  const marked = [];
  for (const q of s.items) {
    const m = marks[q.id];
    if (!m) continue;
    got += m.marksAwarded;
    total += q.marks;
    for (const g of m.gaps || []) gaps.add(g);
    if (q.topicId) {
      const e = (byTopic[q.topicId] = byTopic[q.topicId] || { got: 0, max: 0 });
      e.got += m.marksAwarded;
      e.max += q.marks;
      const topic = subject.topics.find((t) => t.id === q.topicId);
      const objectiveId = (q.objectiveIds || []).find((id) => topic && topic.objectives.some((o) => o.id === id)) || (topic && (objectivesFor(topic, "master")[0] || {}).id) || null;
      marked.push({ item: { topicId: q.topicId, objectiveId, question: q.text, answer: q.answer, stage: "master" }, mark: m });
    }
  }
  s.mock.marks = marks;
  s.mock.result = { got, total, byTopic, gaps: [...gaps].slice(0, 10), overall: s.overall || "", date: todayStr() };
  await vault.set(`mock:${s.mock.id}`, s.mock).catch(() => {});

  // Evidence for the MASTER stage, knowledge gaps, missed questions.
  await applyAssessment(subject, marked);
  // Spaced repetition: weak topics come back sooner.
  const today = todayStr();
  for (const [id, v] of Object.entries(byTopic)) {
    const t = subject.topics.find((x) => x.id === id);
    if (!t || t.status === "new") continue;
    const g = scoreToGrade((100 * v.got) / v.max);
    if (g <= 2 || (t.srs.due && daysBetween(today, t.srs.due) <= 2)) applyReview(t, g, today, subject.examDate);
  }
  Object.assign(s.summary, { status: "done", date: today, score: got, totalMarks: total, pct: total ? Math.round((100 * got) / total) : 0, byTopic });
  const grades = s.items.filter((q) => marks[q.id]).map((q) => scoreToGrade(marks[q.id].score));
  logTask(s.task, grades.length ? grades.reduce((a, b) => a + b, 0) / grades.length : null, { startedAt: s.startedAt, topic: null });
  const entry = state.log[state.log.length - 1];
  entry.mockId = s.mock.id;
  s.step = "results";
  commit();
}

/* ---------- Events ---------- */

Object.assign(forms, {
  "mock-setup": (form) => generateMock(form),
});

Object.assign(actions, {
  "mock-generate": (el) => (realmAI.enabled() ? openMockSetup(el.dataset.subject) : toast("Mock exams are written by AI. Add your Anthropic API key in Settings → AI.")),
  "mock-quick": (el) => {
    formEl.close();
    const subject = subjectById(el.dataset.subject);
    const planned = el.dataset.task && plan.tasks.find((t) => t.key === el.dataset.task);
    startSession({ ...(planned || { key: `mock:${subject.id}`, type: "mock", subjectId: subject.id, minutes: mockDefaults(subject).minutes }), quick: true });
  },
  "mock-resume": (el) => {
    formEl.close();
    takeMock(el.dataset.id);
  },
  "mock-open": (el) => takeMock(el.dataset.id),
  "mock-delete": async (el) => {
    const m = state.mocks.find((x) => x.id === el.dataset.id);
    if (!m || !confirm(`Delete “${m.title}”${m.status === "done" ? " and its results" : ""}? Progress it already counted towards stays.`)) return;
    state.mocks = state.mocks.filter((x) => x.id !== m.id);
    await vault.del(`mock:${m.id}`).catch(() => {});
    commit();
  },
  "mock-submit": () => markMock(),
  "mock-cancel-marking": () => {
    const s = ui.session;
    if (s && s.marking) s.marking.abort();
    s.marking = null;
    s.markError = "Marking cancelled. Your answers are saved.";
    renderMock();
  },
  "mock-close": async () => {
    const s = ui.session;
    if (s && s.step === "exam" && !s.marking) toast("Mock exam saved. Continue it any time from the subject's Mock exams.");
    await saveMockAnswers(s);
    closeSession();
    render();
  },
  "mock-done": () => {
    closeSession();
    render();
  },
  "mock-practise": (el) => {
    closeSession();
    startTopicPractice(el.dataset.subject, el.dataset.ids.split(","));
  },
  "mock-remove-image": (el) => {
    const s = ui.session;
    if (s.answers[el.dataset.id]) s.answers[el.dataset.id].image = null;
    saveMockAnswers(s);
    renderMock();
  },
});

Object.assign(changes, {
  "mock-image": async (el) => {
    const file = el.files[0];
    el.value = "";
    const s = ui.session;
    if (!file || !s || !s.mock) return;
    try {
      const img = await prepareImage(file);
      s.answers[el.dataset.id] = { ...(s.answers[el.dataset.id] || {}), image: img };
      await saveMockAnswers(s);
    } catch (err) {
      toast(err.message);
    }
    renderMock();
  },
});

// Autosave answers while sitting the exam.
sessionEl.addEventListener("input", (e) => {
  const s = ui.session;
  const id = e.target.dataset && e.target.dataset.mockQ;
  if (!s || !s.mock || !id) return;
  const a = (s.answers[id] = s.answers[id] || {});
  if (e.target.type === "radio") a.choice = e.target.value;
  else a.text = e.target.value;
  clearTimeout(saveMockAnswers.timer);
  saveMockAnswers.timer = setTimeout(() => saveMockAnswers(s), 600);
});

/* The subject's mock exams, shown in its syllabus panel. */
function mockPanel(s) {
  const mocks = (state.mocks || []).filter((m) => m.subjectId === s.id).sort((a, b) => (a.created < b.created ? 1 : -1));
  const d = mockDefaults(s);
  return `<section class="mock-panel">
    <div class="section-head"><h3>Mock exams</h3>
      <div class="row">
        ${s.topics.length ? `<button type="button" class="btn-small" data-action="mock-generate" data-subject="${s.id}">Generate mock exam</button>` : ""}
      </div>
    </div>
    <p class="small">${d.papers ? `Modelled on ${plural(d.papers, "past exam")}: ${d.minutes} min${d.marks ? `, about ${d.marks} marks` : ""}.` : "Upload past exams to model mocks on your lecturer's style; until then they follow your syllabus."}${realmAI.enabled() ? "" : " Generating and marking mocks needs AI (Settings → AI)."}</p>
    ${mocks.length ? `<ul class="mock-list">${mocks.map((m) => `<li class="mock-row">
      <div><strong>${esc(m.title)}</strong><div class="small muted">${fmtShort(m.created)} · ${m.minutes} min · ${plural(m.totalMarks, "mark")}${m.status === "done" ? "" : m.status === "in-progress" ? " · in progress" : " · not started"}</div></div>
      ${m.status === "done" ? `<span class="mock-score">${m.pct}%</span>` : ""}
      <div class="row"><button type="button" class="btn-ghost btn-small" data-action="mock-open" data-id="${m.id}">${m.status === "done" ? "Review" : "Continue"}</button><button type="button" class="btn-delete" data-action="mock-delete" data-id="${m.id}" aria-label="Delete ${esc(m.title)}">✕</button></div>
    </li>`).join("")}</ul>` : ""}
  </section>`;
}
