export enum PendingSecretChangeOperation {
  Set = "set",
  Delete = "delete"
}

export type TPendingSecretChange = {
  id: string;
  environment: string;
  secretPath: string;
  key: string;
  operation: PendingSecretChangeOperation;
  value?: string;
  repository: string;
  prNumber: number;
  createdAt: string;
  updatedAt: string;
};

export type TListPendingSecretChangesDTO = {
  projectId: string;
  environment: string;
  secretPath?: string;
  repository?: string;
  prNumber?: number;
  includeValues?: boolean;
};

export type TCreatePendingSecretChangeDTO = {
  projectId: string;
  environment: string;
  secretPath: string;
  key: string;
  operation: PendingSecretChangeOperation;
  value?: string;
  repository: string;
  prNumber: number;
};

export type TUpdatePendingSecretChangeDTO = {
  id: string;
  projectId: string;
  operation?: PendingSecretChangeOperation;
  value?: string;
};

export type TDeletePendingSecretChangeDTO = {
  id: string;
  projectId: string;
};

export type TPendingSecretChangeGitHubPullRequest = {
  number: number;
  title: string;
  author: string | null;
};
