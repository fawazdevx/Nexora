import {useEffect, useRef, useState} from "react";

/*
 * The landing hero: an agent's payments arrive at Nexora's policy gate.
 * One elapsed-time clock drives everything; `scene(t, approvedAt)` is a pure
 * function of it, so playback, pausing and the reduced-motion stills agree.
 * The $4.00 call waits for the visitor: Approve lets it through, otherwise it
 * times out and nothing is paid.
 */

type Kind = "ok" | "wait" | "no" | "skip" | "idle";

const W = 600;
const AGENT = {x: 62, y: 200};
const HOLD = {x: 192, y: 200};
const GATE = {x: 300, y: 200};
const APIS = [
  {name: "northwind.data", y: 96, listed: true},
  {name: "paperline.io", y: 200, listed: true},
  {name: "cheap-data.xyz", y: 304, listed: false}
];

const PAYMENTS = [
  {path: "GET /market-report", price: "$0.05", api: 0, checks: ["ok", "ok", "ok", "ok"] as Kind[], receipt: "market-report"},
  {path: "POST /pdf-extract", price: "$4.00", api: 1, checks: ["ok", "ok", "ok", "wait"] as Kind[], receipt: "pdf-extract"},
  {path: "GET /dump", price: "$0.20", api: 2, checks: ["no", "skip", "skip", "skip"] as Kind[], receipt: "cheap-data dump"}
];

const CHECK_LABELS = ["Service is on the allowlist", "Under $5 per payment", "Fits today's $45 limit", "Under the $1 approval line"];

// Timeline, in seconds.
const T = {
  p1: {inA: 0.3, inB: 1.4, check: 1.5, out: 2.7, done: 3.7},
  p2: {inA: 4.0, inB: 5.1, check: 5.2, wait: 6.3, timeout: 9.6, gone: 10.1},
  p3: {inA: 10.2, inB: 11.3, check: 11.4, bounce: 11.9, gone: 12.9},
  loop: 13.6
};
const P3_START = T.p3.inA;

const clamp = (v: number) => Math.min(1, Math.max(0, v));
const span = (t: number, a: number, b: number) => clamp((t - a) / (b - a));
const glide = (u: number) => u * u * u * (10 - 15 * u + 6 * u * u);
const arrive = (u: number) => 1 - (1 - u) ** 3;

function curve(from: {x: number; y: number}, to: {x: number; y: number}, u: number) {
  // Through the gate, then bend towards the API.
  const c = {x: GATE.x + 70, y: from.y};
  const x = (1 - u) ** 2 * from.x + 2 * (1 - u) * u * c.x + u * u * to.x;
  const y = (1 - u) ** 2 * from.y + 2 * (1 - u) * u * c.y + u * u * to.y;
  return {x, y};
}

type Packet = {index: number; x: number; y: number; opacity: number; tone: Kind; scale?: number};
type Scene = {
  packet: Packet | null;
  checks: Kind[];
  checking: number | null;
  waiting: boolean;
  gateTone: Kind;
  receipts: Array<{label: string; price: string; result: "Settled" | "Blocked" | "Not paid"}>;
  spent: number;
  caption: string;
  /** The $4.00 call went over the approval line and the visitor approved it. */
  approvedRow: boolean;
};

function scene(t: number, approvedAt: number | null): Scene {
  const receipts: Scene["receipts"] = [];
  let spent = 11.62;
  let packet: Packet | null = null;
  let checks: Kind[] = ["idle", "idle", "idle", "idle"];
  let checking: number | null = null;
  let waiting = false;
  let gateTone: Kind = "idle";
  let caption = "research-agent is about to call an API.";
  let approvedRow = false;

  const reveal = (index: number, start: number) => {
    const rows = PAYMENTS[index].checks.map((kind, row) => (t >= start + row * 0.24 ? kind : "idle")) as Kind[];
    return rows;
  };

  // Payment 1: small call, settles automatically.
  const p1 = T.p1;
  if (t >= p1.inA && t < p1.done + 0.4) {
    checking = 0;
    if (t < p1.check) {
      const u = arrive(span(t, p1.inA, p1.inB));
      packet = {index: 0, x: AGENT.x + (HOLD.x - AGENT.x) * u, y: AGENT.y, opacity: span(t, p1.inA, p1.inA + 0.25), tone: "idle"};
      caption = "research-agent wants market data for $0.05.";
    } else if (t < p1.out) {
      packet = {index: 0, ...HOLD, opacity: 1, tone: "idle"};
      caption = "Nexora checks the payment against the policy.";
    } else {
      const u = glide(span(t, p1.out, p1.done));
      packet = {index: 0, ...curve(HOLD, {x: 400, y: APIS[0].y}, u), opacity: 1 - span(t, p1.out + 0.65, p1.done), tone: "ok", scale: 1 - 0.5 * u};
      gateTone = "ok";
      caption = "Every rule passes, so it pays and you get a receipt.";
    }
    checks = reveal(0, p1.check);
  }
  if (t >= p1.done) {
    receipts.push({label: PAYMENTS[0].receipt, price: "$0.05", result: "Settled"});
    spent += 0.05;
  }

  // Payment 2: over the approval line, waits for the visitor.
  const p2 = T.p2;
  const approved = approvedAt !== null && approvedAt >= p2.wait;
  if (t >= p2.inA && t < p3Start(approvedAt)) {
    checking = 1;
    checks = reveal(1, p2.check);
    if (t < p2.check) {
      const u = arrive(span(t, p2.inA, p2.inB));
      packet = {index: 1, x: AGENT.x + (HOLD.x - AGENT.x) * u, y: AGENT.y, opacity: span(t, p2.inA, p2.inA + 0.25), tone: "idle"};
      caption = "Now it wants a $4.00 document extraction.";
    } else if (t < p2.wait || (!approved && t < p2.timeout)) {
      waiting = t >= p2.wait;
      packet = {index: 1, ...HOLD, opacity: 1, tone: waiting ? "wait" : "idle"};
      gateTone = waiting ? "wait" : "idle";
      caption = waiting ? "That's over the $1 approval line, so it waits for you." : "Nexora checks the payment against the policy.";
    } else if (approved && approvedAt !== null) {
      const u = glide(span(t, approvedAt + 0.1, approvedAt + 1.1));
      packet = {index: 1, ...curve(HOLD, {x: 400, y: APIS[1].y}, u), opacity: 1 - span(t, approvedAt + 0.75, approvedAt + 1.1), tone: "ok", scale: 1 - 0.5 * u};
      gateTone = "ok";
      checks = ["ok", "ok", "ok", "ok"];
      approvedRow = true;
      caption = "You approved it, so it pays.";
    } else {
      packet = {index: 1, ...HOLD, opacity: 1 - span(t, p2.timeout, p2.gone), tone: "wait"};
      gateTone = "wait";
      caption = "Nobody approved it, so nothing was paid.";
    }
  }
  if (approved && approvedAt !== null && t >= approvedAt + 1.1) {
    receipts.push({label: PAYMENTS[1].receipt, price: "$4.00", result: "Settled"});
    spent += 4;
  } else if (!approved && t >= p2.timeout) {
    receipts.push({label: PAYMENTS[1].receipt, price: "$4.00", result: "Not paid"});
  }

  // Payment 3: unknown service, turned away at the first rule.
  const p3 = T.p3;
  if (t >= p3.inA && t < p3.gone) {
    checking = 2;
    checks = reveal(2, p3.check);
    if (t < p3.check) {
      const u = arrive(span(t, p3.inA, p3.inB));
      packet = {index: 2, x: AGENT.x + (HOLD.x - AGENT.x) * u, y: AGENT.y, opacity: span(t, p3.inA, p3.inA + 0.25), tone: "idle"};
      caption = "Then it tries a service you never allowed.";
    } else if (t < p3.bounce) {
      packet = {index: 2, ...HOLD, opacity: 1, tone: "no"};
      gateTone = "no";
      caption = "cheap-data.xyz isn't on the allowlist.";
    } else {
      const u = glide(span(t, p3.bounce, p3.gone));
      packet = {index: 2, x: HOLD.x - (HOLD.x - AGENT.x) * u, y: AGENT.y, opacity: 1 - u, tone: "no"};
      gateTone = "no";
      caption = "The agent never signs. You see why.";
    }
  }
  if (t >= p3.bounce) receipts.push({label: PAYMENTS[2].receipt, price: "$0.20", result: "Blocked"});

  if (t >= p3.gone) caption = "Three payments, three receipts, one policy.";

  return {packet, checks, checking, waiting, gateTone, receipts, spent, caption, approvedRow};
}

function p3Start(approvedAt: number | null) {
  return approvedAt !== null && approvedAt >= T.p2.wait ? Math.min(approvedAt + 1.5, P3_START) : P3_START;
}

// Still frames for reduced motion: one per outcome.
const STILLS = [3.0, 7.0, 11.6];

const toneStroke: Record<Kind, string> = {
  ok: "rgb(var(--c-green))",
  wait: "rgb(var(--c-amber))",
  no: "rgb(var(--c-red))",
  skip: "rgb(var(--c-line) / 0.2)",
  idle: "rgb(var(--c-violet) / 0.7)"
};

function CheckIcon({kind}: {kind: Kind}) {
  const base = "flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded-full text-[11px] font-bold transition-colors duration-200";
  if (kind === "ok") return <span aria-hidden="true" className={`${base} bg-[rgb(var(--c-green)/0.18)] text-mint`}>✓</span>;
  if (kind === "wait") return <span aria-hidden="true" className={`${base} bg-[rgb(var(--c-amber)/0.2)] text-amber`}>!</span>;
  if (kind === "no") return <span aria-hidden="true" className={`${base} bg-[rgb(var(--c-red)/0.2)] text-magenta`}>×</span>;
  return <span aria-hidden="true" className={`${base} shadow-[inset_0_0_0_1px_rgb(var(--c-line)/0.18)]`} />;
}

const checkWord: Record<Kind, string> = {ok: "passed", wait: "needs you", no: "failed", skip: "not checked", idle: "not checked yet"};

export function PolicyGate() {
  const [t, setT] = useState(0);
  const [approvedAt, setApprovedAt] = useState<number | null>(null);
  const [paused, setPaused] = useState(false);
  const [visible, setVisible] = useState(true);
  const [reduced, setReduced] = useState(false);
  const [still, setStill] = useState(0);
  const [stillApproved, setStillApproved] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const clock = useRef({t: 0, approvedAt: null as number | null});

  useEffect(() => {
    const query = window.matchMedia("(prefers-reduced-motion: reduce)");
    const update = () => setReduced(query.matches);
    update();
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);

  useEffect(() => {
    const element = root.current;
    if (!element || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(([entry]) => setVisible(entry.isIntersecting), {threshold: 0.15});
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const running = !reduced && !paused && visible;

  useEffect(() => {
    if (!running) return;
    let frame = 0;
    let last = performance.now();
    const tick = (now: number) => {
      if (document.hidden) {
        last = now;
        frame = requestAnimationFrame(tick);
        return;
      }
      const c = clock.current;
      c.t += Math.min(0.05, (now - last) / 1000);
      last = now;
      // An approved payment finishes early; skip ahead to the next one.
      if (c.approvedAt !== null && c.t >= c.approvedAt + 1.5 && c.t < P3_START) c.t = P3_START;
      if (c.t >= T.loop) {
        c.t = 0;
        c.approvedAt = null;
        setApprovedAt(null);
      }
      setT(c.t);
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [running]);

  // In the stills, approving shows the approved payment landing.
  const now = reduced ? (stillApproved ? 7.4 : STILLS[still]) : t;
  const s = scene(now, reduced ? (stillApproved ? 6.3 : null) : approvedAt);
  const current = s.checking !== null ? PAYMENTS[s.checking] : null;

  function approve() {
    if (reduced) {
      setStillApproved(true);
      return;
    }
    clock.current.approvedAt = clock.current.t;
    setApprovedAt(clock.current.t);
  }

  const spentPct = Math.min(100, (s.spent / 45) * 100);

  return (
    <section ref={root} aria-labelledby="gate-title" className="relative min-w-0">
      <h2 id="gate-title" className="sr-only">How Nexora checks an agent's payment</h2>
      <div className="gate-frame relative overflow-hidden rounded-[24px] p-4 sm:p-5">
        {/* Scene */}
        <div className="relative aspect-[600/290] w-full">
          <svg viewBox={`0 50 ${W} 290`} className="absolute inset-0 h-full w-full" aria-hidden="true">
            <defs>
              <linearGradient id="gate-fill" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0" stopColor="rgb(190 170 255)" />
                <stop offset="1" stopColor="rgb(124 77 255)" />
              </linearGradient>
              <filter id="gate-glow" x="-200%" y="-50%" width="500%" height="200%">
                <feGaussianBlur stdDeviation="9" />
              </filter>
            </defs>

            {/* Routes */}
            <path d={`M${AGENT.x + 26} ${AGENT.y} H${GATE.x}`} stroke="rgb(var(--c-line) / 0.16)" strokeWidth="1.5" strokeDasharray="3 6" fill="none" />
            {APIS.map((api) => (
              <path
                key={api.name}
                d={`M${GATE.x} ${GATE.y} Q${GATE.x + 70} ${GATE.y} 480 ${api.y}`}
                stroke={api.listed ? "rgb(var(--c-line) / 0.16)" : "rgb(var(--c-red) / 0.25)"}
                strokeWidth="1.5"
                strokeDasharray="3 6"
                fill="none"
              />
            ))}

            {/* Agent */}
            <circle cx={AGENT.x} cy={AGENT.y} r="26" fill="rgb(var(--c-raised))" stroke="rgb(var(--c-line) / 0.18)" />
            <circle cx={AGENT.x} cy={AGENT.y} r="26" fill="none" stroke="rgb(var(--c-violet) / 0.5)" strokeDasharray="4 5" className={running ? "gate-spin" : ""} style={{transformOrigin: `${AGENT.x}px ${AGENT.y}px`}} />
            <text x={AGENT.x} y={AGENT.y + 5} textAnchor="middle" fontSize="15" fontWeight="600" fill="rgb(var(--c-text))">AI</text>
            <text className="gate-long" x={AGENT.x} y={AGENT.y + 50} textAnchor="middle" fontSize="12" fill="rgb(var(--c-muted))">research-agent</text>
            <text className="gate-short" x={AGENT.x} y={AGENT.y + 54} textAnchor="middle" fontSize="17" fill="rgb(var(--c-muted))">agent</text>

            {/* Gate */}
            <rect x={GATE.x - 9} y={GATE.y - 92} width="18" height="184" rx="9" fill={toneStroke[s.gateTone]} opacity={s.gateTone === "idle" ? 0.35 : 0.7} filter="url(#gate-glow)" style={{transition: "fill 240ms, opacity 240ms"}} />
            <rect x={GATE.x - 6} y={GATE.y - 88} width="12" height="176" rx="6" fill="url(#gate-fill)" />
            <image href="/nexora-mark.png" x={GATE.x - 22} y={GATE.y - 140} width="44" height="44" />
            <text className="gate-label" x={GATE.x} y={GATE.y + 116} textAnchor="middle" fontSize="12" fill="rgb(var(--c-muted))">Your policy</text>

            {/* APIs */}
            {APIS.map((api) => (
              <g key={api.name}>
                <rect x="480" y={api.y - 17} width="112" height="34" rx="10" fill="rgb(var(--c-raised))" stroke={api.listed ? "rgb(var(--c-line) / 0.14)" : "rgb(var(--c-red) / 0.35)"} strokeDasharray={api.listed ? undefined : "4 4"} />
                <text className="gate-long" x="536" y={api.y + 4} textAnchor="middle" fontSize="11.5" fill={api.listed ? "rgb(var(--c-soft))" : "rgb(var(--c-red))"}>{api.name}</text>
                <text className="gate-short" x="536" y={api.y + 6} textAnchor="middle" fontSize="17" fill={api.listed ? "rgb(var(--c-soft))" : "rgb(var(--c-red))"}>{api.name.split(".")[0]}</text>
              </g>
            ))}

            {/* Payment */}
            {s.packet ? (
              <g transform={`translate(${s.packet.x} ${s.packet.y}) scale(${s.packet.scale ?? 1})`} opacity={s.packet.opacity}>
                <rect x="-94" y="-17" width="188" height="34" rx="17" fill="rgb(var(--c-menu))" stroke={toneStroke[s.packet.tone]} strokeWidth="1.5" />
                <text className="gate-path" x="-80" y="4" fontSize="10.5" fontFamily="'Geist Mono', ui-monospace, monospace" fill="rgb(var(--c-soft))">{PAYMENTS[s.packet.index].path}</text>
                <text className="gate-price" x="82" y="4" textAnchor="end" fontSize="12" fontWeight="600" fill="rgb(var(--c-text))">{PAYMENTS[s.packet.index].price}</text>
              </g>
            ) : null}
          </svg>

          {/* The one thing to press. */}
          {s.waiting ? (
            <div className="absolute left-[32%] top-[70%] -translate-x-1/2 sm:top-[61%]">
              <button type="button" onClick={approve} className="gate-approve inline-flex h-8 items-center rounded-full bg-amber px-3.5 text-[13px] sm:h-9 sm:px-4 sm:text-[14px] font-semibold text-[#1a1204] shadow-[0_8px_28px_-6px_rgb(var(--c-amber)/0.7)]">
                Approve $4.00
              </button>
            </div>
          ) : null}
        </div>

        {/* Readout: the check for the payment in flight, and today's spend. */}
        <div className="mt-4 grid gap-4 border-t border-[rgb(var(--c-line)/0.08)] pt-4 sm:grid-cols-[1.25fr_1fr]">
          <div>
            <p className="text-[13px] text-muted">
              Policy check{current ? <> for <span className="font-mono text-[12px] text-soft">{current.path}</span></> : null}
            </p>
            <ul className="mt-2 space-y-1.5">
              {CHECK_LABELS.map((label, row) => (
                <li key={label} className={`flex items-center gap-2.5 text-[13.5px] transition-colors duration-200 ${s.checks[row] === "idle" || s.checks[row] === "skip" ? "text-faint" : "text-soft"}`}>
                  <CheckIcon kind={s.checks[row]} />
                  <span>{row === 3 && s.approvedRow ? "Over $1, approved by you" : label}</span>
                  <span className="sr-only">: {checkWord[s.checks[row]]}</span>
                </li>
              ))}
            </ul>
          </div>
          <div className="min-w-0">
            <div className="flex items-baseline justify-between text-[13px]">
              <span className="text-muted">Spent today</span>
              <span className="font-medium text-fg">${s.spent.toFixed(2)} <span className="text-muted">of $45</span></span>
            </div>
            <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-[rgb(var(--c-line)/0.1)]">
              <div className="h-full rounded-full bg-violet transition-[width] duration-500" style={{width: `${spentPct}%`}} />
            </div>
            <ul className="mt-3 space-y-1 text-[13px]" aria-label="Receipts">
              {s.receipts.length === 0 ? <li className="text-faint">Receipts appear here.</li> : null}
              {s.receipts.map((receipt) => (
                <li key={receipt.label} className="gate-receipt flex items-center gap-2">
                  <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${receipt.result === "Settled" ? "bg-mint" : receipt.result === "Blocked" ? "bg-magenta" : "bg-amber"}`} aria-hidden="true" />
                  <span className="min-w-0 flex-1 truncate text-soft">{receipt.label}</span>
                  <span className="text-muted">{receipt.price}</span>
                  <span className={`w-[64px] text-right ${receipt.result === "Settled" ? "text-mint" : receipt.result === "Blocked" ? "text-magenta" : "text-amber"}`}>{receipt.result}</span>
                </li>
              ))}
            </ul>
          </div>
        </div>
      </div>

      {/* Caption and controls sit outside the moving frame. */}
      <div className="mt-3 flex items-center gap-3 px-1">
        <p aria-live="polite" className="min-w-0 flex-1 text-[14px] text-soft">{s.caption}</p>
        {reduced ? (
          <button type="button" onClick={() => { setStillApproved(false); setStill((value) => (value + 1) % STILLS.length); }} className="secondary-button min-h-9 shrink-0 px-3 text-[13px]">
            Next payment
          </button>
        ) : (
          <button type="button" onClick={() => setPaused((value) => !value)} aria-pressed={paused} className="secondary-button min-h-9 shrink-0 px-3 text-[13px]">
            {paused ? "Play" : "Pause"}
          </button>
        )}
      </div>
    </section>
  );
}
