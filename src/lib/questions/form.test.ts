import { describe, expect, it } from "vitest";

import {
  EMPTY_QUESTION_FORM,
  formValuesFromQuestion,
  questionInputFromForm,
  readQuestionFormValues,
  type QuestionFormValues,
} from "./form";

const filled: QuestionFormValues = {
  ...EMPTY_QUESTION_FORM,
  slug: "add-two",
  title: "Add two numbers",
  prompt: "Write a function that adds two numbers and returns the sum.",
  category: "CODING",
  difficulty: "EASY",
};

describe("readQuestionFormValues", () => {
  it("reads every field, trims identifiers, and collects repeated company fields", () => {
    const form = new FormData();
    form.set("slug", "  add-two ");
    form.set("title", "Add two numbers");
    form.set("prompt", "A prompt");
    form.set("category", "CODING");
    form.set("difficulty", "EASY");
    form.set("timeLimitMinutes", " 20 ");
    form.append("companies", "stripe");
    form.append("companies", "uber");
    form.set("functionName", " add ");
    form.set("examples", " [] ");

    expect(readQuestionFormValues(form)).toEqual({
      slug: "add-two",
      title: "Add two numbers",
      prompt: "A prompt",
      category: "CODING",
      difficulty: "EASY",
      timeLimitMinutes: "20",
      companies: ["stripe", "uber"],
      functionName: "add",
      examples: "[]",
    });
  });

  it("treats missing fields and file uploads as empty", () => {
    const form = new FormData();
    form.set("title", new File(["x"], "x.txt"));

    expect(readQuestionFormValues(form)).toMatchObject({ title: "", slug: "", companies: [] });
  });
});

describe("questionInputFromForm", () => {
  it("omits what was left blank, so the service applies its defaults", () => {
    expect(questionInputFromForm(filled)).toEqual({
      ok: true,
      input: {
        slug: "add-two",
        title: "Add two numbers",
        prompt: filled.prompt,
        category: "CODING",
        difficulty: "EASY",
        companies: [],
      },
    });
  });

  it("converts minutes to seconds, fractions included", () => {
    expect(questionInputFromForm({ ...filled, timeLimitMinutes: "7.5" })).toMatchObject({
      ok: true,
      input: { timeLimitSec: 450 },
    });
  });

  it.each(["abc", "1e999", "0.001"])("rejects the time box %j", (timeLimitMinutes) => {
    expect(questionInputFromForm({ ...filled, timeLimitMinutes })).toEqual({
      ok: false,
      issues: [expect.stringMatching(/^timeLimitSec: enter the time box in minutes/)],
    });
  });

  it("parses the examples JSON and reports invalid JSON", () => {
    const examples = [{ name: "small", args: [1, 2], expected: 3 }];
    expect(
      questionInputFromForm({ ...filled, functionName: "add", examples: JSON.stringify(examples) }),
    ).toMatchObject({ ok: true, input: { functionName: "add", examples } });

    expect(questionInputFromForm({ ...filled, examples: "[{" })).toEqual({
      ok: false,
      issues: ["examples: not valid JSON"],
    });
  });

  it("reports every unparseable field at once", () => {
    const result = questionInputFromForm({ ...filled, timeLimitMinutes: "x", examples: "{" });
    expect(result).toMatchObject({
      ok: false,
      issues: expect.arrayContaining([expect.any(String)]),
    });
    if (!result.ok) expect(result.issues).toHaveLength(2);
  });
});

describe("formValuesFromQuestion", () => {
  it("shows the time box in minutes and the examples as indented JSON", () => {
    const values = formValuesFromQuestion({
      slug: "add-two",
      title: "Add two numbers",
      prompt: "p",
      category: "CODING",
      difficulty: "EASY",
      timeLimitSec: 450,
      companies: ["stripe"],
      functionName: "add",
      examples: [{ name: "small", args: [1, 2], expected: 3 }],
    });

    expect(values.timeLimitMinutes).toBe("7.5");
    expect(values.functionName).toBe("add");
    expect(JSON.parse(values.examples)).toEqual([{ name: "small", args: [1, 2], expected: 3 }]);
    expect(values.examples).toContain("\n");
  });

  it("round-trips through the input conversion", () => {
    const question = {
      slug: "add-two",
      title: "Add two numbers",
      prompt: "Write a function that adds two numbers and returns the sum.",
      category: "CODING",
      difficulty: "EASY",
      timeLimitSec: 1200,
      companies: ["stripe"],
      functionName: "add",
      examples: [{ name: "small", args: [1, 2], expected: 3 }],
    };
    const result = questionInputFromForm(formValuesFromQuestion(question));
    expect(result).toEqual({ ok: true, input: question });
  });

  it("leaves functionName and examples empty for a free-text question", () => {
    const values = formValuesFromQuestion({
      slug: "s",
      title: "t",
      prompt: "p",
      category: "BEHAVIORAL",
      difficulty: "EASY",
      timeLimitSec: 480,
      companies: [],
      functionName: null,
      examples: [],
    });
    expect(values).toMatchObject({ functionName: "", examples: "" });
  });
});
