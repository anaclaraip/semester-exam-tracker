// Load saved subjects or start with an empty array
let subjects = JSON.parse(localStorage.getItem("examTrackerData")) || [];

const subjectForm = document.getElementById("subject-form");
const subjectsContainer = document.getElementById("subjects-container");
const dueList = document.getElementById("due-list");
const dueCount = document.getElementById("due-count");

// Helper: Get today's date string in local YYYY-MM-DD format
function getTodayStr() {
  const now = new Date();
  const offset = now.getTimezoneOffset() * 60000;
  return new Date(now - offset).toISOString().split("T")[0];
}

// Helper: Add N days to today and return YYYY-MM-DD
function addDaysToToday(days) {
  const date = new Date();
  date.setDate(date.getDate() + days);
  const offset = date.getTimezoneOffset() * 60000;
  return new Date(date - offset).toISOString().split("T")[0];
}

// Helper: Calculate whole days between today and an exam date
function getDaysRemaining(examDateStr) {
  const today = new Date(getTodayStr() + "T00:00:00");
  const exam = new Date(examDateStr + "T00:00:00");
  const diffMs = exam - today;
  return Math.ceil(diffMs / (1000 * 60 * 60 * 24));
}

function saveAndRender() {
  localStorage.setItem("examTrackerData", JSON.stringify(subjects));
  render();
}

// Add a new exam subject
subjectForm.addEventListener("submit", (e) => {
  e.preventDefault();
  const nameInput = document.getElementById("subject-name");
  const dateInput = document.getElementById("exam-date");

  subjects.push({
    id: Date.now().toString(),
    name: nameInput.value.trim(),
    examDate: dateInput.value,
    topics: []
  });

  subjectForm.reset();
  saveAndRender();
});

// Add a topic to a specific subject
function addTopic(subjectId, title) {
  const subject = subjects.find((s) => s.id === subjectId);
  if (!subject || !title.trim()) return;

  subject.topics.push({
    id: Date.now().toString(),
    title: title.trim(),
    nextReview: getTodayStr(), // New topics are due immediately
    interval: 0
  });

  saveAndRender();
}

// Update spaced repetition schedule (1, 3, or 7 days)
function reviewTopic(subjectId, topicId, daysToAdd) {
  const subject = subjects.find((s) => s.id === subjectId);
  const topic = subject?.topics.find((t) => t.id === topicId);
  if (!topic) return;

  topic.interval = daysToAdd;
  topic.nextReview = addDaysToToday(daysToAdd);
  saveAndRender();
}

function deleteSubject(subjectId) {
  subjects = subjects.filter((s) => s.id !== subjectId);
  saveAndRender();
}

// Render the entire dashboard
function render() {
  const todayStr = getTodayStr();
  subjectsContainer.innerHTML = "";
  dueList.innerHTML = "";

  let dueTopics = [];

  subjects.forEach((subject) => {
    const daysLeft = getDaysRemaining(subject.examDate);
    const badgeText = daysLeft < 0 ? "Exam passed" : daysLeft === 0 ? "Today!" : `${daysLeft}d left`;
    const isUrgent = daysLeft >= 0 && daysLeft <= 7;

    // Collect topics due today or overdue
    subject.topics.forEach((topic) => {
      if (topic.nextReview <= todayStr) {
        dueTopics.push({ subjectId: subject.id, subjectName: subject.name, topic });
      }
    });

    // Build subject card
    const card = document.createElement("article");
    card.className = "card";
    card.innerHTML = `
      <div class="subject-header">
        <div>
          <strong>${subject.name}</strong>
          <div style="font-size: 0.85rem; color: var(--muted);">Exam: ${subject.examDate}</div>
        </div>
        <div>
          <span class="badge ${isUrgent ? "urgent" : ""}">${badgeText}</span>
          <button class="btn-delete" data-delete-subject="${subject.id}" title="Delete subject">✕</button>
        </div>
      </div>

      <form class="topic-form" data-subject-id="${subject.id}" style="margin-bottom: 0.75rem;">
        <input type="text" placeholder="Add study topic..." required />
        <button type="submit">+</button>
      </form>

      <div class="topics-list">
        ${subject.topics.length === 0 ? `<p style="font-size: 0.85rem;">No topics added yet.</p>` : ""}
        ${subject.topics
          .map(
            (t) => `
          <div class="topic-item">
            <div>
              <div>${t.title}</div>
              <small style="color: var(--muted);">Next review: ${t.nextReview <= todayStr ? "<strong>Today</strong>" : t.nextReview}</small>
            </div>
            <div class="review-btns">
              <button class="btn-hard" data-review="${subject.id}|${t.id}|1">Hard (1d)</button>
              <button class="btn-good" data-review="${subject.id}|${t.id}|3">Good (3d)</button>
              <button class="btn-easy" data-review="${subject.id}|${t.id}|7">Easy (7d)</button>
            </div>
          </div>
        `
          )
          .join("")}
      </div>
    `;
    subjectsContainer.appendChild(card);
  });

  // Render Due Today summary box
  dueCount.textContent = dueTopics.length;
  if (dueTopics.length === 0) {
    dueList.innerHTML = `<li style="color: var(--muted); list-style: none;">All caught up for today!</li>`;
  } else {
    dueTopics.forEach(({ subjectId, subjectName, topic }) => {
      const li = document.createElement("li");
      li.className = "topic-item";
      li.innerHTML = `
        <span><strong>[${subjectName}]</strong> ${topic.title}</span>
        <div class="review-btns">
          <button class="btn-hard" data-review="${subjectId}|${topic.id}|1">Hard</button>
          <button class="btn-good" data-review="${subjectId}|${topic.id}|3">Good</button>
          <button class="btn-easy" data-review="${subjectId}|${topic.id}|7">Easy</button>
        </div>
      `;
      dueList.appendChild(li);
    });
  }

  attachDynamicListeners();
}

function attachDynamicListeners() {
  document.querySelectorAll(".topic-form").forEach((form) => {
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      const input = form.querySelector("input");
      addTopic(form.dataset.subjectId, input.value);
    });
  });

  document.querySelectorAll("[data-review]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const [subjectId, topicId, days] = btn.dataset.review.split("|");
      reviewTopic(subjectId, topicId, Number(days));
    });
  });

  document.querySelectorAll("[data-delete-subject]").forEach((btn) => {
    btn.addEventListener("click", () => deleteSubject(btn.dataset.deleteSubject));
  });
}

// Initial render on page load
render();
