import type { Theme } from "../settings/types";
import { themeTokens } from "../settings/themes";

/** Shared by the React surfaces and the debugger inside the story's shadow root. */
export function storyTheme(theme: Theme) {
  const t = themeTokens(theme);
  return {
    "--story-bg": t.bg, "--story-fg": t.fg, "--story-muted": t.muted,
    "--story-panel": t.panel, "--story-border": t.border, "--story-hover": t.hover,
    "--story-accent": t.highlight, "--story-on-accent": t.highlightFg,
    "--story-danger": t.danger,
    colorScheme: theme === "dark" || theme === "high-contrast" ? "dark" : "light",
  };
}
