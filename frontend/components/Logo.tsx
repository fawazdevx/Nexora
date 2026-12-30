/** The Nexora mark and wordmark, from the brand assets in /public. */
/** `compact` hides the wordmark below 640px, where the header has no room for it. */
export function Logo({size = 28, wordmark = true, compact = false, className = ""}: {size?: number; wordmark?: boolean; compact?: boolean; className?: string}) {
  return (
    <span className={`flex items-center gap-2.5 ${className}`}>
      <img src="/nexora-mark.png" alt="" width={size} height={size} className="shrink-0" style={{width: size, height: size}} />
      <span className="sr-only">Nexora</span>
      {wordmark ? <img src="/nexora-wordmark-small.png" alt="" aria-hidden="true" height={Math.round(size * 0.5)} className={`brand-wordmark w-auto ${compact ? "hidden sm:block" : ""}`} style={{height: Math.round(size * 0.5)}} /> : null}
    </span>
  );
}
