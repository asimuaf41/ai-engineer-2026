"use client";

import { Button } from "@repo/ui/components/button";
import { Input } from "@repo/ui/components/input";
import { Label } from "@repo/ui/components/label";
import { CircleCheckIcon, CircleDashedIcon, DatabaseIcon } from "lucide-react";
import Link from "next/link";
import { useId, useState, useTransition } from "react";
import { SECRET_KEY_MESSAGE, checkKeyInput } from "@/lib/live/key-input";
import { DATABASE_LABEL, type LiveSettingsData, type SaveAction, type SaveResult, type VerifyAction } from "@/lib/live/settings-view";
import { VERIFY_PATH, verifyLine } from "@/lib/live/verify-core";

// The "Live checks" settings of one app. Owners and admins edit; members read. The server checks everything again.
export function LiveChecksCard({ data, save, verify, initialErrors }: { data: LiveSettingsData; save: SaveAction; verify: VerifyAction; initialErrors?: { urlError?: string; keyError?: string } }) {
  const ids = { url: useId(), urlError: useId(), key: useId(), keyHint: useId(), keyError: useId(), enabled: useId() };
  const [url, setUrl] = useState(data.productionUrl ?? "");
  const [key, setKey] = useState(data.publicKey ?? "");
  const [enabled, setEnabled] = useState(data.enabled);
  const [errors, setErrors] = useState<Omit<Extract<SaveResult, { ok: false }>, "ok">>(initialErrors ?? {});
  const [saved, setSaved] = useState(false);
  const [verifyProblem, setVerifyProblem] = useState<string | null>(null);
  const [saving, startSaving] = useTransition();
  const [verifying, startVerifying] = useTransition();
  const unsavedUrl = url.trim() !== (data.productionUrl ?? "");

  // A secret key never gets into the field: it should not sit on the screen or be sent. What was there before stays, so that
  // pressing Save afterwards can not wipe a good key by accident.
  function onKey(value: string) {
    setSaved(false);
    const check = checkKeyInput(value);
    if (!check.ok && check.error === SECRET_KEY_MESSAGE) {
      setErrors((current) => ({ ...current, keyError: SECRET_KEY_MESSAGE }));
      return;
    }
    setKey(value);
    setErrors(({ keyError: _gone, ...rest }) => rest);
  }

  function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSaved(false);
    setErrors({});
    startSaving(async () => {
      const result = await save(data.slug, data.appId, { url, key, enabled });
      if (result.ok) {
        if (result.url !== undefined) setUrl(result.url ?? ""); // the server keeps only the origin
        setSaved(true);
      }
      else setErrors({ ...(result.urlError ? { urlError: result.urlError } : {}), ...(result.keyError ? { keyError: result.keyError } : {}), ...(result.message ? { message: result.message } : {}) });
    });
  }

  function onVerify() {
    setVerifyProblem(null);
    startVerifying(async () => {
      const result = await verify(data.slug, data.appId);
      if (!result.ok) setVerifyProblem(result.reason);
    });
  }

  const verified = data.verifiedAt !== null;
  const base = `/o/${data.slug}/apps/${data.appId}`;

  return (
    <div className="mx-auto flex w-full max-w-2xl flex-col gap-6">
      <header className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div className="flex min-w-0 flex-col gap-2">
          <p className="text-sm text-muted-foreground">Settings</p>
          <h1 className="text-3xl font-semibold tracking-tight [overflow-wrap:anywhere]">{data.repoFullName}</h1>
        </div>
        <div className="flex shrink-0 gap-2">
          <Button asChild variant="outline" size="lg" className="h-11">
            <Link href={`${base}/audit`}>Audit</Link>
          </Button>
          <Button asChild variant="outline" size="lg" className="h-11">
            <Link href={`${base}/code`}>Code index</Link>
          </Button>
        </div>
      </header>

      <section aria-labelledby="live-title" className="flex flex-col gap-5 rounded-2xl border bg-card p-4 sm:p-6">
        <div className="flex flex-col gap-1">
          <h2 id="live-title" className="text-lg font-semibold">
            Live checks
          </h2>
          <p className="text-sm text-muted-foreground">We check your running app to prove what the audit found. We only look: we never change anything and never read your data.</p>
        </div>

        <ul aria-label="Status" className="flex flex-col gap-2 rounded-xl border bg-muted/40 p-3 text-sm">
          <li className="flex items-center gap-2">
            {verified ? <CircleCheckIcon aria-hidden className="size-4 text-success" /> : <CircleDashedIcon aria-hidden className="size-4 text-muted-foreground" />}
            <span>{verified ? "Site verified ✓" : "Site not verified"}</span>
          </li>
          <li className="flex items-center gap-2">
            <DatabaseIcon aria-hidden className="size-4 text-muted-foreground" />
            <span>Database: {DATABASE_LABEL[data.database]}</span>
          </li>
        </ul>

        {data.canManage ? (
          <form onSubmit={onSubmit} noValidate className="flex flex-col gap-5">
            <div className="flex flex-col gap-2">
              <Label htmlFor={ids.url}>Site address</Label>
              <Input id={ids.url} type="url" inputMode="url" autoComplete="off" placeholder="https://yourapp.com" value={url} onChange={(e) => { setUrl(e.target.value); setSaved(false); }} aria-invalid={errors.urlError !== undefined} aria-describedby={errors.urlError ? ids.urlError : undefined} className="h-11" />
              {errors.urlError ? (
                <p id={ids.urlError} role="alert" className="text-sm text-destructive">
                  {errors.urlError}
                </p>
              ) : null}
            </div>
            <div className="flex flex-col gap-2">
              <Label htmlFor={ids.key}>Supabase publishable key</Label>
              <Input id={ids.key} type="text" autoComplete="off" spellCheck={false} placeholder="sb_publishable_…" value={key} onChange={(e) => onKey(e.target.value)} aria-invalid={errors.keyError !== undefined} aria-describedby={errors.keyError ? `${ids.keyHint} ${ids.keyError}` : ids.keyHint} className="h-11 font-mono" />
              <p id={ids.keyHint} className="text-xs text-muted-foreground">
                The public key every visitor of your app already has. Never your secret or service key.
              </p>
              {errors.keyError ? (
                <p id={ids.keyError} role="alert" className="text-sm text-destructive">
                  {errors.keyError}
                </p>
              ) : null}
            </div>
            <label htmlFor={ids.enabled} className="flex min-h-11 items-center gap-3 text-sm font-medium">
              <input id={ids.enabled} type="checkbox" role="switch" checked={enabled} onChange={(e) => { setEnabled(e.target.checked); setSaved(false); }} className="size-5 accent-primary" />
              Run live checks on this app
            </label>
            <div className="flex flex-wrap items-center gap-3">
              <Button type="submit" size="lg" className="h-11" disabled={saving} aria-busy={saving}>
                {saving ? "Saving…" : "Save"}
              </Button>
              <p role="status" className="text-sm text-muted-foreground">
                {saved ? "Saved." : ""}
              </p>
            </div>
            {errors.message ? (
              <p role="alert" className="text-sm text-destructive">
                {errors.message}
              </p>
            ) : null}
          </form>
        ) : (
          <div className="flex flex-col gap-3 text-sm">
            <dl className="grid gap-3">
            <div>
              <dt className="text-muted-foreground">Site address</dt>
              <dd className="[overflow-wrap:anywhere]">{data.productionUrl ?? "Not set"}</dd>
            </div>
            <div>
              <dt className="text-muted-foreground">Public key</dt>
              <dd>{data.hasPublicKey ? "Saved" : "Not set"}</dd>
            </div>
            <div>
              <dt className="text-muted-foreground">Live checks</dt>
              <dd>{data.enabled ? "On" : "Off"}</dd>
            </div>
            </dl>
            <p className="text-muted-foreground">Ask an owner or admin to change these.</p>
          </div>
        )}

        {data.canManage && !verified ? (
          <section aria-labelledby="verify-title" className="flex flex-col gap-3 border-t pt-5">
            <h3 id="verify-title" className="font-medium">
              Show the site is yours
            </h3>
            {data.productionUrl && data.verifyToken ? (
              <>
                <p className="text-sm text-muted-foreground">
                  Add a file at this address, with exactly this one line, then publish your site.
                </p>
                <pre role="group" aria-label="File address" tabIndex={0} className="overflow-x-auto rounded-md border bg-muted/50 p-3 font-mono text-xs">
                  <code>{`${data.productionUrl}${VERIFY_PATH}`}</code>
                </pre>
                <pre role="group" aria-label="File content" tabIndex={0} className="overflow-x-auto rounded-md border bg-muted/50 p-3 font-mono text-xs">
                  <code>{verifyLine(data.verifyToken)}</code>
                </pre>
                <div>
                  <Button type="button" variant="outline" size="lg" className="h-11" onClick={onVerify} disabled={verifying || unsavedUrl} aria-busy={verifying}>
                    {verifying ? "Checking…" : "Verify my site"}
                  </Button>
                </div>
                {unsavedUrl ? <p className="text-sm text-muted-foreground">Save the new address first.</p> : null}
              </>
            ) : (
              <p className="text-sm text-muted-foreground">Save your site address first. Then you get the file to add.</p>
            )}
            {verifyProblem ? (
              <p role="alert" className="text-sm text-destructive">
                {verifyProblem}
              </p>
            ) : null}
          </section>
        ) : null}
      </section>
    </div>
  );
}
