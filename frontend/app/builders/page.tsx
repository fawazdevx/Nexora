import {useEffect, useMemo, useState} from "react";
import {Empty, ErrorBanner, PageTitle, Segmented, Skeleton, usdc} from "@/components/ui";
import {apiGet, type AppSnapshot} from "@/lib/api";
import {shortAddress} from "@/lib/arc";
import {listServiceContactHref} from "@/lib/data";

type Builder = {
  address: string;
  services: AppSnapshot["services"];
  serviceCount: number;
  settledPayments: number;
  grossVolumeUsdc: number;
  platformFeesUsdc: number;
  featured: boolean;
  firstPublishedAt?: string | null;
};

function kindLabel(kind: string | undefined) {
  if (!kind) return "Other";
  const text = kind.replaceAll("_", " ");
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function builderKinds(builder: Builder) {
  return Array.from(new Set(builder.services.map((service) => kindLabel(service.manifest?.kind))));
}

export default function BuildersPage() {
  const [builders, setBuilders] = useState<Builder[]>([]);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [attempt, setAttempt] = useState(0);
  const [kind, setKind] = useState("all");
  const [query, setQuery] = useState("");

  useEffect(() => {
    let active = true;
    setLoading(true);
    void apiGet<{builders: Builder[]}>("/api/public/builders")
      .then((data) => {
        if (!active) return;
        setBuilders(data.builders ?? []);
        setError("");
      })
      .catch((requestError) => {
        if (!active) return;
        setError(requestError instanceof Error ? requestError.message : "Builder directory unavailable");
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [attempt]);

  const kinds = useMemo(() => Array.from(new Set(builders.flatMap(builderKinds))).sort(), [builders]);
  const q = query.trim().toLowerCase();
  const list = builders.filter(
    (builder) =>
      (kind === "all" || builderKinds(builder).includes(kind)) &&
      (!q || builder.address.toLowerCase().includes(q) || builder.services.some((service) => service.name.toLowerCase().includes(q)))
  );

  return (
    <div>
      <PageTitle
        title="Builders"
        sub="Teams selling x402 APIs and agent-ready tools on Nexora. Any Nexora agent can pay these, within its policy."
        actions={<a className="secondary-button" href={listServiceContactHref}>Get listed</a>}
      />

      {error ? (
        <ErrorBanner className="mt-6" title="The directory didn't load." text="Listed APIs still take payments. Try again in a moment." onRetry={() => setAttempt((n) => n + 1)} />
      ) : null}

      {loading ? (
        <div className="mt-7 grid gap-4 [grid-template-columns:repeat(auto-fill,minmax(min(300px,100%),1fr))]">
          {[0, 1, 2].map((item) => <Skeleton key={item} className="h-56 w-full" />)}
        </div>
      ) : builders.length === 0 ? (
        error ? null : (
          <Empty
            className="mt-8"
            title="No public builders yet"
            text="Contact the Nexora team to list an x402 API here."
            action={<a className="action-button" href={listServiceContactHref}>Contact the Nexora team</a>}
          />
        )
      ) : (
        <>
          <div className="mt-7 flex flex-wrap items-center gap-3">
            {kinds.length > 1 ? (
              <Segmented
                label="Category"
                value={kind}
                onChange={setKind}
                options={[
                  {value: "all", label: "All", count: builders.length},
                  ...kinds.map((value) => ({value, label: value, count: builders.filter((b) => builderKinds(b).includes(value)).length}))
                ]}
              />
            ) : null}
            <div className="ml-auto w-full sm:w-[320px]">
              <label htmlFor="builder-search" className="sr-only">Find a builder or service</label>
              <input id="builder-search" type="search" className="field" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Find a builder or service" />
            </div>
          </div>

          {list.length === 0 ? (
            <Empty
              className="mt-4"
              title="No builders match"
              text="Try another address or service, or show all builders."
              action={<button type="button" className="secondary-button" onClick={() => { setQuery(""); setKind("all"); }}>Show all builders</button>}
            />
          ) : (
            <ul className="mt-4 grid gap-4 [grid-template-columns:repeat(auto-fill,minmax(min(300px,100%),1fr))]">
              {list.map((builder) => (
                <li key={builder.address} className="panel flex flex-col !p-6">
                  <div className="flex items-center gap-3">
                    <span aria-hidden="true" className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[11px] bg-[rgb(var(--c-violet)/0.16)] font-semibold text-orchid">
                      {builder.address.slice(2, 3).toUpperCase()}
                    </span>
                    <div className="min-w-0">
                      <h2 className="font-mono text-[15px] font-medium text-fg" title={builder.address}>{shortAddress(builder.address)}</h2>
                      <p className="text-[13px] text-muted">{builderKinds(builder).join(", ") || "No services yet"}</p>
                    </div>
                    {builder.featured ? <span className="ml-auto rounded-md bg-[rgb(var(--c-violet)/0.16)] px-2 py-0.5 text-[12px] font-medium text-orchid">Featured</span> : null}
                  </div>
                  <ul className="mt-4 text-[14px]">
                    {builder.services.slice(0, 3).map((service) => (
                      <li key={service.id} className="flex gap-3 border-t border-[rgb(var(--c-line)/0.07)] py-2">
                        <span className="min-w-0 truncate font-mono text-[13px]">{service.name}</span>
                        <span className="ml-auto shrink-0 text-muted">{usdc(Number(service.pricePerUnitUsdc))} a call</span>
                      </li>
                    ))}
                    {builder.serviceCount > 3 ? <li className="border-t border-[rgb(var(--c-line)/0.07)] py-2 text-[13px] text-muted">{builder.serviceCount - 3} more</li> : null}
                  </ul>
                  <dl className="mt-auto flex gap-6 pt-4 text-[13px]">
                    <div><dt className="text-faint">Paid calls</dt><dd className="font-medium text-fg">{builder.settledPayments.toLocaleString("en-US")}</dd></div>
                    <div><dt className="text-faint">Settled</dt><dd className="font-medium text-fg">{builder.grossVolumeUsdc.toFixed(2)} USDC</dd></div>
                  </dl>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </div>
  );
}
