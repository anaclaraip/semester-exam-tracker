/* Realm — reading uploaded course materials and turning them into a syllabus.
 *
 * Everything runs locally in the browser; nothing is uploaded anywhere.
 *   extractFile()     PDF (pdf.js), PPTX / DOCX (JSZip + XML), TXT / MD
 *                     -> { format, pages: [{ n, lines: [{ text, size, role }] }] }
 *   analyzeOutline()  slides / notes -> chapters -> topics (+ subtopics, key points)
 *   generateCards()   active-recall questions built from a topic's own content
 *   analyzeExam()     past exams -> individual questions (+ marks, question type)
 *   matchQuestions()  links each exam question to the syllabus topic it tests
 */

const LIBS = {
  pdf: {
    src: "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js",
    integrity: "sha384-/1qUCSGwTur9vjf/z9lmu/eCUYbpOTgSjmpbMQZ1/CtX2v/WcAIKqRv+U1DUCG6e",
  },
  pdfWorker: "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js",
  zip: {
    src: "https://cdnjs.cloudflare.com/ajax/libs/jszip/3.10.1/jszip.min.js",
    integrity: "sha384-+mbV2IY1Zk/X1p/nWllGySJSUN8uMs+gUAN10Or95UBH0fpj6GfKgPmgC5EXieXG",
  },
};

const scriptLoads = {};
function loadScript({ src, integrity }) {
  if (!scriptLoads[src]) {
    scriptLoads[src] = new Promise((resolve, reject) => {
      const el = document.createElement("script");
      el.src = src;
      el.integrity = integrity;
      el.crossOrigin = "anonymous";
      el.onload = resolve;
      el.onerror = () => {
        delete scriptLoads[src];
        el.remove();
        reject(new Error("Could not load the file reader. Check your internet connection and try again."));
      };
      document.head.appendChild(el);
    });
  }
  return scriptLoads[src];
}

/* ---------- Text helpers ---------- */

const STOPWORDS = new Set(
  ("a about above after again against all also am an and any are as at be because been before being below between both but by can could did do does doing down during each " +
    "few for from further had has have having he her here hers him his how i if in into is it its itself just let me more most my no nor not now of off on once only or other " +
    "our out over own same she should so some such than that the their them then there these they this those through to too under until up very was we were what when where which " +
    "while who whom why will with would you your use used using one two three may might must shall also e.g i.e etc via per each within without however therefore thus hence " +
    "example examples following given show shown answer answers question questions marks mark points point part parts explain describe discuss state define give briefly")
    .split(/\s+/)
);

const cleanText = (s) => s.replace(/\s+/g, " ").replace(/^[\s•▪◦●○■□➢►▶–—*\-·]+/, "").trim();
const wordCount = (s) => (s.match(/\S+/g) || []).length;
const normTitle = (s) =>
  s
    .toLowerCase()
    .replace(/\((cont(inued|'d|\.)?|ctd\.?)\)|\bcont(inued|'d|\.)\b/g, "")
    .replace(/\s*[-–:(]?\s*(\d+|[ivx]+)\)?\s*$/i, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

function stem(w) {
  if (w.length > 5 && w.endsWith("ies")) return w.slice(0, -3) + "y";
  if (w.length > 5 && w.endsWith("ing")) return w.slice(0, -3);
  if (w.length > 4 && w.endsWith("es") && !w.endsWith("ses")) return w.slice(0, -2);
  if (w.length > 3 && w.endsWith("s") && !w.endsWith("ss")) return w.slice(0, -1);
  return w;
}
function tokens(text) {
  return (text.toLowerCase().match(/[a-z0-9][a-z0-9-]*[a-z0-9]|[a-z]/g) || [])
    .filter((w) => w.length >= 3 && !STOPWORDS.has(w) && !/^\d+$/.test(w))
    .map(stem);
}

function dedupe(list) {
  const seen = new Set();
  return list.filter((x) => {
    const k = x.toLowerCase();
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

/* Re-join bullet text that a PDF wrapped onto several lines. */
function joinWrapped(lines) {
  const out = [];
  for (const raw of lines) {
    const line = cleanText(raw);
    if (!line) continue;
    const prev = out[out.length - 1];
    if (prev && /^[a-z(]/.test(line) && !/[.:;?!]$/.test(prev)) out[out.length - 1] = `${prev} ${line}`;
    else out.push(line);
  }
  return out;
}

/* Lines repeated on most pages (course name, footer, page numbers) are boilerplate. */
function removeBoilerplate(pages) {
  if (pages.length < 4) return pages;
  const key = (t) => t.toLowerCase().replace(/\d+/g, "#").trim();
  const counts = new Map();
  for (const p of pages) for (const k of new Set(p.lines.map((l) => key(l.text)))) counts.set(k, (counts.get(k) || 0) + 1);
  const limit = Math.max(3, pages.length * 0.5);
  return pages.map((p) => ({
    ...p,
    lines: p.lines.filter((l) => (counts.get(key(l.text)) || 0) < limit && !/^(page\s*)?#(\s*(\/|of)\s*#)?$/.test(key(l.text))),
  }));
}

/* ---------- Extraction ---------- */

async function extractFile(file, onProgress = () => {}) {
  const ext = (file.name.split(".").pop() || "").toLowerCase();
  if (ext === "pdf") return extractPdf(file, onProgress);
  if (ext === "pptx") return extractPptx(file, onProgress);
  if (ext === "docx") return extractDocx(file);
  if (["txt", "md", "markdown"].includes(ext)) return extractPlain(file);
  if (ext === "ppt" || ext === "doc") throw new Error(`.${ext} is an older Office format. Save it as .${ext}x or PDF and upload it again.`);
  throw new Error(`.${ext || "?"} files aren't supported. Use PDF, PPTX, DOCX, TXT or MD.`);
}

async function extractPdf(file, onProgress) {
  await loadScript(LIBS.pdf);
  pdfjsLib.GlobalWorkerOptions.workerSrc = LIBS.pdfWorker;
  const doc = await pdfjsLib.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise;
  const pages = [];
  for (let i = 1; i <= doc.numPages; i++) {
    onProgress(`Reading page ${i} of ${doc.numPages}`);
    const page = await doc.getPage(i);
    const content = await page.getTextContent();
    const lines = [];
    let cur = null;
    for (const it of content.items) {
      if (typeof it.str !== "string") continue;
      const [, , c, d, x, y] = it.transform;
      const size = Math.round(Math.hypot(c, d) * 10) / 10 || it.height || 0;
      if (!cur || Math.abs(cur.y - y) > Math.max(2, size * 0.5)) {
        if (cur) lines.push(cur);
        cur = { text: "", size: 0, y, endX: x };
      }
      if (it.str) {
        const gap = x - cur.endX;
        const needsSpace = cur.text && !/\s$/.test(cur.text) && !/^\s/.test(it.str) && gap > size * 0.15;
        cur.text += (needsSpace ? " " : "") + it.str;
        cur.endX = x + (it.width || 0);
        if (it.str.trim()) cur.size = Math.max(cur.size, size);
      }
      if (it.hasEOL) {
        lines.push(cur);
        cur = null;
      }
    }
    if (cur) lines.push(cur);
    pages.push({ n: i, lines: lines.map((l) => ({ text: cleanText(l.text), size: l.size, role: "body" })).filter((l) => l.text) });
    page.cleanup();
  }
  await doc.destroy();
  return { format: "pdf", pages: removeBoilerplate(pages) };
}

const parseXml = (s) => new DOMParser().parseFromString(s, "application/xml");
const byName = (root, name) => Array.from(root.getElementsByTagNameNS("*", name));
const relTargets = (relsXml) => {
  const map = {};
  if (relsXml) for (const r of byName(parseXml(relsXml), "Relationship")) map[r.getAttribute("Id")] = r.getAttribute("Target");
  return map;
};
const resolvePath = (base, target) => {
  const parts = base.split("/").slice(0, -1);
  for (const seg of target.split("/")) {
    if (seg === "..") parts.pop();
    else if (seg && seg !== ".") parts.push(seg);
  }
  return parts.join("/");
};
const readZip = async (zip, path) => (zip.file(path) ? zip.file(path).async("string") : null);

async function extractPptx(file, onProgress) {
  await loadScript(LIBS.zip);
  const zip = await JSZip.loadAsync(file);

  // Slide order comes from presentation.xml, not from file names.
  let slidePaths = [];
  const pres = await readZip(zip, "ppt/presentation.xml");
  const presRels = relTargets(await readZip(zip, "ppt/_rels/presentation.xml.rels"));
  if (pres) {
    for (const s of byName(parseXml(pres), "sldId")) {
      const rid = s.getAttribute("r:id") || s.getAttributeNS("http://schemas.openxmlformats.org/officeDocument/2006/relationships", "id");
      if (presRels[rid]) slidePaths.push(resolvePath("ppt/presentation.xml", presRels[rid]));
    }
  }
  if (!slidePaths.length) {
    const num = (p) => Number(p.match(/(\d+)\.xml$/)[1]);
    slidePaths = Object.keys(zip.files).filter((p) => /^ppt\/slides\/slide\d+\.xml$/.test(p)).sort((a, b) => num(a) - num(b));
  }

  const layoutTypes = {};
  const pages = [];
  for (let i = 0; i < slidePaths.length; i++) {
    onProgress(`Reading slide ${i + 1} of ${slidePaths.length}`);
    const path = slidePaths[i];
    const xml = await readZip(zip, path);
    if (!xml) continue;
    const doc = parseXml(xml);
    const relsPath = path.replace(/slides\/(slide\d+\.xml)$/, "slides/_rels/$1.rels");
    const rels = relTargets(await readZip(zip, relsPath));
    const lines = [];

    for (const sp of byName(doc, "sp")) {
      const ph = byName(sp, "ph")[0];
      const type = ph ? ph.getAttribute("type") || "body" : "";
      if (["sldNum", "ftr", "dt", "hdr"].includes(type)) continue;
      const role = type === "title" || type === "ctrTitle" ? "title" : type === "subTitle" ? "subtitle" : "body";
      for (const p of byName(sp, "p")) {
        const text = cleanText(byName(p, "t").map((t) => t.textContent).join(""));
        if (text) lines.push({ text, role });
      }
    }
    for (const cell of byName(doc, "tc")) {
      const text = cleanText(byName(cell, "t").map((t) => t.textContent).join(" "));
      if (text) lines.push({ text, role: "body" });
    }

    let layout = "";
    let notes = [];
    for (const target of Object.values(rels)) {
      if (/slideLayout/.test(target)) {
        const lp = resolvePath(path, target);
        if (!(lp in layoutTypes)) {
          const lx = await readZip(zip, lp);
          layoutTypes[lp] = lx ? parseXml(lx).documentElement.getAttribute("type") || "" : "";
        }
        layout = layoutTypes[lp];
      } else if (/notesSlide/.test(target)) {
        const nx = await readZip(zip, resolvePath(path, target));
        if (nx) {
          for (const sp of byName(parseXml(nx), "sp")) {
            const ph = byName(sp, "ph")[0];
            if (!ph || ph.getAttribute("type") !== "body") continue;
            for (const p of byName(sp, "p")) {
              const text = cleanText(byName(p, "t").map((t) => t.textContent).join(""));
              if (text) notes.push({ text, role: "note" });
            }
          }
        }
      }
    }
    pages.push({ n: i + 1, layout, lines: lines.concat(notes) });
  }
  return { format: "pptx", pages };
}

async function extractDocx(file) {
  await loadScript(LIBS.zip);
  const zip = await JSZip.loadAsync(file);
  const xml = await readZip(zip, "word/document.xml");
  if (!xml) throw new Error("This Word file has no readable text.");
  const lines = [];
  for (const p of byName(parseXml(xml), "p")) {
    const text = cleanText(byName(p, "t").map((t) => t.textContent).join(""));
    if (!text) continue;
    const style = (byName(p, "pStyle")[0] || { getAttribute: () => "" }).getAttribute("w:val") || "";
    const outline = byName(p, "outlineLvl")[0];
    let role = "body";
    const m = style.match(/(?:heading|berschrift|titre|kop|rubrik|ttulo|titolo|nagwek)\s?(\d)/i);
    if (/^title$/i.test(style)) role = "title";
    else if (m) role = `h${m[1]}`;
    else if (outline) role = `h${Number(outline.getAttribute("w:val")) + 1}`;
    const runs = byName(p, "r").filter((r) => byName(r, "t").some((t) => t.textContent.trim()));
    const bold = runs.length > 0 && runs.every((r) => byName(r, "b").some((b) => b.getAttribute("w:val") !== "0" && b.getAttribute("w:val") !== "false"));
    lines.push({ text, role, bold });
  }
  return { format: "docx", pages: [{ n: 1, lines }] };
}

async function extractPlain(file) {
  const text = await file.text();
  const lines = [];
  for (const raw of text.split(/\r?\n/)) {
    const m = raw.match(/^(#{1,6})\s+(.*)$/);
    const t = cleanText(m ? m[2] : raw);
    if (t) lines.push({ text: t, role: m ? `h${m[1].length}` : "body" });
  }
  return { format: "text", pages: [{ n: 1, lines }] };
}

/* Plain text per page, stored for "view source" in study sessions. */
const pagesToText = (ex) => ex.pages.map((p) => ({ n: p.n, text: p.lines.map((l) => l.text).join("\n") }));

/* ---------- Syllabus analysis ---------- */

const JUNK_TITLE = /^(outline|agenda|overview|contents?|table of contents|today'?s? (lecture|class|plan)|questions\??|any questions\??|q ?& ?a|thank(s| you)!?|references|bibliography|further reading|reading list|learning (objectives|outcomes)|objectives|acknowledg(e)?ments?|copyright.*|the end)$/i;
const SECTION_TITLE = /^(chapter|part|section|lecture|unit|module|week|topic|lesson|kapitel|cap[ií]tulo|chapitre)\s*[\divx]+\b|^\d+(\.\d+)?\.?\s+[A-Za-z]/i;

function analyzeOutline(ex, fileName, kind) {
  const baseTitle = fileName.replace(/\.[^.]+$/, "").replace(/[_]+/g, " ").trim();
  const words = ex.pages.reduce((n, p) => n + p.lines.reduce((m, l) => m + wordCount(l.text), 0), 0);
  const slideLike = ex.format === "pptx" || (ex.format === "pdf" && (kind === "slides" || (ex.pages.length >= 3 && words / ex.pages.length < 120)));
  const outline = slideLike ? outlineFromSlides(ex, baseTitle) : outlineFromDocument(ex, baseTitle);
  outline.chapters = outline.chapters
    .map((c) => ({ ...c, topics: c.topics.map(finalizeTopic).filter(Boolean) }))
    .filter((c) => c.topics.length);
  return outline;
}

function slideParts(page, format) {
  let title = "";
  let body = [];
  if (format === "pptx") {
    title = page.lines.filter((l) => l.role === "title").map((l) => l.text).join(" ");
    body = page.lines.filter((l) => l.role !== "title").map((l) => l.text);
  } else {
    const lines = page.lines;
    const sizes = lines.map((l) => l.size).filter(Boolean).sort((a, b) => a - b);
    const median = sizes[Math.floor(sizes.length / 2)] || 0;
    const max = sizes[sizes.length - 1] || 0;
    let k = 0;
    // Title = leading line(s) set in the largest type on the page.
    while (k < Math.min(3, lines.length) && max > median * 1.1 && lines[k].size >= max * 0.92) k++;
    if (!k && lines.length && wordCount(lines[0].text) <= 10 && !/[.,;]$/.test(lines[0].text)) k = 1;
    title = lines.slice(0, k).map((l) => l.text).join(" ");
    body = lines.slice(k).map((l) => l.text);
  }
  body = joinWrapped(body);
  return { n: page.n, title: cleanText(title), body, words: body.reduce((n, b) => n + wordCount(b), 0), layout: page.layout || "" };
}

function outlineFromSlides(ex, baseTitle) {
  const slides = ex.pages.map((p) => slideParts(p, ex.format));
  let start = 0;
  let deckTitle = "";
  if (slides[0] && slides[0].title && slides[0].words < 30) {
    deckTitle = slides[0].title;
    start = 1;
  }
  const chapters = [];
  let chapter = null;
  let topic = null;
  const newChapter = (title) => {
    chapter = { title, topics: [] };
    chapters.push(chapter);
    topic = null;
  };

  for (const s of slides.slice(start)) {
    if (!s.title && !s.body.length) continue;
    const isSection = s.title && (s.layout === "secHead" || (SECTION_TITLE.test(s.title) && s.words <= 12));
    if (isSection) {
      newChapter(s.title);
      continue;
    }
    if (!chapter) newChapter(deckTitle || baseTitle);
    if (s.title && JUNK_TITLE.test(s.title.replace(/[:.]$/, ""))) continue;
    const title = s.title || (topic ? topic.title : s.body[0].split(/\s+/).slice(0, 6).join(" "));
    if (topic && normTitle(topic.title) === normTitle(title)) {
      topic.points.push(...s.body);
      topic.pages.push(s.n);
      topic.words += s.words;
    } else {
      topic = { title: title.replace(/\s*\((cont(inued|'d|\.)?)\)\s*$/i, ""), points: [...s.body], pages: [s.n], words: s.words };
      chapter.topics.push(topic);
    }
  }
  return { title: deckTitle || baseTitle, chapters };
}

function outlineFromDocument(ex, baseTitle) {
  const lines = [];
  for (const p of ex.pages) for (const l of p.lines) lines.push({ ...l, page: p.n });

  // Work out which lines are headings and at what level.
  let levelOf = () => 0;
  const styled = [...new Set(lines.filter((l) => /^h\d$/.test(l.role)).map((l) => Number(l.role[1])))].sort();
  if (styled.length) {
    levelOf = (l) => (/^h\d$/.test(l.role) ? Math.min(3, styled.indexOf(Number(l.role[1])) + 1) : 0);
  } else if (ex.format === "pdf") {
    const chars = new Map();
    for (const l of lines) chars.set(l.size, (chars.get(l.size) || 0) + l.text.length);
    const bodySize = [...chars.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || 0;
    const isHead = (l) => l.size >= bodySize * 1.12 && wordCount(l.text) <= 14 && !/[.,;]$/.test(l.text) && /[a-z]/i.test(l.text);
    const levels = [...new Set(lines.filter(isHead).map((l) => Math.round(l.size * 2) / 2))].sort((a, b) => b - a).slice(0, 3);
    if (levels.length) levelOf = (l) => (isHead(l) ? levels.indexOf(Math.round(l.size * 2) / 2) + 1 || 3 : 0);
  }
  if (!lines.some((l) => levelOf(l))) {
    // Numbered headings: "2 Sorting", "2.3 Merge sort"
    const num = /^(\d{1,2})((?:\.\d{1,2}){0,2})\.?\s+[A-Z]/;
    const bolds = lines.filter((l) => l.bold && wordCount(l.text) <= 12).length;
    levelOf = (l) => {
      const m = l.text.match(num);
      if (m && wordCount(l.text) <= 12 && !/[.,;]$/.test(l.text)) return Math.min(3, 1 + (m[2].match(/\./g) || []).length);
      if (bolds >= 2 && l.bold && wordCount(l.text) <= 12) return 2;
      return 0;
    };
  }

  const used = [...new Set(lines.map(levelOf).filter(Boolean))].sort();
  const chapterLevel = used.length >= 2 ? used[0] : null;
  const topicLevel = used.length >= 2 ? used[1] : used[0];
  const docTitle = lines.find((l) => l.role === "title")?.text || baseTitle;

  const chapters = [];
  let chapter = null;
  let topic = null;
  let intro = [];
  const ensureChapter = () => {
    if (!chapter) {
      chapter = { title: docTitle, topics: [] };
      chapters.push(chapter);
    }
  };
  for (const l of lines) {
    if (l.role === "title") continue;
    const lvl = levelOf(l);
    if (lvl && lvl === chapterLevel) {
      chapter = { title: l.text, topics: [] };
      chapters.push(chapter);
      topic = null;
    } else if (lvl && lvl === topicLevel) {
      ensureChapter();
      topic = { title: l.text, points: [], subtopics: [], text: [], pages: [l.page], words: 0 };
      chapter.topics.push(topic);
    } else if (lvl && topic) {
      topic.subtopics.push(l.text);
    } else if (topic) {
      topic.text.push(l.text);
      topic.words += wordCount(l.text);
      if (!topic.pages.includes(l.page)) topic.pages.push(l.page);
    } else {
      intro.push(l.text);
    }
  }

  if (!topicLevel) {
    // No headings at all: cut the text into ~350-word study chunks named after their main terms.
    const sentences = splitSentences(intro.join(" "));
    intro = [];
    ensureChapter();
    let chunk = [];
    const flush = () => {
      if (!chunk.length) return;
      chapter.topics.push({ title: keywordTitle(chunk.join(" ")), points: [], subtopics: [], text: chunk, pages: [], words: wordCount(chunk.join(" ")) });
      chunk = [];
    };
    for (const s of sentences) {
      chunk.push(s);
      if (wordCount(chunk.join(" ")) > 350) flush();
    }
    flush();
  } else if (wordCount(intro.join(" ")) >= 40) {
    ensureChapter();
    chapters[0].topics.unshift({ title: "Introduction", points: [], subtopics: [], text: intro, pages: [1], words: wordCount(intro.join(" ")) });
  }

  // Prose -> key sentences (definitions and on-topic sentences first, original order kept).
  for (const c of chapters) {
    for (const t of c.topics) {
      if (!t.text) continue;
      const titleTokens = new Set(tokens(t.title));
      const scored = splitSentences(joinWrapped(t.text).join(" "))
        .map((s, i) => {
          const n = wordCount(s);
          let score = 0;
          if (DEFINITION.test(s) || TERM_COLON.test(s)) score += 3;
          if (tokens(s).some((w) => titleTokens.has(w))) score += 1;
          if (n >= 6 && n <= 40) score += 1;
          return { s, i, score, n };
        })
        .filter((x) => x.n >= 4);
      t.points = scored.sort((a, b) => b.score - a.score).slice(0, 10).sort((a, b) => a.i - b.i).map((x) => x.s);
      if (!t.points.length) t.points = joinWrapped(t.text).slice(0, 10);
    }
  }
  return { title: docTitle, chapters };
}

function splitSentences(text) {
  return (text.match(/[^.!?]+(?:[.!?]+(?=\s+[A-Z(\d"']|\s*$)|$)/g) || []).map((s) => s.trim()).filter(Boolean);
}

function keywordTitle(text) {
  const freq = new Map();
  for (const w of text.toLowerCase().match(/[a-z][a-z-]{3,}/g) || []) if (!STOPWORDS.has(w)) freq.set(w, (freq.get(w) || 0) + 1);
  const top = [...freq.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([w]) => w);
  if (!top.length) return "Study notes";
  const t = top.join(", ");
  return t[0].toUpperCase() + t.slice(1);
}

function finalizeTopic(t) {
  const title = cleanText(t.title).slice(0, 120);
  if (!title) return null;
  const points = dedupe(joinWrapped(t.points || []).filter((p) => wordCount(p) >= 2 && normTitle(p) !== normTitle(title)));
  const subtopics = dedupe([...(t.subtopics || []), ...points.filter((p) => wordCount(p) <= 7 && !/[.:;,]$/.test(p))]).slice(0, 10);
  const words = t.words || points.reduce((n, p) => n + wordCount(p), 0);
  return {
    title,
    subtopics,
    keyPoints: points.slice(0, 15),
    pages: [...new Set(t.pages || [])],
    estMinutes: Math.min(60, Math.max(20, Math.round((15 + words / 40) / 5) * 5)),
  };
}

/* ---------- Active-recall questions ---------- */

const DEFINITION = /^(?:an?\s+|the\s+)?([A-Za-z][\w\s\-'/()]{1,50}?)\s+(is|are|refers to|is defined as|are defined as|means|describes|represents|is called)\s+(.{8,})$/i;
const TERM_COLON = /^([A-Z][\w\s\-'/()]{1,45}?)\s*[:–—]\s+(.{12,})$/;
const PRONOUN_START = /^(it|this|that|these|those|there|which|he|she|they|we|you|i|here|what|how|why|when)\b/i;

function generateCards(topic) {
  const cards = [];
  const add = (type, q, a) => cards.push({ id: uid(), type, q, a, lastGrade: null });
  const summary = (topic.subtopics.length >= 3 ? topic.subtopics : topic.keyPoints).slice(0, 6);
  add("recall", `Explain “${topic.title}” in your own words. What are the key ideas?`, summary.join("\n") || "Compare your answer with your notes for this topic.");
  if (topic.subtopics.length >= 3) add("list", `Name the main parts of “${topic.title}” (${Math.min(6, topic.subtopics.length)}).`, topic.subtopics.slice(0, 6).join("\n"));

  const used = new Set();
  let defs = 0;
  for (const p of topic.keyPoints) {
    if (defs >= 3) break;
    let m = p.match(TERM_COLON);
    if (m && wordCount(m[1]) <= 6 && !PRONOUN_START.test(m[1])) {
      add("define", `Define: ${m[1].trim()}`, m[2].trim());
    } else if ((m = p.match(DEFINITION)) && wordCount(m[1]) <= 7 && !PRONOUN_START.test(m[1])) {
      const verb = /^are\b/i.test(m[2]) ? "are" : "is";
      add("define", `What ${verb} ${m[1].trim()}?`, p);
    } else continue;
    used.add(p);
    defs++;
  }

  const allText = topic.keyPoints.join(" ").toLowerCase();
  let clozes = 0;
  for (const p of topic.keyPoints) {
    if (clozes >= 2 || used.has(p) || wordCount(p) < 7) continue;
    let best = null;
    for (const w of p.match(/[A-Za-z][\w-]{3,}|\d[\d.,%]*/g) || []) {
      if (STOPWORDS.has(w.toLowerCase())) continue;
      let score = w.length / 3;
      if (/^[A-Z]/.test(w) && p.indexOf(w) > 0) score += 2;
      if (/\d/.test(w)) score += 2;
      if (allText.split(w.toLowerCase()).length > 2) score += 1;
      if (!best || score > best.score) best = { w, score };
    }
    if (!best || best.score < 2.5) continue;
    add("cloze", `Fill in the blank: ${p.replace(best.w, "_____")}`, `${best.w}\n${p}`);
    clozes++;
  }
  return cards;
}

/* ---------- Past exams ---------- */

const QUESTION_VERBS = ["define", "explain", "describe", "compare", "contrast", "calculate", "compute", "derive", "prove", "show", "discuss", "evaluate", "analyse", "analyze", "draw", "sketch", "list", "state", "solve", "design", "implement", "write", "justify", "outline", "identify", "determine", "estimate"];
const VERB_GROUP = { analyze: "analyse", contrast: "compare", compute: "calculate", sketch: "draw", show: "prove" };

function analyzeExam(ex) {
  const lines = [];
  for (const p of ex.pages) for (const l of p.lines) lines.push(l.text);
  const keyword = /^(?:question|q|problem|exercise|task|aufgabe|quest[aã]o|pregunta)\s*\.?\s*(\d{1,2})\b/i;
  const numbered = /^(\d{1,2})\s*[.)]\s+(?=[A-Za-z(])/;
  const useKeyword = lines.filter((l) => keyword.test(l)).length >= 2;

  const blocks = [];
  let cur = null;
  let expected = 1;
  for (const line of lines) {
    let num = null;
    if (useKeyword) {
      const m = line.match(keyword);
      if (m) num = Number(m[1]);
    } else {
      const m = line.match(numbered);
      if (m && Number(m[1]) === expected) num = Number(m[1]);
    }
    if (num !== null) {
      cur = { num, lines: [line] };
      blocks.push(cur);
      expected = num + 1;
    } else if (cur) {
      cur.lines.push(line);
    }
  }

  let texts = blocks.map((b) => joinWrapped(b.lines).join(" "));
  if (texts.length < 2) {
    // No numbering: treat every question sentence / instruction as a question.
    const verbStart = new RegExp(`^(${QUESTION_VERBS.join("|")})\\b`, "i");
    texts = splitSentences(joinWrapped(lines).join(" ")).filter((s) => /\?$/.test(s) || verbStart.test(s));
  }

  return texts
    .map((text) => text.replace(/\s+/g, " ").trim().slice(0, 1500))
    .filter((text) => wordCount(text) >= 4)
    .map((text) => {
      const marks = text.match(/(\d{1,3})\s*(?:marks?|points?|pts)\b/i);
      const lower = text.toLowerCase();
      let type = "other";
      let at = Infinity;
      for (const v of QUESTION_VERBS) {
        const i = lower.search(new RegExp(`\\b${v}\\b`));
        if (i >= 0 && i < at) {
          at = i;
          type = VERB_GROUP[v] || v;
        }
      }
      return { id: uid(), text, marks: marks ? Number(marks[1]) : null, type, topicId: null };
    });
}

/* Link each question to the topic whose vocabulary it shares most (idf-weighted). */
function matchQuestions(subject, questions) {
  const docs = subject.topics.map((t) => {
    const w = new Map();
    const addAll = (list, weight) => list.forEach((tok) => w.set(tok, Math.max(w.get(tok) || 0, weight)));
    addAll(tokens(t.keyPoints.join(" ")), 1);
    addAll(tokens(t.subtopics.join(" ")), 2);
    addAll(tokens(t.title), 3);
    return { id: t.id, w };
  });
  const df = new Map();
  for (const d of docs) for (const tok of d.w.keys()) df.set(tok, (df.get(tok) || 0) + 1);
  const idf = (tok) => Math.log((docs.length + 1) / ((df.get(tok) || 0) + 0.5));

  const valid = new Set(subject.topics.map((t) => t.id));
  for (const q of questions) {
    // Links set by hand or by the AI analysis are kept while their topic exists.
    if (q.pinned && q.topicId && valid.has(q.topicId)) continue;
    const qt = new Set(tokens(q.text));
    let best = null;
    for (const d of docs) {
      let score = 0;
      let shared = 0;
      let strong = false;
      for (const tok of qt) {
        const w = d.w.get(tok);
        if (!w) continue;
        score += idf(tok) * w;
        shared++;
        if (w >= 2) strong = true;
      }
      score /= Math.log(3 + d.w.size);
      if ((shared >= 2 || strong) && (!best || score > best.score)) best = { id: d.id, score };
    }
    q.topicId = best && best.score >= 0.6 ? best.id : null;
  }
  return questions;
}
