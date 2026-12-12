import { basename } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { createInitialGitSnapshot } from "./state.js";
import type { GitSnapshot } from "./types.js";

// undefined means a transient failure. Only a confirmed non-repository clears the cache.
export async function getGitSnapshot(
  pi: Pick<ExtensionAPI, "exec">,
  cwd: string,
  signal?: AbortSignal,
): Promise<GitSnapshot | undefined> {
  const options = { cwd, signal, timeout: 3000 };
  try {
    const metadata = await pi.exec(
      "git",
      ["rev-parse", "--show-toplevel", "--path-format=absolute", "--git-dir", "--git-common-dir"],
      options,
    );
    if (metadata.code !== 0)
      return /not a git repository|must be run in a work tree/i.test(metadata.stderr)
        ? createInitialGitSnapshot()
        : undefined;
    const [root, dir, common] = metadata.stdout.split(/\r?\n/);
    if (!root || !dir || !common || signal?.aborted) return;
    const status = await pi.exec("git", ["--no-optional-locks", "status", "--porcelain=v2", "--branch"], options);
    if (status.code !== 0) return;
    const name = /^# branch\.head (.+)$/m.exec(status.stdout)?.[1];
    const oid = /^# branch\.oid (.+)$/m.exec(status.stdout)?.[1];
    if (!name || !oid) return;
    const detached = name === "(detached)";
    const branch = detached ? oid.slice(0, 7) : name;
    const sync = /^# branch\.ab \+(\d+) -(\d+)$/m.exec(status.stdout);
    return {
      root,
      repoName: basename(root),
      branch,
      detached,
      head: oid === "(initial)" ? undefined : oid,
      ahead: Number(sync?.[1] ?? 0),
      behind: Number(sync?.[2] ?? 0),
      dirtyCount: status.stdout.match(/^[12u?] /gm)?.length ?? 0,
      worktreeLabel: dir === common ? "main" : basename(detached ? root : branch),
    };
  } catch {
    return;
  }
}

export function monitorGit(pi: ExtensionAPI, cwd: string, publish: (snapshot: GitSnapshot) => void) {
  const controller = new AbortController();
  let running: Promise<void> | undefined;
  let pending = false;
  let generation = 0;
  let timer: ReturnType<typeof setInterval> | undefined;
  async function drain() {
    do {
      pending = false;
      const version = generation;
      const next = await getGitSnapshot(pi, cwd, controller.signal);
      if (next && !controller.signal.aborted && version === generation) publish(next);
    } while (pending && !controller.signal.aborted);
    running = undefined;
  }
  function refresh() {
    if (controller.signal.aborted) return;
    if (running) pending = true;
    else running = drain();
    return running;
  }
  return {
    refresh,
    read: () => running ?? refresh(),
    branchChanged() {
      generation++;
      void refresh();
    },
    start() {
      void refresh();
      timer = setInterval(refresh, 5000);
      timer.unref();
    },
    stop() {
      clearInterval(timer);
      controller.abort();
    },
  };
}
