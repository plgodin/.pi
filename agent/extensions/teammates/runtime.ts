import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import fsSync from "node:fs";
import os from "node:os";
import path from "node:path";
import type { MemberRecord, MessageEnvelope, TeamRuntimeRef } from "./types";

const ROOT_DIR = path.join(os.homedir(), ".pi", "agent", "teammates-runtime");
const LEAD_NAME = "lead";

export function getRuntimeRoot() {
	return ROOT_DIR;
}

export function getLeadName() {
	return LEAD_NAME;
}

export function getTeamDir(teamId: string) {
	return path.join(ROOT_DIR, teamId);
}

export function getMembersDir(runtimeDir: string) {
	return path.join(runtimeDir, "members");
}

export function getMailboxesDir(runtimeDir: string) {
	return path.join(runtimeDir, "mailboxes");
}

export function getLaunchDir(runtimeDir: string) {
	return path.join(runtimeDir, "launch");
}

export function getMemberFile(runtimeDir: string, name: string) {
	return path.join(getMembersDir(runtimeDir), `${sanitizeName(name)}.json`);
}

export function getMailboxFile(runtimeDir: string, name: string) {
	return path.join(getMailboxesDir(runtimeDir), `${sanitizeName(name)}.jsonl`);
}

export function getLaunchScriptFile(runtimeDir: string, name: string) {
	return path.join(getLaunchDir(runtimeDir), `${sanitizeName(name)}.sh`);
}

export function sanitizeName(name: string) {
	return name.replace(/[^a-zA-Z0-9._-]+/g, "-");
}

export async function ensureDir(dir: string) {
	await fs.mkdir(dir, { recursive: true });
}

export async function atomicWriteFile(filePath: string, content: string) {
	await ensureDir(path.dirname(filePath));
	const tempPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
	await fs.writeFile(tempPath, content, "utf8");
	await fs.rename(tempPath, filePath);
}

export async function writeJsonFile(filePath: string, value: unknown) {
	await atomicWriteFile(filePath, `${JSON.stringify(value, null, 2)}\n`);
}

export async function readJsonFile<T>(filePath: string): Promise<T | null> {
	try {
		const raw = await fs.readFile(filePath, "utf8");
		return JSON.parse(raw) as T;
	} catch {
		return null;
	}
}

export async function createTeamRuntime(leadSessionId: string): Promise<TeamRuntimeRef> {
	const teamId = `${leadSessionId}-${Date.now()}-${randomUUID().slice(0, 8)}`;
	const runtimeDir = getTeamDir(teamId);
	await ensureDir(getMembersDir(runtimeDir));
	await ensureDir(getMailboxesDir(runtimeDir));
	await ensureDir(getLaunchDir(runtimeDir));
	return {
		teamId,
		runtimeDir,
		leadSessionId,
		leadName: LEAD_NAME,
	};
}

export async function findTeamForLeadSession(leadSessionId: string): Promise<TeamRuntimeRef | null> {
	await ensureDir(ROOT_DIR);
	const entries = await fs.readdir(ROOT_DIR, { withFileTypes: true }).catch(() => []);
	const dirs = entries
		.filter((entry) => entry.isDirectory())
		.map((entry) => entry.name)
		.filter((name) => name.startsWith(`${leadSessionId}-`))
		.sort()
		.reverse();

	for (const dirName of dirs) {
		const runtimeDir = path.join(ROOT_DIR, dirName);
		const leadMember = await readMember(runtimeDir, LEAD_NAME);
		if (leadMember?.sessionId === leadSessionId) {
			return {
				teamId: dirName,
				runtimeDir,
				leadSessionId,
				leadName: LEAD_NAME,
			};
		}
	}
	return null;
}

export async function writeMember(runtime: TeamRuntimeRef, member: MemberRecord) {
	await writeJsonFile(getMemberFile(runtime.runtimeDir, member.name), member);
}

export async function readMember(runtimeDir: string, name: string) {
	return readJsonFile<MemberRecord>(getMemberFile(runtimeDir, name));
}

export async function removeMember(runtimeDir: string, name: string) {
	await fs.rm(getMemberFile(runtimeDir, name), { force: true }).catch(() => undefined);
}

export async function listMembers(runtimeDir: string): Promise<MemberRecord[]> {
	const dir = getMembersDir(runtimeDir);
	const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
	const members: MemberRecord[] = [];
	for (const entry of entries) {
		if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
		const member = await readJsonFile<MemberRecord>(path.join(dir, entry.name));
		if (member) members.push(member);
	}
	return members.sort((a, b) => a.createdAt - b.createdAt);
}

export async function appendMailboxMessage(runtimeDir: string, envelope: MessageEnvelope) {
	const mailboxFile = getMailboxFile(runtimeDir, envelope.to);
	await ensureDir(path.dirname(mailboxFile));
	await fs.appendFile(mailboxFile, `${JSON.stringify(envelope)}\n`, "utf8");
}

export async function readMailboxMessages(runtimeDir: string, name: string): Promise<MessageEnvelope[]> {
	const mailboxFile = getMailboxFile(runtimeDir, name);
	const raw = await fs.readFile(mailboxFile, "utf8").catch(() => "");
	if (!raw) return [];
	const messages: MessageEnvelope[] = [];
	for (const line of raw.split(/\r?\n/)) {
		if (!line.trim()) continue;
		try {
			messages.push(JSON.parse(line) as MessageEnvelope);
		} catch {
			// Ignore malformed partial lines.
		}
	}
	return messages;
}

export function createMessageEnvelope(teamId: string, from: string, to: string, body: string): MessageEnvelope {
	return {
		id: randomUUID(),
		teamId,
		from,
		to,
		body,
		sentAt: Date.now(),
	};
}

export async function removeRuntimeDir(runtimeDir: string) {
	await fs.rm(runtimeDir, { recursive: true, force: true }).catch(() => undefined);
}

export function isPidAlive(pid: number | undefined) {
	if (!pid || pid <= 0) return false;
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
}

export function parseItermSessionId(raw: string | undefined) {
	if (!raw) return undefined;
	const parts = raw.split(":");
	return parts[parts.length - 1] || undefined;
}

export function buildMemberRecord(input: Omit<MemberRecord, "createdAt" | "updatedAt"> & { createdAt?: number }) {
	const now = Date.now();
	return {
		...input,
		createdAt: input.createdAt ?? now,
		updatedAt: now,
	} satisfies MemberRecord;
}

export function readPromptFile(promptPath: string) {
	return fsSync.readFileSync(promptPath, "utf8");
}
