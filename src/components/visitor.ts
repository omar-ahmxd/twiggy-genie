import "server-only";
import { io } from "next/cache";
import { cache } from "react";
import { currentUser, publicUser } from "@/http/api";
import type { Profile } from "./labels";

/** The signed-in user, read once per request. Callers need a Suspense boundary above them. */
export const visitor = cache(async (): Promise<Profile | null> => {
  await io(); // the session check reads the clock, so it must not run while prerendering
  const user = await currentUser();
  return user && publicUser(user);
});
