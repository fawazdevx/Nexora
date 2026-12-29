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
        // Neutral greys in place of Tailwind's blue-tinted slate
        slate: {
          50: "#fafafb", 100: "#f5f5f7", 200: "#e4e4ea", 300: "#d4d4dc", 400: "#a6a6b0",
          500: "#8f8f9a", 600: "#6b6b75", 700: "#3f3f47", 800: "#26262d", 900: "#18181c", 950: "#0f0f12"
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
