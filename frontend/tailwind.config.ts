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
        // Violet-tinted greys in place of Tailwind's blue-tinted slate; they flip in light mode
        slate: Object.fromEntries([50, 100, 200, 300, 400, 500, 600, 700, 800, 900, 950].map((step) => [step, v(`slate-${step}`)])),
        // Older pages use white for text, hairlines and washes; it follows the theme.
        white: v("white")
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
