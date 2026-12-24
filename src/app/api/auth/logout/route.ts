import { endSession, safely } from "@/http/api";

export const POST = safely(async () => {
  await endSession();
  return new Response(null, { status: 204 });
});
