/* End-to-end tests: the real interface, driven like a student would. */

/* Works through whatever session is open by pressing the next sensible button.
 * answerText: what to type into written answers; choice: option index to pick. */
async function driveSession({ answerText = "The idea is X.", choice = 0, grade = 3, maxSteps = 60 } = {}) {
  const S = D.getElementById("session");
  const order = [
    '[data-action="sess-begin"]',
    '[data-action="sess-next"]',
    '[data-action="sess-show-recall"]',
    '[data-action="sess-reveal"]',
    `[data-action="sess-grade"][data-grade="${grade}"]`,
    '[data-action="sess-self-mark"][data-score="75"]',
    '[data-action="sess-submit"]:not([disabled])',
    '[data-action="sess-to-results"]',
    `[data-action="sess-finish"][data-grade="${grade}"]`,
    '[data-action="sess-finish-practice"]',
    '[data-action="sess-skip-test"]',
  ];
  const seen = [];
  for (let i = 0; i < maxSteps; i++) {
    if (!G("ui").session || !S.open) return seen;
    for (const ta of S.querySelectorAll("textarea[data-item]:not([readonly])")) {
      if (!ta.value) {
        ta.value = answerText;
        ta.dispatchEvent(new W.Event("input", { bubbles: true }));
      }
    }
    const groups = new Set([...S.querySelectorAll('input[type="radio"][data-item]:not([disabled])')].map((r) => r.name));
    for (const name of groups) {
      const radios = [...S.querySelectorAll(`input[name="${name}"]`)];
      if (radios.some((r) => r.checked)) continue;
      const r = radios[Math.min(choice, radios.length - 1)];
      r.checked = true;
      r.dispatchEvent(new W.Event("change", { bubbles: true }));
      r.dispatchEvent(new W.Event("input", { bubbles: true }));
    }
    const btn = order.map((sel) => S.querySelector(sel)).find(Boolean);
    if (!btn) {
      await wait(60); // AI work in progress
      continue;
    }
    seen.push(btn.dataset.action);
    btn.click();
    await wait(40);
  }
  throw new AssertionError(`session did not finish; last steps: ${seen.slice(-8).join(", ")}; step=${G("ui").session && G("ui").session.step}`);
}

async function openSubjectsView(subjectId) {
  W.location.hash = "subjects";
  await until(() => $('[data-action="open-subject"]'), 5000, "subjects view");
  click(`[data-action="open-subject"][data-id="${subjectId}"]`);
  await until(() => $("#syllabus"), 5000, "syllabus");
}

const uiSuite = suite("interface", {
  async "upgrade notice can be dismissed"() {
    await loadApp("today", { seed: { realmState: v2State() } });
    click('[data-action="dismiss-upgrade"]');
    check(!D.body.textContent.includes("Realm has a new learning system"), "notice gone");
    eq(saved().migratedFrom, null, "dismissal saved");
  },

  async "subject page shows stages, estimates, method and topic selection"() {
    await loadApp("today", { seed: { realmState: v2State() } });
    await openSubjectsView("s1");
    check($(".workload .wl-grid"), "workload panel");
    check(text($(".workload")).includes("Learn") && text($(".workload")).includes("Mock exams"), "stage hours and mocks shown");
    check($(".method-panel") && text($(".method-panel")).includes("Why:"), "learning method with reason");
    eq($$(".topic-title .stage-chip").map(text), ["Learn", "Practise", "Master"], "stage chips per topic");
    // Chapter selection selects its topics; counts update.
    setChecked($(`[data-change="pick-chapter"][data-chapter="c1"]`), true);
    eq(G("state").selection.s1.sort(), ["t1", "t2"], "chapter ticks both topics");
    check(text($(".pick-bar")).includes("2 topics selected"), "selection count shown");
    // Subtopic focus inside an expanded topic.
    const det = $('details.topic-more[data-topic="t1"]');
    det.open = true;
    await wait(30);
    setChecked($('[data-change="pick-sub"][data-topic="t1"][data-index="1"]'), true);
    eq(G("state").subSelection.t1, ["Merge"], "subtopic focus saved");
    check($('details.topic-more[data-topic="t1"]').open, "topic stays expanded after re-render");
    check(text($(".pick-bar")).includes("Focus: Merge"), "focus shown in selection bar");
    // Untick chapter clears focus of removed topics.
    setChecked($(`[data-change="pick-chapter"][data-chapter="c1"]`), false);
    eq(G("state").subSelection.t1, undefined, "focus cleared with the topic");
    // Method override.
    setValue($('[data-change="subject-type"]'), "memorisation");
    eq(G("state").subjects[0].profile.source, "user", "method chosen by the student");
    check(text($(".method-panel")).includes("Chosen by you"), "override shown");
    setValue($('[data-change="subject-type"]'), "auto");
    eq(G("state").subjects[0].profile, null, "back to automatic");
    // Exam format and prior knowledge.
    const form = $('form[data-form="subject-meta"]');
    form.examMinutes.value = "90";
    form.examMarks.value = "60";
    form.priorKnowledge.value = "some";
    form.requestSubmit();
    await wait(30);
    eq(G("state").subjects[0].examFormat, { minutes: 90, marks: 60 }, "exam format saved");
    eq(G("state").subjects[0].priorKnowledge, "some", "prior knowledge saved");
  },

  async "insufficient time offers a schedule that can be applied"() {
    const st = v2State();
    st.settings.weekdayMinutes = [0, 10, 0, 0, 0, 0, 0];
    await loadApp("today", { seed: { realmState: st } });
    await openSubjectsView("s1");
    check($(".wl-verdict.is-short"), "shortfall reported");
    check($(".wl-strategy"), "prioritised strategy shown");
    click('[data-action="apply-schedule"]');
    check(G("state").settings.weekdayMinutes.reduce((a, b) => a + b, 0) > 10, "schedule applied to availability");
  },

  async "learn session without AI: goals, study, self-assessment, results"() {
    await loadApp("today", { seed: { realmState: v2State() } });
    const task = G("plan").tasks.find((t) => t.type === "learn" && t.topicId === "t1");
    check(task, "learn task planned");
    G("startSession")(task);
    await until(() => D.getElementById("session").open, 3000, "session open");
    check(text($("#session")).includes("By the end of this session"), "goals step first");
    const steps = await driveSession();
    check(steps.includes("sess-begin") && steps.includes("sess-next"), "went through goals and study");
    const t = G("state").subjects[0].topics[0];
    const log = G("state").log.find((l) => l.topicId === "t1");
    check(log, "session logged");
    eq(log.stage, "learn", "log carries the stage");
    check(Number.isFinite(log.actual), "actual time logged");
    check(t.objectives.some((o) => o.evidence.some((e) => e.m === "self")), "self-assessment recorded as evidence");
    check(t.status !== "new" && t.srs.due, "spaced repetition scheduled");
    check(t.spent.learn >= 0, "time per stage tracked");
  },

  async "learn session with AI: lesson, generated quiz, AI marking, stage progress"() {
    await loadApp("today", { seed: { realmState: v2State() }, key: "sk-ant-test-key-123456" });
    installAI();
    aiLog.length = 0;
    G("studyTopicNow")("t1");
    await until(() => D.getElementById("session").open, 3000, "session open");
    const steps = await driveSession({ answerText: "The idea is X.", choice: 0, grade: 4 });
    check(steps.includes("sess-submit"), "quiz submitted for marking");
    const kinds = aiLog.map((r) => r.kind);
    check(kinds.includes("objectives"), "goals refined from documents");
    check(kinds.includes("lesson"), "lesson written");
    check(kinds.includes("quiz"), "quiz written");
    check(kinds.includes("mark"), "answers marked");
    const t = G("state").subjects[0].topics[0];
    check(t.objectives.some((o) => o.origin === "ai"), "AI goals stored");
    check(t.objectives.some((o) => o.evidence.some((e) => e.m === "ai" || e.m === "auto")), "AI/auto marks recorded as evidence");
    eq(t.stage, "practise", "strong results move the topic to Practise");
    check(G("realmAI").usage().requests >= 4, "usage tracked");
  },

  async "failed AI quiz falls back to the student's own questions"() {
    await loadApp("today", { seed: { realmState: v2State() }, key: "sk-ant-test-key-123456" });
    installAI({ fail: "rate limited" });
    G("studyTopicNow")("t1");
    await until(() => D.getElementById("session").open, 3000, "session open");
    click('[data-action="sess-begin"]');
    await until(() => $('#session [data-action="sess-skip-lesson"], #session [data-action="sess-next"]'), 5000, "study step");
    const skip = $('#session [data-action="sess-skip-lesson"]') || $('#session [data-action="sess-next"]');
    skip.click();
    await until(() => $('#session [data-action="sess-local-quiz"]') || $('#session [data-action="sess-next"]'), 5000, "quiz error or next");
    if ($('#session [data-action="sess-next"]')) click('#session [data-action="sess-next"]');
    await until(() => $('#session [data-action="sess-local-quiz"]'), 5000, "fallback offered");
    click('#session [data-action="sess-local-quiz"]');
    await driveSession();
    check(G("state").log.some((l) => l.topicId === "t1"), "session still completed without AI");
  },

  async "uploading slides with AI: structure, relevance, merge, goals"() {
    await loadApp("materials", { seed: { realmState: v2State() }, key: "sk-ant-test-key-123456" });
    installAI();
    const form = await until(() => $('form[data-form="upload"]'), 5000, "upload form");
    form.subject.value = "s1";
    form.kind.value = "slides";
    const input = form.querySelector('input[type="file"]');
    const dt = new W.DataTransfer();
    dt.items.add(await fixture("sorting.pptx", "application/vnd.openxmlformats-officedocument.presentationml.presentation"));
    input.files = dt.files;
    input.dispatchEvent(new W.Event("change", { bubbles: true }));
    const review = await until(() => $('form[data-form="import"]'), 30000, "AI review");
    check(text($(".review-import")).includes("Organised by AI"), "review marked as AI");
    check(text($(".review-import")).includes("merges into “Hash tables”"), "existing topic recognised for merging");
    check(text($(".review-import")).includes("Left out as not learning content"), "administrative content listed as excluded");
    const supp = [...review.querySelectorAll("li")].find((li) => li.querySelector(".inline-input") && li.querySelector(".inline-input").value === "Sorting history");
    check(supp && !supp.querySelector('input[type="checkbox"]').checked, "supplementary topic unticked by default");
    check(text(supp).includes("Supplementary"), "relevance shown");
    review.requestSubmit();
    await wait(50);
    const s = G("state").subjects[0];
    const ms = s.topics.find((t) => t.title === "Merge sort");
    check(ms.definitions.length && ms.formulas.length, "definitions and formulas imported");
    check(ms.objectives.some((o) => o.origin === "ai"), "AI goals imported");
    check(!s.topics.some((t) => t.title === "Sorting history"), "unticked topic not added");
    eq(s.topics.filter((t) => /hash/i.test(t.title)).length, 1, "hash tables merged, not duplicated");
    check(s.topics.find((t) => t.id === "t3").definitions.some((d) => d.term === "Load factor"), "merged topic gained the new definition");
    eq(s.profile && s.profile.source, "ai", "subject method recommended by AI");
    eq(s.topics.find((t) => t.id === "t3").history.length, 3, "merged topic kept its history");
  },

  async "uploading a past exam with AI: questions, links, style"() {
    await loadApp("materials", { seed: { realmState: v2State() }, key: "sk-ant-test-key-123456" });
    installAI();
    const form = await until(() => $('form[data-form="upload"]'), 5000, "upload form");
    form.subject.value = "s1";
    form.kind.value = "exam";
    G("ui").uploadKind = "exam";
    const dt = new W.DataTransfer();
    dt.items.add(await fixture("exam.pdf", "application/pdf"));
    const input = form.querySelector('input[type="file"]');
    input.files = dt.files;
    input.dispatchEvent(new W.Event("change", { bubbles: true }));
    await until(() => G("state").materials.length === 3 && !G("ui").jobs.length, 30000, "exam saved");
    const m = G("state").materials[2];
    eq(m.questions.length, 3, "three questions");
    check(m.questions.filter((q) => q.pinned).length >= 2, "AI links are pinned");
    eq(m.examStyle.duration_minutes, 120, "exam style kept");
    eq(G("examStyleOf")(G("state").subjects[0], G("state")).minutes, 120, "exam length used for planning");
    // Re-matching the syllabus keeps pinned links.
    const linked = m.questions.map((q) => q.topicId);
    G("rematchSubject")(G("state").subjects[0]);
    eq(m.questions.filter((q) => q.pinned).map((q) => q.topicId), linked.filter((x, i) => m.questions[i].pinned), "pinned links survive re-matching");
  },

  async "mock exam with AI: generate, answer, autosave, mark, feed MASTER"() {
    await loadApp("subjects", { seed: { realmState: v2State() }, key: "sk-ant-test-key-123456" });
    installAI();
    G("openMockSetup")("s1");
    const form = await until(() => $('form[data-form="mock-setup"]'), 3000, "mock setup");
    check(text(form).includes("no one can predict"), "states that the real exam cannot be predicted");
    form.minutes.value = "45";
    form.requestSubmit();
    await until(() => G("ui").session && G("ui").session.mock, 10000, "mock opened").catch((e) => {
      throw new AssertionError(`${e.message}; requests: ${aiLog.map((r) => r.kind).join(",")}; progress: ${text(D.getElementById("mock-progress"))}; mocks: ${JSON.stringify(G("state").mocks)}`);
    });
    const S = D.getElementById("session");
    const radio = S.querySelector('input[type="radio"][data-mock-q]');
    radio.checked = true;
    radio.dispatchEvent(new W.Event("change", { bubbles: true }));
    radio.dispatchEvent(new W.Event("input", { bubbles: true }));
    const tas = [...S.querySelectorAll("textarea[data-mock-q]")];
    tas[0].value = "A full explanation with an example.";
    tas[0].dispatchEvent(new W.Event("input", { bubbles: true }));
    tas[1].value = "WRONG answer";
    tas[1].dispatchEvent(new W.Event("input", { bubbles: true }));
    // Closing mid-exam keeps the answers.
    const id = G("ui").session.mock.id;
    click('#session [data-action="mock-close"]');
    await wait(80);
    const stored = await G("vault").get(`mock:${id}`);
    check(stored && Object.keys(stored.answers).length === 3, "answers autosaved on close");
    G("takeMock")(id);
    await until(() => G("ui").session && G("ui").session.mock, 3000, "resumed");
    eq(S.querySelectorAll("textarea[data-mock-q]")[1].value, "WRONG answer", "answers restored");
    click('#session [data-action="mock-submit"]');
    await until(() => $('#session .mock-result'), 10000, "results");
    const res = text($("#session .mock-result"));
    check(/%/.test(res), "score shown");
    check($("#session .topic-table"), "breakdown by topic");
    const t3 = G("state").subjects[0].topics.find((t) => t.id === "t3");
    check(t3.objectives.some((o) => o.evidence.some((e) => e.st === "master")), "mock results recorded as MASTER evidence");
    click('#session [data-action="mock-done"]');
    check(G("state").mocks.some((m) => m.status === "done"), "mock listed as done");
  },

  async "without AI, uploads still use the built-in reader and import"() {
    await loadApp("materials", { seed: { realmState: v2State() } });
    const form = await until(() => $('form[data-form="upload"]'), 5000, "upload form");
    form.subject.value = "s1";
    form.kind.value = "notes";
    const dt = new W.DataTransfer();
    dt.items.add(await fixture("graphs.docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"));
    const input = form.querySelector('input[type="file"]');
    input.files = dt.files;
    input.dispatchEvent(new W.Event("change", { bubbles: true }));
    const review = await until(() => $('form[data-form="import"]'), 20000, "local review");
    check(!text($(".review-import")).includes("Organised by AI"), "local analysis");
    const before = G("state").subjects[0].topics.length;
    review.requestSubmit();
    await wait(50);
    const added = G("state").subjects[0].topics.slice(before);
    check(added.length > 0, "topics imported");
    check(added.every((t) => t.objectives.length && t.stage === "learn"), "new topics get goals and start in Learn");
    check(!$$('.doc-actions [data-action="ai-analyse-doc"]').length, "no AI button without a key");
  },

  async "practise and review sessions without AI"() {
    await loadApp("today", { seed: { realmState: v2State() } });
    G("studyTopicNow")("t2", "practise");
    await until(() => D.getElementById("session").open, 3000, "practise session");
    eq(G("ui").session.task.type, "exercise", "practise stage opens an exercise session");
    await driveSession();
    G("studyTopicNow")("t3", "master");
    await until(() => D.getElementById("session").open, 3000, "review session");
    check(["review", "final"].includes(G("ui").session.task.type), "master stage opens a review");
    const steps = await driveSession();
    check(steps.includes("sess-show-recall"), "free recall before the questions");
    const log = G("state").log.filter((l) => l.date === G("todayStr")());
    eq(log.map((l) => l.stage).sort(), ["master", "practise"], "both sessions logged with their stage");
    check(G("state").subjects[0].topics[2].srs.reps > 4, "spaced repetition updated");
  },

  async "settings: spending limit, usage and cache"() {
    await loadApp("settings", { seed: { realmState: v2State() }, key: "sk-ant-test-key-123456" });
    check(text($("#ai-settings")).includes("Usage and spending limit"), "usage section");
    const f = $('form[data-form="ai-limit"]');
    f.limit.value = "2.5";
    f.requestSubmit();
    await wait(30);
    eq(G("state").settings.aiMonthlyLimit, 2.5, "limit saved");
    await G("vault").set("aicache:x", { a: 1 });
    click('[data-action="ai-clear-cache"]');
    await wait(80);
    eq(await G("vault").get("aicache:x"), undefined, "AI cache cleared");
  },

  async "backup round trip keeps files, mocks and history; old backups still import"() {
    await loadApp("settings", { seed: { realmState: v2State() } });
    const pdf = await (await fetch("fixtures/hashing.pdf")).blob();
    await G("fileStore").put({ id: "m1", blob: pdf, type: "application/pdf", pages: [{ n: 1, text: "Hash tables" }] });
    await G("vault").set("mock:abc", { id: "abc", answers: { q: { text: "x" } } });
    await G("vault").set("aicache:skip", { a: 1 });
    let exported = null;
    const origCreate = W.URL.createObjectURL;
    W.URL.createObjectURL = (b) => {
      exported = b;
      return "blob:test";
    };
    W.HTMLAnchorElement.prototype.click = function () {};
    await G("exportBackup")();
    W.URL.createObjectURL = origCreate;
    check(exported, "backup produced");
    const data = JSON.parse(await exported.text());
    eq(data.version, 3, "backup version");
    check(data.files[0].data && data.files[0].data.startsWith("data:application/pdf"), "original file included");
    check(data.vault.some((r) => r.key === "mock:abc") && !data.vault.some((r) => r.key.startsWith("aicache:")), "vault entries included, AI cache not");
    // Wipe and restore.
    await G("fileStore").clear();
    await G("vault").clear();
    await G("importBackup")(new W.File([JSON.stringify(data)], "b.json", { type: "application/json" }));
    const rec = await G("fileStore").get("m1");
    check(rec && rec.blob && rec.blob.size === pdf.size, "file restored byte for byte");
    check(await G("vault").get("mock:abc"), "mock restored");
    eq(G("state").subjects[0].topics[1].history.length, 2, "history restored");
    // A v2 backup (no originals, no vault) still restores and migrates.
    const old = { app: "realm", version: 2, state: v2State(), files: [{ id: "m1", type: "application/pdf", pages: [{ n: 1, text: "Old" }] }] };
    await G("importBackup")(new W.File([JSON.stringify(old)], "old.json", { type: "application/json" }));
    eq(G("state").version, 3, "old backup migrated");
    eq((await G("fileStore").get("m1")).pages[0].text, "Old", "old backup text restored");
  },

  async "editing goals keeps results of unchanged goals"() {
    await loadApp("subjects", { seed: { realmState: v2State() } });
    const t = G("state").subjects[0].topics[1];
    const keep = t.objectives.find((o) => o.kind === "theory" && o.evidence.length);
    G("editTopic")(t.id);
    const f = await until(() => $('form[data-form="edit-topic"]'), 3000, "edit form");
    f["obj-theory"].value = `${keep.text}\nA brand new goal`;
    f["obj-exam"].value = "";
    f.requestSubmit();
    await wait(30);
    const kept = t.objectives.find((o) => o.text === keep.text);
    eq(kept.evidence.length, keep.evidence.length, "unchanged goal keeps its evidence");
    check(t.objectives.some((o) => o.text === "A brand new goal" && o.origin === "user"), "new goal added");
    check(G("objectivesFor")(t, "master").length > 0, "a stage left empty gets automatic goals back");
  },

  async "every view renders on a phone-sized screen without errors"() {
    frame.style.width = "380px";
    await loadApp("today", { seed: { realmState: v2State() } });
    for (const v of ["today", "calendar", "subjects", "materials", "settings"]) {
      W.location.hash = v;
      await wait(60);
      check(D.documentElement.scrollWidth <= 400, `${v}: no horizontal overflow (${D.documentElement.scrollWidth}px)`);
    }
    await openSubjectsView("s1");
    check(D.documentElement.scrollWidth <= 400, `syllabus: no horizontal overflow (${D.documentElement.scrollWidth}px)`);
    frame.style.width = "";
  },
});
