// next/og draws link-preview images itself, so it can't read our CSS variables. These hex values are our dark tokens from
// packages/ui/src/styles/globals.css, converted from oklch. This is the ONE place for them: every opengraph-image imports it.
// Keep them in sync with globals.css by hand.
export const OG_COLOR = {
  background: "#090a0e",
  foreground: "#f4f5f7",
  muted: "#9da2ab",
  brand: "#7a9eff",
  critical: "#fd736d",
  success: "#5fce8c",
} as const;
