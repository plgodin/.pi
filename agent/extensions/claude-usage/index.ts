/**
 * Claude Pro Usage Extension
 *
 * Shows Claude Pro subscription usage (session/5h and weekly/7d utilization)
 * in the Pi footer, alongside the existing token count and cost info.
 * Also tracks cumulative API cost across all sessions ("odometer").
 *
 * Footer layout (2 lines):
 *   Line 1: ↑input ↓output $session_cost  [extension statuses]  model (branch)
 *   Line 2: 5h:████░░░░ 42% 3h12m │ 7d:██░░░░░░ 18% 6d          Σ $12.34
 *
 * Reads OAuth credentials from Claude Code's keychain entry, refreshes tokens
 * as needed, and polls the usage API periodically.
 */

import type { ExtensionAPI } from "@mariozechner/pi-coding-agent";
import type { AssistantMessage } from "@mariozechner/pi-ai";
import { truncateToWidth, visibleWidth } from "@mariozechner/pi-tui";
import { execSync } from "node:child_process";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { homedir } from "node:os";
import https from "node:https";

// Claude Code OAuth constants (from Claude Code source)
const CLIENT_ID = "9d1c250a-e61b-44d9-88ed-5944d1962f5e";
const TOKEN_URL = "https://platform.claude.com/v1/oauth/token";
const USAGE_URL = "https://api.anthropic.com/api/oauth/usage";
const ANTHROPIC_BETA = "oauth-2025-04-20";
const SCOPES = "user:profile user:inference user:sessions:claude_code user:mcp_servers";

// Poll interval: 2 minutes
const POLL_INTERVAL_MS = 2 * 60 * 1000;

// Odometer file path
const ODOMETER_PATH = join(homedir(), ".pi", "agent", "extensions", "claude-usage", "odometer.json");

interface OAuthTokens {
	accessToken: string;
	refreshToken: string;
	expiresAt: number;
}

interface UsageData {
	fiveHour?: { utilization: number; resetsAt?: string };
	sevenDay?: { utilization: number; resetsAt?: string };
}

interface OdometerData {
	totalCost: number;
	lastUpdated: string;
}

function loadOdometer(): OdometerData {
	try {
		const raw = readFileSync(ODOMETER_PATH, "utf-8");
		const data = JSON.parse(raw);
		return { totalCost: data.totalCost ?? 0, lastUpdated: data.lastUpdated ?? new Date().toISOString() };
	} catch {
		return { totalCost: 0, lastUpdated: new Date().toISOString() };
	}
}

function saveOdometer(data: OdometerData): void {
	try {
		mkdirSync(dirname(ODOMETER_PATH), { recursive: true });
		writeFileSync(ODOMETER_PATH, JSON.stringify(data, null, 2) + "\n");
	} catch {
		// Non-fatal
	}
}

function httpRequest(
	url: string,
	options: {
		method?: string;
		headers?: Record<string, string>;
		body?: string;
	}
): Promise<{ status: number; data: any }> {
	return new Promise((resolve, reject) => {
		const urlObj = new URL(url);
		const req = https.request(
			{
				hostname: urlObj.hostname,
				path: urlObj.pathname + urlObj.search,
				method: options.method || "GET",
				headers: options.headers,
				timeout: 10000,
			},
			(res) => {
				let body = "";
				res.on("data", (chunk: Buffer) => (body += chunk.toString()));
				res.on("end", () => {
					try {
						resolve({ status: res.statusCode || 0, data: JSON.parse(body) });
					} catch {
						resolve({ status: res.statusCode || 0, data: body });
					}
				});
			}
		);
		req.on("error", reject);
		req.on("timeout", () => {
			req.destroy();
			reject(new Error("Request timeout"));
		});
		if (options.body) req.write(options.body);
		req.end();
	});
}

function readKeychainCredentials(): OAuthTokens | null {
	try {
		const raw = execSync('security find-generic-password -s "Claude Code-credentials" -w 2>/dev/null', {
			encoding: "utf-8",
			timeout: 5000,
		}).trim();
		const parsed = JSON.parse(raw);
		const oauth = parsed.claudeAiOauth;
		if (!oauth?.accessToken || !oauth?.refreshToken) return null;
		return {
			accessToken: oauth.accessToken,
			refreshToken: oauth.refreshToken,
			expiresAt: oauth.expiresAt || 0,
		};
	} catch {
		return null;
	}
}

function updateKeychainCredentials(newTokens: OAuthTokens): void {
	try {
		const raw = execSync('security find-generic-password -s "Claude Code-credentials" -w 2>/dev/null', {
			encoding: "utf-8",
			timeout: 5000,
		}).trim();
		const parsed = JSON.parse(raw);
		parsed.claudeAiOauth = {
			...parsed.claudeAiOauth,
			accessToken: newTokens.accessToken,
			refreshToken: newTokens.refreshToken,
			expiresAt: newTokens.expiresAt,
		};
		const updated = JSON.stringify(parsed);
		execSync('security delete-generic-password -s "Claude Code-credentials" 2>/dev/null', { timeout: 5000 });
		execSync(
			`security add-generic-password -s "Claude Code-credentials" -a "Claude Code-credentials" -w '${updated.replace(/'/g, "'\\''")}'`,
			{ timeout: 5000 }
		);
	} catch {
		// Non-fatal: tokens still work in memory
	}
}

async function refreshToken(tokens: OAuthTokens): Promise<OAuthTokens | null> {
	try {
		const res = await httpRequest(TOKEN_URL, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				grant_type: "refresh_token",
				refresh_token: tokens.refreshToken,
				client_id: CLIENT_ID,
				scope: SCOPES,
			}),
		});
		if (res.status === 200 && res.data.access_token) {
			const newTokens: OAuthTokens = {
				accessToken: res.data.access_token,
				refreshToken: res.data.refresh_token || tokens.refreshToken,
				expiresAt: Date.now() + (res.data.expires_in || 28800) * 1000,
			};
			// Update keychain so Claude Code can use the new refresh token
			updateKeychainCredentials(newTokens);
			return newTokens;
		}
		return null;
	} catch {
		return null;
	}
}

async function fetchUsage(accessToken: string): Promise<UsageData | null> {
	try {
		const res = await httpRequest(USAGE_URL, {
			headers: {
				Authorization: `Bearer ${accessToken}`,
				"Content-Type": "application/json",
				"anthropic-beta": ANTHROPIC_BETA,
			},
		});
		if (res.status !== 200) return null;
		const data = res.data;
		const result: UsageData = {};
		if (data.five_hour?.utilization != null) {
			result.fiveHour = {
				utilization: data.five_hour.utilization,
				resetsAt: data.five_hour.resets_at,
			};
		}
		if (data.seven_day?.utilization != null) {
			result.sevenDay = {
				utilization: data.seven_day.utilization,
				resetsAt: data.seven_day.resets_at,
			};
		}
		return result;
	} catch {
		return null;
	}
}

function formatTimeUntil(isoDate: string): string {
	const diff = new Date(isoDate).getTime() - Date.now();
	if (diff <= 0) return "now";
	const hours = Math.floor(diff / 3600000);
	const minutes = Math.floor((diff % 3600000) / 60000);
	if (hours > 0) return `${hours}h${minutes > 0 ? `${minutes}m` : ""}`;
	return `${minutes}m`;
}

function usageBar(pct: number, width: number, theme: any): string {
	const filled = Math.round((pct / 100) * width);
	const empty = width - filled;
	const color = pct < 50 ? "success" : pct < 80 ? "warning" : "error";
	const filledStr = "█".repeat(filled);
	const emptyStr = "░".repeat(empty);
	return theme.fg(color, filledStr) + theme.fg("dim", emptyStr);
}

function formatCost(cost: number): string {
	if (cost < 10) return `$${cost.toFixed(2)}`;
	if (cost < 100) return `$${cost.toFixed(1)}`;
	return `$${Math.round(cost)}`;
}

export default function (pi: ExtensionAPI) {
	let oauthTokens: OAuthTokens | null = null;
	let usage: UsageData | null = null;
	let pollTimer: ReturnType<typeof setInterval> | null = null;
	let lastError: string | null = null;

	// Odometer state
	let odometer: OdometerData = loadOdometer();
	let lastKnownSessionCost = 0;

	async function ensureToken(): Promise<string | null> {
		if (!oauthTokens) {
			oauthTokens = readKeychainCredentials();
			if (!oauthTokens) {
				lastError = "No Claude Code credentials found";
				return null;
			}
		}
		// Refresh if expired or expiring within 5 min
		if (oauthTokens.expiresAt < Date.now() + 300000) {
			const refreshed = await refreshToken(oauthTokens);
			if (refreshed) {
				oauthTokens = refreshed;
			} else {
				// Try reading fresh from keychain (Claude Code may have refreshed)
				oauthTokens = readKeychainCredentials();
				if (!oauthTokens || oauthTokens.expiresAt < Date.now() + 300000) {
					const retried = oauthTokens ? await refreshToken(oauthTokens) : null;
					if (retried) {
						oauthTokens = retried;
					} else {
						lastError = "Token refresh failed";
						return null;
					}
				}
			}
		}
		lastError = null;
		return oauthTokens.accessToken;
	}

	async function pollUsage() {
		const token = await ensureToken();
		if (!token) return;
		const data = await fetchUsage(token);
		if (data) {
			usage = data;
			lastError = null;
		}
	}

	function getSessionCost(ctx: any): number {
		let cost = 0;
		for (const e of ctx.sessionManager.getBranch()) {
			if (e.type === "message" && e.message.role === "assistant") {
				const m = e.message as AssistantMessage;
				cost += m.usage.cost.total;
			}
		}
		return cost;
	}

	function updateOdometer(ctx: any): void {
		const currentSessionCost = getSessionCost(ctx);
		const delta = currentSessionCost - lastKnownSessionCost;
		if (delta > 0) {
			// Re-read from disk in case another session updated it
			odometer = loadOdometer();
			odometer.totalCost += delta;
			odometer.lastUpdated = new Date().toISOString();
			saveOdometer(odometer);
			lastKnownSessionCost = currentSessionCost;
		}
	}

	function startPolling() {
		pollUsage(); // Initial fetch
		if (pollTimer) clearInterval(pollTimer);
		pollTimer = setInterval(pollUsage, POLL_INTERVAL_MS);
	}

	function stopPolling() {
		if (pollTimer) {
			clearInterval(pollTimer);
			pollTimer = null;
		}
	}

	pi.on("session_start", async (_event, ctx) => {
		if (!ctx.hasUI) return;

		// Initialize lastKnownSessionCost from existing session data
		lastKnownSessionCost = getSessionCost(ctx);
		// Reload odometer from disk (another session may have updated it)
		odometer = loadOdometer();

		startPolling();

		ctx.ui.setFooter((tui, theme, footerData) => {
			const unsub = footerData.onBranchChange(() => tui.requestRender());

			return {
				dispose: () => {
					unsub();
					stopPolling();
				},
				invalidate() {},
				render(width: number): string[] {
					// ── Line 1: tokens, session cost, extension statuses, model ──
					let input = 0,
						output = 0,
						cost = 0;
					for (const e of ctx.sessionManager.getBranch()) {
						if (e.type === "message" && e.message.role === "assistant") {
							const m = e.message as AssistantMessage;
							input += m.usage.input;
							output += m.usage.output;
							cost += m.usage.cost.total;
						}
					}

					const fmt = (n: number) => (n < 1000 ? `${n}` : `${(n / 1000).toFixed(1)}k`);
					const branch = footerData.getGitBranch();

					const left1 = theme.fg("dim", `↑${fmt(input)} ↓${fmt(output)} $${cost.toFixed(3)}`);

					const branchStr = branch ? ` (${branch})` : "";
					const right1 = theme.fg("dim", `${ctx.model?.id || "no-model"}${branchStr}`);

					// Extension statuses
					const statuses = footerData.getExtensionStatuses();
					let statusStr = "";
					for (const [, text] of statuses) {
						if (text) statusStr += (statusStr ? " " : "") + text;
					}

					const left1W = visibleWidth(left1);
					const right1W = visibleWidth(right1);
					const statusW = visibleWidth(statusStr);

					const rightBlock1 = (statusW > 0 ? statusStr + " " : "") + right1;
					const rightBlock1W = (statusW > 0 ? statusW + 1 : 0) + right1W;
					const pad1 = " ".repeat(Math.max(1, width - left1W - rightBlock1W));
					const line1 = truncateToWidth(left1 + pad1 + rightBlock1, width);

					// ── Line 2: plan usage bars + odometer ──
					let usageStr = "";
					if (usage) {
						const parts: string[] = [];
						if (usage.fiveHour) {
							const pct = Math.round(usage.fiveHour.utilization);
							const bar = usageBar(pct, 8, theme);
							const reset = usage.fiveHour.resetsAt ? ` ${formatTimeUntil(usage.fiveHour.resetsAt)}` : "";
							parts.push(`${theme.fg("dim", "5h:")}${bar}${theme.fg("dim", `${pct}%${reset}`)}`);
						}
						if (usage.sevenDay) {
							const pct = Math.round(usage.sevenDay.utilization);
							const bar = usageBar(pct, 8, theme);
							const reset = usage.sevenDay.resetsAt ? ` ${formatTimeUntil(usage.sevenDay.resetsAt)}` : "";
							parts.push(`${theme.fg("dim", "7d:")}${bar}${theme.fg("dim", `${pct}%${reset}`)}`);
						}
						if (parts.length > 0) {
							usageStr = parts.join(theme.fg("dim", " │ "));
						}
					} else if (lastError) {
						usageStr = theme.fg("dim", `⚠ ${lastError}`);
					}

					// Read current odometer (use in-memory, updated on agent_end)
					const totalCostStr = theme.fg("dim", `Σ ${formatCost(odometer.totalCost)}`);

					const usageW = visibleWidth(usageStr);
					const totalW = visibleWidth(totalCostStr);

					let line2: string;
					if (usageW > 0) {
						const pad2 = " ".repeat(Math.max(1, width - usageW - totalW));
						line2 = truncateToWidth(usageStr + pad2 + totalCostStr, width);
					} else {
						// No usage data - just show odometer on the right
						const pad2 = " ".repeat(Math.max(0, width - totalW));
						line2 = truncateToWidth(pad2 + totalCostStr, width);
					}

					return [line1, line2];
				},
			};
		});
	});

	// Update odometer after each agent interaction
	pi.on("agent_end", async (_event, ctx) => {
		updateOdometer(ctx);
		pollUsage();
	});

	// Also update on turn_end for more granular tracking
	pi.on("turn_end", async (_event, ctx) => {
		updateOdometer(ctx);
	});

	// Manual refresh command
	pi.registerCommand("usage", {
		description: "Show Claude Pro subscription usage and cumulative cost",
		handler: async (_args, ctx) => {
			await pollUsage();
			odometer = loadOdometer();
			const lines: string[] = [];
			if (usage) {
				lines.push("Claude Pro Usage:");
				if (usage.fiveHour) {
					const reset = usage.fiveHour.resetsAt ? ` (resets in ${formatTimeUntil(usage.fiveHour.resetsAt)})` : "";
					lines.push(`  5-hour session: ${Math.round(usage.fiveHour.utilization)}%${reset}`);
				}
				if (usage.sevenDay) {
					const reset = usage.sevenDay.resetsAt ? ` (resets in ${formatTimeUntil(usage.sevenDay.resetsAt)})` : "";
					lines.push(`  7-day weekly:   ${Math.round(usage.sevenDay.utilization)}%${reset}`);
				}
			} else if (lastError) {
				lines.push(`⚠ ${lastError}`);
			}
			lines.push(`Cumulative API cost: ${formatCost(odometer.totalCost)} (since tracking started)`);
			ctx.ui.notify(lines.join("\n"), "info");
		},
	});

	// Command to reset the odometer
	pi.registerCommand("usage-reset", {
		description: "Reset the cumulative API cost odometer",
		handler: async (_args, ctx) => {
			const ok = await ctx.ui.confirm("Reset Odometer", "Reset cumulative API cost to $0.00?");
			if (ok) {
				odometer = { totalCost: 0, lastUpdated: new Date().toISOString() };
				lastKnownSessionCost = getSessionCost(ctx);
				saveOdometer(odometer);
				ctx.ui.notify("Odometer reset to $0.00", "success");
			}
		},
	});

	pi.on("session_shutdown", async (_event, ctx) => {
		updateOdometer(ctx);
		stopPolling();
	});
}
