"use client";

import { useState, type FormEvent } from "react";
import { api, type ApiResult } from "./api";
import { focusFirstError, FormError, TextField } from "./form";
import { NEW_PROFILE, ProfileFields, toProfile } from "./profile-fields";
import { useEnterHome } from "./use-enter-home";

export function AuthForm({ mode }: { mode: "login" | "signup" }) {
  const signup = mode === "signup";
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [profile, setProfile] = useState(NEW_PROFILE);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<ApiResult<unknown> | null>(null);
  const enterHome = useEnterHome();
  const fields = failure?.fields ?? {};

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    setBusy(true);
    const result = await api(`/api/auth/${mode}`, "POST", { email, password, ...(signup && toProfile(profile)) });
    setBusy(false);
    if (result.error) {
      setFailure(result);
      return focusFirstError(form);
    }
    setPassword(""); // Next.js keeps visited pages in memory
    setFailure(null);
    enterHome();
  }

  return (
    <form onSubmit={submit} className="grid gap-5">
      <TextField label="Email" type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} error={fields.email} />
      <TextField
        label="Password" type="password" autoComplete={signup ? "new-password" : "current-password"} required minLength={8} maxLength={200}
        value={password} onChange={(e) => setPassword(e.target.value)} error={fields.password} hint={signup ? "At least 8 characters." : undefined}
      />
      {signup && <ProfileFields value={profile} onChange={setProfile} errors={fields} />}
      <FormError>{failure?.error}</FormError>
      <button type="submit" className="btn btn-leaf" disabled={busy}>
        {signup ? (busy ? "Creating your account" : "Create account") : (busy ? "Logging in" : "Log in")}
      </button>
    </form>
  );
}
