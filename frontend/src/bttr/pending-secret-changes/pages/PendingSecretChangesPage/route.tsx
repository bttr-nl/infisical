import { createFileRoute } from "@tanstack/react-router";
import { zodValidator } from "@tanstack/zod-adapter";
import { z } from "zod";

import { PendingSecretChangesPage } from "./PendingSecretChangesPage";

// The create* params prefill the form; they come from the links in PR comments.
export const PendingSecretChangesPageQueryParams = z.object({
  environment: z.string().optional().catch(undefined),
  create: z.boolean().optional().catch(undefined),
  secretPath: z.string().optional().catch(undefined),
  key: z.string().optional().catch(undefined),
  repository: z.string().optional().catch(undefined),
  prNumber: z.coerce.number().int().positive().optional().catch(undefined)
});

export const Route = createFileRoute(
  "/_authenticate/_inject-org-details/_org-layout/organizations/$orgId/projects/secret-management/$projectId/_secret-manager-layout/pending-changes"
)({
  component: PendingSecretChangesPage,
  validateSearch: zodValidator(PendingSecretChangesPageQueryParams),
  beforeLoad: ({ context }) => {
    return {
      breadcrumbs: [
        ...context.breadcrumbs,
        {
          label: "Pending Changes"
        }
      ]
    };
  }
});
