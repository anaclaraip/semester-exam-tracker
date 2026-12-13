/* A stand-in for the Anthropic client, installed into the app's realmAI.
 *
 * Only the network call is replaced: realmAI.run still builds the request,
 * checks the spending limit, reads and writes the result cache, tracks usage,
 * handles refusals and parses the JSON reply. Each reply is generated from the
 * request itself (ids in the prompt), shaped like the real structured output.
 */

const aiLog = []; // every request the app sent: { task, params }

function installAI({ refuse = false, fail = null } = {}) {
  const realmAI = G("realmAI");
  const schemas = {
    analyse: G("ANALYSIS_SCHEMA"),
    exam: G("EXAM_SCHEMA"),
    objectives: G("OBJECTIVES_SCHEMA"),
    lesson: G("LESSON_SCHEMA"),
    quiz: G("QUIZ_SCHEMA"),
    mark: G("MARK_SCHEMA"),
    mock: G("MOCK_SCHEMA"),
  };
  class APIError extends Error {}
  const Anthropic = { APIError, AuthenticationError: class extends APIError {}, PermissionDeniedError: class extends APIError {}, RateLimitError: class extends APIError {}, BadRequestError: class extends APIError {}, APIConnectionError: class extends APIError {} };
  const client = {
    models: { retrieve: async () => ({ id: "claude-opus-5-5" }) },
    beta: {
      messages: {
        stream(params) {
          const kind = Object.keys(schemas).find((k) => schemas[k] === params.output_config.format.schema);
          aiLog.push({ kind, params });
          return {
            async finalMessage() {
              await wait(20);
              if (fail) throw new Anthropic.RateLimitError(fail);
              if (refuse) return { stop_reason: "refusal", usage: { input_tokens: 10, output_tokens: 0 }, content: [] };
              const prompt = params.messages[0].content.filter((b) => b.type === "text").map((b) => b.text).join("\n");
              const body = REPLIES[kind](prompt, params);
              return { stop_reason: "end_turn", usage: { input_tokens: 20000, output_tokens: 2000, cache_read_input_tokens: 5000, cache_creation_input_tokens: 0 }, content: [{ type: "text", text: JSON.stringify(body) }] };
            },
          };
        },
      },
    },
  };
  realmAI.client = async () => ({ Anthropic, client });
  return { Anthropic, client };
}

const REPLIES = {
  analyse(prompt) {
    // Reuse an existing topic when the syllabus already has one about hashing.
    const existing = (prompt.match(/Topic (\S+): (.*hash.*)$/im) || [])[1] || "";
    return {
      subject_type: "programming",
      subject_type_reason: "The slides are about algorithms and their implementation.",
      document_summary: "Sorting algorithms and hash tables.",
      chapters: [
        {
          title: "Sorting",
          existing_chapter_id: "",
          topics: [
            {
              title: "Merge sort",
              existing_topic_id: "",
              relevance: "core",
              summary: "Divide and conquer sorting in O(n log n).",
              subtopics: ["Divide step", "Merge step"],
              key_points: ["Merge sort splits the list in halves", "Merging two sorted lists takes linear time"],
              definitions: [{ term: "Stable sort", definition: "A sort that keeps equal elements in their original order." }],
              formulas: [{ formula: "T(n) = 2T(n/2) + O(n)", meaning: "Merge sort recurrence" }],
              examples: ["Sorting [5, 2, 4, 1]"],
              pages: [2, 3],
              difficulty: 2,
              objectives: [
                { text: "Explain how merge sort divides and merges", kind: "theory" },
                { text: "Trace merge sort on a short list", kind: "application" },
                { text: "Derive merge sort's running time", kind: "problem" },
                { text: "Answer exam questions comparing merge sort with quicksort", kind: "exam" },
              ],
              related_topics: [],
            },
            {
              title: "Sorting history",
              existing_topic_id: "",
              relevance: "supplementary",
              summary: "Background only.",
              subtopics: [],
              key_points: ["Early sorting machines used punched cards"],
              definitions: [],
              formulas: [],
              examples: [],
              pages: [4],
              difficulty: 1,
              objectives: [],
              related_topics: [],
            },
          ],
        },
        {
          title: "Hashing",
          existing_chapter_id: "",
          topics: [
            {
              title: existing ? "Hash tables (merged)" : "Hash tables",
              existing_topic_id: existing,
              relevance: "core",
              summary: "Hash tables map keys to buckets.",
              subtopics: ["Collisions"],
              key_points: ["A hash function maps keys to indices"],
              definitions: [{ term: "Load factor", definition: "Entries divided by buckets." }],
              formulas: [],
              examples: [],
              pages: [5],
              difficulty: 2,
              objectives: [],
              related_topics: ["Merge sort"],
            },
          ],
        },
      ],
      excluded: [{ pages: [1], what: "Title slide and lecturer introduction", reason: "administrative" }],
      notes: "",
    };
  },
  exam(prompt) {
    const list = (prompt.match(/<syllabus_topics>([\s\S]*?)<\/syllabus_topics>/) || [])[1] || "";
    const ids = [...list.matchAll(/^(\S+): (.+)$/gm)].map((m) => m[1]);
    return {
      questions: [
        { number: "1", text: "Explain how merge sort works and state its running time.", marks: 10, format: "explain", topic_id: ids[0] || "", difficulty: 2, skills: ["explain"], answer_structure: "Divide, merge, O(n log n)" },
        { number: "2", text: "Insert the keys 5, 12, 7 into a hash table of size 5 using linear probing.", marks: 15, format: "calculation", topic_id: ids[1] || "", difficulty: 2, skills: ["apply"], answer_structure: "Show each probe" },
        { number: "3", text: "Compare open addressing with chaining.", marks: 10, format: "compare", topic_id: "", difficulty: 3, skills: ["compare"], answer_structure: "" },
      ],
      style: { duration_minutes: 120, total_marks: 100, formats_summary: "Explain and calculate", phrasing: "Explain…, Show…", theory_vs_practice: "Half and half", recurring_concepts: ["complexity"], calculation_methods: ["probing"], difficulty: "Medium" },
    };
  },
  objectives() {
    return {
      objectives: [
        { text: "Define the key terms of this topic", kind: "theory" },
        { text: "Apply the method to a new example", kind: "application" },
        { text: "Solve an exam-style problem on it", kind: "exam" },
      ],
    };
  },
  lesson() {
    return {
      overview: "This lesson explains the topic from your slides.",
      sections: [{ heading: "The idea", body: "First paragraph.\n- point one\n- point two" }],
      key_terms: [{ term: "Term", definition: "Meaning" }],
      formulas: [{ formula: "a = b + c", meaning: "sum", when_to_use: "always" }],
      worked_examples: [{ title: "Example", problem: "Compute 1 + 1", steps: ["Add the numbers"], answer: "2" }],
      common_mistakes: ["Forgetting the base case"],
      summary: ["Remember the idea"],
      material_gaps: "",
    };
  },
  quiz(prompt) {
    const objs = [...prompt.matchAll(/^(\S+) \[(theory|application|problem|exam)\]: (.+)$/gm)].map((m) => m[1]);
    const items = [];
    objs.forEach((id, i) => {
      items.push({ objective_id: id, format: "multiple_choice", question: `Which statement is true? (${i})`, options: ["Right", "Wrong A", "Wrong B", "Wrong C"], correct_option: 0, model_answer: "Right", marking_guide: ["Picks the right option"], difficulty: 2, marks: 1 });
      items.push({ objective_id: id, format: "short_answer", question: `Explain the idea (${i}).`, options: [], correct_option: -1, model_answer: "The idea is X.", marking_guide: ["Mentions X"], difficulty: 2, marks: 2 });
    });
    return { items: items.slice(0, 8) };
  },
  mark(prompt) {
    const items = [...prompt.matchAll(/<item index="(\d+)"[\s\S]*?(?=<item index=|<\/items>)/g)];
    return {
      results: items.map(([block, index]) => {
        const good = !/WRONG/.test(block);
        return { index: Number(index), score: good ? 90 : 10, marks_awarded: good ? 2 : 0, result: good ? "correct" : "incorrect", feedback: good ? "Well explained." : "This misses the idea.", did_well: good ? ["Clear"] : [], mistakes: good ? [] : [{ where: "Answer", what: "Wrong idea", why: "Confused terms", fix: "Revise X" }], working_note: "", model_solution: "The idea is X.", gaps: good ? [] : ["core idea"] };
      }),
      overall: "Solid on the basics.",
    };
  },
  mock(prompt) {
    const rows = [...prompt.matchAll(/^(\S+) \| ([^|]+) \| [^|]+ \| (.*)$/gm)];
    const qs = rows.slice(0, 3).map((m, i) => {
      const oid = (m[3].match(/^(\S+):/) || [])[1];
      return i === 0
        ? { number: String(i + 1), text: `Which is correct about ${m[2].trim()}?`, marks: 2, topic_id: m[1], objective_ids: oid ? [oid] : [], format: "multiple_choice", options: ["Correct", "Incorrect"], correct_option: 0, model_answer: "Correct", mark_scheme: ["2 marks: correct option"] }
        : { number: String(i + 1), text: `Explain ${m[2].trim()} in your own words.`, marks: 10, topic_id: m[1], objective_ids: oid ? [oid] : [], format: "explain", options: [], correct_option: -1, model_answer: "A full explanation.", mark_scheme: ["5 marks: definition", "5 marks: example"] };
    });
    return { title: "Practice paper", duration_minutes: 60, instructions: "Answer all questions.", coverage_note: "Covers the selected topics.", sections: [{ title: "Section A", questions: qs }] };
  },
};
