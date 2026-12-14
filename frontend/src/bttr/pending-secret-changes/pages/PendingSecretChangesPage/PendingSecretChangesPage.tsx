import { useNavigate, useSearch } from "@tanstack/react-router";
import axios from "axios";
import { format } from "date-fns";
import { GitPullRequestIcon, MoreHorizontal, PencilIcon, Plus, Trash2, XIcon } from "lucide-react";

import { PendingSecretChangeSheet } from "@app/bttr/pending-secret-changes/components/PendingSecretChangeSheet";
import { PendingValueCell } from "@app/bttr/pending-secret-changes/components/PendingValueCell";
import {
  PendingSecretChangeOperation,
  TPendingSecretChange,
  useDeletePendingSecretChange,
  useGetPendingSecretChanges
} from "@app/bttr/pending-secret-changes/hooks";
import { createNotification } from "@app/components/notifications";
import { PageTitle } from "@app/components/PageTitle";
import {
  Badge,
  Button,
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  ConfirmationAlertDialog,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
  IconButton,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow
} from "@app/components/v3";
import { Skeleton } from "@app/components/v3/generic/Skeleton";
import { PageHeader } from "@app/components/v3/platform";
import { useOrganization, useProject } from "@app/context";
import { ProjectType } from "@app/hooks/api/projects/types";
import { usePopUp } from "@app/hooks/usePopUp";

const ROUTE_ID =
  "/_authenticate/_inject-org-details/_org-layout/organizations/$orgId/projects/secret-management/$projectId/_secret-manager-layout/pending-changes";

const githubLinkClassName = "font-mono underline-offset-4 hover:underline";

export const PendingSecretChangesPage = () => {
  const navigate = useNavigate();
  const { currentOrg } = useOrganization();
  const { currentProject, projectId } = useProject();
  const search = useSearch({ from: ROUTE_ID });

  const environment =
    currentProject.environments.find(({ slug }) => slug === search.environment)?.slug ??
    currentProject.environments[0]?.slug ??
    "";
  const {
    data: pendingChanges = [],
    isPending,
    isError,
    error
  } = useGetPendingSecretChanges({
    projectId,
    environment,
    secretPath: search.secretPath,
    // The API leaves out values the caller may not read.
    includeValues: true
  });
  // A project without environments disables the query, which then stays pending.
  const isLoadingChanges = Boolean(environment) && isPending;
  const isLoaded = !environment || (!isPending && !isError);
  const deletePendingChange = useDeletePendingSecretChange();

  const { popUp, handlePopUpOpen, handlePopUpClose } = usePopUp(["edit", "delete"] as const);
  const editing = popUp.edit.data as TPendingSecretChange | undefined;
  const deleting = popUp.delete.data as TPendingSecretChange | undefined;

  const updateSearch = (next: typeof search) =>
    navigate({
      to: "/organizations/$orgId/projects/secret-management/$projectId/pending-changes",
      params: { orgId: currentOrg.id, projectId },
      search: next,
      replace: true
    });

  const handleDelete = async () => {
    if (!deleting) return;
    await deletePendingChange.mutateAsync({ id: deleting.id, projectId });
    createNotification({ type: "success", text: `Pending change for "${deleting.key}" deleted` });
    handlePopUpClose("delete");
  };

  return (
    <>
      <PageTitle title="Pending Changes" />
      <div className="mx-auto mb-6 w-full max-w-8xl">
        <PageHeader
          scope={ProjectType.SecretManager}
          title="Pending Changes"
          description="Secret changes staged for a pull request, applied when its code is deployed."
        />
        <Card>
          <CardHeader>
            <CardTitle>Pending Changes</CardTitle>
            <CardDescription>
              Pending changes are not visible to secret reads until the deploy applies them.
            </CardDescription>
            <CardAction>
              <Button variant="project" onClick={() => updateSearch({ ...search, create: true })}>
                <Plus />
                New Pending Change
              </Button>
            </CardAction>
          </CardHeader>
          <CardContent className="flex items-center gap-2">
            <Select
              value={environment}
              onValueChange={(slug) =>
                updateSearch({ environment: slug, secretPath: search.secretPath })
              }
            >
              <SelectTrigger aria-label="Environment" className="w-56">
                <SelectValue placeholder="Select an environment" />
              </SelectTrigger>
              <SelectContent position="popper" sideOffset={4}>
                {currentProject.environments.map(({ name, slug }) => (
                  <SelectItem key={slug} value={slug}>
                    {name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {search.secretPath && (
              <Button
                variant="outline"
                size="md"
                className="font-mono"
                aria-label={`Clear secret path filter ${search.secretPath}`}
                onClick={() => updateSearch({ environment: search.environment })}
              >
                {search.secretPath}
                <XIcon />
              </Button>
            )}
          </CardContent>

          {isLoadingChanges && (
            <CardContent>
              <div className="flex flex-col gap-3">
                <Skeleton className="h-10 w-full rounded-md" />
                <Skeleton className="h-10 w-full rounded-md" />
              </div>
            </CardContent>
          )}

          {isError && (
            <CardContent>
              <Empty className="border">
                <EmptyHeader>
                  <EmptyTitle>Could not load pending changes</EmptyTitle>
                  <EmptyDescription>
                    {(axios.isAxiosError(error) &&
                      (error.response?.data as { message?: string })?.message) ||
                      "Try again in a moment."}
                  </EmptyDescription>
                </EmptyHeader>
              </Empty>
            </CardContent>
          )}

          {isLoaded && pendingChanges.length === 0 && (
            <CardContent>
              <Empty className="border">
                <EmptyHeader>
                  <EmptyTitle>
                    No pending changes in this {search.secretPath ? "folder" : "environment"}
                  </EmptyTitle>
                  <EmptyDescription>
                    Add a pending change to stage a secret for a pull request.
                  </EmptyDescription>
                </EmptyHeader>
              </Empty>
            </CardContent>
          )}

          {isLoaded && pendingChanges.length > 0 && (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Key</TableHead>
                  <TableHead>Operation</TableHead>
                  <TableHead>Value</TableHead>
                  <TableHead>Secret Path</TableHead>
                  <TableHead>Repository</TableHead>
                  <TableHead>Pull Request</TableHead>
                  <TableHead>Updated</TableHead>
                  <TableHead variant="action" />
                </TableRow>
              </TableHeader>
              <TableBody>
                {pendingChanges.map((change) => (
                  <TableRow key={change.id}>
                    <TableCell className="font-mono">{change.key}</TableCell>
                    <TableCell>
                      <Badge
                        variant={
                          change.operation === PendingSecretChangeOperation.Delete
                            ? "danger"
                            : "info"
                        }
                      >
                        {change.operation === PendingSecretChangeOperation.Delete
                          ? "Delete"
                          : "Set"}
                      </Badge>
                    </TableCell>
                    <TableCell className="max-w-64">
                      <PendingValueCell change={change} />
                    </TableCell>
                    <TableCell className="font-mono">{change.secretPath}</TableCell>
                    <TableCell className="font-mono">{change.repository}</TableCell>
                    <TableCell>
                      <a
                        href={`https://github.com/${change.repository}/pull/${change.prNumber}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className={`inline-flex items-center gap-1 ${githubLinkClassName}`}
                      >
                        <GitPullRequestIcon className="size-3.5" />#{change.prNumber}
                      </a>
                    </TableCell>
                    <TableCell className="font-mono text-xs text-accent">
                      {format(new Date(change.updatedAt), "yyyy-MM-dd HH:mm")}
                    </TableCell>
                    <TableCell variant="action">
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <IconButton
                            variant="ghost"
                            size="xs"
                            aria-label="Pending change actions"
                            className="text-muted"
                          >
                            <MoreHorizontal className="size-4" />
                          </IconButton>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end" sideOffset={4}>
                          <DropdownMenuItem onClick={() => handlePopUpOpen("edit", change)}>
                            <PencilIcon />
                            Edit
                          </DropdownMenuItem>
                          <DropdownMenuItem
                            variant="danger"
                            onClick={() => handlePopUpOpen("delete", change)}
                          >
                            <Trash2 />
                            Delete
                          </DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </Card>
      </div>

      <PendingSecretChangeSheet
        isOpen={Boolean(search.create)}
        onOpenChange={(open) => {
          if (!open)
            updateSearch({ environment: search.environment, secretPath: search.secretPath });
        }}
        prefill={{
          environment: search.environment,
          secretPath: search.secretPath,
          key: search.key,
          repository: search.repository,
          prNumber: search.prNumber ? String(search.prNumber) : undefined
        }}
        onEditExisting={(change) => {
          updateSearch({ environment: search.environment, secretPath: search.secretPath });
          // The form lists without values; take the row with its value from the page list.
          handlePopUpOpen("edit", pendingChanges.find(({ id }) => id === change.id) ?? change);
        }}
      />
      <PendingSecretChangeSheet
        isOpen={popUp.edit.isOpen}
        onOpenChange={(open) => {
          if (!open) handlePopUpClose("edit");
        }}
        pendingChange={editing}
      />
      <ConfirmationAlertDialog
        isOpen={popUp.delete.isOpen}
        onOpenChange={(open) => {
          if (!open) handlePopUpClose("delete");
        }}
        title={`Delete Pending Change "${deleting?.key ?? ""}"`}
        description="The deploy of this pull request will no longer apply it. This cannot be undone."
        confirmKey={deleting?.key ?? ""}
        isPending={deletePendingChange.isPending}
        onConfirm={handleDelete}
      />
    </>
  );
};
