import { useState } from "react";
import { EyeIcon, EyeOffIcon } from "lucide-react";

import {
  PendingSecretChangeOperation,
  TPendingSecretChange
} from "@app/bttr/pending-secret-changes/hooks";
import {
  CopyButton,
  IconButton,
  SecretInput,
  Tooltip,
  TooltipContent,
  TooltipTrigger
} from "@app/components/v3";

export const PendingValueCell = ({ change }: { change: TPendingSecretChange }) => {
  const [isVisible, setIsVisible] = useState(false);

  if (change.operation === PendingSecretChangeOperation.Delete)
    return <span className="text-muted">-</span>;

  if (change.value === undefined)
    return (
      <Tooltip>
        <TooltipTrigger asChild>
          <EyeOffIcon
            className="size-4 text-secret"
            aria-label="You do not have access to view this value"
          />
        </TooltipTrigger>
        <TooltipContent>You do not have access to view this value.</TooltipContent>
      </Tooltip>
    );

  return (
    <div className="flex items-center gap-1">
      <div className="min-w-0 flex-1">
        <SecretInput
          variant="plain"
          isReadOnly
          readOnly
          value={change.value}
          isVisible={isVisible}
          aria-label={`Pending value of ${change.key}`}
        />
      </div>
      <IconButton
        variant="ghost"
        size="xs"
        aria-label={isVisible ? "Hide value" : "Show value"}
        onClick={() => setIsVisible((visible) => !visible)}
      >
        {isVisible ? <EyeOffIcon /> : <EyeIcon />}
      </IconButton>
      <CopyButton value={change.value} ariaLabel="Copy value" />
    </div>
  );
};
