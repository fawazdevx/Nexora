import {useEffect, useMemo, useState} from "react";
import {Activity, RefreshCw} from "lucide-react";
import type {PerpMarket} from "@/lib/perps";

type Candle = {time: number; open: number; high: number; low: number; close: number};
type Interval = "1m" | "5m" | "15m" | "1h" | "4h" | "1d";
const INTERVALS: Interval[] = ["1m", "5m", "15m", "1h", "4h", "1d"];

export function PerpPriceChart({market, livePrice, oraclePrice}: {
  market: PerpMarket;
  livePrice: number;
  oraclePrice: number;
}) {
  const [interval, setInterval] = useState<Interval>("1m");
  const [candles, setCandles] = useState<Candle[]>([]);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setFailed(false);
    setCandles([]);

    async function loadCandles() {
      const params = new URLSearchParams({symbol: market.binanceSymbol.toUpperCase(), interval, limit: "100"});
      const endpoints = [
        `https://data-api.binance.vision/api/v3/klines?${params}`,
        `https://api.binance.com/api/v3/klines?${params}`
      ];
      for (const endpoint of endpoints) {
        try {
          const response = await fetch(endpoint, {signal: controller.signal, cache: "no-store"});
          if (!response.ok) continue;
          const rows = await response.json() as Array<[number, string, string, string, string]>;
          const parsed = rows.map((row) => ({
            time: Math.floor(row[0] / 1000), open: Number(row[1]), high: Number(row[2]),
            low: Number(row[3]), close: Number(row[4])
          })).filter((candle) => Number.isFinite(candle.close) && candle.close > 0);
          if (parsed.length) {
            setCandles(parsed);
            return;
          }
        } catch (error) {
          if (controller.signal.aborted) return;
        }
      }
      if (!controller.signal.aborted) setFailed(true);
    }

    void loadCandles().finally(() => {
      if (!controller.signal.aborted) setLoading(false);
    });
    return () => controller.abort();
  }, [interval, market.binanceSymbol, reload]);

  const plottedCandles = useMemo(() => {
    if (!candles.length || !livePrice) return candles;
    const next = candles.slice();
    const last = next[next.length - 1];
    next[next.length - 1] = {...last, high: Math.max(last.high, livePrice), low: Math.min(last.low, livePrice), close: livePrice};
    return next;
  }, [candles, livePrice]);

  const chart = useMemo(() => {
    if (!plottedCandles.length) return null;
    const width = 960;
    const height = 300;
    const plot = {left: 8, right: 78, top: 12, bottom: 24};
    const innerWidth = width - plot.left - plot.right;
    const innerHeight = height - plot.top - plot.bottom;
    const lows = plottedCandles.map((candle) => candle.low);
    const highs = plottedCandles.map((candle) => candle.high);
    const low = Math.min(...lows);
    const high = Math.max(...highs);
    const padding = Math.max((high - low) * 0.08, high * 0.0005);
    const min = low - padding;
    const max = high + padding;
    const y = (price: number) => plot.top + (max - price) / (max - min || 1) * innerHeight;
    const slot = innerWidth / plottedCandles.length;
    const bodyWidth = Math.max(2, Math.min(9, slot * 0.62));
    const lastClose = plottedCandles[plottedCandles.length - 1].close;
    return {
      width, height, plot, innerWidth, innerHeight, min, max, y, slot, bodyWidth,
      lastClose,
      candles: plottedCandles.map((candle, index) => ({
        ...candle,
        x: plot.left + index * slot + slot / 2,
        top: y(Math.max(candle.open, candle.close)),
        bottom: y(Math.min(candle.open, candle.close)),
        rising: candle.close >= candle.open
      }))
    };
  }, [plottedCandles]);

  const oracleY = chart && oraclePrice > 0 && oraclePrice >= chart.min && oraclePrice <= chart.max
    ? chart.y(oraclePrice) : null;

  return (
    <section className="overflow-hidden rounded-2xl border border-white/[0.08] bg-[#0d0d16]" aria-label={`${market.symbol} price chart`}>
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.07] px-4 py-3 sm:px-5">
        <div className="flex items-center gap-3">
          <div className="grid h-9 w-9 place-items-center rounded-xl border border-violet-300/15 bg-violet-300/[0.08] text-violet-200"><Activity size={17} /></div>
          <div>
            <p className="text-sm font-semibold text-white">{market.base} · USD</p>
            <p className="text-[13px] text-slate-500">Reference market candles</p>
          </div>
          {livePrice > 0 && <span className="hidden border-l border-white/10 pl-3 text-sm font-semibold tabular-nums text-slate-200 sm:inline">${formatPrice(livePrice)}</span>}
        </div>
        <div className="flex items-center gap-1 rounded-xl border border-white/[0.07] bg-black/20 p-1" aria-label="Chart timeframe">
          {INTERVALS.map((item) => (
            <button key={item} type="button" onClick={() => setInterval(item)} aria-pressed={interval === item}
              className={`rounded-lg px-2 py-1.5 text-[13px] font-semibold transition ${interval === item ? "bg-white/10 text-white" : "text-slate-500 hover:text-slate-200"}`}>
              {item}
            </button>
          ))}
        </div>
      </div>

      <div className="relative h-[250px] w-full sm:h-[310px]">
        {chart ? (
          <svg viewBox={`0 0 ${chart.width} ${chart.height}`} preserveAspectRatio="none" className="h-full w-full" role="img" aria-label={`${market.symbol} ${interval} candlestick reference chart`}>
            {[0, 1, 2, 3, 4].map((row) => {
              const fraction = row / 4;
              const y = chart.plot.top + fraction * chart.innerHeight;
              const price = chart.max - fraction * (chart.max - chart.min);
              return <g key={row}><line x1={chart.plot.left} x2={chart.width - chart.plot.right + 4} y1={y} y2={y} stroke="rgba(255,255,255,0.065)" strokeDasharray="3 5" /><text x={chart.width - chart.plot.right + 10} y={y + 4} fill="#8590a5" fontSize="12" fontFamily="ui-monospace, monospace">${formatAxis(price)}</text></g>;
            })}
            {oracleY !== null && <g><line x1={chart.plot.left} x2={chart.width - chart.plot.right + 4} y1={oracleY} y2={oracleY} stroke="#a78bfa" strokeWidth="1.25" strokeDasharray="5 4" /><text x={chart.width - chart.plot.right + 9} y={oracleY - 6} fill="#c4b5fd" fontSize="12" fontFamily="ui-monospace, monospace">ARC</text></g>}
            {chart.candles.map((candle, index) => {
              const color = candle.rising ? "#34d399" : "#fb7185";
              const bodyHeight = Math.max(1.5, candle.bottom - candle.top);
              return <g key={`${candle.time}-${index}`} opacity={index === chart.candles.length - 1 ? 1 : 0.88}>
                <line x1={candle.x} x2={candle.x} y1={chart.y(candle.high)} y2={chart.y(candle.low)} stroke={color} strokeWidth="1.2" />
                <rect x={candle.x - chart.bodyWidth / 2} y={candle.top} width={chart.bodyWidth} height={bodyHeight} rx="0.8" fill={color} />
              </g>;
            })}
          </svg>
        ) : (
          <div className="absolute inset-0 grid place-items-center px-6 text-center">
            <div>
              {loading ? <div className="mx-auto mb-3 h-6 w-6 animate-spin rounded-full border-2 border-violet-300/20 border-t-violet-300" /> : <Activity className="mx-auto mb-3 text-slate-500" size={22} />}
              <p className="text-sm font-medium text-slate-300">{loading ? "Loading market candles…" : "Reference chart is unavailable"}</p>
              <p className="mt-1 text-[13px] text-slate-500">{failed ? "The public market feed did not respond. Arc oracle trading data is shown separately." : "Waiting for market data."}</p>
              {!loading && <button type="button" onClick={() => setReload((value) => value + 1)} className="mt-3 inline-flex items-center gap-2 text-[13px] font-semibold text-violet-200 hover:text-white"><RefreshCw size={13} /> Retry chart</button>}
            </div>
          </div>
        )}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-t border-white/[0.06] px-4 py-2.5 text-[13px] text-slate-500 sm:px-5">
        <span>Binance spot reference · {interval} · {candles.length ? `${candles.length} candles` : ""}</span>
        <span className="inline-flex items-center gap-2"><i className="h-2 w-2 rounded-full bg-violet-300" /> Dashed line: Arc Testnet execution oracle</span>
      </div>
    </section>
  );
}

function formatPrice(value: number) {
  return new Intl.NumberFormat("en-US", {maximumFractionDigits: value < 1 ? 5 : 2}).format(value);
}

function formatAxis(value: number) {
  return new Intl.NumberFormat("en-US", {maximumFractionDigits: value < 1 ? 5 : 1}).format(value);
}
