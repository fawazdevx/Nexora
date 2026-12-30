import {useSyncExternalStore} from "react";

export type Theme = "dark" | "light";
const KEY = "nexora-theme";
const EVENT = "nexora-theme-change";

/** The saved theme; dark unless the person chose light. index.html applies it before first paint. */
export function currentTheme(): Theme {
  return document.documentElement.classList.contains("light") ? "light" : "dark";
}

export function setTheme(theme: Theme) {
  document.documentElement.classList.toggle("light", theme === "light");
  try {
    localStorage.setItem(KEY, theme);
  } catch {
    // Private browsing can refuse storage; the choice still applies to this visit.
  }
  window.dispatchEvent(new Event(EVENT));
}

function subscribe(onChange: () => void) {
  window.addEventListener(EVENT, onChange);
  return () => window.removeEventListener(EVENT, onChange);
}

export function useTheme(): Theme {
  return useSyncExternalStore(subscribe, currentTheme, () => "dark");
}
