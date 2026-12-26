import fs from "node:fs";
import os from "node:os";

const MB = 1024 * 1024;

function read(file: string): string {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return "";
  }
}

/** Memory for this server in MB: the container limit if there is one, otherwise the machine's. */
export function memoryStatus(root = ""): { totalMb: number; availableMb: number } {
  const info = read(`${root}/proc/meminfo`);
  const kb = (key: string): number => Number(new RegExp(`^${key}:\\s+(\\d+)`, "m").exec(info)?.[1] ?? NaN) / 1024;
  let totalMb = kb("MemTotal");
  let availableMb = kb("MemAvailable");
  // ponytail: only Linux reports reclaimable memory reliably, so elsewhere nothing is held back
  if (!availableMb) return { totalMb: os.totalmem() / MB, availableMb: Infinity };

  const v2 = `${root}/sys/fs/cgroup`;
  const v1 = `${v2}/memory`;
  const limit = Number(read(`${v2}/memory.max`) || read(`${v1}/memory.limit_in_bytes`)) / MB;
  if (limit && limit < totalMb) {
    const used = Number(read(`${v2}/memory.current`) || read(`${v1}/memory.usage_in_bytes`)) / MB;
    const stat = read(`${v2}/memory.stat`) || read(`${v1}/memory.stat`);
    // File cache counts as used, but the kernel gives it back when a job needs the room.
    const cache = Number(/^(?:total_)?inactive_file (\d+)/m.exec(stat)?.[1] ?? 0) / MB;
    totalMb = limit;
    availableMb = Math.min(availableMb, limit - used + cache);
  }
  return { totalMb, availableMb };
}
