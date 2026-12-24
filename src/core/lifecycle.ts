import { ORDER_TIMINGS, type OrderTimings } from "../config";

export const ORDER_STATUSES = [
  "PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED", "CANCELLED",
] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

/** Status is a function of time, so it needs no worker and no stored status. */
export function lifecycle(
  order: { placedAt: Date; cancelledAt: Date | null },
  now: Date,
  timings: OrderTimings = ORDER_TIMINGS,
) {
  const steps: { status: OrderStatus; at: Date }[] = [
    { status: "PLACED", at: order.placedAt },
    ...(["ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"] as const).map((status) => ({
      status, at: new Date(order.placedAt.getTime() + timings[status] * 1000),
    })),
  ];
  const end = order.cancelledAt ?? now;
  // PLACED always counts, even if clocks on two servers disagree by a moment.
  const history = steps.filter((step, i) => i === 0 || step.at <= end);
  if (order.cancelledAt) {
    history.push({ status: "CANCELLED", at: order.cancelledAt });
    return { status: "CANCELLED" as OrderStatus, history, next: null };
  }
  return { status: history[history.length - 1].status, history, next: steps[history.length] ?? null };
}

export const canCancel = (status: OrderStatus) =>
  status === "PLACED" || status === "ACCEPTED" || status === "PREPARING";
