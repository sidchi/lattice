# Runnable coding answers

[← Lattice docs](README.md)

A coding answer is code, so Lattice lets you run it. On a runnable question the practice page
shows **Example tests**: you define the function the question names, click **Run examples**,
and your code is called with each example's arguments in a Web Worker. The outcome is saved
with the answer and handed to the feedback evaluator as evidence for the _correctness_
dimension.

```
 editor text ──▶ Run examples ──▶ Web Worker (new per run, 5 s limit)
                                     │  compile → call fn(...args) per example → jsonEqual
                                     │  postMessage: started / example / done
                                     ▼
                              RunReport { status, results[] }   shown in the panel
                                     │  fingerprint(code) attached, sent once with the next autosave
                                     ▼
   server: normalizeEvidence ── keep known examples only, add input/expected from the DB,
                                     │  server clock, reject if fingerprint ≠ saved code
                                     ▼
                              Answer.runEvidence (JSON text)
                                     │  feedback job: readEvidence(raw, content) → fresh only
                                     ▼
              evaluator prompt: <execution_evidence> block + "self-reported, not a score"
```

## What is runnable

Seed questions opt in with a `functionName` and a list of `examples` (`name`, `args`,
`expected`, all JSON). Ten questions have them today: the ones whose answer is one pure
function (two sum, valid parentheses, merge intervals, number of islands, top K frequent,
longest substring, sliding window maximum, meeting rooms, rotated search, word ladder). Class-
or structure-based questions (LRU cache, rate limiter, linked lists, trees) stay free text:
one function called with JSON arguments cannot honestly exercise them. A coding question
without examples behaves exactly as before.

Rules the seed validator enforces (`src/lib/seed/schema.ts`): `functionName` and `examples`
come together, only on coding questions, example names are unique, the function name is a plain
identifier, and values are JSON that survives a round trip (no `NaN`, no `undefined`).
`src/lib/seed/reference-solutions.test.ts` runs a known-good solution through the real runner
for every runnable question, so a wrong expected value fails CI instead of misleading a
candidate. Where an example depends on a convention (result order, whether touching intervals
overlap) the question's prompt now says so.

Examples live in a `CodingExample` table rather than a JSON column. `args` and `expected` are
JSON _text_, validated on the way in, which keeps one schema for SQLite and Postgres.

## The runner

`src/lib/coding/execute.ts` is the whole engine and has no browser dependencies, so it is
unit-tested in Node and bundled unchanged into `sandbox.worker.ts`:

- The code is wrapped in `new Function`, in strict mode, with `fetch`, `XMLHttpRequest`,
  `WebSocket`, `EventSource`, `importScripts`, `indexedDB`, `caches` and `postMessage` shadowed
  to `undefined`. That is a guard against accidents, not a security boundary.
- The function is found by name afterwards (`typeof name === "function"`), so `function f`,
  `const f = () => …` and `var f = function` all work. The name is spliced into the wrapper, which
  is why it is validated as an identifier everywhere examples are defined.
- Each example gets a `structuredClone` of its arguments, so a solution that sorts or pops its
  input cannot change the next example. A throw fails only that example; async functions are
  awaited. Equality is structural over JSON (`jsonEqual`: key order is irrelevant, `-0` equals
  `0`, class instances never match).

**Isolation** is the Worker itself: no DOM, no cookies or storage, no access to the page's
scripts, and a fresh worker per run so nothing leaks between runs. The code is the user's own,
running on their own machine, so the threat is a runaway program, not an attacker.

**The time limit** is the only way to stop `while (true) {}`: synchronous code cannot be
interrupted from inside, so the client (`worker-client.ts`) terminates the worker after 5
seconds. The worker announces each example before running it, so the report can blame the one
that hung, keep the results that did arrive, and leave the rest as "Not run". Statuses are
`completed`, `compile_error`, `missing_function`, `timeout` and `crashed`; the client's
`runInWorker` never rejects.

## Evidence, and how far to trust it

The result comes from the candidate's machine, so anyone willing to call the server action by
hand can forge a green run. That is tolerable because evidence only shapes feedback shown back to
that same user; it is never a credential. The design limits what a forged or stale run can do:

- **Re-derived on the server.** The client sends only pass/fail, what the function returned, and
  any error. The server keeps results for examples the question really has, once each, in
  example order, and fills in the input and expected value from the database. The timestamp is
  the server's.
- **Tied to the code.** Evidence carries a fingerprint (`cyrb53`, a fast 53-bit hash that runs
  identically in the browser and on the server) of the exact text that ran. It is dropped on save
  if it does not match the content being saved, and ignored at evaluation time if the answer was
  edited afterwards, so a green run cannot vouch for different code. A non-cryptographic hash is
  enough: this is a staleness check, and the client could lie about the code anyway.
- **Labelled in the prompt.** The evaluator is told the block is self-reported, covers only the
  listed examples, and is not a score: failing examples are strong evidence of a bug, passing
  ones do not excuse a wrong approach. Values the candidate's code returned or threw are untrusted
  text, so they pass through the same tag neutralizing as the answer itself.

The heuristic (offline) evaluator ignores the evidence, which keeps the calibration golden set
and its CI gate unchanged. A model-backed evaluator is where it matters.

## Trade-offs

- **Visible examples only.** Hidden tests would make this a judge. That needs trusted execution
  (a server-side sandbox with real isolation and resource limits) and would turn a practice tool
  into an anti-cheating problem. Here the examples are what an interviewer reads out, and the LLM
  still reads the code for everything the examples do not cover.
- **JavaScript only.** The runner is `new Function` in a browser. Other languages would mean
  WebAssembly runtimes (Pyodide and friends), which are large downloads for a feature that
  already helps.
- **A plain textarea.** An editor component would add syntax highlighting but also a large
  bundle; the practice page's JavaScript grew by about 2 KB for this feature.
- **One run is stored per answer.** Re-running replaces it. History of runs would answer "how
  many attempts did it take", but it is not what feedback needs.
- **At scale** the same shape holds: evidence is a small JSON blob per answer. What would change
  is moving execution to a server-side sandbox if hidden tests or other languages were wanted.

## Testing

`execute.test.ts` (engine behaviours: strict mode, shadowed globals, argument isolation, async,
every failure status), `worker-client.test.ts` (timeouts with fake timers, a worker that crashes
or cannot start, late messages), `evidence.test.ts` (normalizing, staleness), the practice
service and feedback service tests (persistence and hand-off to the evaluator), the runner
component tests, and a Playwright test that drives the real worker in Chromium: a failing
solution, a compile error, an infinite loop that is stopped after 5 seconds, a passing solution,
and the run reaching the review page.
