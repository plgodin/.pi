import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { SpawnResult } from "./types";

const execFileAsync = promisify(execFile);

function quoteAppleScriptString(value: string) {
	return JSON.stringify(value);
}

async function runAppleScript(script: string) {
	const { stdout, stderr } = await execFileAsync("osascript", ["-e", script], {
		maxBuffer: 1024 * 1024,
	});
	if (stderr?.trim()) {
		throw new Error(stderr.trim());
	}
	return stdout.trim();
}

function findSessionScript(targetSessionId: string) {
	const q = quoteAppleScriptString(targetSessionId);
	return `
set targetId to ${q}
set foundSession to missing value
tell application "iTerm2"
  repeat with aWindow in windows
    repeat with aTab in tabs of aWindow
      repeat with aSession in sessions of aTab
        if id of aSession is targetId then
          set foundSession to aSession
          exit repeat
        end if
      end repeat
      if foundSession is not missing value then exit repeat
    end repeat
    if foundSession is not missing value then exit repeat
  end repeat
  if foundSession is missing value then error "iTerm2 session not found: " & targetId
end tell`;
}

export async function splitFromSession(options: {
	targetSessionId: string;
	orientation: "vertical" | "horizontal";
	command: string;
}): Promise<SpawnResult> {
	const splitCommand =
		options.orientation === "vertical" ? "split vertically with same profile" : "split horizontally with same profile";
	const qCommand = quoteAppleScriptString(options.command);
	const script = `
${findSessionScript(options.targetSessionId)}

tell application "iTerm2"
  tell foundSession
    set newSession to (${splitCommand})
  end tell
  tell newSession
    write text ${qCommand}
    return id
  end tell
end tell`;
	const paneSessionId = await runAppleScript(script);
	return { paneSessionId };
}

export async function closeSession(sessionId: string) {
	const script = `
${findSessionScript(sessionId)}

tell application "iTerm2"
  tell foundSession
    close
  end tell
end tell`;
	await runAppleScript(script);
}

export async function rebalanceTeammateRows(sessionIds: string[]) {
	if (sessionIds.length <= 1) return;
	const idsList = sessionIds.map((id) => quoteAppleScriptString(id)).join(", ");
	const script = `
set teammateIds to {${idsList}}
set foundSessions to {}

tell application "iTerm2"
  repeat with targetId in teammateIds
    set foundSession to missing value
    repeat with aWindow in windows
      repeat with aTab in tabs of aWindow
        repeat with aSession in sessions of aTab
          if id of aSession is (contents of targetId) then
            set foundSession to aSession
            exit repeat
          end if
        end repeat
        if foundSession is not missing value then exit repeat
      end repeat
      if foundSession is not missing value then exit repeat
    end repeat
    if foundSession is not missing value then set end of foundSessions to foundSession
  end repeat

  if (count of foundSessions) is less than 2 then return

  set totalRows to 0
  repeat with aSession in foundSessions
    tell aSession
      set totalRows to totalRows + rows
    end tell
  end repeat

  set targetRows to totalRows div (count of foundSessions)
  if targetRows < 2 then return

  repeat with aSession in foundSessions
    tell aSession
      set rows to targetRows
    end tell
  end repeat
end tell`;
	await runAppleScript(script);
}

export async function ensureItermAvailable() {
	await runAppleScript('tell application "iTerm2" to get name of first window');
}
