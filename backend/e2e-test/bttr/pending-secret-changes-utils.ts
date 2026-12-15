import { request } from "e2e-test/testUtils/request";

export type TPendingChange = {
  id: string;
  environment: string;
  secretPath: string;
  key: string;
  operation: "set" | "delete";
  value?: string;
  repository: string;
  prNumber: number;
};

const BASE_URL = "/api/v1/pending-secret-changes";

export const createPendingChange = (dto: {
  authToken: string;
  projectId: string;
  environment: string;
  secretPath: string;
  key: string;
  operation: "set" | "delete";
  value?: string;
  repository: string;
  prNumber: number;
}) => {
  const { authToken, ...body } = dto;
  return request({ method: "POST", url: BASE_URL, headers: { authorization: `Bearer ${authToken}` }, body }, (res) => {
    expect(res.statusCode).toBe(200);
    return res.json<{ pendingChange: TPendingChange }>().pendingChange;
  });
};

export const listPendingChanges = (dto: {
  authToken: string;
  projectId: string;
  environment: string;
  secretPath?: string;
  repository?: string;
  prNumber?: number;
  includeValues?: boolean;
}) => {
  const { authToken, prNumber, includeValues, ...query } = dto;
  return request(
    {
      method: "GET",
      url: BASE_URL,
      headers: { authorization: `Bearer ${authToken}` },
      query: {
        ...query,
        ...(prNumber !== undefined && { prNumber: String(prNumber) }),
        includeValues: String(Boolean(includeValues))
      }
    },
    (res) => {
      expect(res.statusCode).toBe(200);
      return res.json<{ pendingChanges: TPendingChange[] }>().pendingChanges;
    }
  );
};

export const applyPendingChanges = (dto: { authToken: string; ids: string[] }) =>
  request(
    {
      method: "POST",
      url: `${BASE_URL}/apply`,
      headers: { authorization: `Bearer ${dto.authToken}` },
      body: { ids: dto.ids }
    },
    (res) => {
      expect(res.statusCode).toBe(200);
      return res.json<{ applied: number }>().applied;
    }
  );

export const updatePendingChange = (dto: {
  authToken: string;
  id: string;
  operation?: "set" | "delete";
  value?: string;
}) => {
  const { authToken, id, ...body } = dto;
  return request(
    { method: "PATCH", url: `${BASE_URL}/${id}`, headers: { authorization: `Bearer ${authToken}` }, body },
    (res) => {
      expect(res.statusCode).toBe(200);
      return res.json<{ pendingChange: TPendingChange }>().pendingChange;
    }
  );
};

export const deletePendingChange = (dto: { authToken: string; id: string }) =>
  request(
    { method: "DELETE", url: `${BASE_URL}/${dto.id}`, headers: { authorization: `Bearer ${dto.authToken}` } },
    (res) => {
      expect(res.statusCode).toBe(200);
      return res.json<{ pendingChange: TPendingChange }>().pendingChange;
    }
  );

export const listGitHubPullRequests = (dto: { authToken: string; connectionId: string; repository: string }) =>
  request(
    {
      method: "GET",
      url: `${BASE_URL}/github/${dto.connectionId}/pulls`,
      headers: { authorization: `Bearer ${dto.authToken}` },
      query: { repository: dto.repository }
    },
    (res) => {
      expect(res.statusCode).toBe(200);
      return res.json<{ pullRequests: { number: number; title: string; author: string | null }[] }>().pullRequests;
    }
  );

export const setIdentityProjectRole = async (dto: {
  authToken: string;
  projectId: string;
  identityId: string;
  role: string;
}) => {
  const res = await testServer.inject({
    method: "PATCH",
    url: `/api/v1/projects/${dto.projectId}/memberships/identities/${dto.identityId}`,
    headers: { authorization: `Bearer ${dto.authToken}` },
    body: { roles: [{ role: dto.role }] }
  });
  expect(res.statusCode).toBe(200);
};

export const removeIdentityFromProject = async (dto: { authToken: string; projectId: string; identityId: string }) => {
  const res = await testServer.inject({
    method: "DELETE",
    url: `/api/v1/projects/${dto.projectId}/memberships/identities/${dto.identityId}`,
    headers: { authorization: `Bearer ${dto.authToken}` }
  });
  expect(res.statusCode).toBe(200);
};
