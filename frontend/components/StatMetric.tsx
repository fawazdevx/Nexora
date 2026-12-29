import type {LucideIcon} from "lucide-react";

type StatMetricProps = {
  value: number;
  label: string;
  prefix?: string;
  suffix?: string;
  decimals?: number;
  loading?: boolean;
  accent?: boolean;
  /** Kept for existing callers; figures are shown without icons in the redesign. */
  icon?: LucideIcon;
  /** "landing" = large hero figure; "panel" = compact figure with label above. */
  variant?: "landing" | "panel";
  /** Number size for the "landing" variant. */
  size?: "md" | "lg" | "xl";
};

const SIZE_CLASS: Record<NonNullable<StatMetricProps["size"]>, string> = {
  md: "text-2xl",
  lg: "text-3xl",
  xl: "text-4xl"
};

/** A figure and its label over a hairline; a skeleton stands in while loading. */
export function StatMetric({
  value,
  label,
  prefix = "",
  suffix = "",
  decimals = 0,
  loading = false,
  accent = false,
  variant = "landing",
  size = "md"
}: StatMetricProps) {
  const display = `${prefix}${Number(value || 0).toLocaleString("en-US", {minimumFractionDigits: decimals, maximumFractionDigits: decimals})}${suffix}`;

  if (variant === "panel") {
    return (
      <div className="min-w-0 border-t border-[rgb(var(--c-line)/0.08)] pt-3" aria-busy={loading || undefined}>
        <p className="stat-label">{label}</p>
        {loading ? (
          <div className="shimmer mt-2 h-8 w-16 rounded-md" />
        ) : (
          <p className={`stat-value mt-1 truncate ${accent ? "text-mint" : ""}`}>{display}</p>
        )}
      </div>
    );
  }

  return (
    <div className="min-w-0 border-t border-[rgb(var(--c-line)/0.08)] pt-3" aria-busy={loading || undefined}>
      {loading ? (
        <div className={`shimmer rounded-md ${size === "xl" ? "h-10 w-32" : size === "lg" ? "h-8 w-24" : "h-7 w-20"}`} />
      ) : (
        <p className={`${SIZE_CLASS[size]} truncate font-medium tracking-[-0.03em] ${accent ? "text-mint" : "text-fg"}`}>{display}</p>
      )}
      <p className="stat-label mt-1">{label}</p>
    </div>
  );
}
