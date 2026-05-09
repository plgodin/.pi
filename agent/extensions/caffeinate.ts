import type { ExtensionAPI, ExtensionContext } from "@mariozechner/pi-coding-agent";
import { spawn, type ChildProcess } from "node:child_process";

const STATUS_ID = "caffeinate";
const DEFAULT_TTL_SECONDS = 120;
const DEFAULT_RENEW_MS = 60_000;

function numberFromEnv(name: string, fallback: number): number {
	const value = process.env[name];
	if (!value) return fallback;

	const parsed = Number(value);
	return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function flagsFromEnv(): string[] {
	const value = process.env.PI_CAFFEINATE_FLAGS;
	if (!value) return ["-i"];

	const flags = value.split(/\s+/).filter(Boolean);
	return flags.length > 0 ? flags : ["-i"];
}

export default function (pi: ExtensionAPI) {
	const ttlSeconds = numberFromEnv("PI_CAFFEINATE_TTL_SECONDS", DEFAULT_TTL_SECONDS);
	const renewMs = numberFromEnv("PI_CAFFEINATE_RENEW_MS", DEFAULT_RENEW_MS);
	const flags = flagsFromEnv();

	let active = false;
	let timer: ReturnType<typeof setInterval> | undefined;
	let lastCtx: ExtensionContext | undefined;
	const children = new Set<ChildProcess>();

	function setStatus(ctx: ExtensionContext | undefined, status: string | undefined) {
		try {
			ctx?.ui.setStatus(STATUS_ID, status);
		} catch {
			// Status updates are best-effort only.
		}
	}

	function pulse() {
		const child = spawn("caffeinate", [...flags, "-t", String(ttlSeconds)], {
			stdio: "ignore",
		});

		children.add(child);
		child.once("exit", () => children.delete(child));
		child.once("error", () => children.delete(child));
		child.unref();
	}

	function start(ctx?: ExtensionContext) {
		lastCtx = ctx;
		if (active) return;
		active = true;

		pulse();
		timer = setInterval(() => {
			if (lastCtx?.isIdle()) {
				stop(lastCtx);
				return;
			}
			pulse();
		}, renewMs);
		timer.unref?.();

		setStatus(ctx, "☕ awake");
	}

	function stop(ctx?: ExtensionContext) {
		active = false;
		lastCtx = undefined;

		if (timer) clearInterval(timer);
		timer = undefined;

		for (const child of children) {
			try {
				child.kill();
			} catch {
				// Already exited.
			}
		}
		children.clear();

		setStatus(ctx, undefined);
	}

	function stopSync() {
		stop(undefined);
	}

	process.once("exit", stopSync);

	pi.on("agent_start", async (_event, ctx) => {
		start(ctx);
	});

	pi.on("agent_end", async (_event, ctx) => {
		stop(ctx);
	});

	pi.on("session_shutdown", async (_event, ctx) => {
		process.off("exit", stopSync);
		stop(ctx);
	});
}
