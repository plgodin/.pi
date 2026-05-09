import type { ExtensionAPI } from "@mariozechner/pi-coding-agent";
import { Type } from "typebox";
import { StringEnum } from "@mariozechner/pi-ai";
import { Text } from "@mariozechner/pi-tui";
import * as fs from "node:fs/promises";
import * as path from "node:path";

const MEMORY_DIR = "/Users/plgodin/Documents/pi-memory";
const COLLECTION = "pi-memory";
const DAILY_PATH = path.join(MEMORY_DIR, "daily-context.md");
const LOG_PATH = path.join(MEMORY_DIR, "log.md");
const DAILY_CUSTOM_TYPE = "pi-memory-context";
const MEMORY_SEARCH_EMBED_TOP_K = 5;
const MEMORY_SEARCH_EMBED_MAX_BYTES = 20_000;

const sectionSchema = StringEnum(["completed", "decisions", "notes"] as const);
const searchModeSchema = StringEnum(["query", "search", "vsearch"] as const);

type DailySections = {
	date: string | undefined;
	completed: string[];
	decisions: string[];
	notes: string[];
};

type MemorySearchInput = {
	query: string;
	intent?: string;
	limit?: number;
	minScore?: number;
	mode?: "query" | "search" | "vsearch";
};
type MemorySearchResult = {
	docid?: string;
	score?: number;
	file?: string;
	title?: string;
	context?: string;
	snippet?: string;
};
type EmbeddedMemoryDocument = {
	file: string;
	title?: string;
	score?: number;
	bytes: number;
	content: string;
};
type SkippedMemoryDocument = {
	file: string;
	reason: string;
};
type MemorySearchDetails = {
	args: string[];
	results?: MemorySearchResult[];
	embeddedDocuments?: EmbeddedMemoryDocument[];
	skippedDocuments?: SkippedMemoryDocument[];
	embeddedBytes?: number;
};
type MemoryAppendDailyInput = {
	section: "completed" | "decisions" | "notes";
	project: string;
	text: string;
};
type MemoryFinalizeDailyInput = {
	archiveDate: string;
	integratedKeyDecisions: Array<{ line: string; targetPath: string }>;
	integratedNotes: Array<{ line: string; targetPath: string }>;
};

const memorySearchParameters = Type.Object({
	query: Type.String({ description: "The memory query. Use natural language; QMD hybrid query is the default." }),
	intent: Type.Optional(Type.String({ description: "Optional clarification of what you are trying to find." })),
	limit: Type.Optional(Type.Number({ description: "Maximum results. Default: 8." })),
	minScore: Type.Optional(Type.Number({ description: "Optional minimum QMD score threshold." })),
	mode: Type.Optional(searchModeSchema),
});

const memoryGetParameters = Type.Object({
	ref: Type.String({ description: "QMD path, qmd:// URI, or #docid returned from memory_search." }),
	full: Type.Optional(Type.Boolean({ description: "Return full document content. Default: true." })),
	fromLine: Type.Optional(Type.Number({ description: "Start at this line number." })),
	maxLines: Type.Optional(Type.Number({ description: "Maximum lines to return." })),
});

const memoryAppendDailyParameters = Type.Object({
	section: sectionSchema,
	project: Type.String({ description: "1-3 word context identifier, such as repo name, project name, or misc." }),
	text: Type.String({ description: "One 15-25 word durable entry, without the '(project):' prefix." }),
});

const memoryFinalizeDailyParameters = Type.Object({
	archiveDate: Type.String({ description: "Date being archived from daily-context.md, YYYY-MM-DD." }),
	integratedKeyDecisions: Type.Array(Type.Object({
		line: Type.String(),
		targetPath: Type.String(),
	})),
	integratedNotes: Type.Array(Type.Object({
		line: Type.String(),
		targetPath: Type.String(),
	})),
});

function todayIso(): string {
	return new Date().toISOString().slice(0, 10);
}

function dailyTemplate(date = todayIso()): string {
	return `# Daily Context\nDate: ${date}\n\n## Completed Work\n\n## Key Decisions\n\n## Notes\n`;
}

async function exists(file: string): Promise<boolean> {
	try {
		await fs.access(file);
		return true;
	} catch {
		return false;
	}
}

async function ensureMemoryFiles() {
	await fs.mkdir(path.join(MEMORY_DIR, "projects"), { recursive: true });
	await fs.mkdir(path.join(MEMORY_DIR, "topics"), { recursive: true });
	const oldDailyPath = path.join(MEMORY_DIR, "_dailyContext.md");
	const oldLogPath = path.join(MEMORY_DIR, "_log.md");
	if (!(await exists(DAILY_PATH)) && (await exists(oldDailyPath))) await fs.rename(oldDailyPath, DAILY_PATH);
	if (!(await exists(LOG_PATH)) && (await exists(oldLogPath))) await fs.rename(oldLogPath, LOG_PATH);
	if (!(await exists(DAILY_PATH))) await fs.writeFile(DAILY_PATH, dailyTemplate(), "utf8");
	if (!(await exists(LOG_PATH))) await fs.writeFile(LOG_PATH, "# Memory Log\n\n", "utf8");
	const miscPath = path.join(MEMORY_DIR, "misc.md");
	if (!(await exists(miscPath))) {
		await fs.writeFile(miscPath, "# Misc Memory\n\nGeneral durable notes that do not yet belong to a specific project or topic.\n", "utf8");
	}
	const prefsPath = path.join(MEMORY_DIR, "preferences.md");
	if (!(await exists(prefsPath))) {
		await fs.writeFile(prefsPath, "# User Preferences\n\nDurable user preferences and standing instructions.\n", "utf8");
	}
}

async function readDaily(): Promise<string> {
	await ensureMemoryFiles();
	return fs.readFile(DAILY_PATH, "utf8");
}

function parseDaily(content: string): DailySections {
	const date = content.match(/^Date:\s*(\d{4}-\d{2}-\d{2})\s*$/m)?.[1];
	const sections: Record<string, string[]> = {};
	let current: string | undefined;
	for (const rawLine of content.split(/\r?\n/)) {
		const heading = rawLine.match(/^##\s+(.+?)\s*$/)?.[1];
		if (heading) {
			current = heading;
			sections[current] ??= [];
			continue;
		}
		if (current) {
			const line = rawLine.trim();
			if (line) sections[current].push(line);
		}
	}
	return {
		date,
		completed: sections["Completed Work"] ?? [],
		decisions: sections["Key Decisions"] ?? [],
		notes: sections["Notes"] ?? [],
	};
}

function headingForSection(section: MemoryAppendDailyInput["section"]): string {
	if (section === "completed") return "Completed Work";
	if (section === "decisions") return "Key Decisions";
	return "Notes";
}

function validateEntry(project: string, text: string): { line: string; warning?: string } {
	const cleanProject = project.trim().replace(/\s+/g, " ");
	const cleanText = text.trim().replace(/\s+/g, " ");
	if (!/^[A-Za-z0-9][A-Za-z0-9_.-]*(?: [A-Za-z0-9][A-Za-z0-9_.-]*){0,2}$/.test(cleanProject)) {
		throw new Error("project must be a 1-3 word identifier using letters, numbers, dots, underscores, or hyphens");
	}
	if (!cleanText || cleanText.includes("\n") || cleanText.includes("\r")) {
		throw new Error("text must be one non-empty line");
	}
	const words = cleanText.split(/\s+/).filter(Boolean).length;
	const warning = words < 15 || words > 25 ? `Warning: entry text has ${words} words; target is 15-25.` : undefined;
	return { line: `(${cleanProject}): ${cleanText}`, warning };
}

async function appendUnderHeading(file: string, heading: string, line: string) {
	const content = await fs.readFile(file, "utf8");
	const marker = `## ${heading}`;
	const idx = content.indexOf(marker);
	if (idx === -1) throw new Error(`Missing heading: ${marker}`);
	const afterMarker = idx + marker.length;
	const nextHeading = content.indexOf("\n## ", afterMarker);
	const sectionEnd = nextHeading === -1 ? content.length : nextHeading;
	const before = content.slice(0, sectionEnd).replace(/[ \t]*$/g, "").replace(/\n*$/, "");
	const after = content.slice(sectionEnd);
	await fs.writeFile(file, `${before}\n${line}\n${after}`, "utf8");
}

function isDailyPath(candidate: string, cwd: string): boolean {
	return path.resolve(cwd, candidate.replace(/^@/, "")) === DAILY_PATH;
}

function qmdRefCandidates(ref: string): string[] {
	const candidates = [ref];
	const clean = ref.replace(/^@/, "");
	if (path.isAbsolute(clean)) {
		const rel = path.relative(MEMORY_DIR, clean).split(path.sep).join("/");
		if (!rel.startsWith("..") && !path.isAbsolute(rel)) candidates.push(`qmd://${COLLECTION}/${rel}`);
	}
	const last = candidates[candidates.length - 1] ?? ref;
	const normalized = last.replace(/(^|\/)_(?=[^/]+$)/, "$1").replace(/_+/g, "").toLowerCase();
	candidates.push(normalized);
	return [...new Set(candidates)];
}

async function runQmd(pi: ExtensionAPI, args: string[], timeout = 300_000): Promise<string> {
	const result = await pi.exec("qmd", args, { timeout });
	const stdout = (result.stdout ?? "").trim();
	const stderr = (result.stderr ?? "").trim();
	const output = [stdout, stderr].filter(Boolean).join("\n").trim();
	if (result.code !== 0) throw new Error(output || `qmd ${args.join(" ")} failed with code ${result.code}`);
	return stdout || stderr;
}

async function refreshIndex(pi: ExtensionAPI, embed: "auto" | "force" | "skip" = "auto"): Promise<string> {
	const parts: string[] = [];
	parts.push(await runQmd(pi, ["update"]));
	if (embed !== "skip") {
		parts.push(await runQmd(pi, embed === "force" ? ["embed", "-f"] : ["embed"]));
	}
	return parts.join("\n\n");
}

function parseMemorySearchResults(output: string): MemorySearchResult[] {
	const parsed = JSON.parse(output) as unknown;
	if (!Array.isArray(parsed)) return [];
	return parsed.filter((item): item is MemorySearchResult => item !== null && typeof item === "object");
}

function formatBytes(bytes: number): string {
	if (bytes < 1024) return `${bytes} B`;
	if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
	return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatScore(score: number | undefined): string {
	return typeof score === "number" ? `${Math.round(score * 100)}%` : "n/a";
}

function decodePathSegment(value: string): string {
	try {
		return decodeURIComponent(value);
	} catch {
		return value;
	}
}

function isInsideMemoryDir(candidate: string): boolean {
	const relative = path.relative(MEMORY_DIR, candidate);
	return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

function memoryFilePathFromResult(file: string): string | undefined {
	const clean = file.replace(/^@/, "");
	const qmdPrefix = `qmd://${COLLECTION}/`;
	if (clean.startsWith(qmdPrefix)) {
		const rel = decodePathSegment(clean.slice(qmdPrefix.length));
		const candidate = path.resolve(MEMORY_DIR, rel);
		return isInsideMemoryDir(candidate) ? candidate : undefined;
	}
	if (path.isAbsolute(clean)) {
		const candidate = path.resolve(clean);
		return isInsideMemoryDir(candidate) ? candidate : undefined;
	}
	return undefined;
}

async function embedTopMemoryDocuments(results: MemorySearchResult[]): Promise<{
	embeddedDocuments: EmbeddedMemoryDocument[];
	skippedDocuments: SkippedMemoryDocument[];
	embeddedBytes: number;
}> {
	const embeddedDocuments: EmbeddedMemoryDocument[] = [];
	const skippedDocuments: SkippedMemoryDocument[] = [];
	const seenPaths = new Set<string>();
	let embeddedBytes = 0;

	for (const result of results) {
		if (embeddedDocuments.length >= MEMORY_SEARCH_EMBED_TOP_K) break;
		const ref = result.file ?? result.docid ?? result.title ?? "unknown";
		if (!result.file) {
			skippedDocuments.push({ file: ref, reason: "no file path in search result" });
			continue;
		}

		const filePath = memoryFilePathFromResult(result.file);
		if (!filePath) {
			skippedDocuments.push({ file: ref, reason: "file is not inside the memory directory" });
			continue;
		}
		if (filePath === DAILY_PATH) {
			skippedDocuments.push({ file: ref, reason: "daily-context.md is already injected into every turn" });
			continue;
		}
		if (path.extname(filePath) !== ".md") {
			skippedDocuments.push({ file: ref, reason: "not a Markdown memory document" });
			continue;
		}
		if (seenPaths.has(filePath)) continue;
		seenPaths.add(filePath);

		let content: string;
		try {
			content = await fs.readFile(filePath, "utf8");
		} catch (error) {
			skippedDocuments.push({ file: ref, reason: error instanceof Error ? error.message : String(error) });
			continue;
		}

		const bytes = Buffer.byteLength(content, "utf8");
		if (embeddedBytes + bytes > MEMORY_SEARCH_EMBED_MAX_BYTES) {
			skippedDocuments.push({ file: ref, reason: `would exceed ${formatBytes(MEMORY_SEARCH_EMBED_MAX_BYTES)} embedded document cap` });
			continue;
		}

		embeddedDocuments.push({
			file: result.file,
			title: result.title,
			score: result.score,
			bytes,
			content,
		});
		embeddedBytes += bytes;
	}

	return { embeddedDocuments, skippedDocuments, embeddedBytes };
}

function stableMemoryRules(): string {
	return `

## Pi Memory Protocol

Persistent memory lives in ${MEMORY_DIR} and is indexed by the QMD collection '${COLLECTION}'. Memory tools use qmd under the hood; for complex debugging you may run qmd or qmd --help with bash.

Mandatory behavior:
- Use memory liberally. Prefer one harmless memory_search that returns nothing over missing relevant project context, user preferences, or prior decisions.
- When the user asks to "check memory", "remember", or the request suggests prior context may exist, use memory_search before proceeding.
- Whenever durable work is completed, call memory_append_daily with section "completed". Do not log every small step of a multi-step plan; log completed outcomes.
- Before starting implementation work, consider whether the user made a key decision or explicitly approved your suggestion. If yes, call memory_append_daily with section "decisions".
- If the user flags something as useful or worth remembering in passing, call memory_append_daily with section "notes".
- If the user explicitly asks you to remember something, search existing memory first, then update or create a durable memory file under ${MEMORY_DIR}. Keep individual memory files under about 150 lines by reorganizing or splitting when needed.
- Do not directly edit ${DAILY_PATH}; use memory_append_daily or memory_finalize_daily_update.
- Use memory_search by default for memory retrieval; it runs qmd query against the pi-memory collection.
`;
}

function buildDailyContextMessage(content: string): string {
	return `[PI MEMORY DAILY CONTEXT]\nPath: ${DAILY_PATH}\n\n${content.trim()}\n\n[/PI MEMORY DAILY CONTEXT]`;
}

function getToolTextContent(result: unknown): string {
	const content = (result as { content?: Array<{ type?: string; text?: string }> })?.content;
	if (!Array.isArray(content)) return "";
	return content.filter((part) => part?.type === "text" && typeof part.text === "string").map((part) => part.text).join("\n");
}

function cleanSnippet(snippet: string): string {
	return snippet
		.split(/\r?\n/)
		.filter((line) => !line.startsWith("@@ "))
		.map((line) => line.trim())
		.filter(Boolean)
		.join(" ")
		.replace(/\s+/g, " ")
		.slice(0, 220);
}

function formatSearchResultLabel(item: MemorySearchResult): string {
	const label = item.file ?? item.title ?? item.docid ?? "unknown";
	return `${label} ${formatScore(item.score)}`;
}

function formatMemorySearchResponse(
	params: MemorySearchInput,
	mode: string,
	results: MemorySearchResult[],
	embeddedDocuments: EmbeddedMemoryDocument[],
	skippedDocuments: SkippedMemoryDocument[],
	embeddedBytes: number,
): string {
	const lines = [
		"[PI MEMORY SEARCH]",
		`Query: ${params.query}`,
		...(params.intent ? [`Intent: ${params.intent}`] : []),
		`Mode: ${mode}`,
		`Results: ${results.length}`,
		"",
	];

	if (results.length === 0) {
		lines.push("No matching memory documents found.", "[/PI MEMORY SEARCH]");
		return lines.join("\n");
	}

	lines.push("Ranked results:");
	for (const [index, result] of results.entries()) {
		const label = result.file ?? result.title ?? result.docid ?? "unknown";
		const parts = [`${index + 1}. ${label}`, `score=${formatScore(result.score)}`];
		if (result.title && result.title !== label) parts.push(`title=${result.title}`);
		if (result.docid) parts.push(`docid=${result.docid}`);
		lines.push(parts.join(" | "));
		if (result.snippet) lines.push(`   snippet: ${cleanSnippet(result.snippet)}`);
	}

	lines.push(
		"",
		`Embedded documents: ${embeddedDocuments.length} of up to ${MEMORY_SEARCH_EMBED_TOP_K} non-daily results (${formatBytes(embeddedBytes)} / ${formatBytes(MEMORY_SEARCH_EMBED_MAX_BYTES)} cap).`,
	);
	const notableSkips = skippedDocuments.filter((item) => item.reason.includes("daily-context") || item.reason.includes("cap"));
	for (const item of notableSkips) lines.push(`Skipped ${item.file}: ${item.reason}.`);

	for (const [index, doc] of embeddedDocuments.entries()) {
		lines.push(
			"",
			`===== BEGIN EMBEDDED MEMORY DOCUMENT ${index + 1}: ${doc.file} =====`,
			`Title: ${doc.title ?? "(untitled)"}`,
			`Score: ${formatScore(doc.score)}`,
			`Size: ${formatBytes(doc.bytes)}`,
			"",
			doc.content.trimEnd(),
			`===== END EMBEDDED MEMORY DOCUMENT ${index + 1}: ${doc.file} =====`,
		);
	}

	lines.push("[/PI MEMORY SEARCH]");
	return lines.join("\n");
}

function detailsResults(result: unknown): MemorySearchResult[] | undefined {
	const details = (result as { details?: MemorySearchDetails })?.details;
	return Array.isArray(details?.results) ? details.results : undefined;
}

function formatCompactSearchResult(
	result: unknown,
	expanded: boolean,
	theme: { fg: (name: string, text: string) => string; bold: (text: string) => string },
): string {
	let parsed = detailsResults(result);
	const details = (result as { details?: MemorySearchDetails })?.details;
	if (!parsed) {
		const text = getToolTextContent(result).trim();
		if (!text) return theme.fg("muted", "memory_search: no output");
		try {
			const json = JSON.parse(text) as unknown;
			if (Array.isArray(json)) parsed = json as MemorySearchResult[];
		} catch {
			const firstLine = text.split("\n").find(Boolean) ?? text;
			return `${theme.fg("toolTitle", theme.bold("memory_search"))} ${theme.fg("muted", firstLine.slice(0, 160))}`;
		}
	}
	if (!parsed) return theme.fg("muted", "memory_search: returned non-list output");
	if (parsed.length === 0) return `${theme.fg("toolTitle", theme.bold("memory_search"))} ${theme.fg("muted", "0 results")}`;

	const embeddedCount = details?.embeddedDocuments?.length ?? 0;
	const embeddedLabel = embeddedCount > 0 ? `, embedded ${embeddedCount} doc${embeddedCount === 1 ? "" : "s"}` : "";
	const max = expanded ? parsed.length : 3;
	const lines = [`${theme.fg("toolTitle", theme.bold("memory_search"))} ${theme.fg("muted", `${parsed.length} result${parsed.length === 1 ? "" : "s"}${embeddedLabel}`)}`];
	for (const item of parsed.slice(0, max)) {
		lines.push(`• ${formatSearchResultLabel(item)}`);
		if (expanded && item.snippet) lines.push(theme.fg("dim", `  ${cleanSnippet(item.snippet)}`));
	}
	if (expanded && embeddedCount > 0) {
		const embeddedBytes = details?.embeddedBytes ?? 0;
		lines.push(theme.fg("dim", `Embedded ${embeddedCount} document${embeddedCount === 1 ? "" : "s"}, ${formatBytes(embeddedBytes)} total.`));
	}
	if (!expanded && parsed.length > 3) lines.push(theme.fg("dim", `… ${parsed.length - 3} more; Ctrl+O to expand snippets`));
	return lines.join("\n");
}

export default function piMemoryExtension(pi: ExtensionAPI) {
	pi.on("session_start", async (_event, ctx) => {
		await ensureMemoryFiles();
		const daily = parseDaily(await readDaily());
		ctx.ui.setStatus("pi-memory", `memory: ${daily.date ?? "undated"}`);
		if (daily.date && daily.date !== todayIso() && ctx.hasUI) {
			const ok = await ctx.ui.confirm(
				"Pi memory daily update",
				`daily-context.md is dated ${daily.date}; today is ${todayIso()}. Run /memory-update now?`,
			);
			if (ok) pi.sendUserMessage("/memory-update");
		}
	});

	pi.on("before_agent_start", async (event) => {
		return { systemPrompt: event.systemPrompt + stableMemoryRules() };
	});

	pi.on("context", async (event) => {
		const daily = await readDaily();
		const filtered = event.messages.filter((message) => {
			const custom = message as { customType?: string };
			return custom.customType !== DAILY_CUSTOM_TYPE;
		});
		return {
			messages: [
				...filtered,
				{
					customType: DAILY_CUSTOM_TYPE,
					content: buildDailyContextMessage(daily),
					display: false,
				},
			],
		};
	});

	pi.on("tool_call", async (event, ctx) => {
		if ((event.toolName === "edit" || event.toolName === "write") && typeof event.input.path === "string") {
			if (isDailyPath(event.input.path, ctx.cwd)) {
				return { block: true, reason: "daily-context.md is protected. Use memory_append_daily or memory_finalize_daily_update." };
			}
		}
	});

	pi.registerCommand("memory-update", {
		description: "Archive yesterday's daily memory and reset daily-context.md for today",
		handler: async (_args, ctx) => {
			await ensureMemoryFiles();
			if (!ctx.isIdle()) {
				ctx.ui.notify("Agent is busy; queued memory update as follow-up", "info");
				pi.sendUserMessage("/memory-update", { deliverAs: "followUp" });
				return;
			}
			const daily = await readDaily();
			const prompt = `Run the Pi memory daily update.\n\nDaily file: ${DAILY_PATH}\nLog file: ${LOG_PATH}\nMemory directory: ${MEMORY_DIR}\n\nProcess:\n1. Review the current daily context below.\n2. Integrate every Key Decisions entry into appropriate durable memory files, searching memory first when choosing targets. Create or edit files as needed.\n3. Integrate every Notes entry into appropriate durable memory files, searching memory first when choosing targets. Create or edit files as needed.\n4. Do not edit daily-context.md directly. Do not manually archive Completed Work to log.md; memory_finalize_daily_update will do that.\n5. When decisions and notes are integrated, call memory_finalize_daily_update with archiveDate from the daily file and list each integrated Key Decision / Note with its targetPath.\n\nCurrent daily context:\n\n${daily}`;
			pi.sendUserMessage(prompt);
		},
	});

	pi.registerTool({
		name: "memory_search",
		label: "Memory Search",
		description: "Search Pi persistent memory using QMD hybrid query by default. Returns ranked snippets plus full contents for the top five non-daily memory documents, capped at 20 KB.",
		promptSnippet: "Search persistent Pi memory with QMD query and embedded top documents",
		promptGuidelines: ["Use memory_search liberally when prior user/project context may be relevant; it defaults to qmd query over the pi-memory collection and embeds top matching documents."],
		parameters: memorySearchParameters,
		renderResult(result, { expanded }, theme) {
			return new Text(formatCompactSearchResult(result, expanded, theme), 0, 0);
		},
		async execute(_toolCallId, params: MemorySearchInput) {
			await refreshIndex(pi, "skip");
			const mode = params.mode ?? "query";
			const vecQuery = params.query.replace(/-/g, " ");
			const query = params.intent && mode === "query"
				? `intent: ${params.intent}\nlex: ${params.query}\nvec: ${vecQuery}`
				: params.query;
			const args = [mode, query, "-c", COLLECTION, "--json", "-n", String(params.limit ?? 8)];
			if (params.minScore !== undefined) args.push("--min-score", String(params.minScore));
			const output = await runQmd(pi, args);
			const results = parseMemorySearchResults(output);
			const { embeddedDocuments, skippedDocuments, embeddedBytes } = await embedTopMemoryDocuments(results);
			return {
				content: [{ type: "text", text: formatMemorySearchResponse(params, mode, results, embeddedDocuments, skippedDocuments, embeddedBytes) }],
				details: { args, results, embeddedDocuments, skippedDocuments, embeddedBytes },
			};
		},
	});

	pi.registerTool({
		name: "memory_get",
		label: "Memory Get",
		description: "Retrieve a persistent memory document by QMD path, qmd:// URI, or #docid.",
		promptSnippet: "Retrieve memory documents by path or docid",
		parameters: memoryGetParameters,
		async execute(_toolCallId, params) {
			let lastError: unknown;
			for (const candidate of qmdRefCandidates(params.ref)) {
				const args = ["get", candidate];
				if (params.full ?? true) args.push("--full");
				if (params.fromLine !== undefined) args.push("--from", String(params.fromLine));
				if (params.maxLines !== undefined) args.push("-l", String(params.maxLines));
				try {
					const output = await runQmd(pi, args);
					return { content: [{ type: "text", text: output }], details: { args, ref: candidate } };
				} catch (error) {
					lastError = error;
				}
			}
			throw lastError instanceof Error ? lastError : new Error(String(lastError));
		},
	});

	pi.registerTool({
		name: "memory_append_daily",
		label: "Memory Append Daily",
		description: "Append one entry to daily-context.md under Completed Work, Key Decisions, or Notes. This is the only normal way to update daily context.",
		promptSnippet: "Append an entry to Pi daily memory context",
		promptGuidelines: ["Use memory_append_daily after completed durable work, approved decisions, or user-provided notes worth remembering."],
		parameters: memoryAppendDailyParameters,
		async execute(_toolCallId, params: MemoryAppendDailyInput) {
			await ensureMemoryFiles();
			const { line, warning } = validateEntry(params.project, params.text);
			await appendUnderHeading(DAILY_PATH, headingForSection(params.section), line);
			await refreshIndex(pi, "skip");
			return { content: [{ type: "text", text: `${warning ? `${warning}\n` : ""}Appended to ${headingForSection(params.section)}: ${line}` }], details: { line, warning } };
		},
	});


	pi.registerTool({
		name: "memory_finalize_daily_update",
		label: "Memory Finalize Daily Update",
		description: "Finalize /memory-update after decisions and notes have been integrated. Archives Completed Work to log.md, resets daily-context.md to today, and refreshes QMD.",
		promptSnippet: "Finalize daily memory archive and reset",
		parameters: memoryFinalizeDailyParameters,
		async execute(_toolCallId, params: MemoryFinalizeDailyInput) {
			await ensureMemoryFiles();
			const content = await readDaily();
			const daily = parseDaily(content);
			if (!daily.date) throw new Error("daily-context.md has no Date line");
			if (params.archiveDate !== daily.date) throw new Error(`archiveDate ${params.archiveDate} does not match daily date ${daily.date}`);
			const missingDecisions = daily.decisions.filter((line) => !params.integratedKeyDecisions.some((item) => item.line === line));
			const missingNotes = daily.notes.filter((line) => !params.integratedNotes.some((item) => item.line === line));
			if (missingDecisions.length || missingNotes.length) {
				throw new Error(`Not all decisions/notes are accounted for. Missing decisions: ${JSON.stringify(missingDecisions)}; missing notes: ${JSON.stringify(missingNotes)}`);
			}

			if (daily.completed.length > 0) {
				let log = await fs.readFile(LOG_PATH, "utf8");
				const heading = `## ${daily.date}`;
				if (!log.includes(heading)) {
					log = log.replace(/\s*$/g, "") + `\n\n${heading}\n`;
				}
				const toAppend = daily.completed.filter((line) => !log.includes(line));
				if (toAppend.length > 0) {
					log = log.replace(new RegExp(`(${heading.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\n)`), `$1${toAppend.join("\n")}\n`);
					await fs.writeFile(LOG_PATH, log, "utf8");
				}
			}

			await fs.writeFile(DAILY_PATH, dailyTemplate(todayIso()), "utf8");
			await refreshIndex(pi, "force");
			return {
				content: [{ type: "text", text: `Finalized daily memory update for ${daily.date}. Archived ${daily.completed.length} Completed Work entries, reset daily context to ${todayIso()}, and refreshed QMD.` }],
				details: { archived: daily.completed.length, decisions: params.integratedKeyDecisions, notes: params.integratedNotes },
			};
		},
	});
}
