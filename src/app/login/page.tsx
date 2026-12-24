import type { Metadata } from "next";
import Link from "next/link";
import { AuthForm } from "@/components/auth-form";
import { DemoProfiles } from "@/components/demo-profiles";
import { GoHomeIfSignedIn } from "@/components/go-home";

export const metadata: Metadata = { title: "Log in" };

export default function LoginPage() {
  return (
    <div className="mx-auto w-full max-w-md px-4 py-10">
      <GoHomeIfSignedIn />
      <h1 className="title mb-6 text-3xl">Log in</h1>
      <AuthForm mode="login" />
      <p className="mt-4">New here? <Link href="/signup" className="font-semibold text-leaf-800 underline">Create an account</Link></p>
      <h2 className="title mt-10 mb-3 text-xl">Or try it without an account</h2>
      <DemoProfiles />
    </div>
  );
}
