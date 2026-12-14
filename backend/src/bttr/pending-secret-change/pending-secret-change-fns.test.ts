import { ProjectPermissionSecretActions } from "@app/domains/platform/projects/ce/module";

import {
  assertValueMatchesOperation,
  groupByStager,
  groupPendingChanges,
  MAX_GITHUB_PULL_REQUESTS,
  stagerAction,
  toOpenPullRequests
} from "./pending-secret-change-fns";

const row = (
  id: string,
  key: string,
  operation: string,
  updatedAt: string,
  secretPath = "/",
  environment = "prod"
) => ({
  id,
  projectId: "p1",
  environment,
  secretPath,
  key,
  operation,
  updatedAt: new Date(updatedAt)
});

describe("groupPendingChanges", () => {
  test("groups by project, environment and path", () => {
    const groups = groupPendingChanges([
      row("1", "A", "set", "2026-01-01"),
      row("2", "B", "delete", "2026-01-01"),
      row("3", "A", "set", "2026-01-01", "/api"),
      row("4", "A", "set", "2026-01-01", "/", "dev")
    ]);

    expect(groups).toHaveLength(3);
    const root = groups.find((g) => g.environment === "prod" && g.secretPath === "/");
    expect(root?.sets.map((r) => r.id)).toEqual(["1"]);
    expect(root?.deletes.map((r) => r.id)).toEqual(["2"]);
  });

  test("keeps the most recently updated change per key", () => {
    const [group] = groupPendingChanges([
      row("new-delete", "A", "delete", "2026-01-03"),
      row("old-set", "A", "set", "2026-01-01"),
      row("old-delete", "B", "delete", "2026-01-01"),
      row("new-set", "B", "set", "2026-01-02")
    ]);

    expect(group.deletes.map((r) => r.id)).toEqual(["new-delete"]);
    expect(group.sets.map((r) => r.id)).toEqual(["new-set"]);
  });
});

describe("assertValueMatchesOperation", () => {
  test("set needs a value, delete takes none", () => {
    expect(() => assertValueMatchesOperation("set", true)).not.toThrow();
    expect(() => assertValueMatchesOperation("delete", false)).not.toThrow();
    expect(() => assertValueMatchesOperation("set", false)).toThrow(/needs a value/);
    expect(() => assertValueMatchesOperation("delete", true)).toThrow(/cannot have a value/);
  });
});

describe("toOpenPullRequests", () => {
  const pull = (number: number, updatedAt: string, login: string | null = "octocat") => ({
    number,
    title: `PR ${number}`,
    updated_at: updatedAt,
    user: login ? { login } : null
  });

  test("maps to the picker shape, most recently updated first", () => {
    expect(toOpenPullRequests([pull(1, "2026-01-01T00:00:00Z"), pull(2, "2026-01-02T00:00:00Z", null)])).toEqual([
      { number: 2, title: "PR 2", author: null },
      { number: 1, title: "PR 1", author: "octocat" }
    ]);
  });

  test("caps the list at the most recently updated", () => {
    const pulls = Array.from({ length: MAX_GITHUB_PULL_REQUESTS + 5 }, (_, i) =>
      pull(i + 1, new Date(Date.UTC(2026, 0, 1, 0, i)).toISOString())
    );
    const result = toOpenPullRequests(pulls);
    expect(result).toHaveLength(MAX_GITHUB_PULL_REQUESTS);
    expect(result[0].number).toBe(MAX_GITHUB_PULL_REQUESTS + 5);
    expect(result.at(-1)?.number).toBe(6);
  });
});

describe("stagerAction", () => {
  test("delete needs Delete, set needs Edit on an existing secret and Create on a new one", () => {
    expect(stagerAction("delete", true)).toBe(ProjectPermissionSecretActions.Delete);
    expect(stagerAction("delete", false)).toBe(ProjectPermissionSecretActions.Delete);
    expect(stagerAction("set", true)).toBe(ProjectPermissionSecretActions.Edit);
    expect(stagerAction("set", false)).toBe(ProjectPermissionSecretActions.Create);
  });
});

describe("groupByStager", () => {
  test("groups rows by actor type and id, keeping a missing id apart", () => {
    const groups = groupByStager([
      { id: "1", createdByActorType: "identity", createdByActorId: "a" },
      { id: "2", createdByActorType: "user", createdByActorId: "a" },
      { id: "3", createdByActorType: "identity", createdByActorId: "a" },
      { id: "4", createdByActorType: "user", createdByActorId: null }
    ]);
    expect(groups.map((g) => [g.actorType, g.actorId, g.rows.map((r) => r.id)])).toEqual([
      ["identity", "a", ["1", "3"]],
      ["user", "a", ["2"]],
      ["user", null, ["4"]]
    ]);
  });
});
