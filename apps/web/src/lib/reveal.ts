import { useEffect, useRef, useState } from "react";

const reduced = () =>
  typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

let observer: IntersectionObserver | undefined;
const callbacks = new WeakMap<Element, () => void>();

function shared(): IntersectionObserver {
  observer ??= new IntersectionObserver(
    (entries) => {
      for (const e of entries) {
        if (!e.isIntersecting) continue;
        callbacks.get(e.target)?.();
        observer?.unobserve(e.target);
      }
    },
    { rootMargin: "0px 0px -8% 0px", threshold: 0.08 },
  );
  return observer;
}

/** Calls `onSeen` once when the element scrolls into view (immediately if motion is reduced). */
export function whenSeen(el: Element, onSeen: () => void): () => void {
  if (reduced() || typeof IntersectionObserver === "undefined") {
    onSeen();
    return () => {};
  }
  callbacks.set(el, onSeen);
  shared().observe(el);
  return () => {
    callbacks.delete(el);
    observer?.unobserve(el);
  };
}

/** Attach the returned ref to an element; `seen` turns true once it has scrolled into view. */
export function useSeen<T extends Element>() {
  const ref = useRef<T>(null);
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    return whenSeen(el, () => setSeen(true));
  }, []);
  return [ref, seen] as const;
}
