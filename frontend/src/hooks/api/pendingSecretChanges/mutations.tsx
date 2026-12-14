import { QueryClient, useMutation, useQueryClient } from "@tanstack/react-query";

import { apiRequest } from "@app/config/request";

import {
  TCreatePendingSecretChangeDTO,
  TDeletePendingSecretChangeDTO,
  TPendingSecretChange,
  TUpdatePendingSecretChangeDTO
} from "./types";

const invalidateProjectPendingChanges = (queryClient: QueryClient, projectId: string) =>
  queryClient.invalidateQueries({
    predicate: ({ queryKey: [params, label] }) =>
      label === "pending-secret-changes" &&
      (params as { projectId?: string } | undefined)?.projectId === projectId
  });

export const useCreatePendingSecretChange = () => {
  const queryClient = useQueryClient();

  return useMutation<TPendingSecretChange, object, TCreatePendingSecretChangeDTO>({
    mutationFn: async (dto) => {
      const { data } = await apiRequest.post<{ pendingChange: TPendingSecretChange }>(
        "/api/v1/pending-secret-changes",
        dto
      );
      return data.pendingChange;
    },
    onSuccess: (_, { projectId }) => invalidateProjectPendingChanges(queryClient, projectId)
  });
};

export const useUpdatePendingSecretChange = () => {
  const queryClient = useQueryClient();

  return useMutation<TPendingSecretChange, object, TUpdatePendingSecretChangeDTO>({
    mutationFn: async ({ id, operation, value }) => {
      const { data } = await apiRequest.patch<{ pendingChange: TPendingSecretChange }>(
        `/api/v1/pending-secret-changes/${id}`,
        { operation, value }
      );
      return data.pendingChange;
    },
    onSuccess: (_, { projectId }) => invalidateProjectPendingChanges(queryClient, projectId)
  });
};

export const useDeletePendingSecretChange = () => {
  const queryClient = useQueryClient();

  return useMutation<TPendingSecretChange, object, TDeletePendingSecretChangeDTO>({
    mutationFn: async ({ id }) => {
      const { data } = await apiRequest.delete<{ pendingChange: TPendingSecretChange }>(
        `/api/v1/pending-secret-changes/${id}`
      );
      return data.pendingChange;
    },
    onSuccess: (_, { projectId }) => invalidateProjectPendingChanges(queryClient, projectId)
  });
};
