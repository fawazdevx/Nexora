import {usePlatformSnapshot} from "@/hooks/useAppSnapshot";
import {formatCount, formatUsd, usePlatformStats} from "@/lib/stats";
import {navigateTo} from "@/lib/router";
import {Logo} from "@/components/Logo";
import {Result, type ResultKind} from "@/components/ui";
import {PolicyGate} from "@/components/landing/PolicyGate";

const CONTACT = "mailto:nexora.protocol@gmail.com";

function go(event: React.MouseEvent<HTMLAnchorElement>, href: string) {
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return;
  event.preventDefault();
  navigateTo(href);
}

function Link({href, className, children}: {href: string; className?: string; children: React.ReactNode}) {
  const external = href.startsWith("mailto:") || href.startsWith("http");
  return (
    <a href={href} className={className} onClick={external ? undefined : (event) => go(event, href)}>
      {children}
    </a>
  );
}

const how = [
  ["Create an agent wallet", "A Circle wallet on Arc, one per agent, funded with USDC."],
  ["Set its policy", "Daily and per-payment limits, an approval line, and the services it may pay."],
  ["Let it work", "It pays per request over x402. Every payment is checked first."],
  ["Review the receipts", "Each payment has a receipt, a transaction and the check it passed."]
];

const devFacts = [
  ["You set", "a USDC price per route"],
  ["Nexora fee", "2% of settled volume"],
  ["You keep", "the rest, paid to your address"],
  ["Listed in Builders", "contact the Nexora team"]
];

const code = `import express from "express";
import {nexoraX402} from "@nexorafi/x402";

const app = express();

app.get(
  "/paid-report",
  nexoraX402({
    facilitatorUrl: process.env.NEXORA_FACILITATOR_URL!,
    payTo: process.env.PUBLISHER_ADDRESS!,
    asset: "0x3600000000000000000000000000000000000000",
    price: "0.05",
    network: "arc-testnet",
    x402Version: 2
  }),
  (req, res) => res.json({report: "paid result"})
);`;

const plans = [
  {name: "Pay as you go", price: "Free", unit: "to start", features: ["Agent wallets and spending policies", "Escrow, Swap and Save / Earn", "2% fee on settled x402 volume"], cta: "Create an agent wallet", href: "/home", first: true},
  {name: "Developer analytics", price: "29", unit: "USDC a month", features: ["Gross, fee and net revenue per endpoint", "Paid-call receipts with x402 links", "Builder revenue dashboard"], cta: "Choose Developer analytics", href: "/developer#plan"},
  {name: "Premium agent automation", price: "49", unit: "USDC a month", features: ["Weekly and monthly budgets", "Cooldowns, expiry and unit limits", "Onchain policy enforcement"], cta: "Choose Premium automation", href: "/agents#plan"},
  {name: "Enterprise wallet policy", price: "299", unit: "USDC a month", features: ["Policies across many agents", "Compliance export", "Team review workflow"], cta: "Contact the team", href: CONTACT}
];

const H2 = "text-[28px] font-semibold leading-[1.1] tracking-[-0.03em] text-fg md:text-[36px]";
const BTN1 = "inline-flex items-center justify-center rounded-[11px] bg-primary px-5 font-semibold text-on-primary transition-colors hover:bg-[rgb(var(--c-primary-hover))]";
const BTN2 = "inline-flex items-center justify-center rounded-[11px] px-[18px] font-medium text-fg shadow-[inset_0_0_0_1px_rgb(var(--c-line)/0.14)] transition-colors hover:bg-[rgb(var(--c-line)/0.05)]";

/** Colours strings and keywords in the code sample; everything else stays plain text. */
function Highlighted({source}: {source: string}) {
  const parts = source.split(/("[^"\n]*"|\b(?:import|from|const)\b)/g);
  return (
    <code>
      {parts.map((part, index) =>
        part.startsWith('"') ? <span key={index} className="text-orchid">{part}</span>
          : /^(import|from|const)$/.test(part) ? <span key={index} className="text-sky">{part}</span>
            : part
      )}
    </code>
  );
}

export default function LandingPage() {
  const platform = usePlatformSnapshot();
  const readiness = platform.data?.readiness;
  const down = platform.isError;

  const status: Array<{name: string; detail: string; kind: ResultKind; word: string}> = [
    {name: "Nexora API", detail: "Agent wallets, policies and receipts", ...(down ? {kind: "no" as const, word: "Unavailable"} : platform.isLoading ? {kind: "off" as const, word: "Checking"} : {kind: "ok" as const, word: "Connected"})},
    {name: "Policy contracts", detail: "Arc Testnet, Base Sepolia, Arbitrum Sepolia", ...(readiness?.onchainConfigured ? {kind: "ok" as const, word: "Ready"} : {kind: "off" as const, word: down || platform.isLoading ? "Unknown" : "Not set up"})},
    {name: "Circle wallets", detail: "One wallet per agent", ...(readiness?.circleConfigured ? {kind: "ok" as const, word: "Ready"} : {kind: "off" as const, word: down || platform.isLoading ? "Unknown" : "Not set up"})}
  ];

  return (
    <div className="min-h-screen text-fg">
      <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50 focus:rounded-lg focus:bg-panel focus:px-4 focus:py-2">Skip to content</a>
      <header className="sticky top-0 z-20 border-b border-[rgb(var(--c-line)/0.07)] bg-ground/55 backdrop-blur-xl">
        <div className="mx-auto flex h-16 max-w-[1280px] items-center gap-7 px-4 md:px-8">
          <Link href="/" className="flex items-center gap-2.5 text-fg">
            <Logo size={30} />
          </Link>
          <nav aria-label="Main" className="hidden gap-6 text-[14px] text-muted md:flex">
            <a href="#how" className="hover:text-fg">How it works</a>
            <a href="#developers" className="hover:text-fg">Developers</a>
            <a href="#pricing" className="hover:text-fg">Pricing</a>
            <Link href="/docs/api" className="hover:text-fg">Docs</Link>
            <Link href="/builders" className="hover:text-fg">Builders</Link>
          </nav>
          <div className="ml-auto">
            <Link href="/home" className={`${BTN1} h-[38px] text-[14px]`}>Open the app</Link>
          </div>
        </div>
      </header>

      <main id="main" className="mx-auto max-w-[1280px] px-4 pb-16 md:px-8">
        <section aria-labelledby="hero-title" className="flex flex-wrap items-center gap-x-14 gap-y-10 pt-10 md:pt-20">
          <div className="min-w-0 flex-[1_1_400px]">
            <h1 id="hero-title" className="hero-title max-w-[600px] text-[46px] font-semibold leading-[0.98] tracking-[-0.05em] md:text-[70px]">
              <span className="hero-line">Let your agents</span>
              <span className="hero-line" style={{animationDelay: "80ms"}}>pay for APIs,</span>
              <span className="hero-line" style={{animationDelay: "160ms"}}>inside limits</span>
              <span className="hero-line" style={{animationDelay: "240ms"}}>you set.</span>
            </h1>
            <p className="mt-6 max-w-[500px] text-[18px] leading-[1.55] text-soft">
              Nexora gives each AI agent a USDC wallet on Arc and checks every payment against its policy before it signs. Anything over your limit waits for you.
            </p>
            <div className="mt-8 flex flex-wrap gap-2.5">
              <Link href="/home" className={`${BTN1} h-[50px] px-6 text-[16px] shadow-[0_14px_40px_-12px_rgb(var(--c-violet)/0.8)]`}>Create an agent wallet</Link>
              <Link href="/docs/api" className={`${BTN2} h-[50px] text-[16px]`}>Read the docs</Link>
            </div>
            <p className="mt-4 text-[14px] text-faint">Free to start. Runs on Arc Testnet with testnet USDC.</p>
          </div>

          <div className="min-w-0 max-w-[640px] flex-[1.25_1_480px]">
            <PolicyGate />
          </div>
        </section>

        <section id="how" aria-labelledby="how-title" className="mt-20 scroll-mt-20 md:mt-32">
          <h2 id="how-title" className={H2}>How it works</h2>
          <ol className="mt-7 grid gap-8 [grid-template-columns:repeat(auto-fit,minmax(min(240px,100%),1fr))]">
            {how.map(([title, text], index) => (
              <li key={title} className={`border-t-2 pt-4 ${index === 0 ? "border-violet" : "border-[rgb(var(--c-line)/0.14)]"}`}>
                <span className="text-[13px] text-faint">Step {index + 1}</span>
                <h3 className="mt-1.5 text-[18px] font-semibold tracking-[-0.02em]">{title}</h3>
                <p className="mt-1.5 text-[15px] text-muted [text-wrap:pretty]">{text}</p>
              </li>
            ))}
          </ol>
        </section>

        <section id="developers" aria-labelledby="dev-title" className="mt-20 flex scroll-mt-20 flex-wrap items-start gap-x-14 gap-y-7 md:mt-32">
          <div className="min-w-0 max-w-[460px] flex-[1_1_340px]">
            <h2 id="dev-title" className={H2}>Charge per request for your API</h2>
            <p className="mt-3 text-[16px] text-soft">
              Put the <span className="font-mono text-[14px]">@nexorafi/x402</span> middleware in front of a route. It answers 402 until a valid USDC payment settles, then serves the result.
            </p>
            <dl className="mt-5 text-[15px]">
              {devFacts.map(([k, v]) => (
                <div key={k} className="flex gap-4 border-b border-[rgb(var(--c-line)/0.07)] py-3">
                  <dt className="text-muted">{k}</dt>
                  <dd className="ml-auto text-right">{v}</dd>
                </div>
              ))}
            </dl>
            <div className="mt-6 flex flex-wrap gap-2.5">
              <Link href="/docs/api" className={`${BTN2} h-11`}>Quickstart</Link>
              <Link href="/x402/playground" className={`${BTN2} h-11`}>Open the playground</Link>
            </div>
          </div>
          <pre aria-label="Express example" className="min-w-0 flex-[999_1_520px] overflow-x-auto rounded-[14px] bg-panel px-5 py-[18px] font-mono text-[13px] leading-[1.65] text-soft shadow-[inset_0_0_0_1px_rgb(var(--c-line)/0.08)]">
            <Highlighted source={code} />
          </pre>
        </section>

        <section id="pricing" aria-labelledby="pr-title" className="mt-20 scroll-mt-20 md:mt-32">
          <h2 id="pr-title" className={H2}>Pricing</h2>
          <p className="mt-2 max-w-[620px] text-[16px] text-soft">Agents pay per call and you start free. Nexora takes 2% of settled x402 volume. Subscribe only when you need more.</p>
          <ul className="mt-7 grid gap-4 [grid-template-columns:repeat(auto-fit,minmax(min(260px,100%),1fr))]">
            {plans.map((plan) => (
              <li key={plan.name} className={`panel flex flex-col px-[26px] py-6 ${plan.first ? "!shadow-[inset_0_0_0_1px_rgb(var(--c-violet)/0.55)]" : ""}`}>
                <h3 className="text-[17px] font-semibold tracking-[-0.02em]">{plan.name}</h3>
                <p className="mt-2.5 flex items-baseline gap-1.5">
                  <span className="text-[34px] font-semibold tracking-[-0.04em]">{plan.price}</span>
                  <span className="text-[14px] text-muted">{plan.unit}</span>
                </p>
                <ul className="mt-4 flex flex-col gap-2 text-[14px] text-soft">
                  {plan.features.map((feature) => (
                    <li key={feature} className="flex gap-2.5"><span aria-hidden="true" className="text-mint">✓</span><span>{feature}</span></li>
                  ))}
                </ul>
                <div className="mt-auto pt-6">
                  <Link href={plan.href} className={`${plan.first ? BTN1 : BTN2} h-11 w-full`}>{plan.cta}</Link>
                </div>
              </li>
            ))}
          </ul>
        </section>

        <NumbersStrip />

        <section id="status" aria-labelledby="st-title" className="mt-20 flex flex-wrap gap-x-14 gap-y-5 md:mt-32">
          <div className="min-w-0 max-w-[420px] flex-[1_1_320px]">
            <h2 id="st-title" className={H2}>What's live</h2>
            <p className="mt-2.5 text-[15px] text-soft">Nexora runs on testnets only. Swap and Save / Earn run on Arc; Base Sepolia and Arbitrum Sepolia cover agent payments and escrow.</p>
          </div>
          <div className="min-w-0 flex-[999_1_480px]">
            {down ? <p role="status" className="mb-2 text-[14px] text-amber">Status is unavailable right now. Payments may still be working.</p> : null}
            <ul className="text-[15px]">
              {status.map((row) => (
                <li key={row.name} className="flex items-center gap-4 border-b border-[rgb(var(--c-line)/0.07)] py-3.5">
                  <span className="min-w-0 flex-1">
                    <span className="block font-medium">{row.name}</span>
                    <span className="block text-[13px] text-muted">{row.detail}</span>
                  </span>
                  <Result kind={row.kind}>{row.word}</Result>
                </li>
              ))}
            </ul>
          </div>
        </section>

        <section aria-labelledby="cta-title" className="brand-panel mt-20 flex flex-wrap items-center gap-x-10 gap-y-6 md:mt-32 md:!p-12">
          <div className="min-w-0 flex-[1_1_420px]">
            <h2 id="cta-title" className={H2}>Give your first agent a wallet</h2>
            <p className="mt-3 max-w-[520px] text-[16px] text-soft">Connect a wallet, set a daily limit and an approval line, and your agent can start paying for APIs on Arc Testnet.</p>
          </div>
          <div className="flex flex-wrap gap-2.5">
            <Link href="/home" className={`${BTN1} h-[50px] px-6 text-[16px]`}>Create an agent wallet</Link>
            <Link href="/docs/api" className={`${BTN2} h-[50px] text-[16px]`}>Read the docs</Link>
          </div>
        </section>

        <footer className="mt-20 flex flex-wrap items-center gap-5 border-t border-[rgb(var(--c-line)/0.08)] pt-6 text-[14px] text-muted md:mt-32">
          <Logo size={22} />
          <span>Testnet only. Not for real funds.</span>
          <nav aria-label="Footer" className="ml-auto flex flex-wrap gap-5">
            <Link href="/docs/api" className="hover:text-fg">Docs</Link>
            <Link href="/builders" className="hover:text-fg">Builders</Link>
            <Link href={CONTACT} className="hover:text-fg">Contact</Link>
          </nav>
        </footer>
      </main>
    </div>
  );
}

/** Live platform totals; hidden when the API can't be reached, so the page never shows zeros that aren't real. */
function NumbersStrip() {
  const stats = usePlatformStats();
  if (stats.isError) return null;
  const data = stats.data;
  const figures = [
    {label: "Agents created", value: formatCount(data?.agents.created)},
    {label: "Agent wallets", value: formatCount(data?.agents.wallets)},
    {label: "Settled", value: formatUsd(data?.payments.volumeUsdc)},
    {label: "Swapped", value: formatUsd(data?.swaps.volumeUsdc)}
  ];
  return (
    <section aria-labelledby="numbers-title" className="mt-20 md:mt-32">
      <div className="flex flex-wrap items-baseline justify-between gap-3">
        <h2 id="numbers-title" className={H2}>Nexora so far</h2>
        <Link href="/stats" className="text-link text-[15px]">See all the numbers</Link>
      </div>
      <dl className="mt-6 grid grid-cols-2 gap-x-10 gap-y-6 border-t border-[rgb(var(--c-line)/0.08)] pt-6 md:grid-cols-4">
        {figures.map((figure) => (
          <div key={figure.label}>
            <dt className="text-[14px] text-muted">{figure.label}</dt>
            <dd className="mt-1 text-[36px] font-medium leading-none tracking-[-0.045em] text-fg tabular-nums">
              {stats.isLoading ? <span className="shimmer inline-block h-9 w-24 rounded-md align-middle" /> : figure.value}
            </dd>
          </div>
        ))}
      </dl>
      <p className="mt-4 text-[13px] text-faint">Live from Nexora's testnets.</p>
    </section>
  );
}
