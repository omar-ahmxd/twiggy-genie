import Link from "next/link";
import { Suspense } from "react";
import { PersonIcon, Sprig } from "./icons";
import { LogoutButton } from "./logout-button";
import { visitor } from "./visitor";

const link = "inline-flex min-h-11 items-center rounded-lg px-1.5 font-semibold hover:bg-ink/10 min-[360px]:px-2 sm:px-3";

export function SiteHeader() {
  return (
    <header className="flex h-(--header) shrink-0 items-center justify-between bg-haldi px-2 text-leaf-950 sm:px-4">
      <Link href="/" className="flex min-h-11 items-center gap-1 rounded-lg pr-1">
        <Sprig />
        <span className="title text-lg whitespace-nowrap min-[360px]:text-xl">Twiggy Genie</span>
      </Link>
      <nav aria-label="Main" className="flex items-center">
        <Link href="/traps" prefetch={false} className={link}>Traps</Link>
        <Link href="/evals" prefetch={false} className={link}>Evals</Link>
        <Suspense fallback={<span className="w-22" />}>
          <Account />
        </Suspense>
      </nav>
    </header>
  );
}

async function Account() {
  const user = await visitor();
  if (!user) return <Link href="/login" className={link}>Log in</Link>;
  return (
    <>
      <Link href="/profile" className={link}>
        <PersonIcon />
        <span className="sr-only sm:not-sr-only sm:ml-1">Profile</span>
      </Link>
      <LogoutButton className={link} />
    </>
  );
}
