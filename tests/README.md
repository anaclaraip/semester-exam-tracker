# Realm tests

The tests run the real app (`../index.html`) in a browser. They cover the logic (migration, stages, estimates, planner, marking, the AI layer) and the interface (sessions, uploads, mock exams, settings, backup, phone layout).

## Running them

```
python tests/serve.py          # serves this folder on http://127.0.0.1:8767
```

Then open <http://127.0.0.1:8767/tests/run.html>. The summary at the top shows the number of passing and failing tests, and each test is listed underneath.

**Use a different port from the one you use Realm on.** The tests erase the browser storage (localStorage and IndexedDB) of the address they run on. If that address already holds Realm data, the page refuses to run unless you add `?force` to the URL.

To run only the tests whose names contain some text, add `?only=…`, for example `run.html?only=mock`.

## Running them without the Claude API

No API key is needed and no request leaves the browser. `stub-ai.js` replaces only the network client inside `realmAI`. Everything else is the real code:

- request building
- the monthly spending limit
- the result cache
- usage tracking
- refusal handling
- JSON parsing

Each stubbed reply is built from the request itself, for example from the objective and topic ids in the prompt. Its shape matches the app's JSON schemas.

## Files

| File | Contents |
|---|---|
| `run.html` | The test page. |
| `harness.js` | The runner, helpers and storage reset. |
| `stub-ai.js` | The stand-in for the Anthropic client. |
| `unit.js` | Logic tests, plus `v2State()`: data exactly as Realm v2 saved it. |
| `ui.js` | Interface tests. |
| `serve.py` | Static server. It writes the results to `tests/results/` (git-ignored) for command-line runs. |
| `fixtures/` | Sample documents: a PPTX, two PDFs and a DOCX. |
