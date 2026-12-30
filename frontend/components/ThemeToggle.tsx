import {Moon, Sun} from "lucide-react";
import {setTheme, useTheme} from "@/lib/theme";

/** Switches between the dark and light themes. */
export function ThemeToggle({className = ""}: {className?: string}) {
  const theme = useTheme();
  const next = theme === "light" ? "dark" : "light";
  return (
    <button
      type="button"
      onClick={() => setTheme(next)}
      aria-label={theme === "light" ? "Use dark theme" : "Use light theme"}
      title={theme === "light" ? "Use dark theme" : "Use light theme"}
      className={`flex h-10 w-10 items-center justify-center rounded-[10px] text-soft shadow-[inset_0_0_0_1px_rgb(var(--c-line)/0.12)] transition-colors hover:bg-[rgb(var(--c-line)/0.06)] hover:text-fg ${className}`}
    >
      {theme === "light" ? <Moon size={16} aria-hidden="true" /> : <Sun size={16} aria-hidden="true" />}
    </button>
  );
}
