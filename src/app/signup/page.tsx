import type { Metadata } from "next";
import Link from "next/link";
import { AuthForm } from "@/components/auth-form";
import { GoHomeIfSignedIn } from "@/components/go-home";

export const metadata: Metadata = { title: "Sign up" };

export default function SignupPage() {
  return (
    <div className="mx-auto w-full max-w-xl px-4 py-10">
      <GoHomeIfSignedIn />
      <h1 className="title mb-2 text-3xl">Create your account</h1>
      <p className="mb-6 text-steel-600">Genie uses these details on every order, so you never have to repeat them.</p>
      <AuthForm mode="signup" />
      <p className="mt-4">Have an account? <Link href="/login" className="font-semibold text-leaf-800 underline">Log in</Link></p>
    </div>
  );
}
