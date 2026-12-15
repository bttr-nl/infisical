import { AxiosError } from "axios";

import { ProjectVersion, SecretType, TableName } from "@app/db/schemas";
import type { TActorContext } from "@app/domains/lib/actor-context";
import { PermissionDeniedError } from "@app/domains/lib/errors";
import { TInstanceConfigService } from "@app/domains/platform/instance-config-core/ce/module";
import { KmsDataKey, TKmsDataKeyService } from "@app/domains/platform/kms-core/ce/module";
import { TActorContextService } from "@app/domains/platform/organizations/ce/module";
import {
  ProjectPermission,
  ProjectPermissionSecretActions,
  ProjectPermissionSub
} from "@app/domains/platform/projects/ce/module";
import { SecretReadAccess, TSecretsPermissionService } from "@app/domains/secrets-manager/secrets/ce/module";
import { TGatewayPoolServiceFactory } from "@app/ee/services/gateway-pool/gateway-pool-service";
import { TGatewayV2ServiceFactory } from "@app/ee/services/gateway-v2/gateway-v2-service";
import { ProjectEvents, TProjectEventPayload } from "@app/ee/services/project-events/project-events-types";
import { TSecretChangePolicyServiceFactory } from "@app/ee/services/secret-change-policy/secret-change-policy-service";
import { ActorType } from "@app/lib/auth/actor-types";
import { DatabaseErrorCode } from "@app/lib/error-codes";
import { BadRequestError, ConflictError, ForbiddenRequestError, NotFoundError } from "@app/lib/errors";
import { hasPostgresErrorCode } from "@app/lib/errors/postgres";
import { canonicalizeSecretPath } from "@app/lib/fn";
import { logger } from "@app/lib/logger";
import { AppConnection } from "@app/services/app-connection/app-connection-enums";
import { TAppConnectionServiceFactory } from "@app/services/app-connection/app-connection-service";
import {
  makePaginatedGitHubRequest,
  sanitizeGitHubAxiosError,
  TGitHubConnection
} from "@app/services/app-connection/github";
import { TProjectDALFactory } from "@app/services/project/project-dal";
import { TSecretFolderDALFactory } from "@app/services/secret-folder/secret-folder-dal";
import { TSecretV2BridgeDALFactory } from "@app/services/secret-v2-bridge/secret-v2-bridge-dal";
import { TSecretV2BridgeServiceFactory } from "@app/services/secret-v2-bridge/secret-v2-bridge-service";
import { SecretUpdateMode } from "@app/services/secret-v2-bridge/secret-v2-bridge-types";
import { TSecretQueueFactory } from "@app/services/secret/secret-queue";

import { PENDING_SECRET_CHANGES_TABLE, TPendingSecretChangeDALFactory } from "./pending-secret-change-dal";
import {
  assertValueMatchesOperation,
  groupByStager,
  groupPendingChanges,
  MAX_GITHUB_PULL_REQUESTS,
  stagerAction,
  TGitHubPullRequest,
  toOpenPullRequests
} from "./pending-secret-change-fns";
import { TPendingSecretChanges } from "./pending-secret-change-schema";
import {
  PendingSecretChangeOperation,
  TApplyPendingSecretChangesDTO,
  TCreatePendingSecretChangeDTO,
  TDeletePendingSecretChangeDTO,
  TListGitHubPullRequestsDTO,
  TListPendingSecretChangesDTO,
  TUpdatePendingSecretChangeDTO
} from "./pending-secret-change-types";

type TPendingSecretChangeServiceFactoryDep = {
  pendingSecretChangeDAL: TPendingSecretChangeDALFactory;
  secretsPermissionService: Pick<TSecretsPermissionService, "getSecretsPermission">;
  kmsDataKeyService: Pick<TKmsDataKeyService, "createCipherPairWithDataKey">;
  projectDAL: Pick<TProjectDALFactory, "find">;
  folderDAL: Pick<TSecretFolderDALFactory, "findBySecretPath">;
  secretV2BridgeDAL: Pick<TSecretV2BridgeDALFactory, "find">;
  secretV2BridgeService: Pick<TSecretV2BridgeServiceFactory, "updateManySecret" | "deleteManySecret">;
  secretQueueService: Pick<TSecretQueueFactory, "syncSecrets">;
};

// Passed per call by the router from server.services: server/routes/index.ts wires only the deps above, and stays as is.
export type TGitHubPullRequestDeps = {
  appConnectionService: Pick<TAppConnectionServiceFactory, "connectAppConnectionById">;
  gatewayV2Service: Pick<TGatewayV2ServiceFactory, "getPlatformConnectionDetailsByGatewayId">;
  gatewayPoolService: Pick<TGatewayPoolServiceFactory, "resolveEffectiveGatewayId">;
  kmsDataKeyService: TKmsDataKeyService;
  instanceConfigService: TInstanceConfigService;
};

// Passed per call by the router, for the same reason as TGitHubPullRequestDeps.
export type TPolicyDeps = {
  secretChangePolicyService: Pick<TSecretChangePolicyServiceFactory, "getSecretApprovalPolicy">;
};
export type TApplyDeps = TPolicyDeps & { actorContextService: Pick<TActorContextService, "forPrincipal"> };

export type TPendingSecretChangeServiceFactory = ReturnType<typeof pendingSecretChangeServiceFactory>;

const toPendingChange = (row: TPendingSecretChanges, value?: string) => ({
  id: row.id,
  environment: row.environment,
  secretPath: row.secretPath,
  key: row.key,
  operation: row.operation as PendingSecretChangeOperation,
  ...(value !== undefined && { value }),
  repository: row.repository,
  prNumber: row.prNumber,
  createdAt: row.createdAt,
  updatedAt: row.updatedAt
});

// Larger result sets are refused instead of truncated: the CI client overlays the full list on its .env.
export const MAX_LIST_ROWS = 1000;

const editCheck = (row: Pick<TPendingSecretChanges, "environment" | "secretPath" | "key">) => ({
  action: ProjectPermissionSecretActions.Edit,
  subject: ProjectPermissionSub.Secrets,
  fields: { environment: row.environment, secretPath: row.secretPath, secretName: row.key }
});

const assertEdit = (
  permission: ProjectPermission,
  row: Pick<TPendingSecretChanges, "environment" | "secretPath" | "key">
) => permission.assert(editCheck(row));

// The checks the CI client's fetch of the same secret needs.
const assertRead = (
  permission: ProjectPermission,
  row: Pick<TPendingSecretChanges, "environment" | "secretPath" | "key">
) => {
  const fields = { environment: row.environment, secretPath: row.secretPath, secretName: row.key };
  SecretReadAccess.assert(permission, ProjectPermissionSecretActions.DescribeSecret, fields);
  SecretReadAccess.assert(permission, ProjectPermissionSecretActions.ReadValue, fields);
};

const assertProjectV3 = (project: { name: string; version: number }) => {
  if (project.version !== ProjectVersion.V3)
    throw new BadRequestError({
      message: `Project '${project.name}' must be upgraded to the latest version before it can use pending secret changes.`
    });
};

// No audit EventType fits staging and the enum is upstream, so staging is recorded in the server log. Never values.
const logStaging = (
  actor: TActorContext,
  operation: string,
  row: Pick<TPendingSecretChanges, "projectId" | "environment" | "repository" | "prNumber"> & {
    secretPath?: string;
    key?: string;
  }
) =>
  // Fields are picked one by one so a row's encryptedValue never reaches the log.
  logger.info(
    {
      actorType: actor.principal.type,
      actorId: actor.principal.id,
      projectId: row.projectId,
      environment: row.environment,
      ...(row.secretPath !== undefined && { secretPath: row.secretPath }),
      // The logger redacts a field named "key", so the secret name goes out as secretName.
      ...(row.key !== undefined && { secretName: row.key }),
      repository: row.repository,
      prNumber: row.prNumber
    },
    `pending-secret-change: ${operation}`
  );

// The audit events of an apply are upstream types without room for the stager, so the stager each write ran as is
// recorded in the server log. Never values.
const logApplyAs = (
  actor: TActorContext,
  stager: TActorContext,
  scope: { projectId: string; environment: string; secretPath: string },
  operation: string,
  rows: Pick<TPendingSecretChanges, "key">[]
) =>
  logger.info(
    {
      actorType: actor.principal.type,
      actorId: actor.principal.id,
      stagerActorType: stager.principal.type,
      stagerActorId: stager.principal.id,
      ...scope,
      // The logger redacts a field named "key".
      secretNames: rows.map((row) => row.key)
    },
    `pending-secret-change: apply ${operation} as stager`
  );

export const pendingSecretChangeServiceFactory = ({
  pendingSecretChangeDAL,
  secretsPermissionService,
  kmsDataKeyService,
  projectDAL,
  folderDAL,
  secretV2BridgeDAL,
  secretV2BridgeService,
  secretQueueService
}: TPendingSecretChangeServiceFactoryDep) => {
  // A project outside the actor's org reads as missing, so ids from another tenant cannot be confirmed to exist.
  const findProjectsInOrg = async (projectIds: string[], actor: TActorContext) => {
    if (!projectIds.length) return [];
    const projects = await projectDAL.find({ $in: { id: [...new Set(projectIds)] } });
    return projects.filter((project) => project.orgId === actor.org.id);
  };

  const assertV3Project = async (projectId: string, actor: TActorContext) => {
    const [project] = await findProjectsInOrg([projectId], actor);
    if (!project) throw new NotFoundError({ message: `Project with ID '${projectId}' not found` });
    assertProjectV3(project);
  };

  const findRowInOrg = async (id: string, actor: TActorContext) => {
    const row = await pendingSecretChangeDAL.findById(id);
    const [project] = row ? await findProjectsInOrg([row.projectId], actor) : [];
    if (!row || !project) throw new NotFoundError({ message: `Pending secret change with ID '${id}' not found` });
    return { row, project };
  };

  const getCipher = (projectId: string) =>
    kmsDataKeyService.createCipherPairWithDataKey({ type: KmsDataKey.SecretManager, projectId });
  type TDecryptor = Awaited<ReturnType<typeof getCipher>>["decryptor"];

  const list = async ({
    actor,
    projectId,
    environment,
    secretPath,
    repository,
    prNumber,
    includeValues
  }: TListPendingSecretChangesDTO) => {
    const { permission } = await secretsPermissionService.getSecretsPermission({ actor, projectId });

    const rows = await pendingSecretChangeDAL.find(
      {
        projectId,
        environment,
        ...(secretPath !== undefined && { secretPath: canonicalizeSecretPath(secretPath) }),
        ...(repository !== undefined && { repository }),
        ...(prNumber !== undefined && { prNumber })
      },
      { sort: [["createdAt", "asc"]], limit: MAX_LIST_ROWS + 1 }
    );
    if (rows.length > MAX_LIST_ROWS)
      throw new BadRequestError({
        message: `More than ${MAX_LIST_ROWS} pending changes match. Narrow the list with secretPath, repository or prNumber.`
      });

    const visible = rows.filter((row) =>
      SecretReadAccess.can(permission, ProjectPermissionSecretActions.DescribeSecret, {
        environment: row.environment,
        secretPath: row.secretPath,
        secretName: row.key
      })
    );

    if (!includeValues) return visible.map((row) => toPendingChange(row));

    const { decryptor } = await getCipher(projectId);
    return visible.map((row) => {
      const canReadValue = SecretReadAccess.can(permission, ProjectPermissionSecretActions.ReadValue, {
        environment: row.environment,
        secretPath: row.secretPath,
        secretName: row.key
      });
      const value =
        canReadValue && row.encryptedValue ? decryptor({ cipherTextBlob: row.encryptedValue }).toString() : undefined;
      return toPendingChange(row, value);
    });
  };

  const create = async (
    {
      actor,
      projectId,
      environment,
      secretPath,
      key,
      operation,
      value,
      repository,
      prNumber
    }: TCreatePendingSecretChangeDTO,
    { secretChangePolicyService }: TPolicyDeps
  ) => {
    assertValueMatchesOperation(operation, value !== undefined);
    await assertV3Project(projectId, actor);

    const { permission } = await secretsPermissionService.getSecretsPermission({ actor, projectId });
    const folder = await folderDAL.findBySecretPath(projectId, environment, secretPath);
    if (!folder)
      throw new NotFoundError({
        message: `Folder with path '${secretPath}' in environment '${environment}' not found. Create the folder first.`
      });
    assertEdit(permission, { environment, secretPath: folder.path, key });
    // The raw secret API turns a write on such a path into an approval request. Apply writes directly, so it is refused.
    if (await secretChangePolicyService.getSecretApprovalPolicy(projectId, environment, folder.path))
      throw new BadRequestError({
        message: `Path '${folder.path}' in '${environment}' is protected by an approval policy. Pending secret changes are not supported there.`
      });

    const { encryptor } = await getCipher(projectId);
    let row: TPendingSecretChanges;
    try {
      row = await pendingSecretChangeDAL.create({
        projectId,
        environment,
        secretPath: folder.path,
        key,
        operation,
        encryptedValue: value !== undefined ? encryptor({ plainText: Buffer.from(value) }).cipherTextBlob : null,
        repository,
        prNumber,
        createdByActorType: actor.principal.type,
        createdByActorId: actor.principal.id
      });
    } catch (error) {
      if (!hasPostgresErrorCode(error, DatabaseErrorCode.UniqueViolation)) throw error;
      throw new ConflictError({
        message: `A pending change for key '${key}' in '${folder.path}' already exists for ${repository}#${prNumber}. Edit that change instead.`
      });
    }

    logStaging(actor, `stage ${operation}`, row);
    return toPendingChange(row);
  };

  const update = async ({ actor, id, operation, value }: TUpdatePendingSecretChangeDTO) => {
    const { row, project } = await findRowInOrg(id, actor);
    assertProjectV3(project);
    const { permission } = await secretsPermissionService.getSecretsPermission({ actor, projectId: row.projectId });
    assertEdit(permission, row);

    const nextOperation = operation ?? (row.operation as PendingSecretChangeOperation);
    assertValueMatchesOperation(
      nextOperation,
      value !== undefined || (nextOperation === PendingSecretChangeOperation.Set && Boolean(row.encryptedValue))
    );

    let encryptedValue: Buffer | null | undefined;
    if (nextOperation === PendingSecretChangeOperation.Delete) encryptedValue = null;
    else if (value !== undefined) {
      const { encryptor } = await getCipher(row.projectId);
      encryptedValue = encryptor({ plainText: Buffer.from(value) }).cipherTextBlob;
    }

    const updated = await pendingSecretChangeDAL.updateById(id, {
      operation: nextOperation,
      ...(encryptedValue !== undefined && { encryptedValue }),
      createdByActorType: actor.principal.type,
      createdByActorId: actor.principal.id
    });
    // A concurrent apply may have removed the row after the unlocked read.
    if (!updated) throw new NotFoundError({ message: `Pending secret change with ID '${id}' not found` });
    logStaging(actor, `update ${nextOperation}`, updated);
    return toPendingChange(updated);
  };

  const remove = async ({ actor, id }: TDeletePendingSecretChangeDTO) => {
    const { row } = await findRowInOrg(id, actor);
    const { permission } = await secretsPermissionService.getSecretsPermission({ actor, projectId: row.projectId });
    assertEdit(permission, row);

    const deleted = await pendingSecretChangeDAL.deleteById(id);
    if (!deleted) throw new NotFoundError({ message: `Pending secret change with ID '${id}' not found` });
    logStaging(actor, "remove", deleted);
    return toPendingChange(deleted);
  };

  const apply = async (
    { actor, ids }: TApplyPendingSecretChangesDTO,
    { actorContextService, secretChangePolicyService }: TApplyDeps
  ) => {
    const uniqueIds = [...new Set(ids)];
    const rows = await pendingSecretChangeDAL.find({ $in: { id: uniqueIds } });
    const projects = await findProjectsInOrg(
      rows.map((row) => row.projectId),
      actor
    );
    const projectsById = new Map(projects.map((project) => [project.id, project]));
    const found = rows.filter((row) => projectsById.has(row.projectId));
    const foundIds = new Set(found.map((row) => row.id));
    const missingIds = uniqueIds.filter((id) => !foundIds.has(id));
    if (missingIds.length)
      throw new NotFoundError({ message: `Pending secret changes not found: ${missingIds.join(", ")}` });

    // The caller only needs to read the secrets it applies. The writes run as whoever staged each change.
    const permissions = new Map<string, ProjectPermission>();
    const decryptors = new Map<string, TDecryptor>();
    for await (const project of projects) {
      assertProjectV3(project);
      const { permission } = await secretsPermissionService.getSecretsPermission({ actor, projectId: project.id });
      permissions.set(project.id, permission);
      decryptors.set(project.id, (await getCipher(project.id)).decryptor);
    }
    found.forEach((row) => assertRead(permissions.get(row.projectId) as ProjectPermission, row));

    // The org membership check that session and identity token validation do, which the permission lookup does not.
    const isActiveInOrg = async (actorType: ActorType, actorId: string, orgId: string, acceptAnyStatus = false) => {
      const membership = await pendingSecretChangeDAL.orgDAL.findEffectiveOrgMembership({
        actorType,
        actorId,
        orgId,
        acceptAnyStatus
      });
      return Boolean(membership?.isActive);
    };
    // Built without a sign-in method: the stager has no session here, and the org's SSO policy is a session check
    // that permission services never apply. Null when the stager no longer exists, is of an unknown kind, or could
    // not sign in to this org any more (not accepted, locked, or no active org membership).
    const buildStagerContext = async (actorType: string, actorId: string | null): Promise<TActorContext | null> => {
      if (!actorId) return null;
      if (actorType === actor.principal.type && actorId === actor.principal.id) return actor;
      if (actorType === ActorType.USER) {
        const user = await pendingSecretChangeDAL.userDAL.findById(actorId);
        if (!user || !user.isAccepted) return null;
        if (user.isLocked || (user.temporaryLockDateEnd && new Date() < user.temporaryLockDateEnd)) return null;
        if (!(await isActiveInOrg(ActorType.USER, user.id, actor.org.id))) return null;
        // A sub-org session also takes an active root membership, of any status.
        if (
          actor.org.rootOrgId !== actor.org.id &&
          !(await isActiveInOrg(ActorType.USER, user.id, actor.org.rootOrgId, true))
        )
          return null;
        return actorContextService.forPrincipal({
          principal: {
            type: ActorType.USER,
            id: user.id,
            username: user.username,
            email: user.email ?? null,
            authMethod: null,
            isSuperAdmin: Boolean(user.superAdmin)
          },
          orgId: actor.org.id
        });
      }
      if (actorType === ActorType.IDENTITY) {
        if (!(await isActiveInOrg(ActorType.IDENTITY, actorId, actor.org.id))) return null;
        // The current identity name comes from its grants, so none is needed here.
        return actorContextService.forPrincipal({
          principal: { type: ActorType.IDENTITY, id: actorId, name: "", isInstanceAdmin: false },
          orgId: actor.org.id
        });
      }
      return null;
    };
    const stagerContexts = new Map<string, Promise<TActorContext | null>>();
    const stagerPermissions = new Map<string, Promise<ProjectPermission | null>>();
    const stagerAccess = (actorType: string, actorId: string | null, projectId: string) => {
      const stagerKey = `${actorType}:${actorId}`;
      if (!stagerContexts.has(stagerKey)) stagerContexts.set(stagerKey, buildStagerContext(actorType, actorId));
      const permissionKey = `${stagerKey}:${projectId}`;
      if (!stagerPermissions.has(permissionKey))
        stagerPermissions.set(
          permissionKey,
          (stagerContexts.get(stagerKey) as Promise<TActorContext | null>).then(async (stager) => {
            if (!stager) return null;
            try {
              return (await secretsPermissionService.getSecretsPermission({ actor: stager, projectId })).permission;
            } catch (error) {
              // Not a member of the project (any more).
              if (error instanceof PermissionDeniedError) return null;
              throw error;
            }
          })
        );
      return Promise.all([
        stagerContexts.get(stagerKey) as Promise<TActorContext | null>,
        stagerPermissions.get(permissionKey) as Promise<ProjectPermission | null>
      ]);
    };

    // Logged once the transaction commits, so a rolled back apply never reads as written.
    const applyLog: Parameters<typeof logApplyAs>[] = [];
    const appliedGroups = await pendingSecretChangeDAL.transaction(async (tx) => {
      // The row lock makes a concurrent apply of the same ids wait here, then find the rows gone. Values and stagers
      // come from this read, so an edit made after the checks above is the one applied, as the actor who made it.
      const locked = await tx(PENDING_SECRET_CHANGES_TABLE).whereIn("id", uniqueIds).orderBy("id").forUpdate();
      if (locked.length < uniqueIds.length) {
        const lockedIds = new Set(locked.map((row) => row.id));
        throw new ConflictError({
          message: `Pending secret changes already applied or removed: ${uniqueIds.filter((id) => !lockedIds.has(id)).join(", ")}`
        });
      }
      locked.forEach((row) => {
        const permission = permissions.get(row.projectId);
        if (!permission) throw new NotFoundError({ message: `Pending secret change with ID '${row.id}' not found` });
        assertRead(permission, row);
      });

      const results = [];
      for await (const group of groupPendingChanges(locked)) {
        const { projectId, environment } = group;
        const folder = await folderDAL.findBySecretPath(projectId, environment, group.secretPath, tx);
        if (!folder)
          throw new NotFoundError({
            message: `Folder with path '${group.secretPath}' in environment '${environment}' not found`
          });
        // The bridge functions below skip approval policies, so a protected path is refused here.
        if (await secretChangePolicyService.getSecretApprovalPolicy(projectId, environment, folder.path, tx))
          throw new BadRequestError({
            message: `Cannot apply '${folder.path}:${[...group.sets, ...group.deletes][0].key}' in '${environment}': the path is protected by an approval policy and pending changes are not supported there. Nothing was applied.`
          });

        const existing = await secretV2BridgeDAL.find(
          {
            folderId: folder.id,
            type: SecretType.Shared,
            $in: {
              [`${TableName.SecretV2}.key` as "key"]: [
                ...group.sets.map((s) => s.key),
                ...group.deletes.map((d) => d.key)
              ]
            }
          },
          { tx }
        );
        const existingByKey = new Map(existing.map((secret) => [secret.key, secret]));
        const toWrite = [...group.deletes.filter((row) => existingByKey.has(row.key)), ...group.sets];

        // Every stager is checked before anything in this folder is written. Never falls back to the caller.
        const stagers = [];
        for await (const stagerGroup of groupByStager(toWrite)) {
          const [stager, permission] = await stagerAccess(stagerGroup.actorType, stagerGroup.actorId, projectId);
          stagerGroup.rows.forEach((row) => {
            const allowed = permission?.can({
              action: stagerAction(row.operation, existingByKey.has(row.key)),
              subject: ProjectPermissionSub.Secrets,
              fields: {
                environment,
                secretPath: folder.path,
                secretName: row.key,
                secretTags: existingByKey.get(row.key)?.tags?.map((tag) => tag.slug)
              }
            });
            if (!stager || !allowed)
              throw new ForbiddenRequestError({
                message: `Cannot apply '${folder.path}:${row.key}' in '${environment}': the person who staged it no longer has write access to it. Nothing was applied.`
              });
          });
          stagers.push({ stager: stager as TActorContext, rows: stagerGroup.rows });
        }

        const decryptor = decryptors.get(projectId) as TDecryptor;
        const deleted = [];
        const upserted = [];
        // deleteManySecret looks up the folder and secrets outside tx. Deleting before the upserts keeps those reads
        // in line with what this transaction sees, since nothing in this folder has been written yet.
        for await (const { stager, rows: stagerRows } of stagers) {
          const keysToDelete = stagerRows.filter((row) => row.operation === PendingSecretChangeOperation.Delete);
          if (!keysToDelete.length) continue;
          applyLog.push([actor, stager, { projectId, environment, secretPath: folder.path }, "delete", keysToDelete]);
          deleted.push(
            ...(await secretV2BridgeService.deleteManySecret({
              actor: stager,
              projectId,
              environment,
              secretPath: folder.path,
              secrets: keysToDelete.map((row) => ({ secretKey: row.key })),
              tx,
              skipPostProcessing: true
            }))
          );
        }
        for await (const { stager, rows: stagerRows } of stagers) {
          const sets = stagerRows.filter((row) => row.operation === PendingSecretChangeOperation.Set);
          if (!sets.length) continue;
          applyLog.push([actor, stager, { projectId, environment, secretPath: folder.path }, "set", sets]);
          upserted.push(
            ...(await secretV2BridgeService.updateManySecret({
              actor: stager,
              projectId,
              environment,
              secretPath: folder.path,
              mode: SecretUpdateMode.Upsert,
              secrets: sets.map((row) => ({
                secretKey: row.key,
                secretValue: row.encryptedValue ? decryptor({ cipherTextBlob: row.encryptedValue }).toString() : ""
              })),
              tx,
              skipPostProcessing: true
            }))
          );
        }

        const toAudit = (secret: { id: string; secretKey: string; version: number }) => ({
          secretId: secret.id,
          secretKey: secret.secretKey,
          secretVersion: secret.version
        });
        results.push({
          projectId,
          environment,
          secretPath: folder.path,
          environmentName: folder.environment.name,
          created: upserted.filter((s) => !existingByKey.has(s.secretKey)).map(toAudit),
          updated: upserted.filter((s) => existingByKey.has(s.secretKey)).map(toAudit),
          deleted: deleted.map(toAudit)
        });
      }

      await pendingSecretChangeDAL.delete({ $in: { id: uniqueIds } }, tx);
      return results;
    });
    applyLog.forEach((entry) => logApplyAs(...entry));

    const syncResults = await Promise.allSettled(
      appliedGroups.map((group) => {
        const events: TProjectEventPayload[] = [];
        const scope = { projectId: group.projectId, environment: group.environment, secretPath: group.secretPath };
        if (group.created.length)
          events.push({
            type: ProjectEvents.SecretCreate,
            secretKeys: group.created.map((s) => s.secretKey),
            ...scope
          });
        if (group.updated.length)
          events.push({
            type: ProjectEvents.SecretUpdate,
            secretKeys: group.updated.map((s) => s.secretKey),
            ...scope
          });
        if (group.deleted.length)
          events.push({
            type: ProjectEvents.SecretDelete,
            secretKeys: group.deleted.map((s) => s.secretKey),
            ...scope
          });
        if (!events.length) return undefined;

        return secretQueueService.syncSecrets({
          actor: actor.principal.type,
          actorId: actor.principal.id,
          secretPath: group.secretPath,
          projectId: group.projectId,
          orgId: actor.org.id,
          environmentSlug: group.environment,
          environmentName: group.environmentName,
          events
        });
      })
    );
    syncResults.forEach((result, index) => {
      if (result.status === "fulfilled") return;
      const { projectId, environment, secretPath } = appliedGroups[index];
      logger.error(
        result.reason,
        `pending-secret-change: failed to queue secret sync after apply [projectId=${projectId}] [environment=${environment}] [secretPath=${secretPath}]`
      );
    });

    return { applied: uniqueIds.length, groups: appliedGroups };
  };

  const listGitHubPullRequests = async (
    { actor, connectionId, repository }: TListGitHubPullRequestsDTO,
    github: TGitHubPullRequestDeps
  ) => {
    // Same permission check and credential handling as the upstream repositories endpoint.
    const connection = await github.appConnectionService.connectAppConnectionById<TGitHubConnection>(
      AppConnection.GitHub,
      connectionId,
      actor
    );
    const [owner, name] = repository.split("/");

    let pulls: TGitHubPullRequest[];
    try {
      pulls = await makePaginatedGitHubRequest<TGitHubPullRequest>(
        connection,
        github.gatewayV2Service,
        github.gatewayPoolService,
        `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/pulls?state=open`,
        {
          gitHubAppDAL: pendingSecretChangeDAL.gitHubAppDAL,
          kmsDataKeyService: github.kmsDataKeyService,
          instanceConfigService: github.instanceConfigService
        }
      );
    } catch (error) {
      if (!(error instanceof AxiosError)) throw error;
      logger.warn(
        { connectionId, repository, error: sanitizeGitHubAxiosError(error) },
        "pending-secret-change: failed to list GitHub pull requests"
      );
      if (error.response?.status === 404)
        throw new NotFoundError({
          message: `Repository '${repository}' was not found, or GitHub connection '${connection.name}' cannot access it.`
        });
      throw new BadRequestError({
        message: `GitHub did not list the pull requests of '${repository}'${
          error.response?.status ? ` (HTTP ${error.response.status})` : ""
        }. Check that connection '${connection.name}' can read this repository.`
      });
    }

    if (pulls.length > MAX_GITHUB_PULL_REQUESTS)
      logger.info(
        `pending-secret-change: returning the ${MAX_GITHUB_PULL_REQUESTS} most recently updated of ${pulls.length} open pull requests [repository=${repository}]`
      );

    return toOpenPullRequests(pulls);
  };

  return { list, create, update, remove, apply, listGitHubPullRequests };
};
