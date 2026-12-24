/** Same shape as the chat page, so nothing jumps when it loads. */
export function ChatSkeleton() {
  return (
    <div role="status" className="grid h-[calc(100dvh-var(--header))] place-items-center text-steel-600">Loading Genie</div>
  );
}
