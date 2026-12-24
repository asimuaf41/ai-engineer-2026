"use client";

import { useSyncExternalStore } from "react";
import { FIRST_PAINT, formatDate } from "@/lib/billing/format-date";
import type { DatedLine } from "@/lib/billing/view-model";

const subscribe = () => () => {};

// A date in the person's own locale and time zone. The server and the first browser paint use a fixed UTC form (no hydration mismatch);
// useSyncExternalStore then switches to the browser's values without a warning.
export function LocalDate({ iso }: { iso: string }) {
  const locale = useSyncExternalStore(subscribe, () => navigator.language, () => FIRST_PAINT.locale);
  const timeZone = useSyncExternalStore(subscribe, () => Intl.DateTimeFormat().resolvedOptions().timeZone, () => FIRST_PAINT.timeZone);
  return <time dateTime={iso}>{formatDate(iso, locale, timeZone)}</time>;
}

// "Renews" + date + ". You can resume in Manage billing."
export function DatedText({ line }: { line: DatedLine }) {
  return (
    <>
      {line.text}
      {line.dateIso ? (
        <>
          {" "}
          <LocalDate iso={line.dateIso} />
        </>
      ) : null}
      {line.after}
    </>
  );
}
