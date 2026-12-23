// Safe cleanup for the local browser suites (Windows first, with a POSIX fallback). A process is stopped only when ALL of these hold:
//   1. its command line matches an allowed local-test command (the local backend or this project's Next server),
//   2. it belongs to the current user,
//   3. it started AFTER this suite began (so it cannot be an older, unrelated process, or one a person started),
//   4. it is either a child this run spawned, or its command line contains this project's folder.
// A port number alone never selects a process. Anything that fails a check is left running and reported.
import { execFileSync } from "node:child_process";
import os from "node:os";

const ALLOWED = [/scripts[\\/]local-test-backend\.mjs/i, /node_modules[\\/]next[\\/]dist[\\/]/i, /\bnext\b[^\n]*\bdev\b/i, /\bnpx(?:\.cmd)?\b[^\n]*\bnext\b/i];

/** Pure decision, unit tested. info = { pid, cmd, owner, createdMs }, ctx = { root, user, startedMs, spawnedPids:Set }. */
export function decideStop(info, ctx) {
  if (!info || !info.cmd) return { stop: false, reason: "process not found or command line unreadable" };
  if (!ALLOWED.some((re) => re.test(info.cmd))) return { stop: false, reason: "command line is not a local test server" };
  if (!info.owner || info.owner.toLowerCase() !== String(ctx.user).toLowerCase()) return { stop: false, reason: `owned by ${info.owner ?? "unknown"}, not the current user` };
  if (!Number.isFinite(info.createdMs) || info.createdMs < ctx.startedMs - 2000) return { stop: false, reason: "started before this suite began" };
  const ours = ctx.spawnedPids.has(info.pid) || info.cmd.toLowerCase().includes(String(ctx.root).toLowerCase().replaceAll("/", "\\")) || info.cmd.toLowerCase().includes(String(ctx.root).toLowerCase());
  if (!ours) return { stop: false, reason: "not spawned by this run and not from this project folder" };
  return { stop: true, reason: "verified" };
}

function describeWindows(pid) {
  const ps = `$p=Get-CimInstance Win32_Process -Filter 'ProcessId=${Number(pid)}'; if(-not $p){exit 0}; $o=Invoke-CimMethod -InputObject $p -MethodName GetOwner; [pscustomobject]@{pid=$p.ProcessId;cmd=$p.CommandLine;created=$p.CreationDate.ToUniversalTime().ToString('o');owner=($o.Domain+'\\'+$o.User)}|ConvertTo-Json -Compress`;
  try {
    const out = execFileSync("powershell", ["-NoProfile", "-NonInteractive", "-Command", ps], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    if (!out) return null;
    const j = JSON.parse(out);
    return { pid: j.pid, cmd: j.cmd, owner: j.owner, createdMs: Date.parse(j.created) };
  } catch { return null; }
}
function describePosix(pid) {
  try {
    const [user, lstart, ...cmd] = execFileSync("ps", ["-o", "user=,lstart=,command=", "-p", String(pid)], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim().split(/\s+/);
    return { pid, cmd: cmd.slice(4).join(" "), owner: user, createdMs: Date.parse(lstart + " " + cmd.slice(0, 4).join(" ")) };
  } catch { return null; }
}
export const describeProcess = (pid) => (process.platform === "win32" ? describeWindows(pid) : describePosix(pid));
export const currentUser = () => (process.platform === "win32" ? `${process.env.USERDOMAIN ?? ""}\\${process.env.USERNAME ?? os.userInfo().username}` : os.userInfo().username);

/** PIDs listening on a TCP port (information only: the caller still has to pass decideStop). */
export function listeners(port) {
  try {
    if (process.platform === "win32") {
      const out = execFileSync("netstat", ["-ano", "-p", "tcp"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
      return [...new Set(out.split(/\r?\n/).filter((l) => /LISTENING/.test(l) && new RegExp(`[:.]${port}\\s`).test(l)).map((l) => Number(l.trim().split(/\s+/).pop())))].filter(Boolean);
    }
    return [...new Set(execFileSync("lsof", ["-ti", `tcp:${port}`, "-sTCP:LISTEN"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).split(/\s+/).filter(Boolean).map(Number))];
  } catch { return []; }
}

function kill(pid) {
  try {
    if (process.platform === "win32") execFileSync("taskkill", ["/pid", String(pid), "/T", "/F"], { stdio: "ignore" });
    else process.kill(pid, "SIGTERM");
    return true;
  } catch { return false; }
}

/**
 * A guard for one suite run. `register(child)` records every process the run spawns. `stopAll()` verifies and stops the registered
 * processes and any verified listener on the suite's ports; it never touches anything else, and returns what it did.
 */
export function createGuard({ root = process.cwd(), ports = [] } = {}) {
  const ctx = { root, user: currentUser(), startedMs: Date.now(), spawnedPids: new Set() };
  return {
    ctx,
    register(child) { if (child?.pid) ctx.spawnedPids.add(child.pid); return child; },
    /** Fail fast instead of killing: a busy port means something else is running, which this run must not touch. */
    assertPortsFree() { for (const p of ports) { const l = listeners(p); if (l.length) throw new Error(`port ${p} is already in use by pid ${l.join(", ")}; this run will not stop processes it did not start. Stop it yourself, then retry.`); } },
    stopAll(log = console.log) {
      const report = [];
      const candidates = new Set([...ctx.spawnedPids, ...ports.flatMap((p) => listeners(p))]);
      for (const pid of candidates) {
        const info = describeProcess(pid);
        const d = decideStop(info, ctx);
        if (d.stop) { const ok = kill(pid); report.push({ pid, stopped: ok, reason: d.reason }); }
        else if (info) { report.push({ pid, stopped: false, reason: d.reason }); log(`NOT stopping pid ${pid}: ${d.reason}`); }
      }
      return report;
    },
  };
}
