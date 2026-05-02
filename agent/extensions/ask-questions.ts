/**
 * Ask Questions - Interactive clarifying questions tool
 *
 * Presents questions one at a time with suggested answers.
 * After all questions, shows an overview where the user can review,
 * re-answer, add instructions, and send everything back.
 *
 * Per-question controls:
 *   ↑↓ / 1-9   Select a suggested answer
 *   Enter       Confirm the selected answer
 *   Tab         Add detail to the selected answer
 *   0           Type a custom answer
 *   Esc         Cancel
 *
 * Overview controls:
 *   ↑↓          Navigate questions / Send button
 *   Enter       Re-answer selected question, or Send
 *   Tab         Add additional instructions
 *   1-9         Jump to question to re-answer
 *   Esc         Cancel
 */

import type { ExtensionAPI } from "@mariozechner/pi-coding-agent";
import { Editor, type EditorTheme, Key, matchesKey, Text, truncateToWidth, wrapTextWithAnsi } from "@mariozechner/pi-tui";
import { Type } from "@sinclair/typebox";

// --- Types ---

interface QuestionDef {
	question: string;
	suggestions: string[];
}

interface AnswerData {
	answer: string;
	wasCustom: boolean;
	selectedSuggestion?: string;
	detail?: string;
}

interface ToolResult {
	answers: { question: string; answer: string; wasCustom: boolean }[];
	additionalInstructions?: string;
	cancelled: boolean;
}

type Mode = "question" | "custom-input" | "detail-input" | "overview" | "instructions";

// --- Extension ---

export default function askQuestions(pi: ExtensionAPI) {
	pi.registerTool({
		name: "ask_questions",
		label: "Ask Questions",
		description:
			"Ask the user one or more clarifying questions with optional suggested answers. " +
			"Questions are presented one at a time in an interactive UI. " +
			"Use this whenever you need to clarify requirements, preferences, scope, approach, " +
			"or any ambiguity before proceeding with a task. " +
			"Each question can have up to 9 suggested answers; omit suggestions for free-form questions.",
		parameters: Type.Object({
			questions: Type.Array(
				Type.Object({
					question: Type.String({ description: "The question to ask the user" }),
					suggestions: Type.Optional(
						Type.Array(Type.String(), {
							description: "Suggested answers (max 9). Omit for free-form questions.",
						}),
					),
				}),
				{ description: "List of questions to present, in order" },
			),
		}),

		async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
			if (!ctx.hasUI) {
				return {
					content: [{ type: "text", text: "Error: No UI available (non-interactive mode)" }],
					details: { answers: [], cancelled: true } as ToolResult,
				};
			}

			if (!params.questions.length) {
				return {
					content: [{ type: "text", text: "Error: No questions provided" }],
					details: { answers: [], cancelled: true } as ToolResult,
				};
			}

			const questions: QuestionDef[] = params.questions.map((q) => ({
				question: q.question,
				suggestions: (q.suggestions || []).slice(0, 9),
			}));

			const result = await ctx.ui.custom<ToolResult>((tui, theme, _kb, done) => {
				// --- State ---
				let mode: Mode = questions[0].suggestions.length > 0 ? "question" : "custom-input";
				let qIndex = 0;
				let selected = 0; // 1-based index into suggestions; 0 = none selected
				let overviewItem = 0; // 0..N-1 = questions, N = send button
				let inReview = false; // true when re-answering from overview
				let cachedLines: string[] | undefined;
				const answers: (AnswerData | null)[] = new Array(questions.length).fill(null);
				let extraInstructions = "";

				// Editor for custom/detail/instructions input
				const editorTheme: EditorTheme = {
					borderColor: (s: string) => theme.fg("accent", s),
					selectList: {
						selectedPrefix: (t: string) => theme.fg("accent", t),
						selectedText: (t: string) => theme.fg("accent", t),
						description: (t: string) => theme.fg("muted", t),
						scrollInfo: (t: string) => theme.fg("dim", t),
						noMatch: (t: string) => theme.fg("warning", t),
					},
				};
				const editor = new Editor(tui, editorTheme);

				// --- Helpers ---
				const refresh = () => {
					cachedLines = undefined;
					tui.requestRender();
				};

				const goToQuestion = (i: number) => {
					qIndex = i;
					selected = 0;
					mode = questions[i].suggestions.length > 0 ? "question" : "custom-input";
					editor.setText("");
					refresh();
				};

				const goToOverview = () => {
					mode = "overview";
					overviewItem = questions.length; // default to Send button
					inReview = false;
					refresh();
				};

				const saveAndAdvance = (answer: AnswerData) => {
					answers[qIndex] = answer;
					if (inReview) {
						// Return to overview after re-answering
						goToOverview();
					} else if (qIndex < questions.length - 1) {
						goToQuestion(qIndex + 1);
					} else {
						goToOverview();
					}
				};

				const finish = (cancelled: boolean) => {
					done({
						answers: questions.map((q, i) => {
							const a = answers[i];
							return {
								question: q.question,
								answer: a?.answer || "(not answered)",
								wasCustom: a?.wasCustom ?? true,
							};
						}),
						additionalInstructions: extraInstructions || undefined,
						cancelled,
					});
				};

				// --- Editor submit handler ---
				editor.onSubmit = (value) => {
					const trimmed = value.trim();
					if (mode === "custom-input") {
						if (!trimmed) return; // require non-empty for custom answers
						saveAndAdvance({ answer: trimmed, wasCustom: true });
						editor.setText("");
					} else if (mode === "detail-input") {
						const suggestion = questions[qIndex].suggestions[selected - 1];
						const fullAnswer = trimmed ? `${suggestion} — ${trimmed}` : suggestion;
						saveAndAdvance({
							answer: fullAnswer,
							wasCustom: false,
							selectedSuggestion: suggestion,
							detail: trimmed || undefined,
						});
						editor.setText("");
					} else if (mode === "instructions") {
						extraInstructions = trimmed;
						mode = "overview";
						editor.setText("");
						refresh();
					}
				};

				// --- Input handling ---
				function handleInput(data: string) {
					if (mode === "custom-input" || mode === "detail-input" || mode === "instructions") {
						handleEditorInput(data);
					} else if (mode === "overview") {
						handleOverviewInput(data);
					} else {
						handleQuestionInput(data);
					}
				}

				function handleEditorInput(data: string) {
					if (matchesKey(data, Key.escape)) {
						const wasCustomInput = mode === "custom-input";
						editor.setText("");
						if (mode === "instructions") {
							mode = "overview";
						} else if (questions[qIndex].suggestions.length === 0) {
							// No suggestions to fall back to
							if (inReview) {
								goToOverview();
							} else {
								finish(true);
							}
							return;
						} else {
							mode = "question";
							// Reset selection when coming back from custom input;
							// keep it when coming back from detail input
							if (wasCustomInput) selected = 0;
						}
						refresh();
						return;
					}
					editor.handleInput(data);
					refresh();
				}

				function handleQuestionInput(data: string) {
					const q = questions[qIndex];
					const count = q.suggestions.length;

					// Arrow navigation
					if (matchesKey(data, Key.up)) {
						if (selected > 1) {
							selected--;
							refresh();
						}
						return;
					}
					if (matchesKey(data, Key.down)) {
						if (selected === 0 && count > 0) {
							selected = 1;
							refresh();
						} else if (selected < count) {
							selected++;
							refresh();
						}
						return;
					}

					// Number keys 1-9 to select a suggestion
					if (data.length === 1 && data >= "1" && data <= "9") {
						const num = parseInt(data);
						if (num <= count) {
							selected = num;
							refresh();
						}
						return;
					}

					// 0 for custom input
					if (data === "0") {
						mode = "custom-input";
						editor.setText("");
						refresh();
						return;
					}

					// Tab to add detail (only when a suggestion is selected)
					if (matchesKey(data, Key.tab) && selected > 0) {
						mode = "detail-input";
						editor.setText("");
						refresh();
						return;
					}

					// Enter to confirm selected suggestion
					if (matchesKey(data, Key.enter) && selected > 0) {
						const suggestion = q.suggestions[selected - 1];
						saveAndAdvance({ answer: suggestion, wasCustom: false, selectedSuggestion: suggestion });
						return;
					}

					// Escape
					if (matchesKey(data, Key.escape)) {
						if (inReview) {
							goToOverview();
						} else {
							finish(true);
						}
					}
				}

				function handleOverviewInput(data: string) {
					const maxItem = questions.length; // 0..N-1 = questions, N = send

					// Arrow navigation
					if (matchesKey(data, Key.up)) {
						if (overviewItem > 0) {
							overviewItem--;
							refresh();
						}
						return;
					}
					if (matchesKey(data, Key.down)) {
						if (overviewItem < maxItem) {
							overviewItem++;
							refresh();
						}
						return;
					}

					// Number keys to jump to a question for re-answering
					if (data.length === 1 && data >= "1" && data <= "9") {
						const num = parseInt(data);
						if (num <= questions.length) {
							inReview = true;
							goToQuestion(num - 1);
						}
						return;
					}

					// Tab for additional instructions
					if (matchesKey(data, Key.tab)) {
						mode = "instructions";
						editor.setText(extraInstructions);
						refresh();
						return;
					}

					// Enter
					if (matchesKey(data, Key.enter)) {
						if (overviewItem < questions.length) {
							// Re-answer this question
							inReview = true;
							goToQuestion(overviewItem);
						} else {
							// Send
							finish(false);
						}
						return;
					}

					// Escape
					if (matchesKey(data, Key.escape)) {
						finish(true);
					}
				}

				// --- Rendering ---
				function render(width: number): string[] {
					if (cachedLines) return cachedLines;

					const lines: string[] = [];
					const add = (s: string) => lines.push(truncateToWidth(s, width));
					const blank = () => lines.push("");

					add(theme.fg("accent", "─".repeat(width)));

					if (mode === "overview" || mode === "instructions") {
						renderOverview(width, lines, add, blank);
					} else {
						renderQuestion(width, lines, add, blank);
					}

					add(theme.fg("accent", "─".repeat(width)));

					cachedLines = lines;
					return lines;
				}

				// Helper: wrap text content with a prefix on the first line and
				// a space-based indent on continuation lines.
				// `text` is the styled content (without prefix).
				// `prefix` is the styled first-line prefix.
				// `indent` is the continuation indent width in visible chars.
				function addWrapped(
					lines: string[],
					text: string,
					width: number,
					prefix: string,
					indent: number,
				) {
					const wrapWidth = Math.max(10, width - indent);
					const wrapped = wrapTextWithAnsi(text, wrapWidth);
					const contIndent = " ".repeat(indent);
					for (let i = 0; i < wrapped.length; i++) {
						const linePrefix = i === 0 ? prefix : contIndent;
						lines.push(truncateToWidth(linePrefix + wrapped[i], width));
					}
				}

				function renderQuestion(width: number, lines: string[], add: (s: string) => void, blank: () => void) {
					const q = questions[qIndex];
					const total = questions.length;

					// Header
					add(theme.fg("muted", ` Question ${qIndex + 1} of ${total}`));
					blank();
					addWrapped(lines, theme.fg("text", theme.bold(q.question)), width, " ", 1);
					blank();

					// Suggestions list (shown in question and detail-input modes)
					if (q.suggestions.length > 0 && mode !== "custom-input") {
						for (let i = 0; i < q.suggestions.length; i++) {
							const num = i + 1;
							const isSel = selected === num;
							const linePrefix = isSel
								? theme.fg("accent", " ▸ ") + theme.fg("accent", `${num} `)
								: "   " + theme.fg("muted", `${num} `);
							const text = isSel
								? theme.fg("accent", q.suggestions[i])
								: theme.fg("text", q.suggestions[i]);
							// linePrefix is 5 visible chars: "   N " or " ▸ N "
							addWrapped(lines, text, width, linePrefix, 5);
						}
						blank();
					}

					// Mode-specific content
					if (mode === "custom-input") {
						add(theme.fg("muted", " Type your answer:"));
						for (const line of editor.render(width - 2)) {
							add(` ${line}`);
						}
						blank();
						add(theme.fg("dim", " Enter confirm • Esc back"));
					} else if (mode === "detail-input") {
						const suggestion = q.suggestions[selected - 1];
						add(theme.fg("muted", " Selected: ") + theme.fg("accent", suggestion));
						add(theme.fg("muted", " Add detail:"));
						for (const line of editor.render(width - 2)) {
							add(` ${line}`);
						}
						blank();
						add(theme.fg("dim", " Enter confirm • Esc back"));
					} else {
						// Normal question mode hints
						const hints: string[] = [];
						if (q.suggestions.length > 0) {
							hints.push("↑↓/1-9 select");
							if (selected > 0) {
								hints.push("Enter confirm");
								hints.push("Tab add detail");
							}
						}
						hints.push("0 type custom");
						hints.push("Esc cancel");
						add(theme.fg("dim", ` ${hints.join(" • ")}`));
					}
				}

				function renderOverview(width: number, lines: string[], add: (s: string) => void, blank: () => void) {
					add(theme.fg("accent", theme.bold(" Review & Send")));
					blank();

					for (let i = 0; i < questions.length; i++) {
						const isSel = mode === "overview" && overviewItem === i;
						const numLabel = `${i + 1}. `;
						const linePrefix = isSel
							? theme.fg("accent", " ▸ ") + theme.fg("muted", numLabel)
							: "   " + theme.fg("muted", numLabel);
						// prefix visible width: 3 (arrow/spaces) + numLabel length
						const prefixWidth = 3 + numLabel.length;
						addWrapped(lines, theme.fg("text", questions[i].question), width, linePrefix, prefixWidth);

						const a = answers[i];
						if (a) {
							const marker = a.wasCustom ? theme.fg("muted", "(custom) ") : "";
							const ansPrefix = "     " + theme.fg("success", "→ ") + marker;
							// "     → " = 7 visible, or "     → (custom) " = 16 visible
							const ansIndent = a.wasCustom ? 16 : 7;
							addWrapped(lines, theme.fg("text", a.answer), width, ansPrefix, ansIndent);
						} else {
							add(`     ${theme.fg("warning", "(unanswered)")}`);
						}
						if (i < questions.length - 1) blank();
					}

					blank();

					// Additional instructions
					if (mode === "instructions") {
						add(theme.fg("muted", " Additional instructions:"));
						for (const line of editor.render(width - 2)) {
							add(` ${line}`);
						}
						blank();
						add(theme.fg("dim", " Enter save • Esc back"));
					} else {
						if (extraInstructions) {
							add(theme.fg("muted", " Additional instructions:"));
							addWrapped(lines, theme.fg("text", extraInstructions), width, "   ", 3);
							blank();
						}

						// Send button
						const isSendSel = overviewItem === questions.length;
						const sendPrefix = isSendSel ? theme.fg("accent", " ▸ ") : "   ";
						const sendLabel = isSendSel
							? theme.bg("selectedBg", theme.fg("text", " ✓ Send "))
							: theme.fg("success", " ✓ Send ");
						add(`${sendPrefix}${sendLabel}`);
						blank();

						add(
							theme.fg(
								"dim",
								" ↑↓ navigate • Enter re-answer/send • 1-9 jump to question • Tab add instructions • Esc cancel",
							),
						);
					}
				}

				return {
					render,
					invalidate: () => {
						cachedLines = undefined;
					},
					handleInput,
				};
			});

			// --- Format result ---
			if (result.cancelled) {
				// Abort the agent turn so we return to user input
				// rather than letting the LLM continue
				ctx.abort();
				return {
					content: [{ type: "text", text: "User cancelled the questions." }],
					details: result,
				};
			}

			const answerLines = result.answers.map((a) => {
				const prefix = a.wasCustom ? "(custom) " : "";
				return `Q: ${a.question}\nA: ${prefix}${a.answer}`;
			});

			let text = answerLines.join("\n\n");
			if (result.additionalInstructions) {
				text += `\n\nAdditional user instructions: ${result.additionalInstructions}`;
			}

			return {
				content: [{ type: "text", text }],
				details: result,
			};
		},

		// --- Custom rendering ---
		renderCall(args, theme) {
			const qs = (args.questions as { question: string }[]) || [];
			let text = theme.fg("toolTitle", theme.bold("ask_questions "));
			text += theme.fg("muted", `${qs.length} question${qs.length !== 1 ? "s" : ""}`);
			if (qs.length > 0) {
				const preview = qs[0].question;
				const truncated = preview.length > 60 ? preview.slice(0, 57) + "..." : preview;
				text += theme.fg("dim", ` — "${truncated}"`);
				if (qs.length > 1) {
					text += theme.fg("dim", ` (+${qs.length - 1} more)`);
				}
			}
			return new Text(text, 0, 0);
		},

		renderResult(result, _options, theme) {
			const details = result.details as ToolResult | undefined;
			if (!details) {
				const text = result.content[0];
				return new Text(text?.type === "text" ? text.text : "", 0, 0);
			}

			if (details.cancelled) {
				return new Text(theme.fg("warning", "Cancelled by user"), 0, 0);
			}

			const lines = details.answers.map((a) => {
				const prefix = a.wasCustom ? theme.fg("muted", "(custom) ") : "";
				return `${theme.fg("success", "✓ ")}${theme.fg("accent", a.question)}\n  ${prefix}${a.answer}`;
			});
			if (details.additionalInstructions) {
				lines.push(`\n${theme.fg("muted", "Additional: ")}${details.additionalInstructions}`);
			}
			return new Text(lines.join("\n"), 0, 0);
		},
	});
}
