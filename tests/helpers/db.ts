import { randomBytes } from "node:crypto";
import { Client } from "pg";
import { createDb } from "../../src/db/client";

/** Set by the global setup for this run. Before that, it only tells which server to use. */
export const TEMPLATE_URL = process.env.TEST_TEMPLATE_URL ?? process.env.TEST_DATABASE_URL ?? "postgres://twiggy:twiggy@127.0.0.1:5455/twiggy_test";
const templateName = new URL(TEMPLATE_URL).pathname.slice(1);
if (!templateName.endsWith("_test")) throw new Error("The test database URL must name a database ending in _test");

export async function admin(statement: string) {
  const url = new URL(TEMPLATE_URL);
  url.pathname = "/postgres";
  const client = new Client({ connectionString: url.href });
  await client.connect();
  try {
    return (await client.query(statement)).rows as Record<string, string>[];
  } finally {
    await client.end();
  }
}

/** A private database for one test file, so files run in parallel without touching each other. */
export async function testDb({ empty = false } = {}) {
  const name = `${templateName}_${randomBytes(6).toString("hex")}`;
  await admin(`create database ${name} template ${empty ? "template0" : templateName}`);
  // Skips waiting for the disk on commit. Isolation and locking behave exactly as usual.
  await admin(`alter database ${name} set synchronous_commit = off`);
  const url = new URL(TEMPLATE_URL);
  url.pathname = `/${name}`;
  const { db, close } = createDb(url.href);
  return {
    db,
    drop: async () => {
      await close();
      await admin(`drop database ${name} with (force)`);
    },
  };
}
