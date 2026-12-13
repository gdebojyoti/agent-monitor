// AskUserQuestion: reads the questions Claude asks from the call's tool input, and turns the
// user's answers into the `answers` map that goes back in it (hooks docs, "PermissionRequest":
// an allow decision's `updatedInput` replaces the tool's input).

import type { Question, QuestionAnswer, QuestionOption } from "../../shared/session-card";

/** The tool Claude uses to ask the user questions. */
export const QUESTION_TOOL = "AskUserQuestion";

/**
 * The questions of an AskUserQuestion call, or null if its input doesn't have the shape the
 * overlay can show and answer. Such a question isn't Held, so VS Code alone shows it. That
 * includes two questions with the same text, as answers are keyed by text and one would be lost,
 * and two options of one question with the same label, as the answer would match both.
 */
export function parseQuestions(toolInput: unknown): readonly Question[] | null {
  if (!isRecord(toolInput) || !Array.isArray(toolInput.questions) || toolInput.questions.length === 0) return null;
  const questions: Question[] = [];
  const texts = new Set<string>();
  for (const item of toolInput.questions) {
    if (!isRecord(item) || typeof item.question !== "string" || !Array.isArray(item.options)) return null;
    if (texts.has(item.question)) return null;
    texts.add(item.question);
    const options: QuestionOption[] = [];
    for (const option of item.options) {
      if (!isRecord(option) || typeof option.label !== "string") return null;
      if (options.some((o) => o.label === option.label)) return null;
      const description = typeof option.description === "string" ? option.description : "";
      options.push(Object.freeze({ label: option.label, description }));
    }
    questions.push(
      Object.freeze({
        question: item.question,
        header: typeof item.header === "string" ? item.header : "",
        options: Object.freeze(options),
        multiSelect: item.multiSelect === true,
      }),
    );
  }
  return Object.freeze(questions);
}

/**
 * The `answers` map Claude Code expects in AskUserQuestion's input: each question's text to the
 * label chosen. A multi-select question's labels are joined with commas, in the order the options
 * are listed, then the text typed into "Other", if any.
 *
 * Null if the answers don't fit the questions: not one answer per question, an option a question
 * doesn't have, nothing chosen, or more than one choice (option or Other) for a single-select question.
 */
export function answersFor(
  questions: readonly Question[],
  answers: readonly QuestionAnswer[],
): Record<string, string> | null {
  if (answers.length !== questions.length) return null;
  // No prototype, so any question text is an ordinary key: on a plain object, "__proto__" isn't.
  const map: Record<string, string> = Object.create(null);
  for (const [i, question] of questions.entries()) {
    const answer = answers[i]!;
    const chosen = new Set(answer.options);
    const labels = question.options.map((option) => option.label).filter((label) => chosen.has(label));
    if (labels.length !== chosen.size) return null;
    const other = answer.other.trim();
    const choices = other ? [...labels, other] : labels;
    if (choices.length === 0 || (!question.multiSelect && choices.length > 1)) return null;
    map[question.question] = choices.join(", ");
  }
  return map;
}

/**
 * The questions an AskUserQuestion input asks. Its PostToolUse adds the answers (and perhaps more)
 * to the input, so a question answered in VS Code is recognised as the one Held by these alone.
 */
export function askedQuestions(toolInput: unknown): unknown {
  return isRecord(toolInput) ? toolInput.questions : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
