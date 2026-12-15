import { Link } from "@tanstack/react-router";
import { ChevronRightIcon, GitPullRequestIcon } from "lucide-react";

import { useGetPendingSecretChanges } from "@app/bttr/pending-secret-changes/hooks";
import { Alert, AlertTitle } from "@app/components/v3";
import { useOrganization, useProject } from "@app/context";
import { ProjectVersion } from "@app/hooks/api/projects/types";

const MAX_KEYS = 5;

type Props = {
  // Only set when the overview shows a single environment.
  environment?: string;
  secretPath: string;
};

export const PendingChangesBanner = ({ environment, secretPath }: Props) => {
  const { currentOrg } = useOrganization();
  const { currentProject, projectId } = useProject();
  const isEnabled = Boolean(environment) && currentProject.version === ProjectVersion.V3;

  const { data: pendingChanges } = useGetPendingSecretChanges(
    { projectId, environment: environment ?? "", secretPath, includeValues: false },
    { enabled: isEnabled }
  );

  if (!isEnabled || !pendingChanges?.length) return null;

  // One key can be staged by several pull requests.
  const keys = [...new Set(pendingChanges.map(({ key }) => key))];
  const count = pendingChanges.length;

  return (
    <Alert variant="info" className="mb-3 py-1.5">
      <AlertTitle className="flex items-center gap-3">
        <GitPullRequestIcon className="size-4 shrink-0 text-info" />
        <span className="min-w-0 truncate">
          {count} pending change{count === 1 ? "" : "s"} in this folder:{" "}
          <span className="font-mono">{keys.slice(0, MAX_KEYS).join(", ")}</span>
          {keys.length > MAX_KEYS && ` +${keys.length - MAX_KEYS} more`}
        </span>
        <Link
          to="/organizations/$orgId/projects/secret-management/$projectId/pending-changes"
          params={{ orgId: currentOrg.id, projectId }}
          search={{ environment, secretPath }}
          className="ml-auto flex shrink-0 items-center gap-1 text-xs underline underline-offset-2"
        >
          View pending changes
          <ChevronRightIcon className="mt-px size-4" />
        </Link>
      </AlertTitle>
    </Alert>
  );
};
