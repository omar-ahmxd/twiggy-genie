import { Suspense } from "react";
import { ChatSkeleton } from "@/components/chat/skeleton";
import { Genie } from "@/components/chat/genie";
import { Landing } from "@/components/landing";
import { visitor } from "@/components/visitor";

export default function Home() {
  return (
    <Suspense fallback={<ChatSkeleton />}>
      <GenieOrLanding />
    </Suspense>
  );
}

async function GenieOrLanding() {
  const user = await visitor();
  return user ? <Genie key={user.id} user={user} /> : <Landing />;
}
