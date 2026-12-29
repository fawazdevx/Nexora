import {Check, Clock, Minus, X} from "lucide-react";

/** Shared building blocks for pages on the redesign tokens. */

export type ResultKind = "ok" | "wait" | "no" | "off" | "go";

const resultLook: Record<ResultKind, {text: string; icon: string; Icon: typeof Check}> = {
  ok: {text: "text-soft", icon: "text-mint", Icon: Check},
  wait: {text: "text-amber", icon: "text-amber", Icon: Clock},
  no: {text: "text-magenta", icon: "text-magenta", Icon: X},
  off: {text: "text-muted", icon: "text-faint", Icon: Minus},
  go: {text: "text-soft", icon: "text-violet-text", Icon: Check}
};

/** A state shown as an icon plus a word, never colour alone. */
export function Result({kind, children, className = ""}: {kind: ResultKind; children: React.ReactNode; className?: string}) {
  const look = resultLook[kind];
  return (
    <span className={`inline-flex items-center gap-2 whitespace-nowrap ${look.text} ${className}`}>
      <look.Icon size={15} strokeWidth={2.4} aria-hidden="true" className={look.icon} />
      {children}
    </span>
  );
}

/** Map a payment, intent or approval status to how it reads. */
export function statusResult(status: string): {kind: ResultKind; word: string} {
  const s = status.toLowerCase();
  if (["settled", "paid", "approved", "released", "verified", "active", "ready", "complete", "completed"].includes(s)) return {kind: "ok", word: s === "settled" || s === "paid" ? "Settled" : capitalize(s)};
  if (["pending", "pending_approval", "executing", "submitted", "funded", "provisioning", "settling"].includes(s)) return {kind: "wait", word: s === "pending_approval" ? "Needs approval" : capitalize(s)};
  if (["failed", "rejected", "policy_blocked", "blocked", "disputed", "error"].includes(s)) return {kind: "no", word: s === "policy_blocked" ? "Blocked" : capitalize(s)};
  return {kind: "off", word: capitalize(s.replace(/_/g, " "))};
}

function capitalize(value: string) {
  return value ? value[0].toUpperCase() + value.slice(1).replace(/_/g, " ") : value;
}

export type Step = {kind: "go" | "ok" | "done" | "no" | "wait" | "skip"; label: string; detail?: string; value?: string};

const stepNode: Record<Step["kind"], {className: string; Icon: typeof Check | null}> = {
  go: {className: "text-soft shadow-[inset_0_0_0_1px_rgb(var(--c-line)/0.3)]", Icon: null},
  ok: {className: "text-mint shadow-[inset_0_0_0_1px_rgb(var(--c-green)/0.5)]", Icon: Check},
  done: {className: "bg-mint text-[var(--on-green)]", Icon: Check},
  no: {className: "bg-magenta text-[var(--on-red)]", Icon: X},
  wait: {className: "bg-[var(--amber-fill)] text-[#1a1204]", Icon: Clock},
  skip: {className: "text-faint shadow-[inset_0_0_0_1px_rgb(var(--c-line)/0.25)]", Icon: Minus}
};

/** The policy check: each rule a payment passes through, in order. Nexora's signature element. */
export function PolicySteps({steps, className = ""}: {steps: Step[]; className?: string}) {
  return (
    <ol className={`relative ${className}`}>
      {steps.map((step, index) => {
        const node = stepNode[step.kind];
        return (
          <li key={`${step.label}-${index}`} className="relative flex gap-3.5 pb-4 last:pb-0">
            {index < steps.length - 1 ? <span aria-hidden="true" className="absolute left-[11.5px] top-7 h-[calc(100%-24px)] w-px bg-[rgb(var(--c-line)/0.12)]" /> : null}
            <span className={`relative flex h-6 w-6 shrink-0 items-center justify-center rounded-full ${node.className}`}>
              {node.Icon ? <node.Icon size={13} strokeWidth={2.8} aria-hidden="true" /> : <span className="h-1.5 w-1.5 rounded-full bg-current" />}
            </span>
            <span className="min-w-0 flex-1 pt-0.5">
              <span className="block text-[14px] font-medium text-fg">{step.label}</span>
              {step.detail ? <span className="block text-[13px] text-muted">{step.detail}</span> : null}
            </span>
            {step.value ? <span className="shrink-0 pt-0.5 text-[14px] text-soft">{step.value}</span> : null}
          </li>
        );
      })}
    </ol>
  );
}

/** Page heading: title, one line of context, and the page's main actions. */
export function PageTitle({title, sub, actions}: {title: string; sub?: React.ReactNode; actions?: React.ReactNode}) {
  return (
    <div className="flex flex-wrap items-end gap-4">
      <div className="min-w-0 flex-[1_1_420px]">
        <h1 className="text-[30px] font-semibold leading-[1.1] tracking-[-0.035em] text-fg md:text-[38px]">{title}</h1>
        {sub ? <p className="mt-2 max-w-[640px] text-[15px] text-muted">{sub}</p> : null}
      </div>
      {actions ? <div className="flex flex-wrap gap-2">{actions}</div> : null}
    </div>
  );
}

/** Something went wrong: what happened, and the way forward. */
export function ErrorBanner({title, text, onRetry, className = ""}: {title: string; text: string; onRetry?: () => void; className?: string}) {
  return (
    <div role="status" className={`flex items-start gap-3.5 rounded-2xl bg-[color-mix(in_srgb,rgb(var(--c-red))_10%,rgb(var(--c-panel)))] px-5 py-4 shadow-[inset_0_0_0_1px_rgb(var(--c-red)/0.35)] ${className}`}>
      <span aria-hidden="true" className="mt-0.5 flex h-[18px] w-[18px] shrink-0 items-center justify-center text-[15px] font-bold leading-none text-magenta">!</span>
      <div className="min-w-0 flex-1">
        <p className="font-semibold text-fg">{title}</p>
        <p className="mt-0.5 text-[14px] text-muted">{text}</p>
      </div>
      {onRetry ? <button type="button" onClick={onRetry} className="secondary-button min-h-10 shrink-0">Try again</button> : null}
    </div>
  );
}

/** An empty area is an invitation to act. */
export function Empty({title, text, action, className = ""}: {title: string; text: string; action?: React.ReactNode; className?: string}) {
  return (
    <div className={`panel py-12 text-center ${className}`}>
      <h2 className="text-[18px] font-semibold text-fg">{title}</h2>
      <p className="mx-auto mt-1.5 max-w-[420px] text-[14px] text-muted">{text}</p>
      {action ? <div className="mt-5 flex justify-center gap-2">{action}</div> : null}
    </div>
  );
}

/** Segmented control for switching a view or filter. */
export function Segmented<T extends string>({options, value, onChange, label, className = ""}: {
  options: Array<{value: T; label: string; count?: number}>;
  value: T;
  onChange: (value: T) => void;
  label: string;
  className?: string;
}) {
  return (
    <div role="radiogroup" aria-label={label} className={`inline-flex flex-wrap gap-1 rounded-[12px] bg-ground p-1 shadow-[inset_0_0_0_1px_rgb(var(--c-line)/0.08)] ${className}`}>
      {options.map((option) => {
        const on = option.value === value;
        return (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={on}
            onClick={() => onChange(option.value)}
            className={`flex h-9 items-center gap-2 rounded-[9px] px-3.5 text-[14px] font-medium transition-colors ${on ? "bg-[rgb(var(--c-select))] text-fg" : "text-muted hover:text-fg"}`}
          >
            {option.label}
            {option.count !== undefined ? <span className={on ? "text-soft" : "text-faint"}>{option.count}</span> : null}
          </button>
        );
      })}
    </div>
  );
}

/** Underlined tabs for sections of one object, such as an agent. */
export function Tabs<T extends string>({tabs, value, onChange, label}: {
  tabs: Array<{value: T; label: string; badge?: number}>;
  value: T;
  onChange: (value: T) => void;
  label: string;
}) {
  return (
    <div role="tablist" aria-label={label} className="scrollbar-hide flex gap-7 overflow-x-auto border-b border-[rgb(var(--c-line)/0.08)]">
      {tabs.map((tab) => {
        const on = tab.value === value;
        return (
          <button
            key={tab.value}
            type="button"
            role="tab"
            aria-selected={on}
            onClick={() => onChange(tab.value)}
            className={`flex h-[46px] shrink-0 items-center gap-2 whitespace-nowrap rounded-none text-[15px] font-medium transition-colors ${on ? "text-fg shadow-[inset_0_-2px_0_rgb(var(--c-violet))]" : "text-muted hover:text-fg"}`}
          >
            {tab.label}
            {tab.badge ? <span className="rounded-md bg-[var(--amber-wash)] px-1.5 text-[12px] font-semibold text-amber">{tab.badge}</span> : null}
          </button>
        );
      })}
    </div>
  );
}

/** Spend against a limit: violet fill on a quiet track, with the words beside it. */
export function SpendMeter({spent, limit, label, className = ""}: {spent: number; limit: number; label: string; className?: string}) {
  const ratio = limit > 0 ? Math.min(1, spent / limit) : 0;
  return (
    <div
      role="meter"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={limit}
      aria-valuenow={spent}
      aria-valuetext={`${usdc(spent)} of ${usdc(limit)}`}
      className={`h-2 overflow-hidden rounded-full bg-[var(--tick)] ${className}`}
    >
      <div className="h-full rounded-full bg-violet transition-[width] duration-500" style={{width: `${ratio * 100}%`}} />
    </div>
  );
}

/** Format a USDC amount as dollars, keeping small per-call prices readable. */
export function usdc(value: number | null | undefined) {
  const n = Number(value ?? 0);
  const digits = n !== 0 && Math.abs(n) < 0.1 ? 3 : 2;
  return `$${n.toLocaleString("en-US", {minimumFractionDigits: 2, maximumFractionDigits: digits})}`;
}

/** A short label/value list. */
export function Facts({items, className = ""}: {items: Array<{label: string; value: React.ReactNode}>; className?: string}) {
  return (
    <dl className={`text-[14px] ${className}`}>
      {items.map((item) => (
        <div key={item.label} className="flex items-baseline gap-4 border-b border-[rgb(var(--c-line)/0.07)] py-2.5 last:border-b-0">
          <dt className="text-muted">{item.label}</dt>
          <dd className="ml-auto min-w-0 truncate text-right text-soft">{item.value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** Loading placeholder sized like the content it stands in for. */
export function Skeleton({className = ""}: {className?: string}) {
  return <div aria-hidden="true" className={`shimmer rounded-md ${className}`} />;
}
