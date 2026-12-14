import { ProjectPermissionSecretActions } from "@app/domains/platform/projects/ce/module";
import { BadRequestError } from "@app/lib/errors";

import { PendingSecretChangeOperation } from "./pending-secret-change-types";

type TPendingRow = {
  id: string;
  projectId: string;
  environment: string;
  secretPath: string;
  key: string;
  operation: string;
  updatedAt: Date;
};

export const assertValueMatchesOperation = (operation: string, hasValue: boolean) => {
  if (operation === PendingSecretChangeOperation.Set && !hasValue)
    throw new BadRequestError({ message: "A pending change with operation 'set' needs a value." });
  if (operation === PendingSecretChangeOperation.Delete && hasValue)
    throw new BadRequestError({ message: "A pending change with operation 'delete' cannot have a value." });
};

// Groups rows per folder. When several pull requests change the same key, the most recently updated change wins,
// the same order the CI client uses to overlay pending changes on the .env it writes.
export const groupPendingChanges = <T extends TPendingRow>(rows: T[]) => {
  const groups = new Map<
    string,
    { projectId: string; environment: string; secretPath: string; latestByKey: Map<string, T> }
  >();

  for (const row of rows) {
    const groupKey = JSON.stringify([row.projectId, row.environment, row.secretPath]);
    let group = groups.get(groupKey);
    if (!group) {
      group = {
        projectId: row.projectId,
        environment: row.environment,
        secretPath: row.secretPath,
        latestByKey: new Map()
      };
      groups.set(groupKey, group);
    }

    const current = group.latestByKey.get(row.key);
    if (!current || current.updatedAt.getTime() <= row.updatedAt.getTime()) group.latestByKey.set(row.key, row);
  }

  return [...groups.values()].map(({ latestByKey, ...folder }) => {
    const latest = [...latestByKey.values()];
    return {
      ...folder,
      sets: latest.filter((row) => row.operation === PendingSecretChangeOperation.Set),
      deletes: latest.filter((row) => row.operation === PendingSecretChangeOperation.Delete)
    };
  });
};

export const MAX_GITHUB_PULL_REQUESTS = 100;

export type TGitHubPullRequest = {
  number: number;
  title: string;
  updated_at: string;
  user: { login: string } | null;
};

export const toOpenPullRequests = (pulls: TGitHubPullRequest[]) =>
  [...pulls]
    .sort((a, b) => Date.parse(b.updated_at) - Date.parse(a.updated_at))
    .slice(0, MAX_GITHUB_PULL_REQUESTS)
    .map((pull) => ({
      number: pull.number,
      title: pull.title,
      author: pull.user?.login ?? null
    }));

// The secret action the stager of a change needs at apply time: the one the bridge checks for that write.
export const stagerAction = (operation: string, exists: boolean) => {
  if (operation === PendingSecretChangeOperation.Delete) return ProjectPermissionSecretActions.Delete;
  return exists ? ProjectPermissionSecretActions.Edit : ProjectPermissionSecretActions.Create;
};

type TStagedRow = { createdByActorType: string; createdByActorId?: string | null };

// Groups rows by who last staged them, so each group is written with that actor's permissions.
export const groupByStager = <T extends TStagedRow>(rows: T[]) => {
  const groups = new Map<string, { actorType: string; actorId: string | null; rows: T[] }>();
  for (const row of rows) {
    const actorId = row.createdByActorId ?? null;
    const groupKey = `${row.createdByActorType}:${actorId}`;
    const group = groups.get(groupKey) ?? { actorType: row.createdByActorType, actorId, rows: [] };
    group.rows.push(row);
    groups.set(groupKey, group);
  }
  return [...groups.values()];
};
