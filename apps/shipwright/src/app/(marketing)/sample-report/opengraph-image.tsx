import { DEMO_REPORT } from "@repo/ai/shared";
import { ImageResponse } from "next/og";
import { OG_COLOR as COLOR } from "@/lib/og-colors";

export const alt = "Sample Shipwright report";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

// Satori (the renderer) only understands inline styles, and every div with children needs display: "flex".
function Pill({ label, color }: { label: string; color: string }) {
  return (
    <div
      style={{
        display: "flex",
        padding: "14px 28px",
        borderRadius: 999,
        border: `2px solid ${color}66`,
        background: `${color}22`,
        color,
        fontSize: 36,
        fontWeight: 600,
      }}
    >
      {label}
    </div>
  );
}

// The numbers come from the same demo report the page shows, so the preview card never disagrees with the page.
export default function Image() {
  const first = DEMO_REPORT.score.first;
  const now = DEMO_REPORT.score.now;
  return new ImageResponse(
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        justifyContent: "space-between",
        width: "100%",
        height: "100%",
        padding: 72,
        background: COLOR.background,
        color: COLOR.foreground,
      }}
    >
      <div style={{ display: "flex", alignItems: "center", gap: 14, fontSize: 32, color: COLOR.muted }}>
        <div style={{ display: "flex", width: 16, height: 16, borderRadius: 8, background: COLOR.brand }} />
        <div style={{ display: "flex" }}>Shipwright</div>
      </div>
      <div style={{ display: "flex", maxWidth: 960, fontSize: 92, fontWeight: 700, lineHeight: 1.05, letterSpacing: -2 }}>Sample Shipwright report</div>
      <div style={{ display: "flex", gap: 20 }}>
        <Pill label={`Score ${first} → ${now}`} color={COLOR.success} />
        <Pill label={`${DEMO_REPORT.openTotal} open`} color={COLOR.critical} />
      </div>
    </div>,
    { ...size },
  );
}
