import { redirect } from "next/navigation";
import { Suspense } from "react";
import { visitor } from "./visitor";

/** Login and signup are of no use to someone who is signed in. The page itself stays static. */
export const GoHomeIfSignedIn = () => <Suspense fallback={null}><Check /></Suspense>;

async function Check() {
  if (await visitor()) redirect("/");
  return null;
}
