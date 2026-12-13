/* Realm — app state, persistence and date helpers.
 *
 * Structured data (subjects, chapters, topics, settings, study log) lives in
 * localStorage. Uploaded files and their extracted text can be large, so they
 * live in IndexedDB and are referenced by material id.
 */

const STORE_KEY = "realmState";
const LEGACY_KEY = "examTrackerData"; // v1 data: [{ id, name, examDate, topics: [{ id, title, nextReview, interval }] }]
const STATE_VERSION = 2;

const DEFAULT_SETTINGS = {
  weekdayMinutes: [60, 120, 120, 120, 120, 120, 90], // Sun..Sat, 0 = rest day
  startTime: "17:00",
  blockLength: 50, // minutes of focus before a break
  breakLength: 10,
  finalRevisionDays: 3,
  blockedDates: [],
  playIntro: true,
};

/* ---------- Dates (always local YYYY-MM-DD strings) ---------- */

const pad2 = (n) => String(n).padStart(2, "0");
const fmtDate = (d) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
function parseDate(s) {
  const [y, m, d] = s.split("-").map(Number);
  return new Date(y, m - 1, d);
}
const todayStr = () => fmtDate(new Date());
function addDays(s, n) {
  const d = parseDate(s);
  d.setDate(d.getDate() + n);
  return fmtDate(d);
}
const daysBetween = (a, b) => Math.round((parseDate(b) - parseDate(a)) / 86400000);
const weekday = (s) => parseDate(s).getDay();

const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

/* ---------- Factories ---------- */

function makeSubject(name, examDate) {
  return { id: uid(), name, examDate, createdOn: todayStr(), chapters: [], topics: [] };
}

function makeChapter(title) {
  return { id: uid(), title };
}

function makeTopic(fields = {}) {
  return {
    id: uid(),
    title: "Untitled topic",
    chapterId: null,
    subtopics: [],
    keyPoints: [],
    sources: [], // [{ materialId, pages: [n] }]
    cards: [], // [{ id, type, q, a, lastGrade }]
    estMinutes: 30,
    difficulty: 2, // 1 easy, 2 medium, 3 hard
    status: "new", // new -> learning -> strong
    learnedOn: null,
    srs: { ease: 2.5, interval: 0, reps: 0, lapses: 0, due: null, last: null },
    history: [], // [{ date, grade }]
    ai: [], // AI-checked answers: [{ date, result, score, gaps: [concept], q }]
    ...fields,
  };
}

/* ---------- Load / save ---------- */

function migrateLegacy(list) {
  return {
    subjects: list.map((s) => {
      const chapter = makeChapter("General");
      return {
        id: String(s.id),
        name: s.name,
        examDate: s.examDate,
        createdOn: todayStr(),
        chapters: [chapter],
        topics: (s.topics || []).map((t, i) => {
          const studied = t.interval > 0;
          const last = studied ? addDays(t.nextReview, -t.interval) : null;
          return makeTopic({
            id: `${t.id}-${i}`,
            title: t.title,
            chapterId: chapter.id,
            status: studied ? "learning" : "new",
            learnedOn: last,
            srs: { ease: 2.5, interval: t.interval || 0, reps: studied ? 1 : 0, lapses: 0, due: studied ? t.nextReview : null, last },
          });
        }),
      };
    }),
  };
}

function normalizeState(raw) {
  const s = raw && typeof raw === "object" ? raw : {};
  return {
    version: STATE_VERSION,
    settings: { ...DEFAULT_SETTINGS, ...(s.settings || {}) },
    subjects: (s.subjects || []).map((subj) => ({
      createdOn: todayStr(),
      chapters: [],
      ...subj,
      topics: (subj.topics || []).map((t) => makeTopic({ ...t, srs: { ...makeTopic().srs, ...(t.srs || {}) } })),
    })),
    materials: s.materials || [],
    selection: s.selection && typeof s.selection === "object" ? s.selection : {}, // subjectId -> [topicId] picked for practice
    log: s.log || [], // [{ date, key, type, subjectId, topicId, minutes, grade }]
    lastSeen: s.lastSeen || null,
  };
}

function loadState() {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    if (raw) return normalizeState(JSON.parse(raw));
  } catch (err) {
    console.error("Could not read saved data", err);
  }
  try {
    const legacy = JSON.parse(localStorage.getItem(LEGACY_KEY));
    if (Array.isArray(legacy) && legacy.length) return normalizeState(migrateLegacy(legacy));
  } catch (err) {
    console.error("Could not migrate v1 data", err);
  }
  return normalizeState({});
}

function saveState(state) {
  localStorage.setItem(STORE_KEY, JSON.stringify(state));
}

/* ---------- IndexedDB: uploaded files + extracted page text ---------- */

const fileStore = {
  _db: null,
  open() {
    if (!this._db) {
      this._db = new Promise((resolve, reject) => {
        const req = indexedDB.open("realm", 1);
        req.onupgradeneeded = () => req.result.createObjectStore("files", { keyPath: "id" });
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
    }
    return this._db;
  },
  async run(mode, fn) {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction("files", mode);
      const req = fn(tx.objectStore("files"));
      tx.oncomplete = () => resolve(req && req.result);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  },
  put(record) { return this.run("readwrite", (s) => s.put(record)); }, // { id, blob?, type, pages: [{ n, text }] }
  get(id) { return this.run("readonly", (s) => s.get(id)); },
  getAll() { return this.run("readonly", (s) => s.getAll()); },
  delete(id) { return this.run("readwrite", (s) => s.delete(id)); },
  clear() { return this.run("readwrite", (s) => s.clear()); },
};

// Ask the browser not to evict uploaded materials under storage pressure.
if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
