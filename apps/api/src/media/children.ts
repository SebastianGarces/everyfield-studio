import type { Subprocess } from "bun";
import { mkdir } from "node:fs/promises";
import { basename, join } from "node:path";

/**
 * Child processes (ffmpeg, whisper-cli, the Claude CLI clip judge) this process started, so none outlives the job that needs it.
 *
 * - On abort or SIGINT/SIGTERM: `killChildren()` stops the live ones.
 * - `bun --watch` restarts the process in place (same pid) without running exit handlers, and a crash runs
 *   none either, so each child is also recorded as a file `<owner pid>-<child pid>` in a registry folder.
 *   At startup `reapOrphans()` kills children whose owner is gone or is this very pid (an earlier
 *   incarnation), after checking the pid still runs one of our tools.
 */
const live = new Set<Subprocess>();
let registry: string | null = null;
const TOOLS = new Set(["ffmpeg", "ffprobe", "whisper-cli", "claude"]);
/** The Claude CLI installer links `claude` to `~/.local/share/claude/versions/<version>`, which `ps` reports. */
const isOurTool = (command: string) => TOOLS.has(basename(command)) || /\/claude\/versions\/[^/]+$/.test(command);

export async function useChildRegistry(dir: string): Promise<void> {
  await mkdir(dir, { recursive: true });
  registry = dir;
}

export async function spawnTracked<T extends Subprocess>(spawn: () => T): Promise<T> {
  const proc = spawn();
  live.add(proc);
  const file = registry ? join(registry, `${process.pid}-${proc.pid}`) : null;
  if (file) await Bun.write(file, "").catch(() => {});
  void proc.exited.finally(async () => {
    live.delete(proc);
    if (file) await Bun.file(file).delete().catch(() => {});
  });
  return proc;
}

export function killChildren(): void {
  for (const p of live) p.kill("SIGKILL");
}

/** Kill children left behind by a crashed or reloaded process. Returns the pids killed. */
export async function reapOrphans(): Promise<number[]> {
  if (!registry) return [];
  const killed: number[] = [];
  for await (const name of new Bun.Glob("*-*").scan({ cwd: registry, onlyFiles: true })) {
    const [owner, child] = name.split("-").map(Number);
    if (!owner || !child) continue;
    if (owner !== process.pid && isAlive(owner)) continue; // another live worker's child
    if (isAlive(child) && isOurTool(commandOf(child))) {
      try {
        process.kill(child, "SIGKILL");
        killed.push(child);
      } catch {}
    }
    await Bun.file(join(registry, name)).delete().catch(() => {});
  }
  return killed;
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as { code?: string }).code === "EPERM";
  }
}

function commandOf(pid: number): string {
  return Bun.spawnSync(["ps", "-o", "comm=", "-p", String(pid)]).stdout.toString().trim();
}
