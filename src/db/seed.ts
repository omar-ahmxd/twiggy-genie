import { getTableColumns, sql } from "drizzle-orm";
import type { PgTable } from "drizzle-orm/pg-core";
import type { Db } from "./client";
import type { Dataset } from "./dataset";
import { dishes, restaurants } from "./schema";

const BATCH = 500; // stays far below Postgres's 65,535 bound parameters per statement

/** For an upsert: overwrite every column except the id with the incoming value. */
function overwriteAll(table: PgTable) {
  return Object.fromEntries(
    Object.entries(getTableColumns(table))
      .filter(([key]) => key !== "id")
      .map(([key, column]) => [key, sql`excluded.${sql.identifier(column.name)}`]),
  );
}

/** Safe to re-run: rows are upserted by their dataset id, so carts and orders stay valid. */
export async function seed(db: Db, data: Dataset) {
  await db.transaction(async (tx) => {
    await tx.insert(restaurants).values(data.restaurants)
      .onConflictDoUpdate({ target: restaurants.id, set: overwriteAll(restaurants) });
    for (let i = 0; i < data.dishes.length; i += BATCH) {
      await tx.insert(dishes).values(data.dishes.slice(i, i + BATCH))
        .onConflictDoUpdate({ target: dishes.id, set: overwriteAll(dishes) });
    }
  });
}
