import {useMemo, useState} from "react";
import {ErrorBanner, PageTitle, Segmented, Skeleton} from "@/components/ui";
import {formatCount, formatUsd, usePlatformStats, type PlatformStats} from "@/lib/stats";
import {timeAgo} from "@/lib/time";

type Series = "payments" | "swaps" | "agents";

const SERIES: Record<Series, {label: string; title: string; value: (point: PlatformStats["daily"][number]) => number; format: (value: number) => string}> = {
  payments: {label: "Settled", title: "USDC settled each day", value: (point) => point.paymentVolumeUsdc, format: formatUsd},
  swaps: {label: "Swapped", title: "USDC swapped each day", value: (point) => point.swapVolumeUsdc, format: formatUsd},
  agents: {label: "Agents created", title: "Agents created each day", value: (point) => point.agentsCreated, format: formatCount}
};

export default function StatsPage() {
  const stats = usePlatformStats();
  const data = stats.data;
  const loading = stats.isLoading;
  const [series, setSeries] = useState<Series>("payments");

  const groups = [
    {
      title: "Agents",
      figures: [
        {label: "Agents created", value: formatCount(data?.agents.created)},
        {label: "Agent wallets", value: formatCount(data?.agents.wallets), note: "One per chain for each agent"},
        {label: "Operators", value: formatCount(data?.agents.operators), note: "Wallets that run at least one agent"}
      ]
    },
    {
      title: "Payments",
      figures: [
        {label: "Settled since launch", value: formatUsd(data?.payments.volumeUsdc), note: data ? `${formatUsd(data.payments.bySource.facilitatorUsdc)} of it through the facilitator` : undefined},
        {label: "Payments settled", value: formatCount(data?.payments.settledCount)},
        {label: "Stopped by a policy", value: formatCount(data?.payments.blockedCount), note: "Payments a limit or allowlist refused"}
      ]
    },
    {
      title: "Swap, Earn and escrow",
      figures: [
        {label: "Swapped", value: formatUsd(data?.swaps.volumeUsdc), note: `${formatCount(data?.swaps.count)} swaps from the Swap page`},
        {label: "Deposited in Earn", value: formatUsd(data?.earn.depositVolumeUsdc)},
        {label: "Escrow released", value: formatUsd(data?.escrow.releasedUsdc), note: `${formatCount(data?.escrow.releasedCount)} agreements`}
      ]
    },
    {
      title: "Services and builders",
      figures: [
        {label: "Live services", value: formatCount(data?.services.live)},
        {label: "Builders listing", value: formatCount(data?.services.builders)},
        {label: "Builders paid", value: formatCount(data?.services.earningBuilders), note: "Received at least one agent payment"}
      ]
    }
  ];

  return (
    <div>
      <PageTitle
        title="Nexora in numbers"
        sub={data ? `Totals across every operator on Nexora's testnets. Updated ${timeAgo(data.updatedAt)}.` : "Totals across every operator on Nexora's testnets."}
      />

      {stats.isError ? (
        <ErrorBanner className="mt-6" title="The figures didn't load." text="Nexora's API didn't answer. Try again in a moment." onRetry={() => stats.refetch()} />
      ) : null}

      <div className="mt-8 grid gap-x-12 gap-y-10 md:grid-cols-2">
        {groups.map((group) => (
          <section key={group.title} aria-labelledby={`g-${group.title}`}>
            <h2 id={`g-${group.title}`} className="text-[16px] font-semibold text-soft">{group.title}</h2>
            <dl className="mt-3 grid grid-cols-3 gap-x-6 gap-y-4 border-t border-[rgb(var(--c-line)/0.08)] pt-4">
              {group.figures.map((figure) => (
                <div key={figure.label} className="min-w-0">
                  <dt className="text-[13px] text-muted">{figure.label}</dt>
                  <dd className="mt-0.5 truncate text-[26px] font-medium leading-tight tracking-[-0.04em] text-fg tabular-nums">
                    {loading ? <Skeleton className="h-8 w-20" /> : figure.value}
                  </dd>
                  {figure.note ? <dd className="mt-0.5 text-[12px] leading-4 text-faint">{figure.note}</dd> : null}
                </div>
              ))}
            </dl>
          </section>
        ))}
      </div>

      <section aria-labelledby="trend-title" className="mt-14">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h2 id="trend-title" className="text-[20px] font-semibold tracking-[-0.02em] text-fg">Last 30 days</h2>
            <p className="mt-1 text-[14px] text-muted">{SERIES[series].title}, in UTC days.</p>
          </div>
          <Segmented
            label="What to chart"
            value={series}
            onChange={setSeries}
            options={(Object.keys(SERIES) as Series[]).map((key) => ({value: key, label: SERIES[key].label}))}
          />
        </div>
        <div className="panel mt-4">
          {loading ? <Skeleton className="h-[240px] w-full" /> : data ? <DailyBars points={data.daily} series={series} /> : <p className="py-16 text-center text-[14px] text-muted">No figures to chart yet.</p>}
        </div>
      </section>

      <p className="mt-6 max-w-[720px] text-[13px] leading-5 text-faint">
        Testnets only. Settled combines Nexora's payment records, x402 settlements indexed onchain and the hosted facilitator, matched by transaction so nothing counts twice; the facilitator keeps only its latest settlements. Agents include ones registered onchain that Nexora's records don't hold. Swapped counts swaps made from the Swap page, checked onchain, by their USDC side, since swap tracking began. No figure here identifies an operator, agent or builder.
      </p>
    </div>
  );
}

/** One series of daily bars, with a tooltip on hover or focus and a table view. */
function DailyBars({points, series}: {points: PlatformStats["daily"]; series: Series}) {
  const spec = SERIES[series];
  const values = points.map(spec.value);
  const [hover, setHover] = useState<number | null>(null);
  const [table, setTable] = useState(false);
  const {max, ticks} = useMemo(() => niceScale(Math.max(...values, 0)), [values]);
  const total = values.reduce((sum, value) => sum + value, 0);

  // Axis labels drop cents: they mark scale, the tooltip gives the exact figure.
  const tickLabel = (tick: number) => series === "agents" ? formatCount(tick) : `$${tick.toLocaleString("en-US", {maximumFractionDigits: tick < 10 ? 1 : 0})}`;
  const shortDate = (date: string) => new Date(`${date}T00:00:00Z`).toLocaleDateString("en-US", {month: "short", day: "numeric", timeZone: "UTC"});

  return (
    <div>
      <div className="mb-8 flex items-baseline justify-between gap-3">
        <p className="text-[14px] text-soft">{spec.format(total)} <span className="text-muted">in 30 days</span></p>
        <button type="button" className="text-link text-[13px]" onClick={() => setTable((on) => !on)} aria-pressed={table}>
          {table ? "Show chart" : "Show as table"}
        </button>
      </div>

      {table ? (
        <div className="max-h-[260px] overflow-y-auto">
          <table className="data-table w-full">
            <caption className="sr-only">{spec.title}</caption>
            <thead><tr><th scope="col">Day</th><th scope="col" className="!text-right">{spec.label}</th></tr></thead>
            <tbody>
              {[...points].reverse().map((point) => (
                <tr key={point.date}><td>{shortDate(point.date)}</td><td className="text-right tabular-nums">{spec.format(spec.value(point))}</td></tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="relative pb-6 pl-14">
          <div className="relative h-[200px]" onMouseLeave={() => setHover(null)}>
            {ticks.map((tick) => (
              <div key={tick} aria-hidden="true" className="absolute inset-x-0 border-t border-[rgb(var(--c-line)/0.08)]" style={{bottom: `${(tick / max) * 100}%`}}>
                <span className="absolute -left-14 w-12 -translate-y-1/2 text-right text-[12px] text-faint tabular-nums">{tickLabel(tick)}</span>
              </div>
            ))}
            <div className="absolute inset-0 flex items-end gap-[2px] border-b border-[rgb(var(--c-line)/0.2)]" role="list" aria-label={`${spec.title}: ${spec.format(total)} over 30 days`}>
              {points.map((point, index) => (
                <button
                  key={point.date}
                  type="button"
                  role="listitem"
                  aria-label={`${shortDate(point.date)}: ${spec.format(values[index])}`}
                  onMouseEnter={() => setHover(index)}
                  onFocus={() => setHover(index)}
                  onBlur={() => setHover(null)}
                  className="flex h-full min-w-0 flex-1 items-end outline-none focus-visible:bg-[rgb(var(--c-line)/0.06)]"
                >
                  <span
                    className={`block w-full rounded-t-[4px] ${hover === index ? "bg-[rgb(var(--c-violet-text))]" : "bg-[rgb(var(--c-violet))]"}`}
                    style={{height: `${max ? (values[index] / max) * 100 : 0}%`}}
                  />
                </button>
              ))}
            </div>
            {hover !== null ? (
              <div
                role="status"
                className="pointer-events-none absolute -top-2 z-10 -translate-x-1/2 -translate-y-full whitespace-nowrap rounded-[10px] bg-menu px-3 py-2 text-[13px] shadow-[0_10px_30px_rgb(0_0_0/0.3),inset_0_0_0_1px_rgb(var(--c-line)/0.12)]"
                style={{left: `${Math.min(90, Math.max(10, ((hover + 0.5) / points.length) * 100))}%`}}
              >
                <span className="block text-muted">{shortDate(points[hover].date)}</span>
                <span className="block font-medium text-fg tabular-nums">{spec.format(values[hover])}</span>
              </div>
            ) : null}
          </div>
          <div aria-hidden="true" className="absolute inset-x-0 bottom-0 flex justify-between pl-14 text-[12px] text-faint">
            <span>{shortDate(points[0].date)}</span>
            <span>{shortDate(points[Math.floor(points.length / 2)].date)}</span>
            <span>{shortDate(points[points.length - 1].date)}</span>
          </div>
        </div>
      )}
    </div>
  );
}

/** A rounded top value and up to four gridlines, so axis labels read cleanly. */
function niceScale(peak: number) {
  if (peak <= 0) return {max: 1, ticks: [0]};
  const raw = peak / 3;
  const power = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * power).find((candidate) => candidate >= raw) ?? raw;
  const max = Math.ceil(peak / step) * step;
  const ticks: number[] = [];
  for (let tick = 0; tick <= max + step / 2; tick += step) ticks.push(Number(tick.toFixed(6)));
  return {max, ticks};
}
