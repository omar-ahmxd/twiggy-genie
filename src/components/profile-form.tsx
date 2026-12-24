"use client";

import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { api, type ApiResult } from "./api";
import { focusFirstError, FormError } from "./form";
import type { Profile } from "./labels";
import { draftFrom, ProfileFields, toProfile } from "./profile-fields";

export function ProfileForm({ user }: { user: Profile }) {
  const router = useRouter();
  const [draft, setDraft] = useState(() => draftFrom(user));
  const [state, setState] = useState<"idle" | "busy" | "saved">("idle");
  const [failure, setFailure] = useState<ApiResult<{ user: Profile }> | null>(null);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    setState("busy");
    const result = await api<{ user: Profile }>("/api/profile", "PUT", toProfile(draft));
    if (result.error) {
      setFailure(result);
      focusFirstError(form);
      return setState("idle");
    }
    setFailure(null);
    setDraft(draftFrom(result.data!.user));
    setState("saved");
    router.refresh();
  }

  return (
    <form onSubmit={save} aria-label="Profile" className="grid gap-5">
      <p className="text-steel-600">{user.email ?? "Demo account. It has no password, so logging out ends it."}</p>
      <ProfileFields value={draft} onChange={(next) => { setDraft(next); setState("idle"); }} errors={failure?.fields ?? {}} />
      <FormError>{failure?.error}</FormError>
      <div className="flex items-center gap-3">
        <button type="submit" className="btn btn-leaf shrink-0" disabled={state === "busy"}>{state === "busy" ? "Saving" : "Save profile"}</button>
        <p role="status" className="font-semibold text-leaf-800">{state === "saved" && "Saved. Genie uses it from now on."}</p>
      </div>
    </form>
  );
}
