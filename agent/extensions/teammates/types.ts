export type AgentRole = "lead" | "teammate";

export interface TeamRuntimeRef {
	teamId: string;
	runtimeDir: string;
	leadSessionId: string;
	leadName: string;
}

export interface MemberRecord {
	teamId: string;
	name: string;
	role: AgentRole;
	pid: number;
	sessionId?: string;
	status: "idle" | "working";
	modelId?: string;
	paneSessionId?: string;
	createdAt: number;
	updatedAt: number;
}

export interface MessageEnvelope {
	id: string;
	teamId: string;
	from: string;
	to: string;
	body: string;
	sentAt: number;
}

export interface SpawnResult {
	paneSessionId: string;
}
