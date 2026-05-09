import { completeSimple } from "@mariozechner/pi-ai";
import type { ExtensionAPI, ExtensionCommandContext, ExtensionContext } from "@mariozechner/pi-coding-agent";

const STATUS_ID = "retitler";
const FALLBACK_EMOJI = "🌙";
const OVERUSED_EMOJIS = new Set(["💬", "🗨️", "📝", "🏷️", "🧩", "🛠️", "🐛", "💻", "⚙️"]);
const VISUAL_EMOJIS = ["🦑", "🪲", "🦚", "🦉", "🦔", "🪷", "🌋", "🪐", "🌙", "🌵", "🍄", "🍋", "🫐", "🧭", "🪁", "🎭", "🎨", "🧵", "🪄", "🔮", "🪞", "🧿", "🪬", "⚗️", "🪴", "🛶", "🗿", "🏮", "🎲", "🪩"];
const GENERIC_TITLES = new Set(["💬 New Conversation", "New Conversation"]);
const MAX_TOTAL_CHARS = 12_000;
const MAX_USER_CHARS = 3_000;
const MAX_ASSISTANT_CHARS = 1_500;

// Broad local shape: extension session entries are intentionally easy to inspect
// without depending on every internal Pi message type.
type BranchEntry = {
	type: string;
	message?: {
		role?: string;
		content?: unknown;
	};
};

type TextBlock = {
	type?: string;
	text?: string;
};

function truncateMiddle(text: string, maxChars: number): string {
	const normalized = text.replace(/\s+\n/g, "\n").trim();
	if (normalized.length <= maxChars) return normalized;

	const keep = Math.max(0, Math.floor((maxChars - 32) / 2));
	return `${normalized.slice(0, keep).trim()}\n…[truncated]…\n${normalized.slice(-keep).trim()}`;
}

function extractText(content: unknown): string {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";

	return content
		.flatMap((part) => {
			if (!part || typeof part !== "object") return [];
			const block = part as TextBlock;
			return block.type === "text" && typeof block.text === "string" ? [block.text] : [];
		})
		.join("\n");
}

function buildCompactTranscript(entries: BranchEntry[]): string {
	const sections: string[] = [];
	let total = 0;

	for (const entry of entries) {
		if (entry.type !== "message") continue;

		const role = entry.message?.role;
		if (role !== "user" && role !== "assistant") continue;

		const rawText = extractText(entry.message?.content);
		if (!rawText.trim()) continue;

		const max = role === "user" ? MAX_USER_CHARS : MAX_ASSISTANT_CHARS;
		const label = role === "user" ? "User" : "Assistant";
		const section = `${label}: ${truncateMiddle(rawText, max)}`;

		if (total + section.length > MAX_TOTAL_CHARS) {
			const remaining = MAX_TOTAL_CHARS - total;
			if (remaining > 400) {
				sections.push(truncateMiddle(section, remaining));
			}
			break;
		}

		sections.push(section);
		total += section.length + 2;
	}

	return sections.join("\n\n");
}

function buildTitlePrompt(transcript: string): string {
	return [
		"Create a compact label for this Pi coding-agent conversation, like a sidebar/chat-history title.",
		"Summarize the overall topic or outcome. Do NOT rewrite the user's request.",
		"Prefer abstract noun phrases over imperative/request phrases.",
		"",
		"Bad titles:",
		"- 🧩 Adjust Retitle Extension Prompt Because Titles Aren't",
		"- 🧩 Fix Extension Emoji Selection",
		"- 💬 Can You Explain These Behaviours",
		"Good titles:",
		"- 🎨 Better Conversation Titles",
		"- 🦚 Creative Title Generation",
		"- 🪞 Retitler Prompt Tuning",
		"",
		"Rules:",
		"- 2 to 6 words total, not counting the emoji",
		"- Start with exactly one emoji",
		"- The emoji is a visual handle, not a category icon; it can be whimsical and barely related",
		"- Maximize emoji variety across conversations",
		"- Avoid obvious coding/chat emojis: 💬, 🗨️, 📝, 🏷️, 🧩, 🛠️, 🐛, 💻, ⚙️",
		"- Never start the words with request verbs like Adjust, Fix, Change, Update, Add, Make, Explain, Help, or Can",
		"- No quotes, no markdown, no explanation",
		"- Output only the title",
		"",
		"<conversation>",
		transcript,
		"</conversation>",
	].join("\n");
}

function hashText(text: string): number {
	let hash = 2166136261;
	for (const char of text) {
		hash ^= char.codePointAt(0) ?? 0;
		hash = Math.imul(hash, 16777619);
	}
	return hash >>> 0;
}

function creativeEmojiFor(text: string): string {
	return VISUAL_EMOJIS[hashText(text) % VISUAL_EMOJIS.length] ?? FALLBACK_EMOJI;
}

function sanitizeTitle(output: string): string | undefined {
	let title = output
		.split("\n")
		.find((line) => line.trim().length > 0)?.trim() ?? "";

	title = title
		.replace(/^title\s*:\s*/i, "")
		.replace(/^[`"'“”‘’]+|[`"'“”‘’]+$/g, "")
		.replace(/[\u0000-\u001F\u007F]/g, "")
		.trim();

	if (!title) return undefined;

	// Emoji-ish prefix check: good enough without pulling in a dependency.
	const emojiMatch = title.match(/^\p{Extended_Pictographic}(?:\uFE0F|\u200D\p{Extended_Pictographic}(?:\uFE0F)?)*\s*/u);
	let wordsPart = emojiMatch ? title.slice(emojiMatch[0].length).trim() : title.replace(/^\W+/, "").trim();

	// Repair request-shaped outputs instead of falling back to the user's first message.
	for (let i = 0; i < 3; i++) {
		const repaired = wordsPart
			.replace(/^(?:please\s+)?(?:can|could|would)\s+you\s+/i, "")
			.replace(/^(?:please\s+)?(?:adjust|fix|change|update|add|make|explain|help)\s+(?:me\s+|us\s+|with\s+)?/i, "")
			.replace(/^(?:please|can|could|would)\b\s*/i, "")
			.trim();
		if (repaired === wordsPart) break;
		wordsPart = repaired;
	}

	// Keep titles compact if the model rambles.
	let words = wordsPart.split(/\s+/).filter(Boolean);
	if (words.length > 6) words = words.slice(0, 6);
	wordsPart = words.join(" ");
	if (wordsPart.length > 60) wordsPart = wordsPart.slice(0, 60).trim();
	if (!wordsPart) return undefined;

	const firstEmoji = emojiMatch?.[0].trim();
	const emoji = firstEmoji && !OVERUSED_EMOJIS.has(firstEmoji) ? firstEmoji : creativeEmojiFor(wordsPart);
	return `${emoji} ${wordsPart}`;
}

function isGenericTitle(title: string | undefined): boolean {
	return !title || GENERIC_TITLES.has(title.trim());
}

function applyTitle(pi: ExtensionAPI, ctx: ExtensionContext, title: string, persist: boolean) {
	ctx.ui.setTitle(title);
	ctx.ui.setStatus(STATUS_ID, title);
	if (persist) pi.setSessionName(title);
}

async function generateAndApplyTitle(
	pi: ExtensionAPI,
	ctx: ExtensionContext,
	options: { persist: boolean; notify: boolean },
): Promise<string | undefined> {
	if (!ctx.model) {
		if (options.notify) ctx.ui.notify("retitler: no active model", "warning");
		return;
	}

	const transcript = buildCompactTranscript(ctx.sessionManager.getBranch() as BranchEntry[]);
	if (!transcript.trim()) {
		if (options.notify) ctx.ui.notify("retitler: no conversation text found", "warning");
		return;
	}

	const auth = await ctx.modelRegistry.getApiKeyAndHeaders(ctx.model);
	if (!auth.ok) {
		if (options.notify) ctx.ui.notify(`retitler auth failed: ${auth.error}`, "warning");
		return;
	}
	if (!auth.apiKey) {
		if (options.notify) ctx.ui.notify(`retitler: no API key for ${ctx.model.provider}`, "warning");
		return;
	}

	if (options.notify) ctx.ui.notify("Generating conversation title...", "info");
	ctx.ui.setStatus(STATUS_ID, "🏷️ Generating title...");

	try {
		const response = await completeSimple(
			ctx.model,
			{
				systemPrompt: "You generate concise chat-history titles. Output only the requested title, with no reasoning or explanation.",
				messages: [
					{
						role: "user" as const,
						content: [{ type: "text" as const, text: buildTitlePrompt(transcript) }],
						timestamp: Date.now(),
					},
				],
			},
			{
				apiKey: auth.apiKey,
				headers: auth.headers,
				// Do not force reasoning for title generation; reasoning models can spend
				// small budgets internally and return no visible text. Do not set
				// temperature; openai-codex rejects it as an unsupported parameter.
				maxTokens: 512,
				cacheRetention: "short",
				sessionId: ctx.sessionManager.getSessionId(),
				...(ctx.signal && !ctx.signal.aborted ? { signal: ctx.signal } : {}),
			},
		);

		const text = response.content
			.filter((part): part is { type: "text"; text: string } => part.type === "text")
			.map((part) => part.text)
			.join("\n");

		if (response.stopReason === "error" || response.stopReason === "aborted") {
			const message = response.errorMessage ?? response.stopReason;
			if (options.notify) ctx.ui.notify(`retitler failed: ${message}`, "warning");
			ctx.ui.setStatus(STATUS_ID, undefined);
			return;
		}

		const title = sanitizeTitle(text);
		if (!title) {
			const raw = text.trim().replace(/\s+/g, " ").slice(0, 120);
			const detail = raw ? `: ${raw}` : ` (stop: ${response.stopReason})`;
			if (options.notify) ctx.ui.notify(`retitler: model did not return a valid title${detail}`, "warning");
			ctx.ui.setStatus(STATUS_ID, undefined);
			return;
		}

		applyTitle(pi, ctx, title, options.persist);
		if (options.notify) ctx.ui.notify(`Title: ${title}`, "info");
		return title;
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		if (options.notify) ctx.ui.notify(`retitler failed: ${message}`, "warning");
		ctx.ui.setStatus(STATUS_ID, undefined);
		return;
	}
}

export default function retitler(pi: ExtensionAPI) {
	let generating = false;

	pi.on("session_start", async (_event, ctx) => {
		const title = pi.getSessionName();
		if (!isGenericTitle(title)) applyTitle(pi, ctx, title!, false);
		else ctx.ui.setStatus(STATUS_ID, undefined);
	});

	pi.on("agent_end", async (_event, ctx) => {
		// Lowest-cost default: generate once, after the first completed agent turn.
		// Treat the old fallback bug title as unset so existing sessions repair themselves.
		if (generating || !isGenericTitle(pi.getSessionName())) return;

		generating = true;
		try {
			await generateAndApplyTitle(pi, ctx, { persist: true, notify: false });
		} finally {
			generating = false;
		}
	});

	pi.registerCommand("retitle", {
		description: "Regenerate the conversation title",
		handler: async (_args: string, ctx: ExtensionCommandContext) => {
			if (generating) {
				ctx.ui.notify("retitler is already generating a title", "warning");
				return;
			}

			generating = true;
			try {
				await generateAndApplyTitle(pi, ctx, { persist: true, notify: true });
			} finally {
				generating = false;
			}
		},
	});
}
