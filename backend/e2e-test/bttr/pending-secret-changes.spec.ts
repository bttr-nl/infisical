import { AccessScope, ProjectMembershipRole, SecretFolderRole, TableName } from "@app/db/schemas";
import { seedData1 } from "@app/db/seed-data";

import { createAwsAppConnection } from "e2e-test/testUtils/app-connections";
import { createIsolatedOrgAndProject } from "e2e-test/testUtils/fixtures";
import { addIdentityToProject, createIdentityActor, grantIdentityFolderAccess } from "e2e-test/testUtils/identities";
import { createSecretApprovalPolicy } from "e2e-test/testUtils/secret-approval-policies";
import { createSecretV2, getSecretByNameV2, getSecretsV2 } from "e2e-test/testUtils/secrets";
import { createProjectMemberUser, deactivateOrgMembership, deleteUsers } from "e2e-test/testUtils/users";

import {
  applyPendingChanges,
  createPendingChange,
  deletePendingChange,
  listGitHubPullRequests,
  listPendingChanges,
  removeIdentityFromProject,
  setIdentityProjectRole,
  updatePendingChange
} from "./pending-secret-changes-utils";

const environment = "prod";
const secretPath = "/";
const repository = "acme/web";
const prNumber = 42;

describe("Pending secret changes", () => {
  let ctx: Awaited<ReturnType<typeof createIsolatedOrgAndProject>>;

  beforeEach(async () => {
    ctx = await createIsolatedOrgAndProject("pending-secret-changes");
  });

  afterEach(async () => {
    await ctx.cleanup();
  });

  test("stages and applies set and delete changes", async () => {
    const { authToken, projectId } = ctx;
    const base = { authToken, projectId, environment, secretPath, repository, prNumber };

    const existing = await createSecretV2({
      authToken,
      workspaceId: projectId,
      environmentSlug: environment,
      secretPath,
      key: "API_URL",
      value: "https://old.example.com"
    });
    await createSecretV2({
      authToken,
      workspaceId: projectId,
      environmentSlug: environment,
      secretPath,
      key: "LEGACY_FLAG",
      value: "on"
    });

    const update = await createPendingChange({
      ...base,
      key: "API_URL",
      operation: "set",
      value: "https://new.example.com"
    });
    const create = await createPendingChange({ ...base, key: "NEW_KEY", operation: "set", value: "fresh" });
    const remove = await createPendingChange({ ...base, key: "LEGACY_FLAG", operation: "delete" });
    const removeMissing = await createPendingChange({ ...base, key: "NEVER_EXISTED", operation: "delete" });

    // Staged changes stay invisible to normal reads until applied.
    const before = await getSecretsV2({ authToken, workspaceId: projectId, environmentSlug: environment, secretPath });
    expect(before.secrets.map((s) => s.secretKey).sort()).toEqual(["API_URL", "LEGACY_FLAG"]);

    const withoutValues = await listPendingChanges({ authToken, projectId, environment, repository, prNumber });
    expect(withoutValues).toHaveLength(4);
    expect(withoutValues.every((c) => c.value === undefined)).toBe(true);

    const withValues = await listPendingChanges({ authToken, projectId, environment, includeValues: true });
    expect(withValues.find((c) => c.key === "API_URL")?.value).toBe("https://new.example.com");
    expect(withValues.find((c) => c.key === "LEGACY_FLAG")?.value).toBeUndefined();

    const applied = await applyPendingChanges({
      authToken,
      ids: [update.id, create.id, remove.id, removeMissing.id]
    });
    expect(applied).toBe(4);

    const updated = await getSecretByNameV2({
      authToken,
      workspaceId: projectId,
      environmentSlug: environment,
      secretPath,
      key: "API_URL"
    });
    expect(updated.secretValue).toBe("https://new.example.com");
    expect(updated.version).toBe(existing.version + 1);

    const after = await getSecretsV2({ authToken, workspaceId: projectId, environmentSlug: environment, secretPath });
    expect(after.secrets.map((s) => s.secretKey).sort()).toEqual(["API_URL", "NEW_KEY"]);
    expect(after.secrets.find((s) => s.secretKey === "NEW_KEY")?.secretValue).toBe("fresh");

    expect(await listPendingChanges({ authToken, projectId, environment })).toHaveLength(0);
  });

  test("apply refuses unknown ids and changes nothing", async () => {
    const { authToken, projectId } = ctx;
    const staged = await createPendingChange({
      authToken,
      projectId,
      environment,
      secretPath,
      repository,
      prNumber,
      key: "SOME_KEY",
      operation: "set",
      value: "x"
    });
    const unknownId = "00000000-0000-4000-8000-000000000000";

    const res = await applyPendingChanges({ authToken, ids: [staged.id, unknownId] }).raw();
    expect(res.statusCode).toBe(404);
    expect(res.json().message).toContain(unknownId);

    expect(await listPendingChanges({ authToken, projectId, environment })).toHaveLength(1);
  });

  test("staging the same key twice for one pull request is refused and keeps the first", async () => {
    const { authToken, projectId } = ctx;
    const base = {
      authToken,
      projectId,
      environment,
      secretPath,
      repository,
      prNumber,
      key: "DUP",
      operation: "set" as const
    };
    await createPendingChange({ ...base, value: "first" });

    const res = await createPendingChange({ ...base, value: "second" }).raw();
    expect(res.statusCode).toBe(409);

    // Another pull request may stage the same key.
    await createPendingChange({ ...base, prNumber: prNumber + 1, value: "other" });

    const rows = await listPendingChanges({ authToken, projectId, environment, includeValues: true });
    expect(rows.map((c) => [c.prNumber, c.value]).sort()).toEqual([
      [prNumber, "first"],
      [prNumber + 1, "other"]
    ]);
  });

  const stage = (authToken: string, projectId: string, key: string, value = "x") =>
    createPendingChange({
      authToken,
      projectId,
      environment,
      secretPath,
      repository,
      prNumber,
      key,
      operation: "set",
      value
    });

  const identityWithRole = async (role: ProjectMembershipRole) => {
    const identity = await createIdentityActor({ orgId: ctx.orgId, authToken: ctx.authToken });
    await addIdentityToProject({
      projectId: ctx.projectId,
      identityId: identity.identityId,
      role,
      authToken: ctx.authToken
    });
    return identity;
  };

  test("a Viewer cannot stage but can apply a change an admin staged", async () => {
    const { authToken, projectId } = ctx;
    const viewer = await identityWithRole(ProjectMembershipRole.Viewer);
    const staged = await stage(authToken, projectId, "DEPLOYED", "by-admin");

    const createRes = await createPendingChange({
      authToken: viewer.authToken,
      projectId,
      environment,
      secretPath,
      repository,
      prNumber,
      key: "NOPE",
      operation: "set",
      value: "x"
    }).raw();
    expect(createRes.statusCode).toBe(403);

    expect(await applyPendingChanges({ authToken: viewer.authToken, ids: [staged.id] })).toBe(1);

    const secret = await getSecretByNameV2({
      authToken,
      workspaceId: projectId,
      environmentSlug: environment,
      secretPath,
      key: "DEPLOYED"
    });
    expect(secret.secretValue).toBe("by-admin");
    expect(secret.version).toBe(1);
    expect(await listPendingChanges({ authToken, projectId, environment })).toHaveLength(0);
  });

  test("an actor without read access cannot apply", async () => {
    const { authToken, projectId } = ctx;
    const noAccess = await identityWithRole(ProjectMembershipRole.NoAccess);
    const staged = await stage(authToken, projectId, "GUARDED");

    const applyRes = await applyPendingChanges({ authToken: noAccess.authToken, ids: [staged.id] }).raw();
    expect(applyRes.statusCode).toBe(403);

    const remaining = await listPendingChanges({ authToken, projectId, environment });
    expect(remaining.map((c) => c.key)).toEqual(["GUARDED"]);
  });

  test("a change staged by an identity is applied with that identity's access", async () => {
    const { authToken, projectId } = ctx;
    const stager = await identityWithRole(ProjectMembershipRole.Member);
    const staged = await stage(stager.authToken, projectId, "BY_IDENTITY", "from-ci");

    expect(await applyPendingChanges({ authToken, ids: [staged.id] })).toBe(1);

    const secret = await getSecretByNameV2({
      authToken,
      workspaceId: projectId,
      environmentSlug: environment,
      secretPath,
      key: "BY_IDENTITY"
    });
    expect(secret.secretValue).toBe("from-ci");
  });

  test("a row edited by another actor is applied as the editor", async () => {
    const { authToken, projectId } = ctx;
    const editor = await identityWithRole(ProjectMembershipRole.Member);
    const viewer = await identityWithRole(ProjectMembershipRole.Viewer);
    const staged = await stage(authToken, projectId, "EDITED", "by-admin");

    const viewerPatch = await updatePendingChange({ authToken: viewer.authToken, id: staged.id, value: "nope" }).raw();
    expect(viewerPatch.statusCode).toBe(403);

    await updatePendingChange({ authToken: editor.authToken, id: staged.id, value: "by-editor" });
    expect(await applyPendingChanges({ authToken: viewer.authToken, ids: [staged.id] })).toBe(1);

    const secret = await getSecretByNameV2({
      authToken,
      workspaceId: projectId,
      environmentSlug: environment,
      secretPath,
      key: "EDITED"
    });
    expect(secret.secretValue).toBe("by-editor");
  });

  test("a row edited by another actor is refused when the editor lost write access", async () => {
    const { authToken, projectId } = ctx;
    const editor = await identityWithRole(ProjectMembershipRole.Member);
    const viewer = await identityWithRole(ProjectMembershipRole.Viewer);
    const staged = await stage(authToken, projectId, "EDITED", "by-admin");
    await updatePendingChange({ authToken: editor.authToken, id: staged.id, value: "by-editor" });

    await setIdentityProjectRole({
      authToken,
      projectId,
      identityId: editor.identityId,
      role: ProjectMembershipRole.Viewer
    });

    const res = await applyPendingChanges({ authToken: viewer.authToken, ids: [staged.id] }).raw();
    expect(res.statusCode).toBe(403);
    expect(res.json().message).toContain("/:EDITED");

    const secrets = await getSecretsV2({ authToken, workspaceId: projectId, environmentSlug: environment, secretPath });
    expect(secrets.secrets).toHaveLength(0);
    const remaining = await listPendingChanges({ authToken, projectId, environment, includeValues: true });
    expect(remaining.map((c) => [c.key, c.value])).toEqual([["EDITED", "by-editor"]]);
  });

  test.each([
    [
      "lowered to Viewer",
      (identityId: string) =>
        setIdentityProjectRole({
          authToken: ctx.authToken,
          projectId: ctx.projectId,
          identityId,
          role: ProjectMembershipRole.Viewer
        })
    ],
    [
      "removed from the project",
      (identityId: string) =>
        removeIdentityFromProject({ authToken: ctx.authToken, projectId: ctx.projectId, identityId })
    ]
  ])("apply is refused and writes nothing when the stager was %s", async (_, revoke) => {
    const { authToken, projectId } = ctx;
    const stager = await identityWithRole(ProjectMembershipRole.Member);
    const byAdmin = await stage(authToken, projectId, "BY_ADMIN");
    const byStager = await stage(stager.authToken, projectId, "BY_STAGER");

    await revoke(stager.identityId);

    const res = await applyPendingChanges({ authToken, ids: [byAdmin.id, byStager.id] }).raw();
    expect(res.statusCode).toBe(403);
    expect(res.json().message).toContain("/:BY_STAGER");
    expect(res.json().message).toContain("no longer has write access");

    const secrets = await getSecretsV2({ authToken, workspaceId: projectId, environmentSlug: environment, secretPath });
    expect(secrets.secrets).toHaveLength(0);
    const remaining = await listPendingChanges({ authToken, projectId, environment });
    expect(remaining.map((c) => c.key).sort()).toEqual(["BY_ADMIN", "BY_STAGER"]);
  });

  describe("a stager who can no longer sign in", () => {
    const createdUserIds: string[] = [];
    afterEach(async () => {
      await deleteUsers(createdUserIds.splice(0));
    });

    const expectRefused = async (ids: string[]) => {
      const { authToken, projectId } = ctx;
      const res = await applyPendingChanges({ authToken, ids }).raw();
      expect(res.statusCode).toBe(403);
      expect(res.json().message).toContain("/:BY_STAGER");
      expect(res.json().message).toContain("no longer has write access");

      const secrets = await getSecretsV2({
        authToken,
        workspaceId: projectId,
        environmentSlug: environment,
        secretPath
      });
      expect(secrets.secrets).toHaveLength(0);
      const remaining = await listPendingChanges({ authToken, projectId, environment });
      expect(remaining.map((c) => c.key).sort()).toEqual(["BY_ADMIN", "BY_STAGER"]);
    };

    test.each([
      [
        "locked",
        (stager: { userId: string }) => testDb(TableName.Users).where({ id: stager.userId }).update({ isLocked: true })
      ],
      [
        "deactivated in the org",
        (stager: { orgMembershipId: string }) =>
          deactivateOrgMembership({ orgId: ctx.orgId, membershipId: stager.orgMembershipId, authToken: ctx.authToken })
      ]
    ])("apply is refused and writes nothing when the user who staged was %s", async (_, disable) => {
      const { authToken, projectId, orgId } = ctx;
      const stager = await createProjectMemberUser({ label: "stager", orgId, projectId, createdUserIds });
      const byAdmin = await stage(authToken, projectId, "BY_ADMIN");
      const byStager = await stage(stager.token, projectId, "BY_STAGER");

      await disable(stager);

      await expectRefused([byAdmin.id, byStager.id]);
    });

    test("apply is refused and writes nothing when the identity that staged was deactivated in the org", async () => {
      const { authToken, projectId, orgId } = ctx;
      const stager = await identityWithRole(ProjectMembershipRole.Member);
      const byAdmin = await stage(authToken, projectId, "BY_ADMIN");
      const byStager = await stage(stager.authToken, projectId, "BY_STAGER");

      // No route in the test plan deactivates an identity's org membership, so the row is written directly.
      await testDb(TableName.Membership)
        .where({ scope: AccessScope.Organization, scopeOrgId: orgId, actorIdentityId: stager.identityId })
        .update({ isActive: false });

      await expectRefused([byAdmin.id, byStager.id]);
    });
  });

  test("a path protected by an approval policy refuses staging and apply", async () => {
    const { authToken, projectId } = ctx;
    const staged = await stage(authToken, projectId, "PROTECTED");
    await createSecretApprovalPolicy({
      projectId,
      environmentSlug: environment,
      secretPath,
      approverUserIds: [seedData1.id],
      authToken
    });

    const createRes = await stage(authToken, projectId, "LATER").raw();
    expect(createRes.statusCode).toBe(400);
    expect(createRes.json().message).toContain("approval policy");

    const applyRes = await applyPendingChanges({ authToken, ids: [staged.id] }).raw();
    expect(applyRes.statusCode).toBe(400);
    expect(applyRes.json().message).toContain("/:PROTECTED");
    expect(applyRes.json().message).toContain("Nothing was applied");

    const secrets = await getSecretsV2({ authToken, workspaceId: projectId, environmentSlug: environment, secretPath });
    expect(secrets.secrets).toHaveLength(0);
    const remaining = await listPendingChanges({ authToken, projectId, environment });
    expect(remaining.map((c) => c.key)).toEqual(["PROTECTED"]);
  });

  test("an actor who may describe but not read secrets gets rows without values", async () => {
    const { authToken, projectId } = ctx;
    await stage(authToken, projectId, "LISTED", "hidden");
    const lister = await identityWithRole(ProjectMembershipRole.NoAccess);
    await grantIdentityFolderAccess({
      projectId,
      identityId: lister.identityId,
      environmentSlug: environment,
      secretPath,
      permission: SecretFolderRole.List,
      authToken
    });

    const rows = await listPendingChanges({ authToken: lister.authToken, projectId, environment, includeValues: true });
    expect(rows.map((c) => c.key)).toEqual(["LISTED"]);
    expect(rows[0].value).toBeUndefined();
  });

  test("ids and projects of another org read as missing", async () => {
    const other = await createIsolatedOrgAndProject("pending-secret-changes-other");
    try {
      const foreign = await stage(other.authToken, other.projectId, "FOREIGN");
      const { authToken } = ctx;

      expect((await applyPendingChanges({ authToken, ids: [foreign.id] }).raw()).statusCode).toBe(404);
      expect((await updatePendingChange({ authToken, id: foreign.id, value: "y" }).raw()).statusCode).toBe(404);
      expect((await deletePendingChange({ authToken, id: foreign.id }).raw()).statusCode).toBe(404);

      const listRes = await listPendingChanges({ authToken, projectId: other.projectId, environment }).raw();
      expect([403, 404]).toContain(listRes.statusCode);

      const untouched = await listPendingChanges({
        authToken: other.authToken,
        projectId: other.projectId,
        environment,
        includeValues: true
      });
      expect(untouched.map((c) => [c.key, c.value])).toEqual([["FOREIGN", "x"]]);
    } finally {
      await other.cleanup();
    }
  });

  test("a concurrent double apply of the same ids applies once", async () => {
    const { authToken, projectId } = ctx;
    const existing = await createSecretV2({
      authToken,
      workspaceId: projectId,
      environmentSlug: environment,
      secretPath,
      key: "RACED",
      value: "old"
    });
    const staged = await stage(authToken, projectId, "RACED", "new");

    const responses = await Promise.all([
      applyPendingChanges({ authToken, ids: [staged.id] }).raw(),
      applyPendingChanges({ authToken, ids: [staged.id] }).raw()
    ]);
    const statuses = responses.map((res) => res.statusCode).sort();
    expect(statuses[0]).toBe(200);
    expect([404, 409]).toContain(statuses[1]);

    const secret = await getSecretByNameV2({
      authToken,
      workspaceId: projectId,
      environmentSlug: environment,
      secretPath,
      key: "RACED"
    });
    expect(secret.secretValue).toBe("new");
    expect(secret.version).toBe(existing.version + 1);
  });

  test("an edit between staging and apply is the value applied", async () => {
    const { authToken, projectId } = ctx;
    const staged = await stage(authToken, projectId, "EDITED", "first");
    await updatePendingChange({ authToken, id: staged.id, value: "second" });

    expect(await applyPendingChanges({ authToken, ids: [staged.id] })).toBe(1);

    const secret = await getSecretByNameV2({
      authToken,
      workspaceId: projectId,
      environmentSlug: environment,
      secretPath,
      key: "EDITED"
    });
    expect(secret.secretValue).toBe("second");
  });

  // The success path needs a real GitHub, so these cover the refusals that happen before any GitHub call.
  describe("GitHub pull requests", () => {
    test("an unknown connection reads as missing", async () => {
      const res = await listGitHubPullRequests({
        authToken: ctx.authToken,
        connectionId: "00000000-0000-4000-8000-000000000000",
        repository
      }).raw();
      expect(res.statusCode).toBe(404);
    });

    test("a connection of another org reads as missing", async () => {
      const other = await createIsolatedOrgAndProject("pending-secret-changes-other");
      try {
        const connectionId = await createAwsAppConnection({ name: "other-org", authToken: other.authToken });
        const res = await listGitHubPullRequests({ authToken: ctx.authToken, connectionId, repository }).raw();
        expect(res.statusCode).toBe(404);
      } finally {
        await other.cleanup();
      }
    });

    test("a connection that is not GitHub is refused", async () => {
      const connectionId = await createAwsAppConnection({ name: "not-github", authToken: ctx.authToken });
      const res = await listGitHubPullRequests({ authToken: ctx.authToken, connectionId, repository }).raw();
      expect(res.statusCode).toBe(400);
    });

    test("a repository that is not owner/name is refused before the connection is looked up", async () => {
      // An unknown connection would be a 404, so a 422 here can only come from the repository check.
      const connectionId = "00000000-0000-4000-8000-000000000000";
      for (const bad of ["web", "acme/web/extra", "../etc", "acme/..", ""]) {
        const res = await listGitHubPullRequests({ authToken: ctx.authToken, connectionId, repository: bad }).raw();
        // Request validation failures are 422 throughout the API.
        expect(res.statusCode).toBe(422);
      }
    });
  });
});
