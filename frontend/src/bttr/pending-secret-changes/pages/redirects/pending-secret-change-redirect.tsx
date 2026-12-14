import { createFileRoute, redirect } from "@tanstack/react-router";
import { zodValidator } from "@tanstack/zod-adapter";
import { z } from "zod";

import { createNotification } from "@app/components/notifications";
import { fetchUserWorkspaces } from "@app/hooks/api/projects/queries";
import { ProjectType } from "@app/hooks/api/projects/types";

// Org-less link posted in PR comments: resolves the project by slug in the current organization.
// Signed-out users go through login first; authenticateSession stores this URL and returns to it.
const searchSchema = z.object({
  projectSlug: z.string().catch(""),
  environment: z.string().optional().catch(undefined),
  secretPath: z.string().optional().catch(undefined),
  key: z.string().optional().catch(undefined),
  repository: z.string().optional().catch(undefined),
  prNumber: z.coerce.number().int().positive().optional().catch(undefined)
});

export const Route = createFileRoute(
  "/_authenticate/_inject-org-details/pending-secret-changes/new"
)({
  validateSearch: zodValidator(searchSchema),
  beforeLoad: async ({
    context,
    search
  }: {
    context: { organizationId: string };
    search: z.infer<typeof searchSchema>;
  }) => {
    const { projectSlug, environment, ...prefill } = search;
    const projects = await fetchUserWorkspaces(false, ProjectType.SecretManager);
    const project = projects.find((p) => p.slug === projectSlug);

    if (!project) {
      createNotification({
        type: "error",
        text: `No Secrets Management project "${projectSlug}" in this organization. Switch to the organization that owns it and open the link again.`
      });
      throw redirect({
        to: "/organizations/$orgId/projects",
        params: { orgId: context.organizationId }
      });
    }

    throw redirect({
      to: "/organizations/$orgId/projects/secret-management/$projectId/pending-changes",
      params: { orgId: context.organizationId, projectId: project.id },
      search: {
        ...prefill,
        environment: project.environments.some(({ slug }) => slug === environment)
          ? environment
          : undefined,
        create: true
      },
      replace: true
    });
  }
});
