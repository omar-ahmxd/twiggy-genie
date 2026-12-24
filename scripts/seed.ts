import { migrate } from "drizzle-orm/node-postgres/migrator";
import { createDb } from "../src/db/client";
import { loadDataset } from "../src/db/dataset";
import { seed } from "../src/db/seed";

async function main() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set. Copy .env.example to .env.local.");
  const { db, close } = createDb(url);
  try {
    await migrate(db, { migrationsFolder: "drizzle" });
    const data = await loadDataset();
    await seed(db, data);
    console.log(`Seeded ${data.restaurants.length} restaurants and ${data.dishes.length} dishes.`);
  } finally {
    await close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
