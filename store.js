/* Realm — app state, persistence and date helpers.
 *
 * Structured data (subjects, chapters, topics, settings, study log) lives in
 * localStorage. Uploaded files and their extracted text can be large, so they
 * live in IndexedDB and are referenced by material id.
 */

const STORE_KEY = "realmState";
const LEGACY_KEY = "examTrackerData"; // v1 data: [{ id, name, examDate, topics: [{ id, title, nextReview, interval }] }]
const STATE_VERSION = 3; // v3: learning objectives, LEARN/PRACTISE/MASTER stages, subject profiles, mock exams

const DEFAULT_SETTINGS = {
  weekdayMinutes: [60, 120, 120, 120, 120, 120, 90], // Sun..Sat, 0 = rest day
  startTime: "17:00",
  blockLength: 50, // minutes of focus before a break
  breakLength: 10,
  finalRevisionDays: 3,
  blockedDates: [],
  playIntro: true,
  aiMonthlyLimit: 5, // US$ per calendar month; 0 = no AI requests at all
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
  return {
    id: uid(),
    name,
    examDate,
    createdOn: todayStr(),
    chapters: [],
    topics: [],
    profile: null, // { type, source: "auto" | "ai" | "user", reason } — see methods.js
    priorKnowledge: "none", // none | some | good: shortens LEARN time estimates
    examFormat: null, // { minutes, marks } set by the student or learned from past papers
  };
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
    // ---- v3: learning system (see learning.js) ----
    objectives: [], // [{ id, text, kind: theory|application|problem|exam, origin, evidence: [{ d, s, m, st }] }]
    stage: "learn", // learn -> practise -> master
    stageLog: [], // [{ date, from, to }]
    masteredOn: null,
    spent: { learn: 0, practise: 0, master: 0 }, // actual minutes studied per stage
    relevance: "core", // core | supporting | supplementary (from document analysis)
    summary: "",
    definitions: [], // [{ term, definition }]
    formulas: [], // [{ formula, meaning }]
    examples: [],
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
    subjects: (s.subjects || []).map((subj) => {
      const subject = { createdOn: todayStr(), chapters: [], profile: null, priorKnowledge: "none", examFormat: null, ...subj };
      // Topics saved before v3 have no objectives or stage: ensureLearning() (learning.js)
      // derives them from the topic's own content and its review history, so progress carries over.
      subject.topics = (subj.topics || []).map((t) => {
        const topic = makeTopic({ ...t, srs: { ...makeTopic().srs, ...(t.srs || {}) }, spent: { learn: 0, practise: 0, master: 0, ...(t.spent || {}) } });
        if (typeof ensureLearning === "function") ensureLearning(topic, subject);
        return topic;
      });
      return subject;
    }),
    materials: s.materials || [],
    selection: s.selection && typeof s.selection === "object" ? s.selection : {}, // subjectId -> [topicId] picked for practice
    subSelection: s.subSelection && typeof s.subSelection === "object" ? s.subSelection : {}, // topicId -> [subtopic] focus within a picked topic
    mocks: s.mocks || [], // summaries; full papers and answers live in the vault (IndexedDB)
    log: s.log || [], // [{ date, key, type, subjectId, topicId, minutes, actual, grade }]
    lastSeen: s.lastSeen || null,
    migratedFrom: s.version && s.version < STATE_VERSION ? s.version : s.migratedFrom || null,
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

/* ---------- IndexedDB ----------
 *   files: uploaded files + extracted page text, by material id
 *   vault: larger learning records that would crowd localStorage
 *          (attempt history, missed questions, mock exams, AI cache), by key */

function openRealmDb() {
  if (!openRealmDb.db) {
    openRealmDb.db = new Promise((resolve, reject) => {
      const req = indexedDB.open("realm", 2);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains("files")) db.createObjectStore("files", { keyPath: "id" });
        if (!db.objectStoreNames.contains("vault")) db.createObjectStore("vault", { keyPath: "key" });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
      req.onblocked = () => reject(new Error("Close other Realm tabs so the database can be upgraded."));
    });
  }
  return openRealmDb.db;
}

function idbRun(storeName, mode, fn) {
  return openRealmDb().then(
    (db) =>
      new Promise((resolve, reject) => {
        const tx = db.transaction(storeName, mode);
        const req = fn(tx.objectStore(storeName));
        tx.oncomplete = () => resolve(req && req.result);
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error);
      })
  );
}

const vault = {
  async get(key) {
    const rec = await idbRun("vault", "readonly", (s) => s.get(key));
    return rec ? rec.value : undefined;
  },
  set(key, value) { return idbRun("vault", "readwrite", (s) => s.put({ key, value })); },
  del(key) { return idbRun("vault", "readwrite", (s) => s.delete(key)); },
  async all(prefix = "") {
    const range = prefix ? IDBKeyRange.bound(prefix, prefix + "\uffff") : undefined;
    return (await idbRun("vault", "readonly", (s) => s.getAll(range))) || [];
  },
  async delPrefix(prefix) {
    for (const rec of await this.all(prefix)) await this.del(rec.key);
  },
  clear() { return idbRun("vault", "readwrite", (s) => s.clear()); },
};

const fileStore = {
  open: openRealmDb,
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
