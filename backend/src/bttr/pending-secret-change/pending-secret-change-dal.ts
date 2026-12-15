import { TDbClient } from "@app/db";
import { ormify } from "@app/lib/knex";
import { gitHubAppDALFactory } from "@app/services/github-app/github-app-dal";
import { orgDALFactory } from "@app/services/org/org-dal";
import { userDALFactory } from "@app/services/user/user-dal";

export const PENDING_SECRET_CHANGES_TABLE = "pending_secret_changes";

export type TPendingSecretChangeDALFactory = ReturnType<typeof pendingSecretChangeDALFactory>;

export const pendingSecretChangeDALFactory = (db: TDbClient) => ({
  ...ormify(db, PENDING_SECRET_CHANGES_TABLE),
  // Built here because server/routes/index.ts only hands this module its own DAL; this keeps that upstream file as is.
  gitHubAppDAL: gitHubAppDALFactory(db),
  orgDAL: orgDALFactory(db),
  userDAL: userDALFactory(db)
});
