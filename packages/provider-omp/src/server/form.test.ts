import { describe, expect, it } from "@effect/vitest";
import { OmpPromptFrames } from "./framing.ts";
import { ompFormData, parseOmpForm } from "./form.ts";

const STORE_FORM = `<form>
  <p>Sessions live in memory and are lost on restart.</p>
  <fieldset>
    <legend>Session store</legend>
    <label><input type="radio" name="store" value="sqlite" checked> SQLite: one file, no new service</label>
    <label><input type="radio" name="store" value="redis"> Redis: shared across instances, needs ops</label>
  </fieldset>
  <label>Session lifetime (days) <input type="number" name="ttl_days" value="30" min="1"></label>
</form>`;

describe("OMP ask forms", () => {
  it("turns a form into one question per named control", () => {
    expect(parseOmpForm(STORE_FORM).questions).toEqual([
      {
        id: "store",
        header: "Session store",
        question: "Session store\n\nSessions live in memory and are lost on restart.",
        options: [
          {
            label: "SQLite: one file, no new service",
            description: "SQLite: one file, no new service",
          },
          {
            label: "Redis: shared across instances, needs ops",
            description: "Redis: shared across instances, needs ops",
          },
        ],
        multiSelect: false,
        allowCustomAnswer: true,
        initialSelections: ["SQLite: one file, no new service"],
        ompFormField: "choice",
        required: false,
      },
      {
        id: "ttl_days",
        header: "Session lifetime (days)",
        question: "Session lifetime (days)\n\nHint: number, min 1",
        options: [],
        multiSelect: false,
        allowCustomAnswer: true,
        initialAnswer: "30",
        ompFormField: "input",
      },
    ]);
  });

  it("submits option values, typed answers and text defaults by control name", () => {
    const form = parseOmpForm(STORE_FORM);
    expect(
      ompFormData(form, {
        store: { selected: ["Redis: shared across instances, needs ops"] },
        ttl_days: { selected: [] },
      }),
    ).toEqual({ store: "redis", ttl_days: "30" });
    expect(
      ompFormData(form, {
        store: { selected: [], text: "Postgres" },
        ttl_days: { selected: [], text: "7" },
      }),
    ).toEqual({ store: "Postgres", ttl_days: "7" });
    expect(ompFormData(form, {})).toEqual({ ttl_days: "30" });
  });

  it("preserves an explicitly cleared text default", () => {
    const form = parseOmpForm(STORE_FORM);
    expect(
      ompFormData(form, {
        store: { selected: ["SQLite: one file, no new service"] },
        ttl_days: { selected: [], text: "" },
      }),
    ).toEqual({ store: "sqlite", ttl_days: "" });
  });

  it("keeps checkbox groups as arrays and lone checkboxes as one value", () => {
    const form = parseOmpForm(`<form>
      <p>Which checks?</p>
      <label><input type="checkbox" name="checks" value="lint"> Lint</label>
      <label><input type="checkbox" name="checks" value="test"> Test</label>
      <label><input type="checkbox" name="agree" value="yes"> I agree</label>
    </form>`);
    expect(form.questions.map(({ id, multiSelect }) => ({ id, multiSelect }))).toEqual([
      { id: "checks", multiSelect: true },
      { id: "agree", multiSelect: true },
    ]);
    expect(
      ompFormData(form, {
        checks: { selected: ["Test"], text: "Typecheck" },
        agree: { selected: ["I agree"] },
      }),
    ).toEqual({ checks: ["test", "Typecheck"], agree: "yes" });
  });

  it("offers selects without a free-text answer and ignores typed text for them", () => {
    const form = parseOmpForm(`<form>
      <label for="region">Region</label>
      <select id="region" name="region"><option value="eu">Europe<option value="us" selected>United States</select>
      <select name="langs" multiple><option>Go</option><option>Rust</option></select>
    </form>`);
    expect(form.questions[0]).toMatchObject({
      id: "region",
      header: "Region",
      options: [
        { label: "Europe", description: "Europe" },
        { label: "United States", description: "United States" },
      ],
      allowCustomAnswer: false,
      initialSelections: ["United States"],
    });
    expect(form.questions[1]).toMatchObject({
      id: "langs",
      allowCustomAnswer: false,
    });
    expect(
      ompFormData(form, {
        region: { selected: [], text: "Mars" },
        langs: { selected: ["Rust", "Go"] },
      }),
    ).toEqual({ langs: ["Go", "Rust"] });
  });

  it("asks each booldeck card as a yes or no question", () => {
    const form = parseOmpForm(`<form>
      <p>Which findings should I fix?</p>
      <booldeck yes="Fix" no="Ignore">
        <card name="n_plus_one"><pre class="mermaid">flowchart LR
  orders --> q1</pre><p>N+1 queries in /orders</p></card>
        <card name="stale_badge"><img src="shots/badge.png" alt="Badge after logout"><p>Badge count &amp; logout</p></card>
      </booldeck>
    </form>`);
    expect(form.questions).toEqual([
      {
        id: "n_plus_one",
        header: "Question",
        question:
          "Which findings should I fix?\n\n```mermaid\nflowchart LR\n  orders --> q1\n```\n\nN+1 queries in /orders",
        options: [
          { label: "Fix", description: "Fix" },
          { label: "Ignore", description: "Ignore" },
        ],
        multiSelect: false,
        allowCustomAnswer: false,
        ompFormField: "card",
        required: false,
      },
      {
        id: "stale_badge",
        header: "Question",
        question: "Badge after logout\n\nBadge count & logout",
        options: [
          { label: "Fix", description: "Fix" },
          { label: "Ignore", description: "Ignore" },
        ],
        multiSelect: false,
        allowCustomAnswer: false,
        ompFormField: "card",
        required: false,
      },
    ]);
    expect(
      ompFormData(form, { n_plus_one: { selected: ["Ignore"] }, stale_badge: { selected: [] } }),
    ).toEqual({ n_plus_one: false });
  });

  it("puts tables and lists into the question that follows them", () => {
    const form = parseOmpForm(`<form>
      <table><tr><th>File</th><th>Lines</th></tr><tr><td>a|b.ts</td><td>12</td></tr></table>
      <ul><li>first</li><li>second</li></ul>
      <label>Notes <textarea name="notes">keep
this</textarea></label>
    </form>`);
    expect(form.questions[0]?.question).toBe(
      "| File | Lines |\n| --- | --- |\n| a\\|b.ts | 12 |\n\n- first\n- second\n\nNotes",
    );
    expect(form.questions[0]).toMatchObject({ initialAnswer: "keep\nthis" });
  });

  it("renders remote and data images as Markdown and keeps alt text for local pictures", () => {
    const form = parseOmpForm(`<form>
      <p>Compare <img src="https://example.com/a.png" alt="Before [draft]"> with
      <img src="data:image/png;base64,AAAA" alt="After">.</p>
      <p>Local <img src="shots/local.png" alt="Local only"></p>
      <label>Notes <textarea name="notes"></textarea></label>
    </form>`);
    expect(form.questions[0]?.question).toContain(
      "![Before \\[draft\\]](<https://example.com/a.png>)",
    );
    expect(form.questions[0]?.question).toContain("![After](<data:image/png;base64,AAAA>)");
    expect(form.questions[0]?.question).toContain("Local only");
    expect(form.questions[0]?.question).not.toContain("shots/local.png");
    expect(form.questions[0]).toMatchObject({ allowCustomAnswer: true });
    expect(form.questions[0]).toMatchObject({ initialAnswer: "", ompFormField: "text" });
    const dateForm = parseOmpForm(
      `<form><label>Due <input type="date" name="due" min="2026-01-01" max="2026-12-31"></label></form>`,
    );
    expect(dateForm.questions[0]?.question).toBe(
      "Due\n\nHint: date, min 2026-01-01, max 2026-12-31",
    );
  });

  it("seeds only the first enabled single-select default and allows unanswered controls", () => {
    const form = parseOmpForm(`<form>
      <select name="region"><option disabled>Pick one</option><option>EU</option><option>US</option></select>
      <select name="empty"><option disabled selected>Unavailable</option></select>
      <input name="store" type="radio" title="Local" value="a" checked>
      <p>Remote needs a connection.</p>
      <input name="store" type="radio" title="Remote" value="b" checked required>
      <textarea name="release_notes">\r\n</textarea>
    </form>`);
    expect(form.questions).toMatchObject([
      { initialSelections: ["EU"] },
      { options: [], required: false },
      {
        initialSelections: ["Local"],
        required: false,
        question: "Remote needs a connection.\n\nHint: required",
      },
      { header: "release notes", initialAnswer: "", question: "release notes" },
    ]);
    expect(
      ompFormData(form, { region: { selected: ["EU"] }, release_notes: { text: "  drafted\n" } }),
    ).toEqual({
      region: "EU",
      release_notes: "  drafted\n",
    });
  });

  it("preserves reserved and prototype-like field names without merging answers", () => {
    const form = parseOmpForm(`<form>
      <input name=" hidden "><input name="cox-omp-field-0"><input name="__proto__">
    </form>`);
    const data = ompFormData(
      form,
      Object.fromEntries(form.questions.map(({ id }, index) => [id, { text: String(index) }])),
    );
    expect(Object.entries(data)).toEqual([
      [" hidden ", "0"],
      ["cox-omp-field-0", "1"],
      ["__proto__", "2"],
    ]);
  });

  it("does not repeat checked values when Other or another checkbox has the same value", () => {
    const form = parseOmpForm(`<form>
      <label><input type="checkbox" name="tools" value="lint">Lint</label>
      <label><input type="checkbox" name="tools" value="lint">Check style</label>
    </form>`);
    expect(
      ompFormData(form, { tools: { selected: ["Lint", "Check style"], text: "lint" } }),
    ).toEqual({ tools: ["lint"] });
  });

  it("asks a form without controls as one submit question", () => {
    const form = parseOmpForm("<form><p>Nothing to choose.</p></form>");
    expect(form.questions).toEqual([
      {
        id: "cox-omp-form-submit",
        header: "Form",
        question: "Nothing to choose.",
        options: [{ label: "Submit", description: "Submit the form." }],
        multiSelect: false,
        allowCustomAnswer: false,
      },
    ]);
    expect(ompFormData(form, { "cox-omp-form-submit": { selected: ["Submit"] } })).toEqual({});
  });

  it("keeps disabled options in the submitted shape without offering them", () => {
    const form = parseOmpForm(`<form>
      <label><input type="checkbox" name="checks" value="lint" disabled> Lint</label>
      <label><input type="checkbox" name="checks" value="test"> Test</label>
      <label><input type="radio" name="pick" value="a"> A</label>
      <label><input type="radio" name="pick" value="other" disabled> Other</label>
    </form>`);
    expect(form.questions.map((question) => question.options.map(({ label }) => label))).toEqual([
      ["Test"],
      ["A"],
    ]);
    expect(
      ompFormData(form, {
        checks: { selected: ["Test"] },
        pick: { selected: [], text: "typed" },
      }),
    ).toEqual({ checks: ["test"] });
  });

  it("ignores controls shown inside code samples and pictures", () => {
    const form = parseOmpForm(`<form>
      <pre>&lt;b&gt;draft&lt;/b&gt; <input name="sample"></pre>
      <svg aria-label="Diagram"><foreignObject><input name="drawn"></foreignObject></svg>
      <label>Answer <input name="answer"></label>
    </form>`);
    expect(form.questions.map(({ id }) => id)).toEqual(["answer"]);
    expect(form.questions[0]?.question).toContain("<b>draft</b>");
    expect(form.questions[0]?.question).toContain("Diagram");
  });

  it("decodes every HTML entity in submitted values", () => {
    const form = parseOmpForm(`<form>
      <label><input type="radio" name="price" value="5&euro;"> Five &frac12;</label>
      <label><input type="radio" name="price" value="&#x2603;"> Snow</label>
    </form>`);
    expect(form.questions[0]?.options.map(({ label }) => label)).toEqual(["Five ½", "Snow"]);
    expect(ompFormData(form, { price: { selected: ["Five ½"] } })).toEqual({ price: "5€" });
  });

  it("gives untrimmed control names a question id and submits under the original name", () => {
    const form = parseOmpForm(`<form>
      <label>Spaced <input name=" spaced " value="x"></label>
      <label><input type="radio" name="blank" value="  "> </label>
      <label><input type="radio" name="blank" value="b"> B</label>
    </form>`);
    expect(form.questions.map(({ id }) => id)).toEqual(["cox-omp-field-0", "blank"]);
    expect(form.questions[1]?.options.map(({ label }) => label)).toEqual(["Empty value", "B"]);
    expect(
      ompFormData(form, {
        "cox-omp-field-0": { selected: [], text: "y" },
        blank: { selected: ["Empty value"] },
      }),
    ).toEqual({ " spaced ": "y", blank: "  " });
  });

  it("keeps attachment paths in named text values and leaves verdicts strictly boolean", () => {
    const frames = new OmpPromptFrames();
    frames.uiRequest({
      id: "text",
      method: "form",
      html: '<form><textarea name="notes"></textarea></form>',
    });
    const text = 'See this\n\nAttached image "shot.png": "/attachments/shot.png"';
    expect(
      frames.uiResponse({
        type: "extension_ui_response",
        id: "text",
        answers: { notes: { text } },
      }),
    ).toEqual({ type: "extension_ui_response", id: "text", data: { notes: text } });
    frames.uiRequest({
      id: "deck",
      method: "form",
      html: '<form><booldeck><card name="fix">Apply?</card><card name="skip">Later?</card></booldeck></form>',
    });
    expect(
      frames.uiResponse({
        type: "extension_ui_response",
        id: "deck",
        answers: { fix: { selected: ["Yes"], text: "a note" }, skip: { text: "a note" } },
        notes: ["not an RPC field"],
        images: ["not an RPC field"],
      }),
    ).toEqual({ type: "extension_ui_response", id: "deck", data: { fix: true } });
  });

  it("marks host timeouts so OMP can submit its own defaults instead of cancelling", () => {
    const frames = new OmpPromptFrames();
    frames.uiRequest({ id: "expired", method: "form", html: STORE_FORM, timeout: 100 });
    expect(
      frames.uiResponse({
        type: "extension_ui_response",
        id: "expired",
        cancelled: true,
        timedOut: true,
      }),
    ).toEqual({ type: "extension_ui_response", id: "expired", cancelled: true, timedOut: true });
  });

  it("answers an RPC form request with submitted data", () => {
    const frames = new OmpPromptFrames();
    const request = frames.uiRequest({
      type: "extension_ui_request",
      id: "form-1",
      method: "form",
      html: STORE_FORM,
      timeout: 60_000,
    });
    expect(request).toMatchObject({
      type: "extension_ui_request",
      id: "form-1",
      method: "question",
      timeout: 60_000,
      questions: [{ id: "store" }, { id: "ttl_days" }],
    });
    expect(request).not.toHaveProperty("html");
    expect(
      frames.uiResponse({
        type: "extension_ui_response",
        id: "form-1",
        answers: { store: { selected: ["SQLite: one file, no new service"] } },
      }),
    ).toEqual({
      type: "extension_ui_response",
      id: "form-1",
      data: { store: "sqlite", ttl_days: "30" },
    });
    frames.uiRequest({ id: "form-2", method: "form", html: STORE_FORM });
    expect(
      frames.uiResponse({ type: "extension_ui_response", id: "form-2", cancelled: true }),
    ).toEqual({ type: "extension_ui_response", id: "form-2", cancelled: true });
  });
});
