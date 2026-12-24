// "Stop weekly emails?" Opening the link changes nothing (mail scanners open links); only the button unsubscribes.
// States: confirm (good link), done, bad link, error (try again). No sign-in: the signed link is the proof.
import { Alert, AlertDescription, AlertTitle } from "@repo/ui/components/alert";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@repo/ui/components/card";
import type { Metadata } from "next";
import Link from "next/link";
import { env } from "@/env";
import { digestOrgName } from "@/lib/digest/send";
import { verifyUnsubscribe } from "@/lib/digest/unsubscribe-token";
import { unsubscribeAction } from "./actions";
import { StopButton } from "./stop-button";

export const metadata: Metadata = {
  title: "Weekly emails",
  robots: { index: false, follow: false },
};

type SearchParams = Promise<{ t?: string | string[]; state?: string | string[] }>;

const one = (value: string | string[] | undefined): string | undefined => (Array.isArray(value) ? value[0] : value);

function Shell({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="mx-auto flex w-full max-w-md flex-col px-4 py-16">
      <Card>
        <CardHeader>
          <CardTitle>
            <h1>{title}</h1>
          </CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-4 text-sm">{children}</CardContent>
      </Card>
    </div>
  );
}

function BadLink() {
  return (
    <Shell title="This link doesn't work">
      <p>It may be cut off or changed. You can turn off weekly emails in Shipwright after you sign in.</p>
      <Link href="/login" className="inline-flex min-h-11 items-center font-medium underline underline-offset-4 outline-none focus-visible:ring-3 focus-visible:ring-ring/50">
        Sign in
      </Link>
    </Shell>
  );
}

export default async function Page({ searchParams }: { searchParams: SearchParams }) {
  const params = await searchParams;
  const state = one(params.state);
  const token = one(params.t);

  if (state === "done") {
    return (
      <Shell title="Weekly emails stopped">
        <p>You won&apos;t get the Monday report for this organization any more. Your dashboard still shows everything.</p>
      </Shell>
    );
  }

  const target = env.DIGEST_SECRET && token ? verifyUnsubscribe(token, env.DIGEST_SECRET) : null;
  if (state === "bad" || !target || !token) return <BadLink />;

  let orgName: string | null;
  try {
    orgName = await digestOrgName(target.orgId);
  } catch {
    orgName = null; // the button still works; the page just can't say the name
  }

  return (
    <Shell title="Stop weekly emails?">
      {state === "error" ? (
        <Alert variant="destructive" role="alert">
          <AlertTitle>That didn&apos;t work</AlertTitle>
          <AlertDescription>We couldn&apos;t save it just now. Please try again.</AlertDescription>
        </Alert>
      ) : null}
      <CardDescription>
        {orgName ? (
          <>
            You get a short report every Monday about <strong className="text-foreground">{orgName}</strong>.
          </>
        ) : (
          "You get a short report every Monday about your apps."
        )}
      </CardDescription>
      <form action={unsubscribeAction}>
        <input type="hidden" name="t" value={token} />
        <StopButton />
      </form>
    </Shell>
  );
}
