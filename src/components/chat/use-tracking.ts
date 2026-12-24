import { useEffect, useState, type RefObject } from "react";
import type { ToolOutput } from "@/contracts";
import { api } from "../api";

type Tracking = ToolOutput<"track_order">;
const POLL_MS = 3000;

/* A browser opens six connections to a site over HTTP/1.1, for all its tabs together, and a stream keeps one busy. So a
   page holds one stream at most. The other orders in view are asked about now and then, and the rest not at all. */
let streaming = false;

/** Follows the status of an order while its card is in view and the order is not finished. */
export function useTracking(orderId: string, stopped: boolean, card: RefObject<HTMLElement | null>) {
  const [tracking, setTracking] = useState<Tracking | null>(null);
  const [link, setLink] = useState<"live" | "reconnecting" | "lost">("live");
  const inView = useInView(card);
  const over = stopped || (tracking !== null && !tracking.next_status);

  useEffect(() => {
    if (over || !inView) return;
    const path = `/api/orders/${encodeURIComponent(orderId)}`;
    const show = (next: Tracking) => { setTracking(next); setLink("live"); };

    if (!streaming) {
      streaming = true;
      const events = new EventSource(`${path}/events`);
      events.addEventListener("status", (event) => show(JSON.parse(event.data)));
      events.onerror = () => setLink(events.readyState === EventSource.CLOSED ? "lost" : "reconnecting");
      return () => { events.close(); streaming = false; };
    }
    let timer: ReturnType<typeof setTimeout>, left = false;
    async function ask() {
      const { data, error } = await api<Tracking>(path);
      if (left) return;
      if (data && !error) show(data); else setLink("reconnecting");
      timer = setTimeout(ask, POLL_MS);
    }
    void ask();
    return () => { left = true; clearTimeout(timer); };
  }, [orderId, over, inView]);

  return { tracking, link };
}

function useInView(ref: RefObject<HTMLElement | null>) {
  const [inView, setInView] = useState(false);
  useEffect(() => {
    let near = false;
    const update = () => setInView(near && document.visibilityState === "visible");
    const observer = new IntersectionObserver(([entry]) => { near = entry.isIntersecting; update(); });
    observer.observe(ref.current!);
    document.addEventListener("visibilitychange", update);
    return () => { observer.disconnect(); document.removeEventListener("visibilitychange", update); };
  }, [ref]);
  return inView;
}
