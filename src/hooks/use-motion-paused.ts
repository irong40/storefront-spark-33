import { useSyncExternalStore } from "react";

// One switch for everything on the site that moves by itself (WCAG 2.2.2).
// Starts paused when the device asks for reduced motion; the visitor's own
// choice is remembered and wins.
const KEY = "motion_paused";
const listeners = new Set<() => void>();

function initial(): boolean {
  try {
    const saved = localStorage.getItem(KEY);
    if (saved !== null) return saved === "1";
  } catch {
    // Storage blocked: fall back to the device setting.
  }
  return window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
}

let paused = initial();
document.documentElement.classList.toggle("motion-paused", paused);

export function setMotionPaused(next: boolean) {
  paused = next;
  document.documentElement.classList.toggle("motion-paused", next);
  try {
    localStorage.setItem(KEY, next ? "1" : "0");
  } catch {
    // Not remembered for next time; still applies now.
  }
  listeners.forEach((notify) => notify());
}

export function useMotionPaused(): boolean {
  return useSyncExternalStore(
    (notify) => {
      listeners.add(notify);
      return () => listeners.delete(notify);
    },
    () => paused,
  );
}
