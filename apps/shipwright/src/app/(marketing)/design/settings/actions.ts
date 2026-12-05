"use server";

// Harmless demo actions for the design preview: nothing is saved and nothing is fetched.
export async function demoSave(): Promise<{ ok: true }> {
  return { ok: true };
}

export async function demoVerify(): Promise<{ ok: false; reason: string }> {
  return { ok: false, reason: "We couldn't find the file. Add it at /.well-known/shipwright-verify.txt and publish your site." };
}
