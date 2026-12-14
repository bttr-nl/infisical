import { TActorInput } from "@app/lib/types";

export enum PendingSecretChangeOperation {
  Set = "set",
  Delete = "delete"
}

export type TListPendingSecretChangesDTO = TActorInput & {
  projectId: string;
  environment: string;
  secretPath?: string;
  repository?: string;
  prNumber?: number;
  includeValues: boolean;
};

export type TCreatePendingSecretChangeDTO = TActorInput & {
  projectId: string;
  environment: string;
  secretPath: string;
  key: string;
  operation: PendingSecretChangeOperation;
  value?: string;
  repository: string;
  prNumber: number;
};

export type TUpdatePendingSecretChangeDTO = TActorInput & {
  id: string;
  operation?: PendingSecretChangeOperation;
  value?: string;
};

export type TDeletePendingSecretChangeDTO = TActorInput & { id: string };

export type TApplyPendingSecretChangesDTO = TActorInput & { ids: string[] };

export type TListGitHubPullRequestsDTO = TActorInput & { connectionId: string; repository: string };
