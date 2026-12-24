import { useRouter } from "next/navigation";

/** Goes to the home page after signing in or out, and re-renders everything that depends on the session. */
export function useEnterHome() {
  const router = useRouter();
  return () => {
    router.push("/");
    router.refresh();
  };
}
