/* Realm — subject-specific learning methods.
 *
 * Every subject gets a profile type that decides how its sessions are built:
 * what LEARN teaches with, what PRACTISE drills, which question formats the
 * quizzes use, and how much time each stage needs (see estimate.js).
 *
 * The type is detected from the subject's name and the actual content of its
 * topics (formulas, numbers, code, definitions). Claude can also set it during
 * document analysis, and the student can always override it. The reason is
 * kept so the student can see why a method was recommended.
 */

const SUBJECT_TYPES = {
  quantitative: {
    label: "Calculation and problem-solving",
    examples: "mathematics, accounting, physics, mechanics, statistics",
    methods: [
      ["Understand formulas and the ideas behind them", "A formula you understand is one you can adapt; a memorised one breaks on the first variation."],
      ["Worked examples, step by step", "Seeing every step of a solved problem shows the method before you have to produce it."],
      ["Guided problem-solving", "Hints on the first problems keep you moving while the method is still new."],
      ["Independent exercises with new numbers", "Exams test whether you can solve problems alone, so PRACTISE removes the guidance."],
      ["Repeat the calculations you got wrong", "Errors cluster in specific steps; repeating those steps fixes them fastest."],
      ["Timed exam-style questions", "MASTER rehearses the time pressure and the question style of your exam."],
    ],
    stages: {
      learn: "Formulas, what they mean, and fully worked examples.",
      practise: "Guided problems first, then independent problems with increasing difficulty.",
      master: "Spaced repetition of methods, mixed and timed exam questions, mock exams.",
    },
    formats: ["calculation", "short_answer", "multiple_choice", "explain"],
    split: { learn: 0.75, practise: 1.7, master: 0.65 },
  },
  conceptual: {
    label: "Concepts and theory",
    examples: "business management, law, history, biology, social sciences",
    methods: [
      ["Structured summaries", "Seeing how the ideas fit together makes them easier to remember and to explain."],
      ["Active recall", "Retrieving an idea from memory strengthens it far more than re-reading it."],
      ["Explain concepts in your own words", "If you can explain it without the slides, you understand it."],
      ["Relationships between concepts", "Exam questions often ask you to compare, contrast or connect ideas."],
      ["Flashcards for key terms", "Precise definitions are worth marks and are quick to drill."],
      ["Practice questions and case studies", "Applying theory to a case is how most theory exams award the top marks."],
    ],
    stages: {
      learn: "Structured summary, key terms and definitions, how the concepts relate.",
      practise: "Explain, compare and apply the concepts to cases and examples.",
      master: "Active recall, flashcards, mixed questions and exam-style answers under time.",
    },
    formats: ["explain", "short_answer", "multiple_choice", "true_false", "case"],
    split: { learn: 1.0, practise: 0.8, master: 0.8 },
  },
  programming: {
    label: "Programming and computer science",
    examples: "programming, algorithms, databases, software engineering",
    methods: [
      ["Understand the concept first", "Code makes sense once you know what problem the construct solves."],
      ["Study code examples", "Reading working code shows idioms and structure you will reuse."],
      ["Follow step-by-step traces", "Tracing what the code does line by line builds an accurate mental model."],
      ["Write code independently", "Writing it yourself is the skill the exam and the job actually test."],
      ["Debugging exercises", "Finding bugs in code trains you to spot your own mistakes."],
      ["Practical challenges", "Larger tasks combine several concepts, as exam questions do."],
    ],
    stages: {
      learn: "Concept explanation, annotated code examples and step-by-step traces.",
      practise: "Write, trace and debug code yourself, with increasing difficulty.",
      master: "Timed coding and tracing questions, mixed topics, mock exams.",
    },
    formats: ["code", "short_answer", "multiple_choice", "explain"],
    split: { learn: 0.8, practise: 1.5, master: 0.6 },
  },
  memorisation: {
    label: "Vocabulary and memorisation",
    examples: "languages, anatomy, pharmacology, terminology-heavy subjects",
    methods: [
      ["Flashcards with spaced repetition", "Large amounts of facts stick when reviewed just before you would forget them."],
      ["Active recall without prompts", "Producing the answer from memory is what the exam asks for."],
      ["Group related items", "Learning items in meaningful groups makes each easier to recall."],
      ["Use it in context", "Using a term or word in a sentence or example deepens memory."],
      ["Frequent short sessions", "Short, frequent sessions beat long cramming sessions for memorisation."],
    ],
    stages: {
      learn: "Grouped key terms with meanings and examples.",
      practise: "Recall without prompts and use the terms in new contexts.",
      master: "Spaced flashcard reviews and mixed recall under time.",
    },
    formats: ["short_answer", "multiple_choice", "true_false", "explain"],
    split: { learn: 0.8, practise: 0.5, master: 1.1 },
  },
};

const TYPE_KEYWORDS = {
  quantitative: /\b(math|maths|mathematics|calculus|algebra|analysis|statistic|probabilit|accounting|finance|financial|econometric|physics|mechanic|thermodynamic|engineering|circuits?|chemistry|cost accounting|bookkeeping|linear|differential|geometry|numerical)/i,
  programming: /\b(programming|java|python|c\+\+|javascript|software|algorithm|data structure|database|sql|computer science|informatics|coding|web development|operating system)/i,
  memorisation: /\b(vocabulary|language|spanish|french|german|english|italian|portuguese|chinese|japanese|latin|anatomy|pharmacolog|terminology|grammar)/i,
  conceptual: /\b(management|business|marketing|law|legal|history|philosophy|sociology|psychology|politic|ethics|organi[sz]ational|strategy|economics|biology|literature)/i,
};

function contentSignals(subject) {
  const text = subject.topics
    .map((t) => [t.title, ...(t.keyPoints || []), ...(t.subtopics || []), ...(t.formulas || []).map((f) => f.formula)].join(" "))
    .join(" ");
  const words = Math.max(1, (text.match(/\S+/g) || []).length);
  const math = (text.match(/[=+−×÷∑∫√≤≥^]|\d+\s*[*/]\s*\d+|\b(equation|formula|calculate|derivative|integral|matrix|ratio|percentage)\b/gi) || []).length;
  const code = (text.match(/[{};]|=>|\b(function|class|return|while|for\s*\(|if\s*\(|def |print\(|var |int |public |void )\b/g) || []).length;
  const defs = (text.match(/\b(is defined as|refers to|means|definition)\b/gi) || []).length;
  return { math: math / words, code: code / words, defs: defs / words, formulas: subject.topics.reduce((n, t) => n + (t.formulas || []).length, 0) };
}

/* Best guess at the subject type, with the reason in plain words. */
function detectSubjectType(subject) {
  const name = subject.name || "";
  const sig = contentSignals(subject);
  const named = Object.keys(TYPE_KEYWORDS).find((k) => TYPE_KEYWORDS[k].test(name));
  if (sig.code > 0.03) return { type: "programming", reason: "Your materials contain a lot of code." };
  if (sig.math > 0.04 || sig.formulas >= 3) {
    if (named === "programming") return { type: "programming", reason: `“${name}” is a computing subject.` };
    return { type: "quantitative", reason: "Your materials contain many formulas and calculations." };
  }
  if (named) return { type: named, reason: `“${name}” is usually ${SUBJECT_TYPES[named].label.toLowerCase()}, like ${SUBJECT_TYPES[named].examples}.` };
  if (sig.defs > 0.004) return { type: "conceptual", reason: "Your materials are mostly definitions and explanations." };
  return { type: "conceptual", reason: "No calculations or code were found, so Realm treats it as a theory subject. Change it if that's wrong." };
}

function subjectType(subject) {
  if (!subject) return "conceptual";
  if (subject.profile && SUBJECT_TYPES[subject.profile.type]) return subject.profile.type;
  return detectSubjectType(subject).type;
}

/* The profile shown to the student: type, recommended methods and why. */
function subjectProfile(subject) {
  const stored = subject.profile && SUBJECT_TYPES[subject.profile.type] ? subject.profile : null;
  const auto = stored && stored.source !== "auto" ? null : detectSubjectType(subject);
  const type = stored && stored.source !== "auto" ? stored.type : auto.type;
  const reason = stored && stored.source !== "auto" ? stored.reason : auto.reason;
  const source = stored && stored.source !== "auto" ? stored.source : "auto";
  return { type, reason, source, ...SUBJECT_TYPES[type] };
}
