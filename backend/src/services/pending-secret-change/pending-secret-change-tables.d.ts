import { Knex as KnexOriginal } from "knex";

import {
  TPendingSecretChanges,
  TPendingSecretChangesInsert,
  TPendingSecretChangesUpdate
} from "@app/db/schemas/pending-secret-changes";

// Fork-only table, registered here instead of @types/knex.d.ts so upstream merges stay clean.
declare module "knex/types/tables" {
  interface Tables {
    pending_secret_changes: KnexOriginal.CompositeTableType<
      TPendingSecretChanges,
      TPendingSecretChangesInsert,
      TPendingSecretChangesUpdate
    >;
  }
}
