import { useEffect, useMemo, useState } from "react";
import { Controller, useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { Link } from "@tanstack/react-router";
import { EyeIcon, EyeOffIcon } from "lucide-react";
import { z } from "zod";

import {
  PendingSecretChangeOperation,
  TPendingSecretChange,
  TPendingSecretChangeGitHubPullRequest,
  useCreatePendingSecretChange,
  useGetPendingSecretChanges,
  useListPendingSecretChangeGitHubPullRequests,
  useUpdatePendingSecretChange
} from "@app/bttr/pending-secret-changes/hooks";
import { createNotification } from "@app/components/notifications";
import {
  Button,
  Combobox,
  DiscardChangesAlertDialog,
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
  IconButton,
  Input,
  SecretInput,
  SecretPathInput,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle
} from "@app/components/v3";
import { useOrganization, useProject } from "@app/context";
import { useDebounce, useDiscardChangesGuard, useLocalStorageState } from "@app/hooks";
import { AppConnection, useListAvailableAppConnections } from "@app/hooks/api/appConnections";
import { useGitHubConnectionListRepositories } from "@app/hooks/api/appConnections/github";
import { useGetProjectSecrets } from "@app/hooks/api/secrets";
import { IntegrationsListPageTabs } from "@app/types/integrations";

// Mirrors the limits of backend/src/server/routes/v1/pending-secret-change-router.ts.
const formSchema = z.object({
  environment: z.string().min(1, "Select an environment"),
  secretPath: z
    .string()
    .trim()
    .max(1000, "Secret path must be 1000 or fewer characters")
    .startsWith("/", "Secret path must start with /"),
  key: z
    .string()
    .trim()
    .min(1, "Enter a secret key")
    .refine((key) => [...key].length <= 500, "Secret key must be 500 or fewer characters")
    .refine(
      (key) => !key.includes(":") && !key.includes("/"),
      "Secret key cannot contain a colon or forward slash"
    ),
  operation: z.nativeEnum(PendingSecretChangeOperation),
  value: z.string().max(65_536, "Value must be 65536 or fewer characters").optional(),
  repository: z
    .string()
    .trim()
    .max(140, "Repository must be 140 or fewer characters")
    .regex(/^[\w.-]+\/[\w.-]+$/, "Use the owner/name format, for example acme/api"),
  prNumber: z
    .string()
    .trim()
    .regex(/^[1-9]\d*$/, "Enter a pull request number")
    .refine((prNumber) => Number(prNumber) <= 2_147_483_647, "Enter a valid pull request number")
});

// A set needs a value, except on edit of a set whose stored value is hidden: then empty keeps it.
const getFormSchema = (canKeepValue: boolean) =>
  formSchema.superRefine((data, ctx) => {
    if (data.operation === PendingSecretChangeOperation.Set && !canKeepValue && !data.value) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["value"], message: "Enter a value" });
    }
  });

type TFormData = z.infer<typeof formSchema>;

const isValidField = (field: "key" | "repository" | "prNumber", input: string) =>
  formSchema.shape[field].safeParse(input).success;

const formatPullRequest = ({
  number,
  title
}: Pick<TPendingSecretChangeGitHubPullRequest, "number" | "title">) =>
  title ? `#${number} ${title}` : `#${number}`;

const typedValueLabels = (label: string) => ({
  formatLabel: (input: string) => `Use ${label} "${input.trim()}"`,
  emptyLabel: `Type a ${label}`
});

export type TPendingSecretChangePrefill = Partial<
  Pick<TFormData, "environment" | "secretPath" | "key" | "repository" | "prNumber">
>;

type FormProps = {
  pendingChange?: TPendingSecretChange;
  prefill?: TPendingSecretChangePrefill;
  onDirtyChange: (isDirty: boolean) => void;
  onCancel: () => void;
  onComplete: () => void;
  onEditExisting?: (pendingChange: TPendingSecretChange) => void;
  createPendingChange: ReturnType<typeof useCreatePendingSecretChange>;
  updatePendingChange: ReturnType<typeof useUpdatePendingSecretChange>;
};

const PendingSecretChangeForm = ({
  pendingChange,
  prefill,
  onDirtyChange,
  onCancel,
  onComplete,
  onEditExisting,
  createPendingChange,
  updatePendingChange
}: FormProps) => {
  const { currentProject, projectId } = useProject();
  const isEdit = Boolean(pendingChange);
  const canKeepValue = pendingChange?.operation === PendingSecretChangeOperation.Set;
  // Without access to the stored value it stays out of the form, and an empty value keeps it.
  const isStoredValueHidden = canKeepValue && pendingChange?.value === undefined;
  const [isValueVisible, setIsValueVisible] = useState(false);

  const { currentOrg } = useOrganization();

  const {
    control,
    register,
    handleSubmit,
    watch,
    setValue,
    formState: { errors, isSubmitting, isDirty }
  } = useForm<TFormData>({
    resolver: zodResolver(getFormSchema(isStoredValueHidden)),
    defaultValues: pendingChange
      ? {
          environment: pendingChange.environment,
          secretPath: pendingChange.secretPath,
          key: pendingChange.key,
          operation: pendingChange.operation,
          value: pendingChange.value ?? "",
          repository: pendingChange.repository,
          prNumber: String(pendingChange.prNumber)
        }
      : {
          environment:
            currentProject.environments.find(({ slug }) => slug === prefill?.environment)?.slug ??
            currentProject.environments[0]?.slug ??
            "",
          secretPath: prefill?.secretPath ?? "/",
          key: prefill?.key ?? "",
          operation: PendingSecretChangeOperation.Set,
          value: "",
          repository: prefill?.repository ?? "",
          prNumber: prefill?.prNumber ?? ""
        }
  });

  useEffect(() => {
    onDirtyChange(isDirty);
  }, [isDirty, onDirtyChange]);

  const environment = watch("environment");
  const operation = watch("operation");
  const repository = watch("repository");
  const typedKey = watch("key").trim();
  const prNumber = watch("prNumber");
  const [debouncedSecretPath] = useDebounce(watch("secretPath"), 300);

  // Keys only: viewSecretValue false makes the API leave every value out.
  const {
    data: secrets = [],
    isFetching: isFetchingKeys,
    isError: isKeysError
  } = useGetProjectSecrets({
    projectId,
    environment,
    secretPath: debouncedSecretPath,
    viewSecretValue: false,
    options: { enabled: !isEdit && debouncedSecretPath.startsWith("/") }
  });
  const secretKeys = useMemo(() => [...new Set(secrets.map(({ key }) => key))], [secrets]);

  const { data: pathChanges = [] } = useGetPendingSecretChanges(
    { projectId, environment, secretPath: debouncedSecretPath, includeValues: false },
    { enabled: !isEdit && debouncedSecretPath.startsWith("/") }
  );
  const sameKeyChanges = pathChanges.filter((change) => typedKey && change.key === typedKey);
  // GitHub repository names are case-insensitive.
  const duplicate = sameKeyChanges.find(
    (change) =>
      change.repository.toLowerCase() === repository.toLowerCase() &&
      String(change.prNumber) === prNumber
  );
  const otherPullRequests = sameKeyChanges.filter((change) => change !== duplicate);

  const { data: connections = [], isPending: isConnectionsPending } =
    useListAvailableAppConnections(AppConnection.GitHub, projectId, { enabled: !isEdit });
  const [storedConnectionId, setStoredConnectionId] = useLocalStorageState(
    `pending-secret-changes:github-connection:${projectId}`,
    ""
  );
  const connectionId = (connections.find(({ id }) => id === storedConnectionId) ?? connections[0])
    ?.id;
  const isGitHubPicker = !isEdit && Boolean(connectionId);

  const {
    data: repositories = [],
    isFetching: isFetchingRepositories,
    isError: isRepositoriesError
  } = useGitHubConnectionListRepositories(connectionId ?? "", { enabled: isGitHubPicker });
  const repositoryNames = useMemo(
    () => repositories.map(({ owner, name }) => `${owner.login}/${name}`),
    [repositories]
  );

  const {
    data: pullRequests = [],
    isFetching: isFetchingPullRequests,
    isError: isPullRequestsError
  } = useListPendingSecretChangeGitHubPullRequests(
    { connectionId: connectionId ?? "", repository },
    { enabled: isGitHubPicker && isValidField("repository", repository) }
  );

  const onSubmit = async (data: TFormData) => {
    const value = data.operation === PendingSecretChangeOperation.Set ? data.value : undefined;

    if (pendingChange) {
      const storedValue = canKeepValue ? pendingChange.value : undefined;
      await updatePendingChange.mutateAsync({
        id: pendingChange.id,
        projectId,
        operation: data.operation,
        // An unchanged value is not sent, so the stored one stays.
        value: value === storedValue || (isStoredValueHidden && !value) ? undefined : value
      });
    } else {
      if (duplicate) return;
      await createPendingChange.mutateAsync({
        projectId,
        environment: data.environment,
        secretPath: data.secretPath,
        key: data.key,
        operation: data.operation,
        value,
        repository: data.repository,
        prNumber: Number(data.prNumber)
      });
    }

    createNotification({ type: "success", text: `Pending change for "${data.key}" saved` });
    onComplete();
  };

  return (
    <form onSubmit={handleSubmit(onSubmit)} className="flex h-full min-h-0 flex-col">
      <SheetHeader>
        <SheetTitle>{isEdit ? "Edit Pending Change" : "New Pending Change"}</SheetTitle>
        <SheetDescription>
          Staged for a pull request and applied when that code is deployed.
        </SheetDescription>
      </SheetHeader>
      <div className="flex thin-scrollbar flex-1 flex-col gap-4 overflow-y-auto p-4">
        {/* A link can open this sheet in any project, so name the one the value goes to. */}
        <Field>
          <FieldLabel htmlFor="pending-change-project">Project</FieldLabel>
          <Input id="pending-change-project" value={currentProject.name} readOnly disabled />
        </Field>
        <Controller
          control={control}
          name="environment"
          render={({ field: { onChange, value }, fieldState: { error } }) => (
            <Field>
              <FieldLabel htmlFor="pending-change-environment">Environment</FieldLabel>
              <Select value={value} onValueChange={onChange} disabled={isEdit}>
                <SelectTrigger
                  id="pending-change-environment"
                  className="w-full"
                  aria-invalid={Boolean(error)}
                >
                  <SelectValue placeholder="Select an environment" />
                </SelectTrigger>
                <SelectContent position="popper">
                  {currentProject.environments.map(({ name, slug }) => (
                    <SelectItem value={slug} key={slug}>
                      {name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <FieldError>{error?.message}</FieldError>
            </Field>
          )}
        />
        <Controller
          control={control}
          name="secretPath"
          render={({ field, fieldState: { error } }) => (
            <Field>
              <FieldLabel htmlFor="pending-change-secret-path">Secret Path</FieldLabel>
              <SecretPathInput
                {...field}
                id="pending-change-secret-path"
                environment={environment}
                placeholder="/"
                isError={Boolean(error)}
                disabled={isEdit}
              />
              <FieldError>{error?.message}</FieldError>
            </Field>
          )}
        />
        <Controller
          control={control}
          name="key"
          render={({ field: { value, onChange }, fieldState: { error } }) => (
            <Field>
              <FieldLabel htmlFor="pending-change-key">Key</FieldLabel>
              <Combobox
                id="pending-change-key"
                className="font-mono"
                placeholder="DATABASE_URL"
                options={secretKeys}
                value={value || null}
                onValueChange={(key) => onChange(key ?? "")}
                getOptionValue={(key) => key}
                getOptionLabel={(key) => key}
                isLoading={isFetchingKeys}
                isError={Boolean(error || duplicate)}
                isDisabled={isEdit}
                emptyMessage={
                  isKeysError
                    ? "Couldn't load the keys of this path. Type one instead."
                    : "No matching key. Type one to create it."
                }
                creation={{
                  ...typedValueLabels("new key"),
                  onCreate: (input) => onChange(input.trim()),
                  isValid: (input) => isValidField("key", input)
                }}
              />
              <FieldError>
                {error?.message ??
                  (duplicate &&
                    "A pending change for this key already exists for this pull request")}
              </FieldError>
              {duplicate && onEditExisting && (
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  className="self-start"
                  onClick={() => onEditExisting(duplicate)}
                >
                  Edit Existing Change
                </Button>
              )}
              <FieldDescription className="text-warning">
                {otherPullRequests.length > 0 &&
                  `Also pending for ${otherPullRequests
                    .map((change) => `${change.repository}#${change.prNumber}`)
                    .join(", ")}. The change of the pull request deployed last wins.`}
              </FieldDescription>
            </Field>
          )}
        />
        <Controller
          control={control}
          name="operation"
          render={({ field: { onChange, value } }) => (
            <Field>
              <FieldLabel htmlFor="pending-change-operation">Operation</FieldLabel>
              <Select value={value} onValueChange={onChange}>
                <SelectTrigger id="pending-change-operation" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent position="popper">
                  <SelectItem value={PendingSecretChangeOperation.Set}>Set</SelectItem>
                  <SelectItem value={PendingSecretChangeOperation.Delete}>Delete</SelectItem>
                </SelectContent>
              </Select>
            </Field>
          )}
        />
        {operation === PendingSecretChangeOperation.Set && (
          <Controller
            control={control}
            name="value"
            shouldUnregister
            render={({ field: { value, onChange, onBlur }, fieldState: { error } }) => (
              <Field>
                <div className="flex items-center justify-between">
                  <FieldLabel htmlFor="pending-change-value">Value</FieldLabel>
                  <IconButton
                    variant="ghost"
                    size="xs"
                    aria-label={isValueVisible ? "Hide value" : "Show value"}
                    onClick={() => setIsValueVisible((visible) => !visible)}
                  >
                    {isValueVisible ? <EyeOffIcon /> : <EyeIcon />}
                  </IconButton>
                </div>
                <SecretInput
                  id="pending-change-value"
                  isMultiline
                  maskEachCharacter
                  isVisible={isValueVisible}
                  value={value}
                  onChange={(e) => onChange(e.target.value)}
                  onBlur={onBlur}
                  isError={Boolean(error)}
                  placeholder={
                    isStoredValueHidden ? "Leave empty to keep the current value" : undefined
                  }
                />
                <FieldError>{error?.message}</FieldError>
              </Field>
            )}
          />
        )}
        {isGitHubPicker && connections.length > 1 && (
          <Field>
            <FieldLabel htmlFor="pending-change-connection">GitHub Connection</FieldLabel>
            <Select value={connectionId} onValueChange={setStoredConnectionId}>
              <SelectTrigger id="pending-change-connection" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent position="popper">
                {connections.map(({ id, name }) => (
                  <SelectItem value={id} key={id}>
                    {name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
        )}
        {isGitHubPicker ? (
          <>
            <Controller
              control={control}
              name="repository"
              render={({ field: { value, onChange }, fieldState: { error } }) => (
                <Field>
                  <FieldLabel htmlFor="pending-change-repository">Repository</FieldLabel>
                  <Combobox
                    id="pending-change-repository"
                    className="font-mono"
                    placeholder="owner/name"
                    options={repositoryNames}
                    value={value || null}
                    onValueChange={(next) => {
                      // A pull request number belongs to the repository it was picked for.
                      if ((next ?? "") !== value) setValue("prNumber", "", { shouldDirty: true });
                      onChange(next ?? "");
                    }}
                    getOptionValue={(name) => name}
                    getOptionLabel={(name) => name}
                    isLoading={isFetchingRepositories}
                    isError={Boolean(error)}
                    emptyMessage={
                      isRepositoriesError
                        ? "Couldn't load repositories. Type one instead."
                        : "No matching repository. Type owner/name to use it."
                    }
                    creation={{
                      ...typedValueLabels("repository"),
                      onCreate: (input) => {
                        if (input.trim() !== value) setValue("prNumber", "", { shouldDirty: true });
                        onChange(input.trim());
                      },
                      isValid: (input) => isValidField("repository", input)
                    }}
                  />
                  <FieldError>{error?.message}</FieldError>
                </Field>
              )}
            />
            <Controller
              control={control}
              name="prNumber"
              render={({ field: { value, onChange }, fieldState: { error } }) => (
                <Field>
                  <FieldLabel htmlFor="pending-change-pr-number">Pull Request</FieldLabel>
                  <Combobox
                    id="pending-change-pr-number"
                    placeholder="Select or type a pull request number"
                    options={pullRequests}
                    value={
                      pullRequests.find(({ number }) => String(number) === value) ??
                      (value ? { number: Number(value), title: "", author: null } : null)
                    }
                    onValueChange={(pullRequest) =>
                      onChange(pullRequest ? String(pullRequest.number) : "")
                    }
                    getOptionValue={({ number }) => String(number)}
                    getOptionLabel={formatPullRequest}
                    getOptionKeywords={({ number, author }) => [String(number), author ?? ""]}
                    renderOption={(pullRequest) => (
                      <div className="min-w-0">
                        <p className="truncate">{formatPullRequest(pullRequest)}</p>
                        {pullRequest.author && (
                          <p className="truncate text-xs text-muted">{pullRequest.author}</p>
                        )}
                      </div>
                    )}
                    isLoading={isFetchingPullRequests}
                    isError={Boolean(error)}
                    emptyMessage={
                      isPullRequestsError
                        ? "Couldn't load pull requests of this repository. Type a number instead."
                        : "No matching open pull request. Type a number to use it."
                    }
                    creation={{
                      ...typedValueLabels("pull request"),
                      onCreate: (input) => onChange(input.trim().replace(/^#/, "")),
                      isValid: (input) => isValidField("prNumber", input.trim().replace(/^#/, ""))
                    }}
                  />
                  <FieldError>{error?.message}</FieldError>
                  <FieldDescription>
                    The deploy of this pull request applies the change.
                  </FieldDescription>
                </Field>
              )}
            />
          </>
        ) : (
          <>
            <Field>
              <FieldLabel htmlFor="pending-change-repository">Repository</FieldLabel>
              <Input
                id="pending-change-repository"
                className="font-mono"
                placeholder="owner/name"
                isError={Boolean(errors.repository)}
                disabled={isEdit}
                {...register("repository")}
              />
              <FieldError>{errors.repository?.message}</FieldError>
              {!isEdit && !isConnectionsPending && (
                <FieldDescription>
                  Add a GitHub{" "}
                  <Link
                    to="/organizations/$orgId/projects/secret-management/$projectId/integrations"
                    params={{ orgId: currentOrg.id, projectId }}
                    search={{ selectedTab: IntegrationsListPageTabs.AppConnections }}
                    className="underline underline-offset-4"
                  >
                    App Connection
                  </Link>{" "}
                  to pick repositories and pull requests from a list.
                </FieldDescription>
              )}
            </Field>
            <Field>
              <FieldLabel htmlFor="pending-change-pr-number">Pull Request</FieldLabel>
              <Input
                id="pending-change-pr-number"
                inputMode="numeric"
                placeholder="123"
                isError={Boolean(errors.prNumber)}
                disabled={isEdit}
                {...register("prNumber")}
              />
              <FieldError>{errors.prNumber?.message}</FieldError>
              <FieldDescription>
                The deploy of this pull request applies the change.
              </FieldDescription>
            </Field>
          </>
        )}
      </div>
      <SheetFooter className="justify-end border-t">
        <Button type="button" variant="ghost" onClick={onCancel} isDisabled={isSubmitting}>
          Cancel
        </Button>
        <Button type="submit" variant="project" isPending={isSubmitting}>
          {isEdit ? "Save Changes" : "Create Pending Change"}
        </Button>
      </SheetFooter>
    </form>
  );
};

type Props = {
  isOpen: boolean;
  onOpenChange: (isOpen: boolean) => void;
  pendingChange?: TPendingSecretChange;
  prefill?: TPendingSecretChangePrefill;
  onEditExisting?: (pendingChange: TPendingSecretChange) => void;
};

export const PendingSecretChangeSheet = ({
  isOpen,
  onOpenChange,
  pendingChange,
  prefill,
  onEditExisting
}: Props) => {
  const [isDirty, setIsDirty] = useState(false);
  const close = () => {
    setIsDirty(false);
    onOpenChange(false);
  };
  const { confirmDiscard, isDiscardDialogOpen, requestDiscard, setIsDiscardDialogOpen } =
    useDiscardChangesGuard({ isDirty, onDiscard: close });
  const createPendingChange = useCreatePendingSecretChange();
  const updatePendingChange = useUpdatePendingSecretChange();

  return (
    <>
      <Sheet open={isOpen} onOpenChange={(open) => (open ? onOpenChange(true) : requestDiscard())}>
        <SheetContent
          className="sm:max-w-lg"
          isPending={createPendingChange.isPending || updatePendingChange.isPending}
        >
          <PendingSecretChangeForm
            pendingChange={pendingChange}
            prefill={prefill}
            onDirtyChange={setIsDirty}
            onCancel={requestDiscard}
            onComplete={close}
            onEditExisting={onEditExisting}
            createPendingChange={createPendingChange}
            updatePendingChange={updatePendingChange}
          />
        </SheetContent>
      </Sheet>
      <DiscardChangesAlertDialog
        open={isDiscardDialogOpen}
        onOpenChange={setIsDiscardDialogOpen}
        onDiscard={confirmDiscard}
        title="Discard Changes?"
        description="The pending change you entered will be lost."
      />
    </>
  );
};
