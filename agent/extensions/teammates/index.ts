import { promises as fs } from "node:fs";
import fsSync from "node:fs";
import path from "node:path";
import type { FSWatcher } from "node:fs";
import type { ExtensionAPI, ExtensionContext } from "@mariozechner/pi-coding-agent";
import { Type } from "@sinclair/typebox";
import {
	appendMailboxMessage,
	buildMemberRecord,
	createMessageEnvelope,
	createTeamRuntime,
	ensureDir,
	findTeamForLeadSession,
	getLaunchScriptFile,
	getLeadName,
	getMailboxFile,
	getMailboxesDir,
	getMemberFile,
	getRuntimeRoot,
	isPidAlive,
	listMembers,
	parseItermSessionId,
	readMember,
	readMailboxMessages,
	removeMember,
	removeRuntimeDir,
	writeMember,
} from "./runtime";
import { closeSession, ensureItermAvailable, rebalanceTeammateRows, splitFromSession } from "./iterm";
import type { AgentRole, MemberRecord, MessageEnvelope, TeamRuntimeRef } from "./types";

const extensionDir = __dirname;
const teammatePromptPath = path.join(extensionDir, "teammate-system-prompt.md");
const leadMessageType = "team_lead";
const launchShellPath = "/bin/bash";

function shellQuote(value: string) {
	return `'${value.replace(/'/g, `'\\''`)}'`;
}

function decodeBase64(input: string | undefined) {
	if (!input) return undefined;
	return Buffer.from(input, "base64").toString("utf8");
}

function isInheritedModelSentinel(value: string | undefined) {
	if (!value) return false;
	const normalized = value.trim().toLowerCase();
	return ["default", "inherit", "inherited", "current", "lead", "same"].includes(normalized);
}

function normalizeModelOverride(value: unknown) {
	if (typeof value !== "string") return undefined;
	const trimmed = value.trim();
	if (!trimmed || isInheritedModelSentinel(trimmed)) return undefined;
	return trimmed;
}

function buildModelReference(modelId: string | undefined, providerId: string | undefined) {
	if (!modelId || isInheritedModelSentinel(modelId)) return undefined;
	return providerId ? `${providerId}/${modelId}` : modelId;
}

function resolveSpawnCwd(leadCwd: string, override: unknown) {
	if (typeof override !== "string" || !override.trim()) return leadCwd;
	const trimmed = override.trim();
	return path.isAbsolute(trimmed) ? trimmed : path.resolve(leadCwd, trimmed);
}

function isTeammateRole(): boolean {
	return process.env.PI_TEAMMATES_ROLE === "teammate";
}

function getRole(): AgentRole {
	return isTeammateRole() ? "teammate" : "lead";
}

function getSelfName() {
	return isTeammateRole() ? process.env.PI_TEAMMATES_AGENT_NAME || "teammate" : getLeadName();
}

function getRuntimeFromEnv(): TeamRuntimeRef | null {
	if (!isTeammateRole()) return null;
	const teamId = process.env.PI_TEAMMATES_TEAM_ID;
	const runtimeDir = process.env.PI_TEAMMATES_RUNTIME_DIR;
	const leadSessionId = process.env.PI_TEAMMATES_LEAD_SESSION_ID;
	if (!teamId || !runtimeDir || !leadSessionId) return null;
	return {
		teamId,
		runtimeDir,
		leadSessionId,
		leadName: process.env.PI_TEAMMATES_LEAD_NAME || getLeadName(),
	};
}

function getIncomingMessageType(from: string, runtime: TeamRuntimeRef | null) {
	return from === runtime?.leadName ? leadMessageType : from;
}

function formatStatusLines(teammates: MemberRecord[]) {
	if (teammates.length === 0) return "No teammates are currently running.";
	return teammates.map((member) => `- ${member.name}: ${member.status}`).join("\n");
}

function requireString(value: string | undefined, message: string) {
	if (!value) throw new Error(message);
	return value;
}

function textResult(text: string, details: Record<string, unknown> = {}, isError = false) {
	return {
		content: [{ type: "text" as const, text }],
		details,
		isError,
	};
}

export default function (pi: ExtensionAPI) {
	let ctxRef: ExtensionContext | null = null;
	let runtimeRef: TeamRuntimeRef | null = null;
	let watcher: FSWatcher | null = null;
	let currentModelId: string | undefined;
	let currentProviderId: string | undefined;
	let processedMessageIds = new Set<string>();
	let debounceTimer: NodeJS.Timeout | null = null;
	const role = getRole();
	const selfName = getSelfName();
	const itermSessionId = parseItermSessionId(process.env.ITERM_SESSION_ID);
	const teammateInitialMessage = decodeBase64(process.env.PI_TEAMMATES_INITIAL_MESSAGE_B64);

	async function registerSelf(status: "idle" | "working") {
		if (!runtimeRef) return;
		const existing = await readMember(runtimeRef.runtimeDir, selfName);
		const member = buildMemberRecord({
			teamId: runtimeRef.teamId,
			name: selfName,
			role,
			pid: process.pid,
			sessionId: itermSessionId,
			paneSessionId: itermSessionId,
			status,
			modelId: currentModelId,
			createdAt: existing?.createdAt,
		});
		await writeMember(runtimeRef, member);
	}

	async function sendEnvelope(to: string, body: string) {
		if (!runtimeRef) throw new Error("No active teammate runtime is attached to this session.");
		await appendMailboxMessage(runtimeRef.runtimeDir, createMessageEnvelope(runtimeRef.teamId, selfName, to, body));
	}

	function deliverIncoming(envelope: MessageEnvelope) {
		if (!ctxRef) return;
		const message = {
			customType: getIncomingMessageType(envelope.from, runtimeRef),
			content: envelope.body,
			display: true,
			details: {
				teamId: envelope.teamId,
				from: envelope.from,
				to: envelope.to,
				sentAt: envelope.sentAt,
				recipientRole: role,
			},
		};
		if (ctxRef.isIdle()) {
			pi.sendMessage(message, { triggerTurn: true });
		} else {
			pi.sendMessage(message, { deliverAs: "steer" });
		}
	}

	async function processMailbox() {
		if (!runtimeRef) return;
		const messages = await readMailboxMessages(runtimeRef.runtimeDir, selfName);
		for (const message of messages) {
			if (processedMessageIds.has(message.id)) continue;
			processedMessageIds.add(message.id);
			deliverIncoming(message);
		}
	}

	function startWatcher(ignoreExisting = true) {
		if (!runtimeRef) return;
		stopWatcher();
		processedMessageIds = new Set<string>();
		const prime = async () => {
			if (!runtimeRef) return;
			const existing = await readMailboxMessages(runtimeRef.runtimeDir, selfName);
			if (ignoreExisting) {
				for (const msg of existing) processedMessageIds.add(msg.id);
			}
		};
		void prime();

		const watchDir = getMailboxesDir(runtimeRef.runtimeDir);
		watcher = fsSync.watch(watchDir, (_eventType, filename) => {
			if (filename && filename.toString() !== path.basename(getMailboxFile(runtimeRef!.runtimeDir, selfName))) return;
			if (debounceTimer) clearTimeout(debounceTimer);
			debounceTimer = setTimeout(() => {
				void processMailbox();
			}, 50);
		});
	}

	function stopWatcher() {
		if (debounceTimer) {
			clearTimeout(debounceTimer);
			debounceTimer = null;
		}
		if (watcher) {
			watcher.close();
			watcher = null;
		}
	}

	async function attachExistingLeadRuntime() {
		if (role !== "lead" || runtimeRef || !itermSessionId) return;
		const existing = await findTeamForLeadSession(itermSessionId);
		if (!existing) return;
		runtimeRef = existing;
		await ensureDir(getMailboxesDir(runtimeRef.runtimeDir));
		await registerSelf("idle");
		startWatcher(true);
	}

	async function ensureLeadRuntime() {
		if (role !== "lead") throw new Error("Only the lead session can create a teammate runtime.");
		await attachExistingLeadRuntime();
		if (runtimeRef) return runtimeRef;
		const leadSession = requireString(itermSessionId, "This feature requires running inside an iTerm2 session.");
		await ensureItermAvailable();
		runtimeRef = await createTeamRuntime(leadSession);
		await registerSelf("idle");
		startWatcher(true);
		return runtimeRef;
	}

	async function getTeammates() {
		if (role === "lead") await attachExistingLeadRuntime();
		if (!runtimeRef) return [] as MemberRecord[];
		const members = await listMembers(runtimeRef.runtimeDir);
		return members.filter((member) => member.role === "teammate");
	}

	async function writeLaunchScript(options: {
		runtime: TeamRuntimeRef;
		name: string;
		modelRef?: string;
		initialMessage: string;
		cwd: string;
	}) {
		const scriptPath = getLaunchScriptFile(options.runtime.runtimeDir, options.name);
		const initialB64 = Buffer.from(options.initialMessage, "utf8").toString("base64");
		const lines = [
			"#!/bin/bash",
			`export PI_TEAMMATES_ROLE=${shellQuote("teammate")}`,
			`export PI_TEAMMATES_TEAM_ID=${shellQuote(options.runtime.teamId)}`,
			`export PI_TEAMMATES_RUNTIME_DIR=${shellQuote(options.runtime.runtimeDir)}`,
			`export PI_TEAMMATES_AGENT_NAME=${shellQuote(options.name)}`,
			`export PI_TEAMMATES_LEAD_NAME=${shellQuote(options.runtime.leadName)}`,
			`export PI_TEAMMATES_LEAD_SESSION_ID=${shellQuote(options.runtime.leadSessionId)}`,
			`export PI_TEAMMATES_INITIAL_MESSAGE_B64=${shellQuote(initialB64)}`,
			`cd -- ${shellQuote(options.cwd)} || exit 1`,
			`exec pi${options.modelRef ? ` --model ${shellQuote(options.modelRef)}` : ""} --append-system-prompt ${shellQuote(teammatePromptPath)}`,
			"",
		].join("\n");
		await ensureDir(path.dirname(scriptPath));
		await fs.writeFile(scriptPath, lines, { encoding: "utf8", mode: 0o700 });
		await fs.chmod(scriptPath, 0o700);
		return scriptPath;
	}

	async function rebalance() {
		if (!runtimeRef) return;
		const teammates = (await getTeammates())
			.filter((member) => member.paneSessionId)
			.map((member) => member.paneSessionId!)
			.filter(Boolean);
		await rebalanceTeammateRows(teammates).catch(() => undefined);
	}

	pi.on("session_start", async (_event, ctx) => {
		ctxRef = ctx;
		currentModelId = ctx.model?.id;
		currentProviderId = ctx.model?.provider;
		runtimeRef = getRuntimeFromEnv();
		if (runtimeRef) {
			await ensureDir(getMailboxesDir(runtimeRef.runtimeDir));
			await registerSelf("idle");
			startWatcher(true);
			if (teammateInitialMessage?.trim()) {
				setTimeout(() => {
					deliverIncoming({
						id: `startup-${Date.now()}`,
						teamId: runtimeRef!.teamId,
						from: runtimeRef!.leadName,
						to: selfName,
						body: teammateInitialMessage,
						sentAt: Date.now(),
					});
				}, 150);
			}
		} else if (role === "lead") {
			await attachExistingLeadRuntime();
		}
	});

	pi.on("model_select", async (event) => {
		currentModelId = event.model.id;
		currentProviderId = event.model.provider;
		await registerSelf(ctxRef?.isIdle() === false ? "working" : "idle");
	});

	pi.on("agent_start", async (_event, ctx) => {
		ctxRef = ctx;
		await registerSelf("working");
	});

	pi.on("agent_end", async (_event, ctx) => {
		ctxRef = ctx;
		await registerSelf("idle");
	});

	pi.on("session_shutdown", async () => {
		stopWatcher();
		if (runtimeRef && role === "teammate") {
			await removeMember(runtimeRef.runtimeDir, selfName);
		}
	});

	if (role === "lead") {
		pi.registerTool({
			name: "spawn_teammate",
			label: "Spawn Teammate",
			description: "Spawn a persistent teammate Pi session in an iTerm2 split pane.",
			promptSnippet: "Spawn a named teammate to work in parallel in an iTerm2 pane.",
			promptGuidelines: [
				"Use this to delegate independent work to teammates in separate panes.",
				"After delegating, end your turn unless the user explicitly asked you to keep working immediately.",
				"Teammates are vanilla: give them concrete instructions in the initial task message.",
			],
			parameters: Type.Object({
				name: Type.String({ description: "Teammate name." }),
				task: Type.String({ description: "Initial task or instruction for the teammate." }),
				model: Type.Optional(
					Type.String({ description: "Optional model override. Omit this field to inherit the lead's current model; do not pass 'default'." }),
				),
				cwd: Type.Optional(
					Type.String({ description: "Optional working directory override. Defaults to the lead's current directory. Relative paths are resolved from the lead's current directory." }),
				),
			}) as any,
			async execute(_toolCallId, params: any, _signal, _onUpdate, ctx) {
				ctxRef = ctx;
				if (!params.name.trim()) return textResult("Teammate name cannot be empty.", {}, true);
				const teammateName = params.name.trim();
				const runtime = await ensureLeadRuntime();
				const existing = await readMember(runtime.runtimeDir, teammateName);
				if (existing) return textResult(`A teammate named ${teammateName} already exists.`, {}, true);

				const liveTeammates = await getTeammates();
				const spawnCwd = resolveSpawnCwd(ctx.cwd, params.cwd);
				const cwdStat = await fs.stat(spawnCwd).catch(() => undefined);
				if (!cwdStat?.isDirectory()) return textResult(`Teammate working directory does not exist or is not a directory: ${spawnCwd}`, {}, true);
				const requestedModel = normalizeModelOverride(params.model);
				const inheritedModelId = isInheritedModelSentinel(currentModelId) ? undefined : currentModelId;
				const modelId = requestedModel || inheritedModelId;
				const modelRef = requestedModel
					? requestedModel.includes("/")
						? requestedModel
						: buildModelReference(requestedModel, currentProviderId)
					: buildModelReference(inheritedModelId, currentProviderId);
				const launchScript = await writeLaunchScript({
					runtime,
					name: teammateName,
					modelRef,
					initialMessage: params.task,
					cwd: spawnCwd,
				});
				const targetSessionId =
					liveTeammates.length === 0
						? requireString(itermSessionId, "The lead session is not running inside iTerm2.")
						: requireString(
								liveTeammates[liveTeammates.length - 1].paneSessionId,
								"Could not determine the pane to split for the next teammate.",
						  );
				const orientation = liveTeammates.length === 0 ? "vertical" : "horizontal";
				const launchCommand = `exec ${shellQuote(launchScript)}`;
				const { paneSessionId } = await splitFromSession({ targetSessionId, orientation, command: launchCommand });

				await writeMember(
					runtime,
					buildMemberRecord({
						teamId: runtime.teamId,
						name: teammateName,
						role: "teammate",
						pid: 0,
						sessionId: paneSessionId,
						paneSessionId,
						status: "working",
						modelId,
					}),
				);
				await rebalance();
				return textResult(
					`Spawned teammate ${teammateName}${modelRef ? ` using ${modelRef}` : modelId ? ` using ${modelId}` : ""} in ${spawnCwd}. Initial task sent in the new pane.`,
					{ name: teammateName, paneSessionId, modelId, modelRef, cwd: spawnCwd },
				);
			},
		});

		pi.registerTool({
			name: "send_message",
			label: "Send Message",
			description: "Send a coordination message to a teammate.",
			promptSnippet: "Send a message to a teammate without waiting for it to finish its current work.",
			promptGuidelines: [
				"Prefer messaging a teammate instead of force-shutting it down.",
				"After messaging teammates, end your turn unless immediate synthesis is necessary.",
			],
			parameters: Type.Object({
				to: Type.String({ description: "Teammate name." }),
				message: Type.String({ description: "Message to send." }),
			}) as any,
			async execute(_toolCallId, params: any) {
				await attachExistingLeadRuntime();
				if (!runtimeRef) return textResult("No active teammates runtime found.", {}, true);
				const target = await readMember(runtimeRef.runtimeDir, params.to);
				if (!target || target.role !== "teammate") {
					return textResult(`No teammate named ${params.to} exists.`, {}, true);
				}
				await sendEnvelope(params.to, params.message);
				return textResult(`Sent message to ${params.to}.`);
			},
		});

		pi.registerTool({
			name: "status",
			label: "Status",
			description: "Show a short summary of all currently running teammates.",
			promptSnippet: "Inspect the current teammates and whether they are idle or working.",
			parameters: Type.Object({}) as any,
			async execute() {
				const teammates = await getTeammates();
				return textResult(formatStatusLines(teammates), { teammates });
			},
		});

		pi.registerTool({
			name: "shutdown_teammate",
			label: "Shutdown Teammate",
			description: "Forcefully terminate a teammate and close its pane.",
			promptSnippet: "Forcefully stop a teammate if messaging it to self-shutdown is not appropriate.",
			promptGuidelines: ["Prefer asking teammates to shut themselves down before using this tool."],
			parameters: Type.Object({
				name: Type.String({ description: "Teammate name." }),
			}) as any,
			async execute(_toolCallId, params: any) {
				await attachExistingLeadRuntime();
				if (!runtimeRef) return textResult("No active teammates runtime found.", {}, true);
				const member = await readMember(runtimeRef.runtimeDir, params.name);
				if (!member || member.role !== "teammate") {
					return textResult(`No teammate named ${params.name} exists.`, {}, true);
				}
				if (member.pid > 0 && isPidAlive(member.pid)) {
					try {
						process.kill(member.pid, "SIGTERM");
					} catch {
						// Ignore and still attempt to close the pane.
					}
				}
				if (member.paneSessionId) await closeSession(member.paneSessionId).catch(() => undefined);
				await removeMember(runtimeRef.runtimeDir, params.name);
				await rebalance();
				return textResult(`Forcefully shut down teammate ${params.name}.`);
			},
		});

		pi.registerTool({
			name: "cleanup_team",
			label: "Cleanup Team",
			description: "Forcefully terminate all teammates and remove runtime files on disk.",
			promptSnippet: "Clean up all teammates and remove the runtime state used by the teammates feature.",
			parameters: Type.Object({}) as any,
			async execute() {
				await attachExistingLeadRuntime();
				if (!runtimeRef) return textResult("No active teammates runtime found.");
				const runtime = runtimeRef;
				const teammates = await getTeammates();
				for (const member of teammates) {
					if (member.pid > 0 && isPidAlive(member.pid)) {
						try {
							process.kill(member.pid, "SIGTERM");
						} catch {
							// Ignore and continue.
						}
					}
					if (member.paneSessionId) await closeSession(member.paneSessionId).catch(() => undefined);
				}
				stopWatcher();
				runtimeRef = null;
				await removeRuntimeDir(runtime.runtimeDir);
				return textResult(`Cleaned up ${teammates.length} teammate(s).`);
			},
		});
	} else {
		pi.registerTool({
			name: "send_message",
			label: "Send Message",
			description: "Send a coordination message to the lead or another teammate.",
			promptSnippet: "Report progress, blockers, or questions back to the lead.",
			promptGuidelines: [
				"When you finish or get blocked, use this tool to report back to the lead.",
				"Prefer messaging the lead over the human user.",
			],
			parameters: Type.Object({
				message: Type.String({ description: "Message to send." }),
				to: Type.Optional(Type.String({ description: "Optional recipient. Defaults to the lead." })),
			}) as any,
			async execute(_toolCallId, params: any) {
				if (!runtimeRef) return textResult("No active teammates runtime is attached to this session.", {}, true);
				const target = params.to?.trim() || runtimeRef.leadName;
				if (target === selfName) return textResult("Cannot send a teammate message to yourself.", {}, true);
				await sendEnvelope(target, params.message);
				return textResult(`Sent message to ${target}.`);
			},
		});

		pi.registerTool({
			name: "shutdown",
			label: "Shutdown",
			description: "Shut down this teammate session, optionally notifying the lead first.",
			promptSnippet: "Use this only when explicitly asked to shut yourself down.",
			promptGuidelines: [
				"By default, remain alive and idle after finishing work.",
				"Only use this tool when the lead or user explicitly asks you to shut down.",
			],
			parameters: Type.Object({
				message: Type.Optional(Type.String({ description: "Optional final message to send to the lead before shutting down." })),
			}) as any,
			async execute(_toolCallId, params: any, _signal, _onUpdate, ctx) {
				if (!runtimeRef) return textResult("No active teammates runtime is attached to this session.", {}, true);
				await sendEnvelope(runtimeRef.leadName, params.message?.trim() || `${selfName} is shutting down.`);
				ctx.shutdown();
				return textResult("Shutting down this teammate session.");
			},
		});
	}
}
