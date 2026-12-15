import { z } from "zod";

import { EventType } from "@app/ee/services/audit-log/audit-log-types";
import { AuthMode } from "@app/lib/auth/actor-types";
import { removeTrailingSlash } from "@app/lib/fn";
import { logger } from "@app/lib/logger";
import { readLimit, writeLimit } from "@app/server/config/rateLimiter";
import { SecretNameSchema } from "@app/server/lib/schemas";
import { verifyAuth } from "@app/server/plugins/auth/verify-auth";

import { MAX_LIST_ROWS, TPendingSecretChangeServiceFactory } from "./pending-secret-change-service";
import { PendingSecretChangeOperation } from "./pending-secret-change-types";

const MAX_APPLY_IDS = 500;
const MAX_VALUE_LENGTH = 65_536;

const projectSlugSchema = z.string().trim().min(1).max(64).optional().describe("The slug of the project.");
const projectIdSchema = z.string().trim().min(1).max(36).optional().describe("The ID of the project.");
const environmentSchema = z.string().trim().min(1).max(64).describe("The slug of the environment.");
const secretPathSchema = z
  .string()
  .trim()
  .min(1)
  .max(1000)
  .transform(removeTrailingSlash)
  .describe("The folder path of the secret.");
const keySchema = SecretNameSchema.describe("The secret key.");
const operationSchema = z
  .nativeEnum(PendingSecretChangeOperation)
  .describe("'set' creates or updates the secret, 'delete' removes it.");
const valueSchema = z.string().max(MAX_VALUE_LENGTH).describe("The new secret value. Required for 'set'.");
const repositorySchema = z
  .string()
  .trim()
  .max(140)
  .regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/, "Repository must look like 'owner/name'.")
  // "." and ".." are not GitHub names, and would walk the GitHub API path when the repository is put in a URL.
  .refine(
    (repository) => repository.split("/").every((part) => !/^\.+$/.test(part)),
    "Repository must look like 'owner/name'."
  )
  .describe("The GitHub repository, as 'owner/name'.");
const prNumberSchema = z.number().int().positive().max(2_147_483_647).describe("The pull request number.");

const PendingChangeSchema = z.object({
  id: z.string().uuid(),
  environment: z.string(),
  secretPath: z.string(),
  key: z.string(),
  operation: z.nativeEnum(PendingSecretChangeOperation),
  value: z.string().optional(),
  repository: z.string(),
  prNumber: z.number(),
  createdAt: z.date(),
  updatedAt: z.date()
});

// Fork-only router, registered as its own plugin so upstream's registerApiRoutes stays untouched.
export const registerPendingSecretChangeRouter = async (
  server: FastifyZodProvider,
  { service }: { service: TPendingSecretChangeServiceFactory }
) => {
  const resolveProjectId = (
    actor: Parameters<typeof service.list>[0]["actor"],
    projectSlug?: string,
    projectId?: string
  ) => server.services.project.extractProjectIdFromSlug({ projectSlug, projectId, actor });

  server.route({
    method: "GET",
    url: "/",
    config: { rateLimit: readLimit },
    schema: {
      hide: false,
      operationId: "listPendingSecretChanges",
      description: `List pending changes in one environment. Returns at most ${MAX_LIST_ROWS}; a larger match is refused with 400, narrow it with secretPath, repository or prNumber.`,
      querystring: z.object({
        projectSlug: projectSlugSchema,
        projectId: projectIdSchema,
        environment: environmentSchema,
        secretPath: secretPathSchema.optional(),
        repository: repositorySchema.optional(),
        prNumber: z.coerce.number().int().positive().max(2_147_483_647).optional().describe("The pull request number."),
        includeValues: z
          .enum(["true", "false"])
          .default("false")
          .transform((v) => v === "true")
          .describe("Include values the caller may read.")
      }),
      response: { 200: z.object({ pendingChanges: PendingChangeSchema.array() }) }
    },
    onRequest: verifyAuth([AuthMode.JWT, AuthMode.IDENTITY_ACCESS_TOKEN]),
    handler: async (req) => {
      const { projectSlug, projectId, ...filters } = req.query;
      const pendingChanges = await service.list({
        actor: req.actor,
        projectId: await resolveProjectId(req.actor, projectSlug, projectId),
        ...filters
      });
      return { pendingChanges };
    }
  });

  server.route({
    method: "GET",
    url: "/github/:connectionId/pulls",
    config: { rateLimit: readLimit },
    schema: {
      hide: false,
      operationId: "listPendingSecretChangeGitHubPullRequests",
      description:
        "List up to 100 open pull requests of a repository through a GitHub App Connection, most recently updated first.",
      params: z.object({ connectionId: z.string().uuid().describe("The ID of the GitHub App Connection.") }),
      querystring: z.object({ repository: repositorySchema }),
      response: {
        200: z.object({
          pullRequests: z.object({ number: z.number(), title: z.string(), author: z.string().nullable() }).array()
        })
      }
    },
    onRequest: verifyAuth([AuthMode.JWT, AuthMode.IDENTITY_ACCESS_TOKEN]),
    handler: async (req) => {
      const pullRequests = await service.listGitHubPullRequests(
        { actor: req.actor, connectionId: req.params.connectionId, repository: req.query.repository },
        {
          appConnectionService: server.services.appConnection,
          gatewayV2Service: server.services.gatewayV2,
          gatewayPoolService: server.services.gatewayPool,
          kmsDataKeyService: server.services.kmsDataKeyService,
          instanceConfigService: server.services.instanceConfigService
        }
      );
      return { pullRequests };
    }
  });

  server.route({
    method: "POST",
    url: "/",
    config: { rateLimit: writeLimit },
    schema: {
      hide: false,
      operationId: "createPendingSecretChange",
      body: z.object({
        projectSlug: projectSlugSchema,
        projectId: projectIdSchema,
        environment: environmentSchema,
        secretPath: secretPathSchema,
        key: keySchema,
        operation: operationSchema,
        value: valueSchema.optional(),
        repository: repositorySchema,
        prNumber: prNumberSchema
      }),
      response: { 200: z.object({ pendingChange: PendingChangeSchema }) }
    },
    onRequest: verifyAuth([AuthMode.JWT, AuthMode.IDENTITY_ACCESS_TOKEN]),
    handler: async (req) => {
      const { projectSlug, projectId, ...body } = req.body;
      const pendingChange = await service.create(
        {
          actor: req.actor,
          projectId: await resolveProjectId(req.actor, projectSlug, projectId),
          ...body
        },
        { secretChangePolicyService: server.services.secretChangePolicy }
      );
      return { pendingChange };
    }
  });

  server.route({
    method: "PATCH",
    url: "/:id",
    config: { rateLimit: writeLimit },
    schema: {
      hide: false,
      operationId: "updatePendingSecretChange",
      params: z.object({ id: z.string().uuid().describe("The ID of the pending change.") }),
      body: z.object({
        operation: operationSchema.optional(),
        value: valueSchema.optional()
      }),
      response: { 200: z.object({ pendingChange: PendingChangeSchema }) }
    },
    onRequest: verifyAuth([AuthMode.JWT, AuthMode.IDENTITY_ACCESS_TOKEN]),
    handler: async (req) => {
      const pendingChange = await service.update({ actor: req.actor, id: req.params.id, ...req.body });
      return { pendingChange };
    }
  });

  server.route({
    method: "DELETE",
    url: "/:id",
    config: { rateLimit: writeLimit },
    schema: {
      hide: false,
      operationId: "deletePendingSecretChange",
      params: z.object({ id: z.string().uuid().describe("The ID of the pending change.") }),
      response: { 200: z.object({ pendingChange: PendingChangeSchema }) }
    },
    onRequest: verifyAuth([AuthMode.JWT, AuthMode.IDENTITY_ACCESS_TOKEN]),
    handler: async (req) => {
      const pendingChange = await service.remove({ actor: req.actor, id: req.params.id });
      return { pendingChange };
    }
  });

  // RPC-style on purpose: applying is one atomic action over many pending changes, not a per-resource update.
  server.route({
    method: "POST",
    url: "/apply",
    config: { rateLimit: writeLimit },
    schema: {
      hide: false,
      operationId: "applyPendingSecretChanges",
      body: z.object({
        ids: z
          .string()
          .uuid()
          .array()
          .min(1)
          .max(MAX_APPLY_IDS)
          .describe(`The pending changes to apply, at most ${MAX_APPLY_IDS}.`)
      }),
      response: { 200: z.object({ applied: z.number() }) }
    },
    onRequest: verifyAuth([AuthMode.JWT, AuthMode.IDENTITY_ACCESS_TOKEN]),
    handler: async (req) => {
      const { applied, groups } = await service.apply(
        { actor: req.actor, ids: req.body.ids },
        {
          actorContextService: server.services.actorContextService,
          secretChangePolicyService: server.services.secretChangePolicy
        }
      );

      // The apply is committed by now, so a failed audit log is logged instead of failing the response.
      const auditResults = await Promise.allSettled(
        groups.flatMap(({ projectId, environment, secretPath, created, updated, deleted }) => [
          ...(created.length
            ? [
                server.services.auditLog.createAuditLog({
                  projectId,
                  ...req.auditLogInfo,
                  event: { type: EventType.CREATE_SECRETS, metadata: { environment, secretPath, secrets: created } }
                })
              ]
            : []),
          ...(updated.length
            ? [
                server.services.auditLog.createAuditLog({
                  projectId,
                  ...req.auditLogInfo,
                  event: { type: EventType.UPDATE_SECRETS, metadata: { environment, secretPath, secrets: updated } }
                })
              ]
            : []),
          ...(deleted.length
            ? [
                server.services.auditLog.createAuditLog({
                  projectId,
                  ...req.auditLogInfo,
                  event: { type: EventType.DELETE_SECRETS, metadata: { environment, secretPath, secrets: deleted } }
                })
              ]
            : [])
        ])
      );
      auditResults.forEach((result) => {
        if (result.status === "rejected")
          logger.error(result.reason, "pending-secret-change: failed to write audit log after apply");
      });

      return { applied };
    }
  });
};
