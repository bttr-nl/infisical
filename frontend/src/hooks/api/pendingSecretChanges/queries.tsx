import { useQuery } from "@tanstack/react-query";

import { apiRequest } from "@app/config/request";

import {
  TListPendingSecretChangesDTO,
  TPendingSecretChange,
  TPendingSecretChangeGitHubPullRequest
} from "./types";

export const pendingSecretChangeKeys = {
  allForProject: (projectId: string) => [{ projectId }, "pending-secret-changes"] as const,
  list: (params: TListPendingSecretChangesDTO) => [params, "pending-secret-changes"] as const,
  githubPullRequests: (connectionId: string, repository: string) =>
    [{ connectionId, repository }, "pending-secret-changes", "github-pull-requests"] as const
};

const fetchPendingSecretChanges = async (params: TListPendingSecretChangesDTO) => {
  const { data } = await apiRequest.get<{ pendingChanges: TPendingSecretChange[] }>(
    "/api/v1/pending-secret-changes",
    { params }
  );

  return data.pendingChanges;
};

export const useGetPendingSecretChanges = (
  params: TListPendingSecretChangesDTO,
  { enabled = true }: { enabled?: boolean } = {}
) =>
  useQuery({
    queryKey: pendingSecretChangeKeys.list(params),
    queryFn: () => fetchPendingSecretChanges(params),
    enabled: Boolean(params.projectId && params.environment) && enabled
  });

export const useListPendingSecretChangeGitHubPullRequests = (
  { connectionId, repository }: { connectionId: string; repository: string },
  { enabled = true }: { enabled?: boolean } = {}
) =>
  useQuery({
    queryKey: pendingSecretChangeKeys.githubPullRequests(connectionId, repository),
    queryFn: async () => {
      const { data } = await apiRequest.get<{
        pullRequests: TPendingSecretChangeGitHubPullRequest[];
      }>(`/api/v1/pending-secret-changes/github/${connectionId}/pulls`, {
        params: { repository }
      });

      return data.pullRequests;
    },
    enabled: Boolean(connectionId && repository) && enabled
  });
