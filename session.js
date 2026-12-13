/* Realm — study sessions.
 *
 * Every session follows its learning stage:
 *   learn     (LEARN)     goals → study the content → assessment → results
 *   exercise  (PRACTISE)  goals → worked example → independent exercises → results
 *   review /  (MASTER)    goals → recall from memory → assessment → results
 *   final
 *   practice  (mixed / hand-picked topics)  assessment → results
 *   mock      without AI: past-exam questions under a timer (with AI: mock.js)
 *
 * With AI on, the study content is written from the student's documents and
 * the assessment is written for the session's objectives and marked by Claude
 * ("ai" mode). Without AI, the session uses the topic's key points, sources
 * and questions, and the student marks each answer ("self" mode, with an
 * optional "Check my answer" per question when AI is available).
 * Results always feed the same evidence → objectives → stage → plan chain.
 */

const STEP_NAMES = { goals: "Goals", study: "Learn", example: "Worked example", recall: "Recall", test: "Assessment", rate: "Results", summary: "Results" };
const SELF_MARKS = [
  [0, "Didn't know it"],
  [40, "Partly"],
  [75, "Mostly"],
  [100, "Fully"],
];
const scoreToGrade = (score) => (score >= 85 ? 4 : score >= 65 ? 3 : score >= 35 ? 2 : 1);

/* ---------- Start / close ---------- */

function sessionStage(task) {
  return task.stage || TASK_STAGE[task.type] || "practise";
}

function startSession(task) {
  const subject = subjectById(task.subjectId);
  if (!subject) return;
  const topic = task.topicId ? subject.topics.find((t) => t.id === task.topicId) : null;
  if (task.topicId && !topic) return;
  if (task.type === "mock" && realmAI.enabled() && !task.quick) {
    openMockSetup(subject.id, task);
    return;
  }
  const stage = sessionStage(task);
  const topics = topic ? [topic] : task.topicIds ? subject.topics.filter((t) => task.topicIds.includes(t.id)) : mixedPracticeTopics(subject);
  const steps =
    task.type === "learn" ? ["goals", "study", "test", "rate"]
    : task.type === "exercise" ? ["goals", "example", "test", "rate"]
    : task.type === "review" || task.type === "final" ? ["goals", "recall", "test", "rate"]
    : ["test", "summary"];
  const s = {
    task, subject, topic, topics, stage, steps, step: steps[0],
    startedAt: Date.now(),
    // self-marked flow (one question at a time)
    cards: [], idx: 0, revealed: false, grades: [], recall: "", recallShown: false,
    answer: "", image: null, feedback: null, checking: null, aiError: "", checked: [],
    // AI flow
    mode: "self", answers: {}, marks: {}, quizState: "idle", quizError: "", marking: null, markError: "",
    lesson: null, lessonState: "idle", lessonError: "",
    marked: [], results: null, controllers: new Set(),
  };
  ui.session = s;
  if (!realmAI.enabled() || task.type === "mock") useLocalQuiz(s);
  if (topic && realmAI.enabled()) refineObjectives(s);
  if (s.step === "test" && realmAI.enabled() && task.type !== "mock") prepareQuiz(s);
  renderSession();
  if (!sessionEl.open) sessionEl.showModal();
  const focus = sessionEl.querySelector("[data-autofocus]");
  if (focus) focus.focus();
  clearInterval(startSession.timer);
  startSession.timer = setInterval(updateTimer, 1000);
  updateTimer();
}

/* Weekly mixed practice: the studied topics that need it most (max 6). */
function mixedPracticeTopics(subject) {
  const today = todayStr();
  const started = subject.topics.filter((t) => t.status !== "new");
  const pool = started.length >= 2 ? started : subject.topics;
  return pool
    .slice()
    .sort((a, b) => topicPriority(b, today, subject.examDate, hitsOf(b.id).count) - topicPriority(a, today, subject.examDate, hitsOf(a.id).count))
    .slice(0, 6);
}

function useLocalQuiz(s) {
  const { task, subject, topic } = s;
  s.mode = "self";
  if (topic) s.cards = localQuiz(subject, [topic], s.stage, task.type === "final" ? 3 : 4);
  else if (task.topicIds) s.cards = localQuiz(subject, s.topics, "practise", 12);
  else s.cards = practiceQuestions(subject, task.type === "mock" ? 15 : 8, task.type === "mock").map((x) => ({ ...x, id: uid(), format: "self", stage: s.stage }));
  s.quizState = "ready";
}

function closeSession() {
  clearInterval(startSession.timer);
  const s = ui.session;
  if (s) {
    if (s.checking) s.checking.abort();
    if (s.controllers) for (const c of s.controllers) c.abort();
    if (s.mock) saveMockAnswers(s); // mock exams autosave, so closing keeps them resumable
  }
  ui.session = null;
  if (sessionEl.open) sessionEl.close();
}

function track(s, controller) {
  s.controllers.add(controller);
  return controller;
}

/* ---------- AI preparation (runs in the background while the student works) ---------- */

/* Replace auto-derived objectives with ones Claude writes from the material (once per topic). */
async function refineObjectives(s) {
  const topic = s.topic;
  if (topic.objectives.some((o) => o.origin === "ai" || o.origin === "user")) return;
  const c = track(s, new AbortController());
  try {
    const materials = await materialContext(s.subject, topic, { limit: 60000 });
    const list = await realmAI.objectives(
      { subject: s.subject.name, subjectType: subjectProfile(s.subject).label, topic: topic.title, keyPoints: topic.keyPoints.slice(0, 15), materials, cacheKey: `objectives:${topic.id}` },
      c.signal
    );
    if (list.length >= 3 && ui.session === s) {
      replaceObjectives(topic, list, "ai");
      persist();
      if (s.step === "goals") renderSession();
    }
  } catch (err) {
    if (!err.cancelled) console.warn("Objectives stay auto-generated:", err.message);
  }
}

async function prepareLesson(s, stage) {
  if (s.lessonState !== "idle") return;
  s.lessonState = "loading";
  const c = track(s, new AbortController());
  s.lessonCtl = c;
  const topic = s.topic;
  const profile = subjectProfile(s.subject);
  try {
    const materials = await materialContext(s.subject, topic);
    const objectives = objectivesFor(topic, stage);
    const hash = objectives.map((o) => o.id).join(",") + "|" + topic.keyPoints.length + "|" + topic.sources.length;
    s.lesson = await realmAI.lesson(
      {
        subject: s.subject.name,
        subjectType: profile.label,
        topic: topic.title,
        chapter: (s.subject.chapters.find((ch) => ch.id === topic.chapterId) || {}).title,
        keyPoints: topic.keyPoints.slice(0, 20),
        materials,
        stage,
        methodLabel: profile.label,
        stageMethod: profile.stages[stage],
        objectives,
        cacheKey: `lesson:${topic.id}:${stage}:${hash}`,
      },
      c.signal
    );
    s.lessonSources = materials.map((m) => m.label);
    s.lessonState = "ready";
  } catch (err) {
    if (err.cancelled) return;
    s.lessonState = "error";
    s.lessonError = err.message;
  }
  if (ui.session === s && (s.step === "study" || s.step === "example")) renderSession();
}

async function prepareQuiz(s) {
  if (s.quizState !== "idle" || s.mode === "self" && s.cards.length) return;
  s.quizState = "loading";
  const c = track(s, new AbortController());
  try {
    const focus = s.task.topicIds ? s.topics.flatMap((t) => state.subSelection[t.id] || []) : [];
    const materials = await materialContext(s.subject, s.topics.slice(0, 6), { focus });
    s.quizSources = materials.map((m) => m.label);
    s.materials = materials;
    const stage = s.topic ? s.stage : "mixed";
    const items = await aiQuiz(s.subject, s.topic ? [s.topic] : s.topics, stage, { materials, focus, signal: c.signal, count: s.topic ? undefined : 8 });
    if (!items.length) throw new Error("No questions came back.");
    s.cards = items;
    s.mode = "ai";
    s.quizState = "ready";
  } catch (err) {
    if (err.cancelled) return;
    s.quizState = "error";
    s.quizError = err.message;
  }
  if (ui.session === s && s.step === "test") renderSession();
}

/* ---------- Rendering ---------- */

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
  const at = s.steps.indexOf(s.step);
  return `<ol class="steps-bar">${s.steps.map((st, i) => `<li class="${i < at ? "is-done" : i === at ? "is-current" : ""}" ${i === at ? 'aria-current="step"' : ""}>${STEP_NAMES[st]}</li>`).join("")}</ol>`;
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

/* Plain text with paragraphs and "- " bullet lines -> HTML. */
function richText(text) {
  const blocks = String(text || "").trim().split(/\n\s*\n/);
  return blocks
    .map((b) => {
      const lines = b.split("\n").map((l) => l.trim()).filter(Boolean);
      if (lines.length && lines.every((l) => /^[-•*]\s+/.test(l))) return `<ul>${lines.map((l) => `<li>${esc(l.replace(/^[-•*]\s+/, ""))}</li>`).join("")}</ul>`;
      return `<p>${lines.map(esc).join("<br>")}</p>`;
    })
    .join("");
}

function objectivesHtml(topic, stage, { withState = true } = {}) {
  const list = objectivesFor(topic, stage);
  const groups = OBJECTIVE_KINDS.filter((k) => KIND_STAGE[k] === stage)
    .map((k) => [k, list.filter((o) => o.kind === k)])
    .filter(([, xs]) => xs.length);
  return groups
    .map(
      ([kind, xs]) => `<div class="goal-group"><h4>${KIND_LABEL_OBJ[kind]}</h4><ul class="goal-list">${xs
        .map((o) => {
          const st = objectiveState(o);
          return `<li class="goal goal-${st}">${withState ? `<span class="goal-mark" aria-label="${st}"></span>` : ""}<span>${esc(o.text)}</span>${withState && st !== "untested" ? `<span class="small muted">${Math.round(objectiveScore(o).score * 100)}%</span>` : ""}</li>`;
        })
        .join("")}</ul></div>`
    )
    .join("");
}

function stageBars(topic) {
  const p = stageProgress(topic);
  return `<div class="stage-bars" role="group" aria-label="Progress by stage">${STAGES.map(
    (st) => `<div class="stage-bar${topic.stage === st ? " is-current" : ""}${STAGES.indexOf(st) < STAGES.indexOf(topic.stage) ? " is-passed" : ""}">
      <span class="stage-name">${STAGE_LABEL[st]}</span>
      <span class="stage-track" role="progressbar" aria-label="${STAGE_LABEL[st]}" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.round(p[st] * 100)}"><i style="width:${Math.round(p[st] * 100)}%"></i></span>
      <span class="stage-pct">${Math.round(p[st] * 100)}%</span>
    </div>`
  ).join("")}</div>`;
}

function goalsStep(s) {
  const { topic, subject, stage, task } = s;
  const profile = subjectProfile(subject);
  const est = topicEstimate(topic, subject, { pace: personalPace(state).factor, hits: hitsOf(topic.id).count });
  const refining = realmAI.enabled() && !topic.objectives.some((o) => o.origin === "ai" || o.origin === "user");
  const weak = weakestObjectives(topic, stage);
  return `<p class="stage-intro"><span class="stage-chip stage-${stage}">${STAGE_LABEL[stage]}</span> ${esc(STAGE_GOAL[stage])}. About ${task.minutes} min${est.remaining[stage] ? ` · ${fmtHours(est.remaining[stage])} of ${STAGE_LABEL[stage].toLowerCase()} left for this topic` : ""}.</p>
    <h3>By the end of this session you should be able to</h3>
    ${objectivesHtml(topic, stage)}
    ${refining ? `<p class="small muted ai-note"><span class="spinner" aria-hidden="true"></span>Realm is writing goals from your documents; they'll appear here.</p>` : ""}
    ${weak.length ? `<p class="small">Focus on what you haven't achieved yet: <strong>${weak.map((o) => esc(o.text)).join("; ")}</strong>.</p>` : ""}
    <div class="method-note"><h4>How you'll study it</h4><p>${esc(profile.stages[stage])}</p><p class="small muted">${esc(profile.label)} method · ${esc(profile.reason)}</p></div>
    ${stageBars(topic)}
    <div class="session-actions"><button data-action="sess-begin" data-autofocus>Start</button></div>`;
}

function lessonHtml(lesson, sources) {
  return `<article class="lesson">
    ${lesson.overview ? `<p class="lesson-lede">${esc(lesson.overview)}</p>` : ""}
    ${lesson.sections.map((x) => `<section><h3>${esc(x.heading)}</h3>${richText(x.body)}</section>`).join("")}
    ${lesson.key_terms.length ? `<section><h3>Key terms</h3><dl class="terms">${lesson.key_terms.map((k) => `<dt>${esc(k.term)}</dt><dd>${esc(k.definition)}</dd>`).join("")}</dl></section>` : ""}
    ${lesson.formulas.length ? `<section><h3>Formulas</h3><ul class="formula-list">${lesson.formulas.map((f) => `<li><code>${esc(f.formula)}</code><span>${esc(f.meaning)}</span>${f.when_to_use ? `<span class="small muted">Use it when: ${esc(f.when_to_use)}</span>` : ""}</li>`).join("")}</ul></section>` : ""}
    ${lesson.worked_examples.map((w) => `<section class="worked"><h3>${esc(w.title || "Worked example")}</h3>${richText(w.problem)}<ol>${w.steps.map((st) => `<li>${esc(st)}</li>`).join("")}</ol>${w.answer ? `<p class="worked-answer"><span>Answer</span>${esc(w.answer)}</p>` : ""}</section>`).join("")}
    ${lesson.common_mistakes.length ? `<section><h3>Common mistakes</h3>${fbList(lesson.common_mistakes)}</section>` : ""}
    ${lesson.summary.length ? `<section class="fb-remember"><h3>Remember</h3>${fbList(lesson.summary)}</section>` : ""}
    ${lesson.material_gaps ? `<p class="fb-note">${esc(lesson.material_gaps)}</p>` : ""}
    ${sources && sources.length ? `<p class="small muted">Written from ${sources.map(esc).join(" · ")}</p>` : ""}
  </article>`;
}

function localStudyHtml(topic) {
  return `<p class="hint">Read actively: for each point, ask yourself <em>why</em> it's true and how it connects to what you already know. Then put your notes away and test yourself.</p>
    ${topic.summary ? `<p class="lesson-lede">${esc(topic.summary)}</p>` : ""}
    ${topic.subtopics.length ? `<h3>Subtopics</h3><ul class="chip-list">${topic.subtopics.map((x) => `<li class="chip-plain">${esc(x)}</li>`).join("")}</ul>` : ""}
    <h3>Key points</h3>
    ${topic.keyPoints.length ? `<ul class="points">${topic.keyPoints.map((p) => `<li>${esc(p)}</li>`).join("")}</ul>` : `<p>No key points were extracted for this topic. Study it from your material, then add key points via <em>Edit</em> for better questions.</p>`}
    ${(topic.definitions || []).length ? `<h3>Definitions</h3><dl class="terms">${topic.definitions.map((d) => `<dt>${esc(d.term)}</dt><dd>${esc(d.definition)}</dd>`).join("")}</dl>` : ""}
    ${(topic.formulas || []).length ? `<h3>Formulas</h3><ul class="formula-list">${topic.formulas.map((f) => `<li><code>${esc(f.formula)}</code><span>${esc(f.meaning)}</span></li>`).join("")}</ul>` : ""}
    ${(topic.examples || []).length ? `<h3>Examples</h3>${fbList(topic.examples)}` : ""}`;
}

function contentStep(s) {
  const { topic } = s;
  const next = `<div class="session-actions"><button data-action="sess-next" data-autofocus>${s.step === "study" ? "I've studied it, test me" : "I'm ready to solve problems"}</button></div>`;
  if (s.lessonState === "loading")
    return `<div class="ai-loading" role="status"><span class="spinner" aria-hidden="true"></span><span>${s.step === "study" ? "Writing this session's explanation from your documents…" : "Preparing worked examples from your documents…"}</span><button type="button" class="btn-text" data-action="sess-skip-lesson">Use my notes instead</button></div>
      ${localStudyHtml(topic)}${sourcesHtml(topic)}${next}`;
  const err = s.lessonState === "error" ? `<div class="notice notice-warn" role="alert"><span>${esc(s.lessonError)} Showing your notes instead.</span></div>` : "";
  if (s.lesson) return `${lessonHtml(s.lesson, s.lessonSources)}${sourcesHtml(topic)}${next}`;
  if (s.step === "example" && !realmAI.enabled())
    return `<p class="hint">Look at how this method works before you solve problems on your own. Cover each step, predict it, then check.</p>${localStudyHtml(topic)}${sourcesHtml(topic)}${next}`;
  return `${err}${localStudyHtml(topic)}${sourcesHtml(topic)}${next}`;
}

function recallStep(s) {
  const { topic } = s;
  return `<p class="hint">Without looking at your notes, write down or say out loud everything you remember about this topic. Pulling it from memory is what makes it stick.</p>
    <textarea id="recall-box" rows="6" placeholder="What do you remember?" aria-label="What you remember">${esc(s.recall)}</textarea>
    ${s.recallShown
      ? `<h3>Compare with the key points</h3>${topic.keyPoints.length || topic.subtopics.length ? `<ul class="points">${(topic.keyPoints.length ? topic.keyPoints : topic.subtopics).map((p) => `<li>${esc(p)}</li>`).join("")}</ul>` : `<p>No key points stored. Compare with your material:</p>`}${sourcesHtml(topic)}
         <div class="session-actions"><button data-action="sess-next" data-autofocus>Continue to questions</button></div>`
      : `<div class="session-actions"><button data-action="sess-show-recall" data-autofocus>Compare with key points</button></div>`}`;
}

function testStep(s) {
  if (s.quizState === "loading")
    return `<div class="ai-loading" role="status"><span class="spinner" aria-hidden="true"></span><span>Writing your ${s.topic ? STAGE_LABEL[s.stage].toUpperCase() : "practice"} assessment from your goals and documents…</span><button type="button" class="btn-text" data-action="sess-local-quiz">Use my own questions instead</button></div>`;
  if (s.quizState === "error")
    return `<div class="notice notice-warn" role="alert"><span>${esc(s.quizError)}</span></div>
      <div class="session-actions"><button data-action="sess-retry-quiz" data-autofocus>Try again</button><button class="btn-ghost" data-action="sess-local-quiz">Use my own questions</button></div>`;
  return s.mode === "ai" ? aiTestHtml(s) : selfTestHtml(s);
}

/* Self-marked: one question at a time (the original Realm flow). */
function selfTestHtml(s) {
  const card = s.cards[s.idx];
  const { subject, topic } = s;
  if (!card)
    return `<p>${s.task.type === "practice" || s.task.type === "mock" ? "No questions available yet. Study some topics or upload past exams first." : "No questions for this topic yet. Add key points or your own questions via Edit."}</p>
      <div class="session-actions"><button data-action="sess-skip-test" data-autofocus>Continue</button></div>`;
  const cardTopic = card.topicId && card.topicId !== (topic && topic.id) ? subject.topics.find((t) => t.id === card.topicId) : null;
  return `<p class="small muted">Question ${s.idx + 1} of ${s.cards.length}${card.kind === "exam" ? ` · past exam${card.source ? `: ${esc(card.source)}` : ""}` : ""}${card.marks ? ` · ${card.marks} marks` : ""}${cardTopic ? ` · ${esc(cardTopic.title)}` : ""}</p>
    <div class="flashcard">
      <p class="q">${esc(card.q)}</p>
      ${s.revealed ? revealedHtml(s, card) : answerFormHtml(s)}
    </div>`;
}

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

const FORMAT_LABEL_Q = { multiple_choice: "Multiple choice", true_false: "True or false", short_answer: "Short answer", explain: "Explain", calculation: "Calculation", code: "Code", case: "Case study", exam: "Exam-style" };

/* AI assessment: all questions on one page, marked together. */
function aiTestHtml(s) {
  const done = s.cards.every((it) => s.marks[it.id]);
  const busy = !!s.marking;
  const answered = s.cards.filter((it) => {
    const a = s.answers[it.id] || {};
    return isAutoMarked(it) ? a.choice != null && a.choice !== "" : (a.text || "").trim() || a.image;
  }).length;
  return `<p class="small muted">${plural(s.cards.length, "question")} on your goals for this session${s.topic ? ` · ${STAGE_LABEL[s.stage]} stage` : ""}. Answer without your notes; that is what shows whether you've reached the goal.</p>
    <ol class="quiz">${s.cards.map((it, i) => quizItemHtml(s, it, i)).join("")}</ol>
    ${s.markError ? `<div class="notice notice-warn" role="alert"><span>${esc(s.markError)}</span><button class="btn-ghost btn-small" data-action="sess-submit">Try again</button><button class="btn-ghost btn-small" data-action="sess-self-mark-all">Mark them myself</button></div>` : ""}
    ${busy
      ? `<div class="ai-loading" role="status"><span class="spinner" aria-hidden="true"></span><span>Marking your answers against the model answers and your course material…</span><button type="button" class="btn-text" data-action="sess-cancel-marking">Cancel</button></div>`
      : done
        ? `<div class="session-actions"><button data-action="sess-to-results" data-autofocus>See results</button></div>`
        : `<div class="session-actions"><button data-action="sess-submit" ${answered ? "" : "disabled"} data-autofocus>Submit answers</button><span class="small muted">${answered} of ${s.cards.length} answered</span></div>`}`;
}

function quizItemHtml(s, it, i) {
  const a = s.answers[it.id] || {};
  const mark = s.marks[it.id];
  const locked = !!mark || !!s.marking;
  let input = "";
  if (isAutoMarked(it)) {
    input = `<div class="options" role="radiogroup" aria-label="Options for question ${i + 1}">${it.options
      .map((o, k) => {
        const cls = mark ? (k === it.correct ? " is-right" : String(a.choice) === String(k) ? " is-wrong" : "") : "";
        return `<label class="option${cls}"><input type="radio" class="pick pick-radio" name="opt-${it.id}" value="${k}" data-item="${it.id}" ${String(a.choice) === String(k) ? "checked" : ""} ${locked ? "disabled" : ""} /><span>${esc(o)}</span></label>`;
      })
      .join("")}</div>`;
  } else {
    input = `<textarea rows="${it.format === "code" || it.format === "calculation" || it.format === "case" ? 6 : 3}" id="ans-${it.id}" data-item="${it.id}" class="${it.format === "code" ? "mono" : ""}" aria-label="Your answer to question ${i + 1}" placeholder="${it.format === "calculation" ? "Show your working, or add a photo" : "Your answer"}" ${locked ? "readonly" : ""}>${esc(a.text || "")}</textarea>
      <div class="attach">${a.image
        ? `<figure class="attach-preview"><img src="${a.image.dataUrl}" alt="Photo of your working for question ${i + 1}" /><figcaption class="small">${esc(a.image.name || "Photo")}${locked ? "" : ` · <button type="button" class="btn-text" data-action="item-remove-image" data-id="${it.id}">Remove</button>`}</figcaption></figure>`
        : locked ? "" : `<label class="btn-ghost btn-small button-like attach-btn">Add a photo of your working<input type="file" accept="image/*" data-change="item-image" data-id="${it.id}" hidden /></label>`}</div>`;
  }
  return `<li class="quiz-item${mark ? ` is-marked mk-${mark.result}` : ""}" id="item-${it.id}">
    <p class="small muted">${FORMAT_LABEL_Q[it.format] || "Question"}${it.marks > 1 ? ` · ${it.marks} marks` : ""}${it.objectiveId ? ` · ${esc((findObjectiveText(s, it.objectiveId) || "").slice(0, 90))}` : ""}</p>
    <p class="q">${esc(it.question)}</p>
    ${input}
    ${mark ? itemFeedbackHtml(it, mark) : s.selfMarking && !isAutoMarked(it) ? selfMarkHtml(it) : ""}
  </li>`;
}

function findObjectiveText(s, id) {
  for (const t of s.topics) {
    const o = t.objectives.find((x) => x.id === id);
    if (o) return o.text;
  }
  return "";
}

function selfMarkHtml(it) {
  return `<div class="answer"><span class="small muted">Model answer</span>${formatAnswer(it.answer)}${it.guide.length ? `<span class="small muted">A full answer includes</span>${fbList(it.guide)}` : ""}</div>
    <p class="small">How much of this did your answer get?</p>
    <div class="review-btns">${SELF_MARKS.map(([score, label]) => `<button class="btn-ghost btn-small" data-action="sess-self-mark" data-id="${it.id}" data-score="${score}">${label}</button>`).join("")}</div>`;
}

function itemFeedbackHtml(it, m) {
  return `<section class="feedback fb-${m.result} fb-compact" aria-label="Feedback">
    <header class="fb-head"><span class="fb-result">${RESULT_LABEL[m.result]}</span><span class="fb-score">${it.marks > 1 ? `${m.marksAwarded}<small>/${it.marks}</small>` : `${m.score}<small>/100</small>`}</span></header>
    ${m.feedback ? `<p class="fb-summary">${esc(m.feedback)}</p>` : ""}
    ${m.working_note ? `<p class="fb-note">${esc(m.working_note)}</p>` : ""}
    ${m.did_well.length ? `<div class="fb-block"><h4>What you did correctly</h4>${fbList(m.did_well)}</div>` : ""}
    ${m.mistakes.length ? `<div class="fb-block"><h4>Where you made a mistake</h4><ol class="fb-mistakes">${m.mistakes.map((x) => `<li>${x.where ? `<p class="fb-where">${esc(x.where)}</p>` : ""}<p>${esc(x.what)}</p>${x.why ? `<p class="fb-why"><span>Why it happened</span>${esc(x.why)}</p>` : ""}${x.fix ? `<p class="fb-fix"><span>How to fix it</span>${esc(x.fix)}</p>` : ""}</li>`).join("")}</ol></div>` : ""}
    ${m.result !== "correct" && m.model_solution ? `<div class="fb-block"><h4>Correct solution</h4><div class="fb-solution">${esc(m.model_solution)}</div></div>` : ""}
    ${m.mode === "self" ? `<p class="small muted">Marked by you.</p>` : ""}
  </section>`;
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

/* Results of a topic session: goals achieved, stage, next steps, then the rating. */
function rateStep(s) {
  const { topic, subject } = s;
  const r = s.results || { objectives: [], changes: [] };
  const graded = s.grades.map((x) => x.g);
  const suggested = graded.length ? Math.max(1, Math.min(4, Math.round(graded.reduce((a, b) => a + b, 0) / graded.length))) : 3;
  const achieved = r.objectives.filter((x) => x.achieved);
  const missed = r.objectives.filter((x) => !x.achieved);
  const change = (r.changes.find((c) => c.topic.id === topic.id) || {}).change;
  let stageMsg = "";
  if (change && change.mastered === true) stageMsg = `<p class="stage-change is-up"><strong>Mastered.</strong> You've shown understanding, independent application and retention over time.</p>`;
  else if (change && change.from !== change.to)
    stageMsg = STAGES.indexOf(change.to) > STAGES.indexOf(change.from)
      ? `<p class="stage-change is-up">Moved on to <strong>${STAGE_LABEL[change.to]}</strong>: ${esc(STAGE_GOAL[change.to].toLowerCase())}.</p>`
      : `<p class="stage-change is-down">Back to <strong>${STAGE_LABEL[change.to]}</strong> for now: the assessment showed gaps there. Revisiting it first makes the next stage easier.</p>`;
  else if (r.objectives.length) stageMsg = `<p class="stage-change">Still in <strong>${STAGE_LABEL[topic.stage]}</strong>. ${missed.length ? "Another session is planned for the goals you haven't reached yet." : "Keep going: the next session builds on this."}</p>`;
  return `${r.objectives.length ? `<p class="score"><strong>${achieved.length} of ${r.objectives.length}</strong> session goals achieved.</p>
      <ul class="goal-list goal-results">${r.objectives.map((x) => `<li class="goal goal-${x.achieved ? "achieved" : x.score >= 0.4 ? "partial" : "missed"}"><span class="goal-mark"></span><span>${esc(x.o.text)}</span><span class="small muted">${Math.round(x.score * 100)}%</span></li>`).join("")}</ul>` : `<p>No assessment results for this session.</p>`}
    ${stageMsg}
    ${stageBars(topic)}
    ${missed.length ? `<div class="method-note"><h4>What to do next</h4><ul>${missed.map((x) => `<li>${esc(x.o.text)}: ${x.score < 0.4 ? "revisit the explanation, then try again in your next session" : "nearly there; one more round of practice should do it"}.</li>`).join("")}</ul></div>` : ""}
    <p>How well do you know <strong>${esc(topic.title)}</strong> now?${graded.length ? ` Based on your answers Realm suggests <strong>${GRADE_LABEL[suggested]}</strong>.` : ""} This sets when it comes back for review.</p>
    <div class="rate-grid">${[1, 2, 3, 4]
      .map((g) => {
        const next = nextSrs(topic.srs, g, todayStr(), subject.examDate);
        return `<button class="rate ${GRADE_CLASS[g]}${g === suggested ? " is-suggested" : ""}" data-action="sess-finish" data-grade="${g}" ${g === suggested ? "data-autofocus" : ""}>
          <strong>${GRADE_LABEL[g]}</strong><small>${RATE_HINT[g]}</small><small>next review ${relDay(next.due)}</small>
        </button>`;
      })
      .join("")}</div>`;
}

function summaryStep(s) {
  const { subject } = s;
  const n = s.grades.length;
  const good = s.grades.filter((x) => x.g >= 3).length;
  const weak = new Map();
  for (const { g, item } of s.grades) if (g <= 2 && item.topicId) weak.set(item.topicId, (weak.get(item.topicId) || 0) + 1);
  const checked = s.checked.length;
  const right = s.checked.filter((r) => r === "correct").length;
  const r = s.results || { objectives: [], changes: [] };
  const moved = r.changes.filter((c) => c.change && c.change.from !== c.change.to);
  return `<p class="score"><strong>${n ? Math.round((good / n) * 100) : 0}%</strong> answered well (${good} of ${n}).</p>
    ${checked ? `<p class="small">Realm checked ${plural(checked, "answer")}: ${right} correct, ${s.checked.filter((x) => x === "partially_correct").length} partially correct, ${s.checked.filter((x) => x === "incorrect").length} incorrect.</p>` : ""}
    ${r.objectives.length ? `<p class="small">${r.objectives.filter((x) => x.achieved).length} of ${plural(r.objectives.length, "goal")} tested were achieved.</p>` : ""}
    ${moved.length ? `<ul class="points">${moved.map((c) => `<li>${esc(c.topic.title)}: now in <strong>${STAGE_LABEL[c.change.to]}</strong></li>`).join("")}</ul>` : ""}
    ${weak.size ? `<h3>Needs more work</h3><ul class="points">${[...weak.keys()].map((id) => `<li>${esc((subject.topics.find((t) => t.id === id) || {}).title || "")}</li>`).join("")}</ul><p class="small">Topics you've already studied come back for review sooner; the others stay in your learning plan.</p>` : n ? `<p>Strong result: nothing flagged for extra review.</p>` : ""}
    <div class="session-actions"><button data-action="sess-finish-practice" data-autofocus>Finish</button></div>`;
}

function renderSession() {
  const s = ui.session;
  if (!s) return;
  const { task, subject, topic } = s;
  const chapter = topic && subject.chapters.find((c) => c.id === topic.chapterId);
  const body =
    s.step === "goals" ? goalsStep(s)
    : s.step === "study" || s.step === "example" ? contentStep(s)
    : s.step === "recall" ? recallStep(s)
    : s.step === "test" ? testStep(s)
    : s.step === "rate" ? rateStep(s)
    : summaryStep(s);
  // Keep what the student typed when re-rendering the AI quiz.
  const scroll = sessionEl.querySelector(".session-body") ? sessionEl.scrollTop : 0;
  sessionEl.innerHTML = `<header class="session-head">
      <div>
        <div class="task-meta"><span class="chip chip-${task.type}">${TASK_LABEL[task.type]}</span>${topic && STAGE_LABEL[s.stage] !== TASK_LABEL[task.type] ? `<span class="stage-chip stage-${s.stage}">${STAGE_LABEL[s.stage]}</span>` : ""}<span>${esc(subject.name)}${chapter ? ` · ${esc(chapter.title)}` : ""}</span></div>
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
  if (s.step === "test" && s.mode === "ai") sessionEl.scrollTop = scroll;
  const focus = sessionEl.querySelector("[data-autofocus]:not([disabled])");
  if (focus && !(s.step === "test" && s.mode === "ai")) focus.focus();
}

/* ---------- Single-answer check (self-marked flow with AI available) ---------- */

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
    const materials = topic ? await materialContext(s.subject, topic) : [];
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
  card.aiScore = fb.score;
  persist();
  const gap = knowledgeGap(topic);
  if (gap && !before) toast(`Realm flagged a knowledge gap in “${topic.title}”${gap.concepts.length ? `: ${gap.concepts.join(", ")}` : ""}. It will come back sooner in your plan.`);
  else if (!gap && before) toast(`Nice: “${topic.title}” is no longer flagged as a knowledge gap.`);
}

/* ---------- AI quiz marking ---------- */

async function submitQuiz() {
  const s = ui.session;
  if (!s || s.marking) return;
  s.markError = "";
  const open = [];
  for (const it of s.cards) {
    if (s.marks[it.id]) continue;
    const a = s.answers[it.id] || {};
    if (isAutoMarked(it)) s.marks[it.id] = autoMark(it, a.choice);
    else if (!(a.text || "").trim() && !a.image) s.marks[it.id] = { score: 0, marksAwarded: 0, result: "incorrect", feedback: "No answer given.", did_well: [], mistakes: [], working_note: "", model_solution: it.answer, gaps: [], mode: "auto" };
    else open.push(it);
  }
  if (open.length) {
    const c = track(s, new AbortController());
    s.marking = c;
    renderSession();
    try {
      const res = await realmAI.mark(
        {
          subject: s.subject.name,
          materials: (s.materials || []).slice(0, 4),
          items: open.map((it) => ({ question: it.question, format: it.format, model_answer: it.answer, marking_guide: it.guide, marks: it.marks, answer: (s.answers[it.id] || {}).text || "", image: (s.answers[it.id] || {}).image })),
        },
        c.signal
      );
      if (ui.session !== s) return;
      open.forEach((it, i) => (s.marks[it.id] = { ...res.results[i], mode: res.results[i].unmarked ? "self" : "ai" }));
      s.overall = res.overall;
    } catch (err) {
      if (ui.session !== s || err.cancelled) return;
      s.markError = `${err.message} Your answers are kept.`;
    } finally {
      if (ui.session === s) s.marking = null;
    }
  }
  renderSession();
}

async function toResults() {
  const s = ui.session;
  s.grades = s.cards.filter((it) => s.marks[it.id]).map((it) => ({ g: scoreToGrade(s.marks[it.id].score), item: it }));
  s.checked = s.cards.map((it) => s.marks[it.id]).filter((m) => m && m.mode === "ai").map((m) => m.result);
  await finishAssessment(s, s.cards.filter((it) => s.marks[it.id]).map((it) => ({ item: it, mark: s.marks[it.id] })));
}

/* Records the session's evidence and moves to the results step. */
async function finishAssessment(s, marked) {
  s.marked = marked;
  const changes = await applyAssessment(s.subject, marked);
  s.results = { objectives: objectiveResults(s.subject, marked), changes };
  persist();
  for (const c of changes) {
    if (c.gapNew) toast(`Realm flagged a knowledge gap in “${c.topic.title}”. It will come back sooner in your plan.`);
    else if (c.gapCleared) toast(`Nice: “${c.topic.title}” is no longer flagged as a knowledge gap.`);
  }
  if (ui.session !== s) return;
  s.step = s.topic ? "rate" : "summary";
  renderSession();
}

/* Self-marked flow finished: grades -> evidence. */
function selfMarked(s) {
  return s.grades.map(({ g, item }) => ({ item: { ...item, question: item.q, answer: item.a, stage: item.stage || s.stage }, mark: { score: item.aiScore != null ? item.aiScore : SELF_SCORE[g] * 100, result: g >= 3 ? "correct" : g === 2 ? "partially_correct" : "incorrect", mode: item.aiScore != null ? "ai-check" : "self", gaps: [] } }));
}

/* ---------- Finishing ---------- */

function logTask(task, grade, s) {
  const entry = { date: todayStr(), key: task.key, type: task.type, subjectId: task.subjectId, topicId: task.topicId || null, minutes: task.minutes, grade: grade ?? null };
  if (task.title) entry.title = task.title;
  if (String(task.key).startsWith("custom:")) entry.custom = true;
  if (s) {
    entry.actual = actualMinutes(s.startedAt, task.minutes);
    entry.stage = s.topic ? s.stage : TASK_STAGE[task.type] || null;
  }
  state.log.push(entry);
  return entry;
}

function finishTopicSession(grade) {
  const s = ui.session;
  const before = s.topic.stage;
  applyReview(s.topic, grade, todayStr(), s.subject.examDate);
  const entry = logTask(s.task, grade, s);
  s.topic.spent = { learn: 0, practise: 0, master: 0, ...(s.topic.spent || {}) };
  s.topic.spent[s.stage] += entry.actual;
  closeSession();
  commit();
  const stageNote = s.topic.stage !== before ? ` Now in ${STAGE_LABEL[s.topic.stage]}.` : "";
  const next = (plan.byTopic.get(s.topic.id) || [])[0];
  toast(`Saved.${stageNote} Next for “${s.topic.title}”: ${next ? `${TASK_LABEL[next.type].toLowerCase()} ${relDay(next.date)}` : `review ${relDay(s.topic.srs.due)}`}.`);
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
  logTask(s.task, avg, s);
  closeSession();
  commit();
  toast("Practice saved. Your plan has been updated.");
}

/* ---------- Starting sessions from the syllabus ---------- */

const STAGE_TASK = { learn: "learn", practise: "exercise", master: "review" };

/* Study a topic now, in its current stage (or a chosen earlier stage to revisit it). */
function studyTopicNow(topicId, stage) {
  const { subject, topic } = findTopic(topicId);
  if (!topic) return;
  const type = STAGE_TASK[stage || topic.stage] || "learn";
  const planned = (plan.byTopic.get(topicId) || []).find((t) => t.type === type);
  startSession(
    planned || {
      key: type === "learn" && topic.status === "new" ? `learn:${topic.id}` : `${type}:${topic.id}:${todayStr()}`,
      type,
      stage: TASK_STAGE[type],
      subjectId: subject.id,
      topicId,
      minutes: type === "learn" ? learnMinutes(topic, subject) : type === "exercise" ? exerciseMinutes(topic, subject) : reviewMinutes(topic),
    }
  );
}

/* Practice on chosen topics (from the syllabus selection or a flagged gap). */
function startTopicPractice(subjectId, ids) {
  const subject = subjectById(subjectId);
  if (!subject) return;
  const topics = subject.topics.filter((t) => ids.includes(t.id));
  if (!topics.length) return;
  const pool = poolFor(subject, new Set(topics.map((t) => t.id)));
  if (!pool.total && !realmAI.enabled()) {
    toast("There are no questions for these topics yet. Add key points or your own questions via Edit.");
    return;
  }
  startSession({
    key: `custom:${uid()}`,
    type: "practice",
    stage: "practise",
    subjectId,
    topicIds: topics.map((t) => t.id),
    title: topics.length === 1 ? `Practice: ${topics[0].title}` : `Practice: ${plural(topics.length, "topic")}`,
    minutes: realmAI.enabled() ? 25 : Math.min(12, pool.total) * 3,
  });
}

async function loadSource(details) {
  const box = details.querySelector(".source-text");
  if (!box || details.dataset.loaded) return;
  details.dataset.loaded = "1";
  const m = state.materials.find((x) => x.id === details.dataset.material);
  const pages = await docPages(details.dataset.material);
  if (!pages.length) {
    box.textContent = "The text of this file isn't available on this device.";
    return;
  }
  const wanted = details.dataset.pages ? details.dataset.pages.split(",").map(Number) : [];
  const chosen = wanted.length ? pages.filter((p) => wanted.includes(p.n)) : pages.slice(0, 3);
  const unit = m && m.format === "pptx" ? "Slide" : m && m.format === "pdf" ? "Page" : "Section";
  box.innerHTML = chosen.map((p) => `<div class="source-page"><span class="small muted">${unit} ${p.n}</span><p>${esc(p.text).replace(/\n/g, "<br>")}</p></div>`).join("") || "No text found.";
}

/* ---------- Session events ---------- */

Object.assign(actions, {
  "close-session": () => {
    const s = ui.session;
    if (s && s.mock) return actions["mock-close"]();
    const started = s && (s.grades.length || s.recall || Object.keys(s.answers).length || s.step !== s.steps[0]);
    if (started && !s.results && !confirm("Leave this session? Progress in it won't be saved.")) return;
    if (started && s.results && !confirm("Leave without rating? Your assessment results are saved, but the session isn't logged.")) return;
    closeSession();
  },
  "sess-begin": () => {
    const s = ui.session;
    s.step = s.steps[1];
    if (realmAI.enabled() && s.task.type !== "mock") {
      if (s.step === "study") prepareLesson(s, "learn");
      if (s.step === "example" && ["quantitative", "programming"].includes(subjectType(s.subject))) prepareLesson(s, "practise");
      prepareQuiz(s);
    }
    renderSession();
  },
  "sess-next": () => {
    const s = ui.session;
    s.step = "test";
    renderSession();
  },
  "sess-skip-lesson": () => {
    const s = ui.session;
    if (s.lessonCtl) s.lessonCtl.abort();
    s.lessonState = "skipped";
    renderSession();
  },
  "sess-local-quiz": () => {
    const s = ui.session;
    for (const c of s.controllers) c.abort();
    s.controllers.clear();
    useLocalQuiz(s);
    renderSession();
  },
  "sess-retry-quiz": () => {
    const s = ui.session;
    s.quizState = "idle";
    prepareQuiz(s);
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
    if (s.idx >= s.cards.length) finishAssessment(s, selfMarked(s));
    else renderSession();
  },
  "sess-skip-test": () => finishAssessment(ui.session, []),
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
  "sess-submit": () => submitQuiz(),
  "sess-cancel-marking": () => {
    const s = ui.session;
    if (s.marking) s.marking.abort();
    s.marking = null;
    s.markError = "Marking cancelled. Your answers are kept.";
    renderSession();
  },
  "sess-self-mark-all": () => {
    const s = ui.session;
    s.selfMarking = true;
    s.markError = "";
    for (const it of s.cards) if (!s.marks[it.id] && isAutoMarked(it)) s.marks[it.id] = autoMark(it, (s.answers[it.id] || {}).choice);
    renderSession();
  },
  "sess-self-mark": (el) => {
    const s = ui.session;
    const it = s.cards.find((x) => x.id === el.dataset.id);
    const score = Number(el.dataset.score);
    s.marks[it.id] = { score, marksAwarded: Math.round(((it.marks || 1) * score) / 100), result: score >= 85 ? "correct" : score >= 40 ? "partially_correct" : "incorrect", feedback: "", did_well: [], mistakes: [], working_note: "", model_solution: it.answer, gaps: [], mode: "self" };
    renderSession();
  },
  "sess-to-results": () => toResults(),
  "item-remove-image": (el) => {
    const s = ui.session;
    if (s.answers[el.dataset.id]) s.answers[el.dataset.id].image = null;
    renderSession();
  },
  "sess-finish": (el) => finishTopicSession(Number(el.dataset.grade)),
  "sess-finish-practice": () => finishPractice(),
  "start-stage": (el) => studyTopicNow(el.dataset.id, el.dataset.stage),
});

Object.assign(changes, {
  "item-image": async (el) => {
    const file = el.files[0];
    el.value = "";
    const s = ui.session;
    if (!file || !s) return;
    try {
      const img = await prepareImage(file);
      s.answers[el.dataset.id] = { ...(s.answers[el.dataset.id] || {}), image: img };
    } catch (err) {
      toast(err.message);
    }
    renderSession();
  },
});

// Answers typed or chosen in the AI quiz are kept in the session.
sessionEl.addEventListener("input", (e) => {
  const s = ui.session;
  const id = e.target.dataset && e.target.dataset.item;
  if (!s || !id) return;
  const a = (s.answers[id] = s.answers[id] || {});
  if (e.target.type === "radio") a.choice = e.target.value;
  else a.text = e.target.value;
  const btn = sessionEl.querySelector('[data-action="sess-submit"]');
  if (btn) {
    const n = s.cards.filter((it) => {
      const x = s.answers[it.id] || {};
      return isAutoMarked(it) ? x.choice != null && x.choice !== "" : (x.text || "").trim() || x.image;
    }).length;
    btn.disabled = !n;
    const count = btn.nextElementSibling;
    if (count) count.textContent = `${n} of ${s.cards.length} answered`;
  }
});
