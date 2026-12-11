/* Realm — spaced repetition.
 *
 * An SM-2 style scheduler (expanding intervals, per-topic ease factor that
 * drops when a topic is hard or forgotten) with two exam-aware rules:
 *   1. An interval never exceeds half the days left before the exam, so every
 *      topic gets at least one more review before exam day and reviews get
 *      denser as the exam approaches.
 *   2. The planner adds a final review of every topic in the last days
 *      (see planner.js).
 */

const GRADE = { again: 1, hard: 2, good: 3, easy: 4 };
const GRADE_LABEL = { 1: "Again", 2: "Hard", 3: "Good", 4: "Easy" };

function nextSrs(srs, grade, date, examDate) {
  const s = { ...srs };
  if (grade === GRADE.again) {
    s.lapses += 1;
    s.reps = 0;
    s.interval = 1;
    s.ease = Math.max(1.3, s.ease - 0.2);
  } else {
    s.reps += 1;
    if (s.reps === 1) s.interval = [0, 0, 1, 2, 4][grade];
    else if (s.reps === 2) s.interval = [0, 0, 3, 5, 8][grade];
    else {
      const factor = grade === GRADE.hard ? 1.2 : grade === GRADE.good ? s.ease : s.ease * 1.3;
      s.interval = Math.max(s.interval + 1, Math.round(s.interval * factor));
    }
    if (grade === GRADE.hard) s.ease = Math.max(1.3, s.ease - 0.15);
    if (grade === GRADE.easy) s.ease = Math.min(3, s.ease + 0.15);
  }
  if (examDate) {
    const left = daysBetween(date, examDate);
    if (left > 1) s.interval = Math.min(s.interval, Math.max(1, Math.floor(left / 2)));
  }
  s.last = date;
  s.due = addDays(date, s.interval);
  return s;
}

function applyReview(topic, grade, date, examDate) {
  topic.srs = nextSrs(topic.srs, grade, date, examDate);
  if (topic.status === "new") topic.learnedOn = date;
  topic.status = topic.srs.reps >= 3 && grade >= GRADE.good ? "strong" : "learning";
  topic.history.push({ date, grade });
  if (topic.history.length > 60) topic.history.shift();
}

/* Estimated chance of remembering a topic right now (0..1).
 * Calibrated so retention is ~90% on the day a review falls due. */
function retention(topic, date) {
  if (topic.status === "new" || !topic.srs.last) return 0;
  const elapsed = Math.max(0, daysBetween(topic.srs.last, date));
  return Math.pow(0.9, elapsed / Math.max(1, topic.srs.interval));
}

/* Higher = study sooner. Combines overdue-ness, forgetting, difficulty,
 * how often the topic was forgotten, how often it appears in past exams
 * and how close the exam is. */
function topicPriority(topic, date, examDate, examHits = 0) {
  const overdue = topic.srs.due ? Math.max(0, daysBetween(topic.srs.due, date)) : 0;
  const forgetting = topic.status === "new" ? 1 : 1 - retention(topic, date);
  const daysLeft = Math.max(1, daysBetween(date, examDate));
  return overdue * 1.5 + forgetting * 6 + (topic.difficulty - 1) * 2 + topic.srs.lapses * 1.5 + examHits * 1.2 + 20 / daysLeft;
}

/* A topic counts as weak when it is hard, often forgotten or exam-heavy:
 * the planner then projects shorter intervals (more reviews) for it. */
function isWeak(topic, examHits = 0) {
  return topic.difficulty === 3 || topic.srs.lapses >= 2 || topic.srs.ease < 2.0 || examHits >= 2;
}
