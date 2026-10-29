import {useEffect, useRef, useState} from "react";
import {motion, useReducedMotion, useScroll, useSpring} from "framer-motion";
import toast from "react-hot-toast";
import {
  ArrowRight,
  Bot,
  Braces,
  ChartNoAxesCombined,
  Check,
  CircleDollarSign,
  Code2,
  Copy,
  FileText,
  Landmark,
  LockKeyhole,
  Network,
  RadioTower,
  ShieldCheck,
  Store,
  WalletCards
} from "lucide-react";
import {navigateTo} from "@/lib/router";
import {usePlatformSnapshot} from "@/hooks/useAppSnapshot";
import {AgentMesh} from "@/components/AgentMesh";
import {StatMetric} from "@/components/StatMetric";

function navigate(event: React.MouseEvent<HTMLAnchorElement>, href: string) {
  event.preventDefault();
  navigateTo(href);
}

const reveal = {
  hidden: {opacity: 0, y: 18},
  visible: {opacity: 1, y: 0}
};

function Reveal({children, className = "", id}: {children: React.ReactNode; className?: string; id?: string}) {
  return (
    <motion.section
      id={id}
      className={className}
      variants={reveal}
      initial="hidden"
      whileInView="visible"
      viewport={{once: true, margin: "-80px"}}
      transition={{duration: 0.5, ease: [0.22, 1, 0.36, 1]}}
    >
      {children}
    </motion.section>
  );
}

/** Mono eyebrow with a leading dash rule — the small technical label above each section. */
function Eyebrow({children}: {children: React.ReactNode}) {
  return (
    <p className="flex items-center gap-3 font-mono text-xs uppercase tracking-[0.22em] text-orchid">
      <span className="h-px w-8 bg-orchid/40" />
      {children}
    </p>
  );
}

/** Oversized section headline: bright lead line + dimmed second line, both closing with a period. */
function SectionHeading({lead, dim, className = ""}: {lead: string; dim?: string; className?: string}) {
  return (
    <h2 className={`mt-5 text-4xl font-semibold leading-[1.05] tracking-tight text-white md:text-5xl lg:text-[3.4rem] ${className}`}>
      {lead}
      {dim ? (
        <>
          <br />
          <span className="text-slate-500">{dim}</span>
        </>
      ) : null}
    </h2>
  );
}

const capabilities = [
  {
    title: "Agent wallet policies",
    copy: "Create agent wallets, set daily limits, transaction caps, contract allowlists, and recipient allowlists before agents spend.",
    icon: ShieldCheck
  },
  {
    title: "x402 API payments",
    copy: "Publish paid APIs, protect endpoints with the Nexora SDK, and settle per-request USDC payments through the facilitator.",
    icon: RadioTower
  },
  {
    title: "Escrow for work",
    copy: "Hold USDC for service work, track deliverables, verify completion, and route platform fees to treasury.",
    icon: LockKeyhole
  },
  {
    title: "Arc Swap + Save/Earn",
    copy: "Compare Arc liquidity routes and route USDC into Save/Earn opportunities. These flows currently run on Arc only.",
    icon: ChartNoAxesCombined
  }
];

const userSteps = [
  "Connect wallet",
  "Create agent wallet",
  "Save spending policy",
  "Pay for services, use escrow, swap, or Save/Earn"
];

const ROMAN = ["I", "II", "III", "IV"];

const infra: Array<[string, string, typeof Network]> = [
  ["Primary network", "Arc Testnet", Network],
  ["Settlement asset", "USDC", CircleDollarSign],
  ["Payment protocol", "x402", RadioTower],
  ["Wallet layer", "Circle agent wallets", WalletCards],
  ["SDK package", "@nexorafi/x402", Braces]
];

/** Real Nexora stack — rendered as wordmarks in the marquee (no third-party logo assets are invented). */
const stack: Array<[string, string]> = [
  ["Circle", "Agent wallets"],
  ["Arc", "Primary network"],
  ["USDC", "Settlement asset"],
  ["x402", "Payment protocol"],
  ["ERC-3009", "Authorization transfers"],
  ["wagmi", "Wallet hooks"],
  ["viem", "EVM client"],
  ["@nexorafi/x402", "SDK"]
];

// Usage — the app is free; agents pay per call to consume paid APIs; publishers earn per call.
const usage: Array<{name: string; price: string; note: string; icon: typeof Network; points: string[]}> = [
  {
    name: "Use the app",
    price: "Free",
    note: "on Arc Testnet",
    icon: WalletCards,
    points: [
      "Connect a wallet and create agent wallets",
      "Set daily limits, transaction caps, and allowlists",
      "Use escrow, Arc swap, and Save/Earn",
      "No subscription required to start"
    ]
  },
  {
    name: "Agents pay per call",
    price: "Per request",
    note: "in USDC",
    icon: Bot,
    points: [
      "Agent wallets pay per request to call paid APIs",
      "Each call is checked against its policy first",
      "Daily caps, transaction caps, and allowlists apply",
      "Authorized and settled through the x402 facilitator"
    ]
  },
  {
    name: "Publish & earn",
    price: "You set the price",
    note: "per request, in USDC",
    icon: RadioTower,
    points: [
      "Price each endpoint in USDC and publish it",
      "Protect routes with @nexorafi/x402",
      "Nexora takes 2% of settled volume to treasury",
      "You are the payee — you keep the net"
    ]
  }
];

// Optional subscriptions — real USDC plans (paid to treasury) that unlock features.
const plans: Array<{name: string; price: string; note: string; points: string[]}> = [
  {
    name: "Developer analytics",
    price: "29 USDC",
    note: "per month",
    points: [
      "Per-service gross, fee, and net revenue",
      "Paid execution receipts with x402 links",
      "Builder revenue dashboard"
    ]
  },
  {
    name: "Premium agent automation",
    price: "49 USDC",
    note: "per month",
    points: [
      "Weekly and monthly spending budgets",
      "Cooldowns, expiry, and max API unit limits",
      "On-chain policy enforcement for payments"
    ]
  },
  {
    name: "Enterprise wallet policy",
    price: "299 USDC",
    note: "per month",
    points: [
      "Multi-agent policy management",
      "Compliance export",
      "Team review workflow"
    ]
  }
];

const navLinks = [
  {id: "platform", label: "Platform"},
  {id: "developers", label: "Developers"},
  {id: "stack", label: "Stack"},
  {id: "fees", label: "Fees"},
  {id: "security", label: "Security"}
];

/** Install commands per package manager — swapped by the tabs above the code window. */
const PKGS = {npm: "npm install", pnpm: "pnpm add", yarn: "yarn add", bun: "bun add"} as const;
type Pkg = keyof typeof PKGS;

const CODE_BODY = `import { nexoraX402 } from "@nexorafi/x402";

app.get("/paid-report",
  nexoraX402({
    facilitatorUrl: "https://nexorafibackend.vercel.app",
    payTo: "0xYourPublisherWallet",
    asset: "0x3600000000000000000000000000000000000000",
    price: "0.05",
    network: "arc-testnet"
  }),
  (_req, res) => res.json({ ok: true })
);`;

export default function LandingPage() {
  const heroVideoRef = useRef<HTMLVideoElement>(null);
  const snapshot = usePlatformSnapshot();
  const loading = snapshot.isLoading;
  const stats = snapshot.data?.stats;
  const services = snapshot.data?.services.length ?? 0;
  const agentWallets = stats?.agentWallets ?? 0;
  const settled = stats?.usdcSettled ?? 0;
  const policySaves = stats?.policySaves ?? 0;

  const activeSection = useActiveSection(navLinks.map((link) => link.id));

  // Thin scroll-progress bar pinned under the header.
  const {scrollYProgress} = useScroll();
  const progress = useSpring(scrollYProgress, {stiffness: 120, damping: 30, mass: 0.3});


  useEffect(() => {
    const video = heroVideoRef.current;
    if (!video) return;
    video.muted = true;
    video.play().catch(() => {

    });
  }, []);

  return (
    <div className="relative min-h-screen overflow-hidden bg-[#06070b] text-slate-100">
      {/* Ambient hero video — always plays (muted, looping). Poster shows while it buffers. */}
      <video
        ref={heroVideoRef}
        autoPlay
        loop
        muted
        playsInline
        preload="auto"
        poster="/hero_image.png"
        aria-hidden="true"
        className="pointer-events-none fixed inset-0 h-full w-full object-cover object-center opacity-45"
      >
        <source src="https://res.cloudinary.com/dnwepvl90/video/upload/v1782729464/nexora-vid_kuykaw.mp4" type="video/mp4" />
      </video>
      <div className="pointer-events-none fixed inset-0 bg-[linear-gradient(90deg,rgba(6,7,11,0.86)_0%,rgba(6,7,11,0.58)_48%,rgba(6,7,11,0.84)_100%),linear-gradient(180deg,rgba(12,16,24,0.64),rgba(6,7,11,0.94))]" />
      <div className="aurora pointer-events-none fixed inset-0" />
      <div className="grain pointer-events-none fixed inset-0" />

      <header className="sticky top-0 z-30 border-b border-white/[0.08] bg-[#06070b]/70 px-4 py-4 backdrop-blur-xl md:px-6">
        <div className="mx-auto flex max-w-[1440px] items-center justify-between gap-4">
          <a href="/" onClick={(event) => navigate(event, "/")} className="flex items-center transition hover:opacity-90">
            <img src="/nexora-wordmark-tight.png" alt="Nexora" className="h-8 w-auto" />
          </a>
          <nav className="hidden items-center gap-7 text-sm font-medium text-slate-400 lg:flex">
            {navLinks.map((link) => (
              <a
                key={link.id}
                href={`#${link.id}`}
                className={`relative transition hover:text-white ${activeSection === link.id ? "text-white" : ""}`}
              >
                {link.label}
                {activeSection === link.id && (
                  <motion.span
                    layoutId="nav-active"
                    className="absolute -bottom-1.5 left-0 right-0 h-0.5 rounded-full bg-gradient-to-r from-plasma to-mint"
                  />
                )}
              </a>
            ))}
          </nav>
          <div className="flex items-center gap-3">
            <a href="/docs/api" onClick={(event) => navigate(event, "/docs/api")} className="secondary-button hidden min-h-10 px-4 py-2 text-sm sm:inline-flex">
              Docs
            </a>
            <a href="/home" onClick={(event) => navigate(event, "/home")} className="action-button min-h-10 px-4 py-2 text-sm">
              Launch App
              <ArrowRight size={15} />
            </a>
          </div>
        </div>
        <motion.div
          className="absolute bottom-0 left-0 right-0 h-px origin-left bg-gradient-to-r from-plasma via-orchid to-mint"
          style={{scaleX: progress}}
        />
      </header>

      <main className="relative z-10">
        <section className="relative mx-auto grid min-h-[calc(100vh-72px)] max-w-[1440px] items-center gap-12 px-4 py-16 md:px-6 lg:grid-cols-[1fr_440px]">
          <AgentMesh />
          <motion.div className="relative" initial={{opacity: 0, y: 20}} animate={{opacity: 1, y: 0}} transition={{duration: 0.55}}>
            <div className="inline-flex items-center gap-2 rounded-full border border-mint/20 bg-mint/10 px-4 py-2 text-sm font-semibold text-mint">
              <span className="relative flex h-2 w-2">
                <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-mint opacity-75" />
                <span className="relative inline-flex h-2 w-2 rounded-full bg-mint" />
              </span>
              Built for Arc USDC workflows
            </div>
            <h1 className="mt-7 max-w-4xl text-5xl font-semibold leading-[1.0] tracking-[-0.02em] text-white md:text-6xl xl:text-7xl">
              The financial control layer for{" "}
              <span className="bg-gradient-to-r from-orchid via-plasma to-mint bg-clip-text text-transparent">
                AI agents
              </span>{" "}
              <span className="text-slate-500">and USDC applications.</span>
            </h1>
            <p className="mt-6 max-w-2xl text-lg leading-8 text-slate-300/90">
              Create Circle agent wallets, set spending policies and approval queues, sell paid APIs with x402, manage escrow, and use Arc USDC across Gateway, swap, and Save/Earn flows.
            </p>
            <div className="mt-8 flex flex-wrap gap-3">
              <a href="/home" onClick={(event) => navigate(event, "/home")} className="action-button px-6">
                Launch App
                <ArrowRight size={17} />
              </a>
              <a href="/docs/api" onClick={(event) => navigate(event, "/docs/api")} className="secondary-button px-6">
                Read Docs
                <FileText size={17} />
              </a>
            </div>

            <div className="mt-10 max-w-3xl">
              <p className="mb-3 flex items-center gap-2 font-mono text-xs uppercase tracking-[0.18em] text-slate-500">
                <span className="relative flex h-1.5 w-1.5">
                  <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-mint opacity-75" />
                  <span className="relative inline-flex h-1.5 w-1.5 rounded-full bg-mint" />
                </span>
                Live · Arc Testnet
              </p>
              <div className="grid gap-3 sm:grid-cols-4">
                <StatMetric value={settled} prefix="$" decimals={2} label="Settled volume" loading={loading} accent />
                <StatMetric value={services} label="Published services" loading={loading} />
                <StatMetric value={agentWallets} label="Agent wallets" loading={loading} />
                <StatMetric value={policySaves} label="Policies saved" loading={loading} />
              </div>
            </div>
          </motion.div>

          <motion.aside
            className="relative overflow-hidden rounded-2xl border border-white/[0.1] bg-gradient-to-br from-panel/88 to-panel/72 shadow-neon backdrop-blur-2xl"
            initial={{opacity: 0, y: 20}}
            animate={{opacity: 1, y: 0}}
            transition={{duration: 0.55, delay: 0.1}}
          >
            <div className="border-b border-white/[0.08] bg-black/20 p-4">
              <img
                src="/nexora-banner.png"
                alt="Nexora app preview"
                className="aspect-[16/10] w-full rounded-xl border border-white/[0.08] object-cover"
                loading="eager"
                decoding="async"
              />
            </div>
            <div className="p-6">
              <p className="section-kicker flex items-center gap-2">
                <span className="inline-flex h-1.5 w-1.5 rounded-full bg-mint shadow-[0_0_8px_rgba(110,231,183,0.8)]" />
                Live infrastructure
              </p>
              <h2 className="mt-3 text-2xl font-semibold text-white">Agent finance, not another wallet dashboard.</h2>
              <div className="mt-6 grid gap-3">
                {infra.map(([label, value, Icon]) => (
                  <div key={label} className="surface flex items-center justify-between gap-3 px-4 py-3">
                    <div className="flex items-center gap-3">
                      <Icon size={17} className="text-orchid" />
                      <span className="text-sm text-slate-400">{label}</span>
                    </div>
                    <span className="text-right text-sm font-semibold text-white">{value}</span>
                  </div>
                ))}
              </div>
              <p className="mt-5 text-sm leading-6 text-slate-500">
                Swap and Save/Earn are Arc-only today. Arbitrum Sepolia and Base Sepolia are wired for core Nexora contract flows.
              </p>
            </div>
          </motion.aside>
        </section>

        <Reveal id="platform" className="mx-auto max-w-[1440px] px-4 py-14 md:px-6">
          <div className="mb-10 max-w-3xl">
            <Eyebrow>What Nexora does</Eyebrow>
            <SectionHeading lead="A control plane for agent payments." dim="USDC services, under your rules." />
          </div>
          <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
            {/* Feature cell spans two columns on wide screens for a bento rhythm. */}
            <article className="bento-feature flex flex-col justify-between md:col-span-2 md:row-span-2">
              <div>
                <div className="mb-5 flex items-center justify-between">
                  <div className="flex h-12 w-12 items-center justify-center rounded-xl border border-mint/20 bg-mint/10 text-mint">
                    <ShieldCheck size={22} />
                  </div>
                  <span className="font-mono text-sm text-slate-500">01</span>
                </div>
                <h3 className="text-2xl font-semibold text-white">{capabilities[0].title}</h3>
                <p className="mt-3 max-w-xl text-[15px] leading-7 text-slate-300/90">{capabilities[0].copy}</p>
              </div>
              <div className="mt-6 flex flex-wrap gap-2">
                {["Daily limits", "Transaction caps", "Contract allowlists", "Recipient allowlists"].map((tag) => (
                  <span key={tag} className="status-pill text-mint/90">{tag}</span>
                ))}
              </div>
            </article>
            {capabilities.slice(1).map((item, index) => {
              const Icon = item.icon;
              return (
                <article key={item.title} className="panel">
                  <div className="mb-5 flex items-center justify-between">
                    <div className="flex h-11 w-11 items-center justify-center rounded-lg border border-white/[0.08] bg-white/[0.04] text-orchid">
                      <Icon size={20} />
                    </div>
                    <span className="font-mono text-sm text-slate-500">{String(index + 2).padStart(2, "0")}</span>
                  </div>
                  <h3 className="text-lg font-semibold text-white">{item.title}</h3>
                  <p className="mt-3 text-sm leading-6 text-slate-400">{item.copy}</p>
                </article>
              );
            })}
          </div>
        </Reveal>

        <Reveal id="developers" className="mx-auto grid max-w-[1440px] gap-5 px-4 py-14 md:px-6 lg:grid-cols-[0.9fr_1.1fr]">
          <div className="panel">
            <Eyebrow>For developers</Eyebrow>
            <SectionHeading lead="Monetize API routes with x402." dim="Settle per request in USDC." className="lg:text-5xl" />
            <p className="muted-copy mt-5">
              Use the Nexora SDK to return payment requirements, verify signed payment headers, settle USDC payments, and serve paid responses.
            </p>
            <div className="mt-6 flex flex-wrap gap-3">
              <a href="/docs/api" onClick={(event) => navigate(event, "/docs/api")} className="action-button">SDK Docs</a>
              <a href="/x402/playground" onClick={(event) => navigate(event, "/x402/playground")} className="secondary-button">x402 Playground</a>
            </div>
          </div>
          <CodeWindow />
        </Reveal>

        <Reveal id="users" className="mx-auto grid max-w-[1440px] gap-5 px-4 py-14 md:px-6 lg:grid-cols-[1fr_0.9fr]">
          <div className="panel">
            <Eyebrow>For users</Eyebrow>
            <SectionHeading lead="A safer way to let agents spend." dim="Four steps to guardrailed USDC." className="lg:text-5xl" />
            <div className="mt-8 grid gap-3">
              {userSteps.map((step, index) => (
                <div key={step} className="surface flex items-center gap-5 px-5 py-4">
                  <span className="w-8 shrink-0 font-mono text-2xl font-semibold text-white/25">{ROMAN[index]}</span>
                  <span className="font-medium text-white">{step}</span>
                </div>
              ))}
            </div>
          </div>
          <div className="panel">
            <Eyebrow>Public surfaces</Eyebrow>
            <div className="mt-6 grid gap-3">
              <SurfaceLink href="/marketplace" icon={<Store size={18} />} title="Marketplace" copy="Discover and buy paid APIs." />
              <SurfaceLink href="/builders" icon={<Bot size={18} />} title="Builder directory" copy="View builders and published services." />
              <SurfaceLink href="/revenue" icon={<Landmark size={18} />} title="Revenue proof" copy="Separate treasury fees from gross volume." />
            </div>
          </div>
        </Reveal>

        <Reveal id="stack" className="mx-auto max-w-[1440px] px-4 py-14 md:px-6">
          <div className="mb-10 max-w-3xl">
            <Eyebrow>Built on</Eyebrow>
            <SectionHeading lead="Works with the stack you trust." dim="No rip-and-replace." />
          </div>
          <StackMarquee />
        </Reveal>

        <Reveal id="fees" className="mx-auto max-w-[1440px] px-4 py-14 md:px-6">
          <div className="mb-10 max-w-3xl">
            <Eyebrow>Pricing</Eyebrow>
            <SectionHeading lead="Free to build." dim="Pay for usage, subscribe for scale." />
            <p className="muted-copy mt-5">
              The app is free on Arc Testnet. Agents pay per call to use paid APIs, publishers keep the revenue minus a 2% platform fee, and optional USDC plans unlock analytics and advanced automation.
            </p>
          </div>

          {/* Usage — free core, the agent pay-per-call loop, and the publisher earn side. */}
          <div className="grid gap-4 lg:grid-cols-3">
            {usage.map((tier) => {
              const Icon = tier.icon;
              return (
                <article key={tier.name} className="panel flex flex-col">
                  <div className="flex h-11 w-11 items-center justify-center rounded-lg border border-white/[0.08] bg-white/[0.04] text-orchid">
                    <Icon size={20} />
                  </div>
                  <h3 className="mt-5 text-lg font-semibold text-white">{tier.name}</h3>
                  <div className="mt-3 flex items-baseline gap-2">
                    <span className="text-3xl font-semibold tracking-tight text-white">{tier.price}</span>
                    <span className="text-sm text-slate-500">{tier.note}</span>
                  </div>
                  <div className="mt-6 grid gap-3">
                    {tier.points.map((point) => (
                      <div key={point} className="flex items-start gap-3 text-sm leading-6 text-slate-300">
                        <Check size={16} className="mt-0.5 shrink-0 text-mint" />
                        <span>{point}</span>
                      </div>
                    ))}
                  </div>
                </article>
              );
            })}
          </div>

          {/* Optional subscriptions — real USDC plans, priced from the backend monetization config. */}
          <div className="mt-12">
            <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
              <div>
                <Eyebrow>Optional subscriptions</Eyebrow>
                <h3 className="mt-4 text-2xl font-semibold text-white md:text-3xl">Subscribe only when you need more.</h3>
              </div>
              <a href="/automation" onClick={(event) => navigate(event, "/automation")} className="secondary-button">
                Manage plans
                <ArrowRight size={15} />
              </a>
            </div>
            <div className="grid gap-4 lg:grid-cols-3">
              {plans.map((plan) => (
                <article key={plan.name} className="surface flex flex-col p-6">
                  <h4 className="text-base font-semibold text-white">{plan.name}</h4>
                  <div className="mt-3 flex items-baseline gap-2">
                    <span className="text-2xl font-semibold tracking-tight text-white">{plan.price}</span>
                    <span className="text-sm text-slate-500">{plan.note}</span>
                  </div>
                  <div className="mt-5 grid gap-2.5">
                    {plan.points.map((point) => (
                      <div key={point} className="flex items-start gap-2.5 text-sm leading-6 text-slate-400">
                        <Check size={15} className="mt-0.5 shrink-0 text-mint/80" />
                        <span>{point}</span>
                      </div>
                    ))}
                  </div>
                </article>
              ))}
            </div>
            <p className="mt-5 text-sm text-slate-500">
              Plus a one-time <span className="text-slate-300">Verified builder badge</span> for 15 USDC. Plans are paid in USDC to the Nexora treasury per period — nothing auto-charges.{" "}
              <a href="/revenue" onClick={(event) => navigate(event, "/revenue")} className="text-orchid transition hover:text-white">
                See revenue proof
              </a>
              .
            </p>
          </div>
        </Reveal>

        <Reveal id="security" className="mx-auto max-w-[1440px] px-4 py-14 md:px-6">
          <div className="panel grid gap-6 lg:grid-cols-[0.8fr_1.2fr]">
            <div>
              <Eyebrow>Security and limits</Eyebrow>
              <SectionHeading lead="Explicit controls before mainnet." dim="You can see what's live." className="lg:text-4xl" />
              <p className="muted-copy mt-5">
                Nexora keeps policy limits, fee routing, and network support visible so users can understand what is live and what is still testnet-only.
              </p>
            </div>
            <div className="grid gap-3 md:grid-cols-2">
              {[
                "Arc Testnet is the primary deployment.",
                "Swap and Save/Earn currently work only on Arc.",
                "Treasury wallet balance is the source of truth for collected USDC.",
                "Contracts are upgradeable; app env should use proxy addresses.",
                "Agent policies use caps and allowlists before autonomous spending.",
                "x402 SDK payments include signature and replay checks."
              ].map((item) => (
                <div key={item} className="surface flex items-start gap-3 px-4 py-3 text-sm leading-6 text-slate-300">
                  <Check size={16} className="mt-0.5 shrink-0 text-mint" />
                  <span>{item}</span>
                </div>
              ))}
            </div>
          </div>
        </Reveal>

        <Reveal className="mx-auto max-w-[1440px] px-4 py-16 md:px-6">
          <div className="panel flex flex-col items-start justify-between gap-5 md:flex-row md:items-center">
            <div>
              <Eyebrow>Build with Nexora</Eyebrow>
              <SectionHeading lead="Start with an agent wallet." dim="Or integrate the x402 SDK." className="lg:text-4xl" />
            </div>
            <div className="flex flex-wrap gap-3">
              <a href="/home" onClick={(event) => navigate(event, "/home")} className="action-button">Open Console</a>
              <a href="/docs/api" onClick={(event) => navigate(event, "/docs/api")} className="secondary-button">Read Docs</a>
            </div>
          </div>
        </Reveal>
      </main>
    </div>
  );
}

/** Full-bleed marquee of the real Nexora stack, two rows drifting in opposite directions. */
function StackMarquee() {
  return (
    <div className="relative overflow-hidden py-2">
      <div className="pointer-events-none absolute inset-y-0 left-0 z-10 w-16 bg-gradient-to-r from-[#06070b] to-transparent md:w-28" />
      <div className="pointer-events-none absolute inset-y-0 right-0 z-10 w-16 bg-gradient-to-l from-[#06070b] to-transparent md:w-28" />
      <div className="flex flex-col gap-4">
        <MarqueeRow duration={34} />
        <MarqueeRow duration={40} reverse />
      </div>
    </div>
  );
}

function MarqueeRow({reverse = false, duration = 34}: {reverse?: boolean; duration?: number}) {
  const reduceMotion = useReducedMotion();
  const items = reverse ? [...stack].reverse() : stack;
  const row = [...items, ...items];
  return (
    <motion.div
      className="flex w-max gap-4"
      animate={reduceMotion ? undefined : {x: reverse ? ["-50%", "0%"] : ["0%", "-50%"]}}
      transition={{duration, ease: "linear", repeat: Infinity}}
    >
      {row.map(([name, category], index) => (
        <div key={`${name}-${index}`} className="surface flex shrink-0 items-center gap-3 px-6 py-4">
          <span className="text-base font-semibold text-white">{name}</span>
          <span className="whitespace-nowrap text-sm text-slate-500">{category}</span>
        </div>
      ))}
    </motion.div>
  );
}

/** Code block with macOS-style window chrome, package-manager tabs, light syntax tokens, and a copy button. */
function CodeWindow() {
  const [copied, setCopied] = useState(false);
  const [pkg, setPkg] = useState<Pkg>("npm");

  const fullSample = `${PKGS[pkg]} @nexorafi/x402\n\n${CODE_BODY}`;

  async function copy() {
    try {
      await navigator.clipboard.writeText(fullSample);
      setCopied(true);
      toast.success("Copied to clipboard");
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      toast.error("Copy failed");
    }
  }

  return (
    <div className="overflow-hidden rounded-2xl border border-white/[0.1] bg-[#050813] shadow-neon">
      <div className="flex items-center justify-between border-b border-white/[0.08] px-4 py-3">
        <div className="flex items-center gap-3">
          <div className="flex items-center gap-1.5">
            <span className="h-3 w-3 rounded-full bg-[#ff5f57]" />
            <span className="h-3 w-3 rounded-full bg-[#febc2e]" />
            <span className="h-3 w-3 rounded-full bg-[#28c840]" />
          </div>
          <span className="flex items-center gap-2 text-xs font-medium text-slate-500">
            <Code2 size={14} />
            protect-route.ts
          </span>
        </div>
        <button
          type="button"
          onClick={copy}
          className="inline-flex items-center gap-1.5 rounded-lg border border-white/[0.1] bg-white/[0.04] px-2.5 py-1 text-xs font-medium text-slate-300 transition hover:border-plasma/40 hover:text-white"
        >
          {copied ? <Check size={13} className="text-mint" /> : <Copy size={13} />}
          {copied ? "Copied" : "Copy"}
        </button>
      </div>
      <div className="flex items-center gap-1 border-b border-white/[0.08] px-4 py-2">
        {(Object.keys(PKGS) as Pkg[]).map((key) => (
          <button
            key={key}
            type="button"
            onClick={() => setPkg(key)}
            className={`rounded-md px-2.5 py-1 font-mono text-xs transition ${
              pkg === key ? "bg-white/[0.08] text-white" : "text-slate-500 hover:text-slate-300"
            }`}
          >
            {key}
          </button>
        ))}
      </div>
      <pre className="overflow-x-auto p-5 text-[13px] leading-6">
        <code>
          <span className="text-slate-500">{PKGS[pkg]} </span>
          <span className="text-mint">@nexorafi/x402</span>
          {"\n\n"}
          <span className="text-orchid">import</span>
          <span className="text-slate-200"> {"{ nexoraX402 }"} </span>
          <span className="text-orchid">from</span>
          <span className="text-mint"> "@nexorafi/x402"</span>
          <span className="text-slate-200">;</span>
          {"\n\n"}
          <span className="text-slate-200">app.</span>
          <span className="text-cyan">get</span>
          <span className="text-slate-200">(</span>
          <span className="text-mint">"/paid-report"</span>
          <span className="text-slate-200">,</span>
          {"\n  "}
          <span className="text-cyan">nexoraX402</span>
          <span className="text-slate-200">({"{"}</span>
          {"\n    "}
          <span className="text-slate-400">facilitatorUrl</span>
          <span className="text-slate-200">: </span>
          <span className="text-mint">"https://nexorafibackend.vercel.app"</span>
          <span className="text-slate-200">,</span>
          {"\n    "}
          <span className="text-slate-400">payTo</span>
          <span className="text-slate-200">: </span>
          <span className="text-mint">"0xYourPublisherWallet"</span>
          <span className="text-slate-200">,</span>
          {"\n    "}
          <span className="text-slate-400">asset</span>
          <span className="text-slate-200">: </span>
          <span className="text-mint">"0x3600000000000000000000000000000000000000"</span>
          <span className="text-slate-200">,</span>
          {"\n    "}
          <span className="text-slate-400">price</span>
          <span className="text-slate-200">: </span>
          <span className="text-mint">"0.05"</span>
          <span className="text-slate-200">,</span>
          {"\n    "}
          <span className="text-slate-400">network</span>
          <span className="text-slate-200">: </span>
          <span className="text-mint">"arc-testnet"</span>
          {"\n  "}
          <span className="text-slate-200">{"}"}),</span>
          {"\n  "}
          <span className="text-slate-200">(_req, res) </span>
          <span className="text-orchid">{"=>"}</span>
          <span className="text-slate-200"> res.</span>
          <span className="text-cyan">json</span>
          <span className="text-slate-200">({"{ ok: "}</span>
          <span className="text-amber">true</span>
          <span className="text-slate-200">{" })"}</span>
          {"\n"}
          <span className="text-slate-200">);</span>
        </code>
      </pre>
    </div>
  );
}

function SurfaceLink({href, icon, title, copy}: {href: string; icon: React.ReactNode; title: string; copy: string}) {
  return (
    <a href={href} onClick={(event) => navigate(event, href)} className="surface flex items-center gap-4 px-4 py-3 transition hover:border-plasma/30">
      <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-white/[0.08] bg-white/[0.04] text-orchid">
        {icon}
      </div>
      <div>
        <p className="font-semibold text-white">{title}</p>
        <p className="mt-1 text-sm text-slate-400">{copy}</p>
      </div>
    </a>
  );
}

/** Tracks which section is in view so the header nav can highlight it. */
function useActiveSection(ids: string[]) {
  const [active, setActive] = useState<string>(ids[0] ?? "");
  const idsRef = useRef(ids);
  idsRef.current = ids;

  useEffect(() => {
    const observer = new IntersectionObserver(
      (entries) => {
        const visible = entries
          .filter((entry) => entry.isIntersecting)
          .sort((a, b) => b.intersectionRatio - a.intersectionRatio);
        if (visible[0]) setActive(visible[0].target.id);
      },
      {rootMargin: "-45% 0px -45% 0px", threshold: [0, 0.25, 0.5, 1]}
    );

    const elements = idsRef.current
      .map((id) => document.getElementById(id))
      .filter((el): el is HTMLElement => Boolean(el));
    elements.forEach((el) => observer.observe(el));
    return () => observer.disconnect();
  }, []);

  return active;
}
