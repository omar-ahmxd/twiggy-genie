import { migrate } from "drizzle-orm/node-postgres/migrator";
import { createDb } from "../../src/db/client";
import { loadDataset } from "../../src/db/dataset";
import { seed } from "../../src/db/seed";
import { admin, TEMPLATE_URL } from "./db";

/**
 * Builds the seeded template database that test files clone. Every run has its own: with a shared one, a second run on
 * the same machine dropped the template while the first one was cloning it, and a random file of the first run failed.
 */
export default async function setup() {
  const url = new URL(TEMPLATE_URL);
  const name = `run${process.pid}_${Date.now().toString(36)}_test`;
  url.pathname = `/${name}`;
  // A run that was killed could not clean up. Whatever is some hours old belongs to nobody.
  for (const { datname } of await admin("select datname from pg_database")) {
    const made = /^run\d+_([0-9a-z]+)_test/.exec(datname)?.[1];
    if (made && Date.now() - parseInt(made, 36) > 3 * 3_600_000) await admin(`drop database if exists ${datname} with (force)`);
  }
  await admin(`create database ${name} template template0`);
  process.env.TEST_TEMPLATE_URL = url.href; // the workers inherit it
  const { db, close } = createDb(url.href);
  await migrate(db, { migrationsFolder: "drizzle" });
  await seed(db, await loadDataset());
  await close();
  return async () => { await admin(`drop database if exists ${name} with (force)`); };
}
