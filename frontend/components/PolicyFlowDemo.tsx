import {useCallback, useEffect, useRef, useState} from "react";
import {BadgeCheck, Bot, Check, FileText, RotateCcw, ShieldCheck} from "lucide-react";

/**
 * Hero walkthrough of one real Nexora flow: an agent calls a paid API, its
 * policy is checked, the x402 payment is authorized, and USDC settles with a
 * receipt. Values are illustrative.
 *
 * One elapsed-time clock drives a deterministic stage function. Autoplay
 * pauses offscreen, in hidden tabs, and as soon as the visitor picks a step.
 * With reduced motion it shows the final state and steps are manual.
 */

const LOOP_MS = 7_000;
// Stage start times in ms; the last stage holds until the loop wraps.
const STAGE_START = [0, 1_200, 2_900, 4_100] as const;
const STAGES = ["Request", "Policy", "Authorize", "Settle"] as const;
type Stage = 0 | 1 | 2 | 3;

const CHECKS = [
  {label: "Per-transaction cap", value: "0.05 ≤ 1.00 USDC"},
  {label: "Daily limit", value: "4.25 of 10.00 USDC"},
  {label: "Service allowlist", value: "market-report"}
];
const CHECK_STAGGER_MS = 320;

function prefersReducedMotion() {
  return typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function stageAt(elapsed: number): Stage {
  const t = elapsed % LOOP_MS;
  if (t >= STAGE_START[3]) return 3;
  if (t >= STAGE_START[2]) return 2;
  if (t >= STAGE_START[1]) return 1;
  return 0;
}

function checksVisibleAt(elapsed: number, stage: Stage) {
  if (stage > 1) return CHECKS.length;
  if (stage < 1) return 0;
  const sinceStart = (elapsed % LOOP_MS) - STAGE_START[1];
  return Math.min(CHECKS.length, 1 + Math.floor(sinceStart / CHECK_STAGGER_MS));
}

export function PolicyFlowDemo() {
  const rootRef = useRef<HTMLDivElement>(null);
  const progressRef = useRef<HTMLDivElement>(null);
  // Read the preference before the first paint so reduced motion starts on
  // the final frame instead of flashing the first one.
  const [reduceMotion, setReduceMotion] = useState(prefersReducedMotion);
  const [manual, setManual] = useState(false);
  const [stage, setStage] = useState<Stage>(() => (prefersReducedMotion() ? 3 : 0));
  const [checksVisible, setChecksVisible] = useState(() => (prefersReducedMotion() ? CHECKS.length : 0));

  useEffect(() => {
    const query = window.matchMedia("(prefers-reduced-motion: reduce)");
    const apply = () => setReduceMotion(query.matches);
    apply();
    query.addEventListener("change", apply);
    return () => query.removeEventListener("change", apply);
  }, []);

  const autoplay = !manual && !reduceMotion;

  useEffect(() => {
    if (!autoplay) return;
    const root = rootRef.current;
    let frame = 0;
    let elapsed = 0;
    let last: number | null = null;
    let onScreen = true;

    const tick = (now: number) => {
      if (last !== null && onScreen && !document.hidden) elapsed += now - last;
      last = now;
      const next = stageAt(elapsed);
      setStage(next);
      setChecksVisible(checksVisibleAt(elapsed, next));
      if (progressRef.current) {
        progressRef.current.style.transform = `scaleX(${(elapsed % LOOP_MS) / LOOP_MS})`;
      }
      frame = window.requestAnimationFrame(tick);
    };

    const observer = root
      ? new IntersectionObserver(([entry]) => {
          onScreen = entry?.isIntersecting ?? true;
        })
      : null;
    if (root && observer) observer.observe(root);
    frame = window.requestAnimationFrame(tick);
    return () => {
      window.cancelAnimationFrame(frame);
      observer?.disconnect();
    };
  }, [autoplay]);

  // Reduced motion: a static, readable final frame.
  useEffect(() => {
    if (reduceMotion && !manual) {
      setStage(3);
      setChecksVisible(CHECKS.length);
    }
  }, [reduceMotion, manual]);

  const select = useCallback((next: Stage) => {
    setManual(true);
    setStage(next);
    setChecksVisible(next >= 1 ? CHECKS.length : 0);
    if (progressRef.current) progressRef.current.style.transform = "scaleX(0)";
  }, []);

  const replay = useCallback(() => {
    setStage(0);
    setChecksVisible(0);
    setManual(false);
  }, []);

  return (
    <div ref={rootRef} className="flex flex-col gap-4">
      <div className="flex items-center justify-between gap-3">
        <p className="section-kicker flex items-center gap-2">
          <span className="inline-flex h-1.5 w-1.5 rounded-full bg-mint shadow-[0_0_8px_rgba(110,231,183,0.8)]" />
          How an agent pays
        </p>
        <span className="font-mono text-[11px] uppercase tracking-[0.16em] text-slate-500">Example</span>
      </div>

      {/* Request: the agent hits a paid endpoint and gets a 402. */}
      <div className={`surface px-4 py-3 transition duration-500 ${stage === 0 ? "border-plasma/40 shadow-glow" : ""}`}>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-white/[0.08] bg-white/[0.04] text-orchid">
            <Bot size={17} />
          </span>
          <div className="min-w-[8.5rem] flex-1">
            <p className="whitespace-nowrap font-mono text-[13px] text-white">GET /paid-report</p>
            <p className="text-xs text-slate-500">research-agent</p>
          </div>
          <span className="status-pill ml-auto shrink-0 border-amber/25 bg-amber/10 font-mono text-amber">402 · 0.05 USDC</span>
        </div>
      </div>

      {/* Policy: each rule resolves in turn. */}
      <div className={`surface px-4 py-3 transition duration-500 ${stage === 1 ? "border-plasma/40 shadow-glow" : ""}`}>
        <p className="flex items-center gap-2 text-sm font-semibold text-white">
          <ShieldCheck size={16} className="text-orchid" /> Policy check
        </p>
        <ul className="mt-2.5 grid gap-1.5">
          {CHECKS.map((check, index) => {
            const passed = index < checksVisible;
            return (
              <li key={check.label} className="flex items-center justify-between gap-3 text-[13px]">
                <span className="flex items-center gap-2 text-slate-400">
                  <span
                    className={`flex h-4 w-4 items-center justify-center rounded-full border transition duration-300 ${
                      passed ? "scale-100 border-mint/50 bg-mint/15 text-mint" : "scale-90 border-white/15 text-transparent"
                    }`}
                  >
                    <Check size={10} strokeWidth={3} />
                  </span>
                  {check.label}
                </span>
                <span className={`font-mono text-xs transition-opacity duration-300 ${passed ? "text-slate-300 opacity-100" : "opacity-0"}`}>
                  {check.value}
                </span>
              </li>
            );
          })}
        </ul>
      </div>

      {/* Authorize + settle share one result card that changes state. */}
      <div
        className={`surface relative overflow-hidden px-4 py-3 transition duration-500 ${
          stage >= 2 ? "border-mint/30" : "opacity-60"
        } ${stage === 3 ? "shadow-[0_0_32px_rgba(110,231,183,0.12)]" : ""}`}
      >
        <div className="flex items-start gap-3">
          <span
            className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border transition duration-500 ${
              stage >= 2 ? "border-mint/30 bg-mint/10 text-mint" : "border-white/[0.08] bg-white/[0.04] text-slate-500"
            }`}
          >
            {stage === 3 ? <FileText size={17} /> : <BadgeCheck size={17} />}
          </span>
          <div className="min-w-0 flex-1" aria-live="polite">
            {stage < 2 ? (
              <>
                <p className="text-sm font-semibold text-slate-400">Waiting for policy</p>
                <p className="text-xs text-slate-500">No payment is signed until every rule passes.</p>
              </>
            ) : stage === 2 ? (
              <>
                <p className="text-sm font-semibold text-white">x402 payment authorized</p>
                <p className="text-xs text-slate-400">Signed USDC authorization, single use, replay-checked.</p>
              </>
            ) : (
              <>
                <p className="text-sm font-semibold text-white">0.05 USDC settled on Arc</p>
                <p className="text-xs text-slate-400">Receipt and memo recorded · 2% fee to treasury</p>
              </>
            )}
          </div>
        </div>
      </div>

      {/* Step controls: explore any state; autoplay stops once a step is chosen. */}
      <div className="flex items-center gap-2">
        <div className="grid flex-1 grid-cols-4 gap-1.5" role="tablist" aria-label="Payment flow steps">
          {STAGES.map((label, index) => (
            <button
              key={label}
              type="button"
              role="tab"
              aria-selected={stage === index}
              onClick={() => select(index as Stage)}
              className={`rounded-md border px-2 py-1.5 text-xs font-medium transition ${
                stage === index
                  ? "border-plasma/40 bg-plasma/15 text-white"
                  : "border-white/[0.08] text-slate-500 hover:border-white/20 hover:text-slate-300"
              }`}
            >
              {label}
            </button>
          ))}
        </div>
        {manual ? (
          <button
            type="button"
            onClick={replay}
            className="flex h-8 w-8 items-center justify-center rounded-md border border-white/[0.08] text-slate-400 transition hover:border-white/20 hover:text-white"
            aria-label="Replay the walkthrough"
          >
            <RotateCcw size={14} />
          </button>
        ) : null}
      </div>
      {autoplay ? (
        <div className="h-px overflow-hidden bg-white/[0.06]">
          <div ref={progressRef} className="h-full origin-left bg-gradient-to-r from-plasma to-mint" style={{transform: "scaleX(0)"}} />
        </div>
      ) : null}
    </div>
  );
}
