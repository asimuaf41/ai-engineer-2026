// The weekly digest as an email: an HTML part and a plain-text part with the same words. Pure (no React, no env), so it is unit-tested.
// Email clients don't run CSS files: styles are inline, colours are light and fixed, no images and no tracking pixel.
// EVERY value is escaped: app names and finding titles come from customer repos and are untrusted text.
import { changeWords, type Digest, type DigestLine } from "./digest-core.ts";

export type RenderInput = {
  digest: Digest;
  orgName: string;
  orgHref: string; // the org's dashboard, for "+N more apps"
  unsubscribeUrl: string;
};

export type RenderedEmail = { subject: string; html: string; text: string };

const HTML_ESCAPES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
export const escapeHtml = (value: string): string => value.replace(/[&<>"']/g, (char) => HTML_ESCAPES[char] ?? char);

// A subject line is a header: no line breaks (they could start a new header), and a sane length.
export const cleanSubject = (value: string): string => value.replace(/[\r\n]+/g, " ").trim().slice(0, 150);

const SEVERITY_WORD: Record<string, string> = { critical: "Critical", high: "High", medium: "Medium", low: "Low" };
const severityWord = (severity: string): string => SEVERITY_WORD[severity] ?? "Problem";

const COLOR = { text: "#18181b", muted: "#52525b", line: "#e4e4e7", up: "#15803d", down: "#b91c1c", link: "#1d4ed8", panel: "#fafafa" };

function changeColor(line: Extract<DigestLine, { kind: "scored" }>): string {
  if (line.change.kind !== "delta" || line.change.delta === 0) return COLOR.muted;
  return line.change.delta > 0 ? COLOR.up : COLOR.down;
}

function lineText(line: DigestLine): string[] {
  if (line.kind === "failed") return [line.name, "Couldn't load this week's numbers.", `Open the dashboard: ${line.href}`];
  if (line.kind === "never") {
    return [line.name, line.running ? "Not checked yet. The first audit is running." : "Not checked yet.", `${line.running ? "Watch it" : "Run your first audit"}: ${line.href}`];
  }
  const rows = [`${line.name}: ${line.now}/100 · ${line.band} · ${changeWords(line.change)}`];
  if (line.running) rows.push("An audit is running now.");
  if (line.fixed.length > 0) rows.push(`Fixed this week: ${line.fixed.map((fix) => `${fix.title} (+${fix.points} points)`).join("; ")}`);
  rows.push(line.worst ? `Worst open problem: ${line.worst.title} (${severityWord(line.worst.severity)}, −${line.worst.points} points)` : "No open problems. Nice work.");
  if (line.openTotal > 1) rows.push(`${line.openTotal} open problems in total.`);
  rows.push(`Open the dashboard: ${line.href}`);
  return rows;
}

function lineHtml(line: DigestLine): string {
  const name = escapeHtml(line.name);
  const href = escapeHtml(line.href);
  const button = (label: string) =>
    `<a href="${href}" style="display:inline-block;margin-top:12px;color:${COLOR.link};font-weight:600;text-decoration:underline">${escapeHtml(label)}</a>`;
  const box = (inner: string) =>
    `<div style="border:1px solid ${COLOR.line};border-radius:12px;padding:16px 20px;margin:0 0 16px;background:${COLOR.panel}">${inner}</div>`;
  const title = `<p style="margin:0 0 4px;font-size:15px;font-weight:600;color:${COLOR.text}">${name}</p>`;

  if (line.kind === "failed") {
    return box(`${title}<p style="margin:0;color:${COLOR.muted}">Couldn't load this week's numbers.</p>${button("Open the dashboard")}`);
  }
  if (line.kind === "never") {
    const words = line.running ? "Not checked yet. The first audit is running." : "Not checked yet.";
    return box(`${title}<p style="margin:0;color:${COLOR.muted}">${words}</p>${button(line.running ? "Watch the audit" : "Run your first audit")}`);
  }
  const rows: string[] = [
    `<p style="margin:0;font-size:28px;font-weight:700;color:${COLOR.text}">${line.now}<span style="font-size:15px;color:${COLOR.muted}">/100 · ${escapeHtml(line.band)}</span></p>`,
    `<p style="margin:4px 0 0;color:${changeColor(line)};font-weight:600">${escapeHtml(changeWords(line.change))}</p>`,
  ];
  if (line.running) rows.push(`<p style="margin:8px 0 0;color:${COLOR.muted}">An audit is running now.</p>`);
  if (line.fixed.length > 0) {
    const items = line.fixed.map((fix) => `<li>${escapeHtml(fix.title)} <span style="color:${COLOR.up}">+${fix.points} points</span></li>`).join("");
    rows.push(`<p style="margin:12px 0 4px;font-weight:600;color:${COLOR.text}">Fixed by Shipwright this week</p><ul style="margin:0;padding-left:20px;color:${COLOR.text}">${items}</ul>`);
  }
  rows.push(
    line.worst
      ? `<p style="margin:12px 0 0;color:${COLOR.text}"><strong>Worst open problem:</strong> ${escapeHtml(line.worst.title)} <span style="color:${COLOR.muted}">(${severityWord(line.worst.severity)}, −${line.worst.points} points)</span></p>`
      : `<p style="margin:12px 0 0;color:${COLOR.up};font-weight:600">No open problems. Nice work.</p>`,
  );
  if (line.openTotal > 1) rows.push(`<p style="margin:4px 0 0;color:${COLOR.muted}">${line.openTotal} open problems in total.</p>`);
  return box(`${title}${rows.join("")}${button("Open the dashboard")}`);
}

export function renderDigest({ digest, orgName, orgHref, unsubscribeUrl }: RenderInput): RenderedEmail {
  const more = digest.moreApps > 0 ? `+${digest.moreApps} more ${digest.moreApps === 1 ? "app" : "apps"}` : "";
  const footer = `You get this every Monday because you own ${orgName} on Shipwright.`;

  const text = [
    digest.headline,
    "",
    ...digest.lines.flatMap((line) => [...lineText(line), ""]),
    ...(more ? [`${more}: ${orgHref}`, ""] : []),
    "—",
    footer,
    `Stop these emails: ${unsubscribeUrl}`,
  ].join("\n");

  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${escapeHtml(cleanSubject(digest.subject))}</title></head>
<body style="margin:0;padding:24px;background:#ffffff;font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;font-size:14px;line-height:1.5;color:${COLOR.text}">
<div style="max-width:560px;margin:0 auto">
<p style="margin:0 0 4px;font-size:12px;letter-spacing:.04em;text-transform:uppercase;color:${COLOR.muted}">Shipwright · weekly report · ${escapeHtml(orgName)}</p>
<h1 style="margin:0 0 20px;font-size:18px;line-height:1.4;color:${COLOR.text}">${escapeHtml(digest.headline)}</h1>
${digest.lines.map(lineHtml).join("\n")}
${more ? `<p style="margin:0 0 16px"><a href="${escapeHtml(orgHref)}" style="color:${COLOR.link}">${escapeHtml(more)} on your dashboard</a></p>` : ""}
<p style="margin:24px 0 0;font-size:12px;color:${COLOR.muted}">${escapeHtml(footer)} <a href="${escapeHtml(unsubscribeUrl)}" style="color:${COLOR.muted}">Stop these emails</a>.</p>
</div></body></html>`;

  return { subject: cleanSubject(digest.subject), html, text };
}
