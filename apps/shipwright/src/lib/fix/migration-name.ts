// Names the new migration file a fix adds. Pure.
//   supabase/migrations/<14-digit UTC timestamp>_shipwright_<name>.sql
// The timestamp is "now", but always newer than the newest migration that exists (otherwise `supabase db push` refuses the file).
const stamp = (date: Date) => date.toISOString().replace(/\D/g, "").slice(0, 14);

function newestStamp(paths: readonly string[]): string {
  let newest = "";
  for (const path of paths) {
    const found = /(\d{14})_/.exec(path.split("/").at(-1) ?? "")?.[1] ?? "";
    if (found > newest) newest = found;
  }
  return newest;
}

function parseStamp(value: string): Date {
  return new Date(Date.UTC(Number(value.slice(0, 4)), Number(value.slice(4, 6)) - 1, Number(value.slice(6, 8)), Number(value.slice(8, 10)), Number(value.slice(10, 12)), Number(value.slice(12, 14))));
}

export function nextMigrationPath(existing: readonly string[], now: Date, name: string): string {
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 60) || "fix";
  const newest = newestStamp(existing);
  let timestamp = stamp(now);
  if (newest !== "" && timestamp <= newest) timestamp = stamp(new Date(parseStamp(newest).getTime() + 1000));
  return `supabase/migrations/${timestamp}_shipwright_${slug}.sql`;
}
