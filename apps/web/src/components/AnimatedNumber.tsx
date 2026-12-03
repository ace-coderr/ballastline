import { useEffect, useState } from "react";
import { useSeen } from "../lib/reveal";

const reduced = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Counts up to `value` once it scrolls into view. Shows the final value straight away if motion is reduced. */
export function AnimatedNumber({
  value,
  format = (n: number) => Math.round(n).toLocaleString("en-US"),
  ms = 1100,
}: {
  value: number;
  format?: (n: number) => string;
  ms?: number;
}) {
  const [ref, seen] = useSeen<HTMLSpanElement>();
  const [shown, setShown] = useState(value);
  useEffect(() => {
    if (!seen || reduced()) {
      setShown(value);
      return;
    }
    const start = performance.now();
    let raf = 0;
    const tick = (t: number) => {
      const p = Math.min(1, (t - start) / ms);
      setShown(value * (1 - Math.pow(1 - p, 3)));
      if (p < 1) raf = requestAnimationFrame(tick);
    };
    setShown(0);
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [seen, value, ms]);
  return <span ref={ref}>{format(shown)}</span>;
}
