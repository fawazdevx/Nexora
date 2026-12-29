import type {Config} from "tailwindcss";
import colors from "tailwindcss/colors";

// Colours come from CSS variables in app/globals.css so the whole app follows one token set.
const v = (name: string) => `rgb(var(--c-${name}) / <alpha-value>)`;

const config: Config = {
  content: ["./App.tsx", "./src/**/*.{ts,tsx}", "./app/**/*.{ts,tsx}", "./components/**/*.{ts,tsx}", "./lib/**/*.{ts,tsx}"],
  theme: {
    extend: {
      fontFamily: {
        sans: ["Geist", "system-ui", "-apple-system", "Segoe UI", "sans-serif"],
        mono: ["Geist Mono", "ui-monospace", "SFMono-Regular", "Menlo", "monospace"]
      },
      colors: {
        // Surfaces
        void: v("ground"),
        ground: v("ground"),
        panel: v("panel"),
        raised: v("raised"),
        menu: v("menu"),
        ink: v("ground"),
        slatepanel: v("raised"),
        line: v("line-solid"),
        // Text
        fg: v("text"),
        soft: v("soft"),
        muted: v("muted"),
        faint: v("faint"),
        // Actions and data
        primary: v("primary"),
        "on-primary": v("on-primary"),
        violet: v("violet"),
        plasma: v("violet"),
        orchid: v("violet-text"),
        "violet-text": v("violet-text"),
        // States: allowed, needs approval, blocked
        mint: v("green"),
        amber: {...colors.amber, DEFAULT: v("amber")},
        magenta: v("red"),
        cyan: v("cyan"),
        sky: v("cyan"),
        // Violet-tinted greys in place of Tailwind's blue-tinted slate
        slate: {
          50: "#faf9fd", 100: "#f4f2fb", 200: "#e4e0f2", 300: "#d6d0ea", 400: "#aea6c8",
          500: "#958db0", 600: "#6e6788", 700: "#413a5a", 800: "#2a2340", 900: "#1a1530", 950: "#100c1e"
        }
      },
      boxShadow: {
        neon: "0 18px 50px rgba(0, 0, 0, 0.28)",
        glow: "0 16px 48px rgba(0, 0, 0, 0.3)"
      }
    }
  },
  plugins: []
};

export default config;
