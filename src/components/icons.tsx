import type { SVGProps } from "react";
import type { DishOut } from "@/contracts";

type IconProps = SVGProps<SVGSVGElement>;
const LEAF = "M12 21C5.5 16.5 5.5 8 12 3c6.5 5 6.5 13.5 0 18z";

function Line({ children, ...props }: IconProps) {
  return (
    <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden {...props}>
      {children}
    </svg>
  );
}

export const SendIcon = () => <Line><path d="M12 19V5M5.5 11.5 12 5l6.5 6.5" /></Line>;
export const StopIcon = () => <Line fill="currentColor"><rect x="7" y="7" width="10" height="10" rx="1" /></Line>;
export const MicIcon = () => <Line><rect x="9" y="3" width="6" height="11" rx="3" /><path d="M5 11a7 7 0 0 0 14 0M12 18v3" /></Line>;
export const SpeakerIcon = ({ off }: { off?: boolean }) => (
  <Line><path d="M4 10v4h3l5 4V6L7 10z" />{off ? <path d="m16 10 4 4m0-4-4 4" /> : <path d="M16 9a4 4 0 0 1 0 6M18.5 6.5a8 8 0 0 1 0 11" />}</Line>
);
export const BagIcon = () => <Line><path d="M5 8h14l-1 12H6zM9 8V6a3 3 0 0 1 6 0v2" /></Line>;
export const CloseIcon = () => <Line><path d="M6 6l12 12M18 6 6 18" /></Line>;
export const PlusIcon = () => <Line><path d="M12 6v12M6 12h12" /></Line>;
export const MinusIcon = () => <Line><path d="M6 12h12" /></Line>;
export const BinIcon = () => <Line><path d="M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13" /></Line>;
export const PersonIcon = () => <Line><circle cx="12" cy="8" r="4" /><path d="M4.5 20a7.5 7.5 0 0 1 15 0" /></Line>;
export const ExitIcon = () => <Line><path d="M10 4H5v16h5M14 8l4 4-4 4M18 12H9" /></Line>;
export const ChevronIcon = (props: IconProps) => <Line width="16" height="16" {...props}><path d="m7 10 5 5 5-5" /></Line>;
export const WarningIcon = () => <Line className="shrink-0"><path d="M12 4 2.8 20h18.4zM12 10v4M12 17v.01" /></Line>;

export const Leaf = (props: IconProps) => (
  <svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor" aria-hidden {...props}><path d={LEAF} /></svg>
);

/** The Twiggy mark: a sprig of curry leaves. */
export const Sprig = (props: IconProps) => (
  <svg viewBox="0 0 32 32" width="28" height="28" fill="currentColor" aria-hidden {...props}>
    <path d="M15.2 30h1.6V11h-1.6zM16 12c-3-2.6-3-6.8 0-10 3 3.2 3 7.4 0 10z" />
    <path d="M15.3 19c-4.5.7-8-1.6-9-6 4.5-.7 8 1.6 9 6zM16.7 19c4.5.7 8-1.6 9-6-4.5-.7-8 1.6-9 6zM15.3 27c-4.5.7-8-1.6-9-6 4.5-.7 8 1.6 9 6zM16.7 27c4.5.7 8-1.6 9-6-4.5-.7-8 1.6-9 6z" />
  </svg>
);

const FOOD_MARKS = {
  veg: { label: "Vegetarian", className: "text-leaf-600" },
  egg: { label: "Contains egg", className: "text-haldi-900" },
  nonveg: { label: "Non-vegetarian", className: "text-mirch" },
};

/** The mark printed on every food packet in India: a dot for veg, a triangle for non-veg. */
export function FoodMark({ type }: { type: DishOut["veg_type"] }) {
  const { label, className } = FOOD_MARKS[type];
  return (
    <svg viewBox="0 0 16 16" width="16" height="16" role="img" aria-label={label} className={`shrink-0 ${className}`}>
      <rect x="1" y="1" width="14" height="14" rx="1.5" fill="none" stroke="currentColor" strokeWidth="1.5" />
      {type === "nonveg" ? <path d="M8 4l4.2 7.5H3.8z" fill="currentColor" />
        : type === "egg" ? <ellipse cx="8" cy="8" rx="2.7" ry="3.6" fill="currentColor" />
        : <circle cx="8" cy="8" r="3.5" fill="currentColor" />}
    </svg>
  );
}

const CHILLI = "M5.5 3.5C8 2.5 9.5 4 9.2 6.5 8.9 9.8 6.5 12.5 2 13c2.5-1.8 3.3-4 3.2-6.5 0-1 0-2 .3-3z";

export function Spice({ level }: { level: number }) {
  if (level === 0) return <span>Not spicy</span>;
  return (
    <span role="img" aria-label={`Spice ${level} of 5`} className="inline-flex text-mirch">
      {Array.from({ length: level }, (_, i) => (
        <svg key={i} viewBox="1 1 10 13" width="10" height="13" aria-hidden><path d={CHILLI} fill="currentColor" /></svg>
      ))}
    </span>
  );
}
