import { categoryOptions, difficultyOptions } from "./filters";

/**
 * The admin question form as plain data, and the conversion to the shape the authoring
 * service validates. Kept apart from the React form so the parsing rules are unit-tested
 * and the server action stays a thin wrapper.
 *
 * Nothing here validates *content* (lengths, enum membership, tags): that is the authoring
 * service's job, in one place, for forms, imports and the seed alike. This only turns form
 * strings into the types the service expects, and says so when it cannot.
 */

export type QuestionFormValues = {
  slug: string;
  title: string;
  prompt: string;
  category: string;
  difficulty: string;
  /** Minutes, as typed. Empty means the category's default time box. */
  timeLimitMinutes: string;
  companies: string[];
  functionName: string;
  /** JSON text: `[{ "name": "...", "args": [...], "expected": ... }]`. Empty for none. */
  examples: string;
};

export const EMPTY_QUESTION_FORM: QuestionFormValues = {
  slug: "",
  title: "",
  prompt: "",
  category: "SYSTEM_DESIGN",
  difficulty: "MEDIUM",
  timeLimitMinutes: "",
  companies: [],
  functionName: "",
  examples: "",
};

function text(form: FormData, name: string): string {
  const value = form.get(name);
  return typeof value === "string" ? value : "";
}

/** What the form currently says, for redisplaying after an error. */
export function readQuestionFormValues(form: FormData): QuestionFormValues {
  return {
    slug: text(form, "slug").trim(),
    title: text(form, "title"),
    prompt: text(form, "prompt"),
    category: text(form, "category"),
    difficulty: text(form, "difficulty"),
    timeLimitMinutes: text(form, "timeLimitMinutes").trim(),
    companies: form.getAll("companies").filter((v): v is string => typeof v === "string"),
    functionName: text(form, "functionName").trim(),
    examples: text(form, "examples").trim(),
  };
}

/** Form values to the authoring input, or the reasons they cannot even be parsed. */
export function questionInputFromForm(
  values: QuestionFormValues,
): { ok: true; input: Record<string, unknown> } | { ok: false; issues: string[] } {
  const issues: string[] = [];

  let timeLimitSec: number | undefined;
  if (values.timeLimitMinutes !== "") {
    const minutes = Number(values.timeLimitMinutes);
    if (!Number.isFinite(minutes) || !Number.isInteger(minutes * 60)) {
      issues.push("timeLimitSec: enter the time box in minutes, for example 30 or 7.5");
    } else {
      timeLimitSec = minutes * 60;
    }
  }

  let examples: unknown;
  if (values.examples !== "") {
    try {
      examples = JSON.parse(values.examples);
    } catch {
      issues.push("examples: not valid JSON");
    }
  }

  if (issues.length > 0) return { ok: false, issues };
  return {
    ok: true,
    input: {
      slug: values.slug,
      title: values.title,
      prompt: values.prompt,
      category: values.category,
      difficulty: values.difficulty,
      ...(timeLimitSec !== undefined && { timeLimitSec }),
      companies: values.companies,
      ...(values.functionName !== "" && { functionName: values.functionName }),
      ...(examples !== undefined && { examples }),
    },
  };
}

/** The editor's starting values for an existing question. */
export function formValuesFromQuestion(question: {
  slug: string;
  title: string;
  prompt: string;
  category: string;
  difficulty: string;
  timeLimitSec: number;
  companies: string[];
  functionName: string | null;
  examples: unknown[];
}): QuestionFormValues {
  return {
    slug: question.slug,
    title: question.title,
    prompt: question.prompt,
    category: question.category,
    difficulty: question.difficulty,
    timeLimitMinutes: String(question.timeLimitSec / 60),
    companies: question.companies,
    functionName: question.functionName ?? "",
    examples: question.examples.length > 0 ? JSON.stringify(question.examples, null, 2) : "",
  };
}

export const categoryChoices = categoryOptions.map(({ value, label }) => ({ value, label }));
export const difficultyChoices = difficultyOptions.map(({ value, label }) => ({ value, label }));
