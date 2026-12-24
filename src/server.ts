import { createAuth } from "./auth/service";
import { createCommerce } from "./commerce/service";
import { createDb } from "./db/client";
import { createLimiter } from "./http/limiter";
import { settings } from "./settings";

export { MissingSettingError } from "./settings";

function create() {
  const { DATABASE_URL, CONFIRMATION_SECRET: secret } = settings("DATABASE_URL", "CONFIRMATION_SECRET");
  const { db } = createDb(DATABASE_URL);
  return {
    db,
    auth: createAuth(db),
    commerce: createCommerce({ db, confirmationSecret: secret }),
    limiter: createLimiter(db, secret),
  };
}

// Kept on globalThis so hot reload in development does not open a new pool every time.
const store = globalThis as { twiggyServices?: ReturnType<typeof create> };

/** Created on first use, so `next build` needs no database. */
export const services = () => (store.twiggyServices ??= create());
