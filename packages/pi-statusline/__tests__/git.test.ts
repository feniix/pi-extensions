import { expect, it, vi } from "vitest";
import { getGitSnapshot } from "../extensions/git.js";

const ok = (stdout: string) => ({ code: 0, stdout, stderr: "", killed: false });
it("reads sync, linked checkout and changed paths in two local commands", async () => {
  const exec = vi
    .fn()
    .mockResolvedValueOnce(ok("/repo-feature\n/repo/.git/worktrees/test\n/repo/.git\n"))
    .mockResolvedValueOnce(
      ok(
        "# branch.oid abc\n# branch.head feature/test\n# branch.ab +2 -1\n1 M. file\n2 R. new\told\n? other\nu UU both\n",
      ),
    );
  expect(await getGitSnapshot({ exec }, "/repo-feature")).toMatchObject({
    repoName: "repo-feature",
    branch: "feature/test",
    head: "abc",
    ahead: 2,
    behind: 1,
    dirtyCount: 4,
    worktreeLabel: "repo-feature",
  });
  expect(exec).toHaveBeenCalledTimes(2);
  expect(exec.mock.calls[1][1]).toEqual(expect.arrayContaining(["--no-optional-locks", "--porcelain=v2", "--branch"]));
});
it.each([
  ["(initial)", "new", "new"],
  ["abcdef0123", "(detached)", "abcdef0"],
])("handles %s without upstream", async (oid, branch, label) => {
  const exec = vi
    .fn()
    .mockResolvedValueOnce(ok("/repo\n/repo/.git\n/repo/.git"))
    .mockResolvedValueOnce(ok(`# branch.oid ${oid}\n# branch.head ${branch}\n`));
  expect(await getGitSnapshot({ exec }, "/repo")).toMatchObject({
    branch: label,
    worktreeLabel: null,
    dirtyCount: 0,
  });
});
