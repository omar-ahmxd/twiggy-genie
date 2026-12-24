import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { McpAccess } from "@/components/mcp-access";
import { ProfileForm } from "@/components/profile-form";
import { visitor } from "@/components/visitor";

export const metadata: Metadata = { title: "Your profile" };

export default function ProfilePage() {
  return (
    <div className="mx-auto w-full max-w-5xl px-4 py-8">
      <h1 className="title mb-6 text-3xl">Your profile</h1>
      <Suspense fallback={<Loading />}>
        <Profile />
      </Suspense>
    </div>
  );
}

const Loading = () => (
  <>
    <p role="status" className="text-steel-600">Loading your profile</p>
    <noscript>This page needs JavaScript. If your session has ended, <a href="/login" className="font-semibold text-leaf-800 underline">log in again</a>.</noscript>
  </>
);

async function Profile() {
  const user = await visitor();
  if (!user) redirect("/login");
  return (
    <div className="grid items-start gap-10 lg:grid-cols-2">
      <ProfileForm user={user} />
      <McpAccess />
    </div>
  );
}
