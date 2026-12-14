import { Knex } from "knex";

import { TableName } from "../schemas";
import { createOnUpdateTrigger, dropOnUpdateTrigger } from "../utils";

// Fork-only table, kept out of the TableName enum so upstream merges stay clean.
const PENDING_SECRET_CHANGES = "pending_secret_changes";

export async function up(knex: Knex): Promise<void> {
  if (!(await knex.schema.hasTable(PENDING_SECRET_CHANGES))) {
    await knex.schema.createTable(PENDING_SECRET_CHANGES, (t) => {
      t.uuid("id", { primaryKey: true }).defaultTo(knex.fn.uuid());
      // The unique and the repository index below both lead with projectId, so they cover this foreign key.
      t.string("projectId", 36).notNullable();
      t.foreign("projectId").references("id").inTable(TableName.Project).onDelete("CASCADE");
      t.string("environment").notNullable();
      t.text("secretPath").notNullable();
      t.text("key").notNullable();
      t.string("operation").notNullable();
      t.binary("encryptedValue");
      t.string("repository").notNullable();
      t.integer("prNumber").notNullable();
      t.string("createdByActorType").notNullable();
      t.string("createdByActorId");
      t.timestamps(true, true, true);
      t.unique(["projectId", "environment", "secretPath", "key", "repository", "prNumber"]);
      // The unique index puts secretPath and key before repository, so it cannot serve the per-PR list lookups.
      t.index(["projectId", "environment", "repository", "prNumber"]);
    });

    await createOnUpdateTrigger(knex, PENDING_SECRET_CHANGES);
  }
}

export async function down(knex: Knex): Promise<void> {
  await dropOnUpdateTrigger(knex, PENDING_SECRET_CHANGES);
  await knex.schema.dropTableIfExists(PENDING_SECRET_CHANGES);
}
