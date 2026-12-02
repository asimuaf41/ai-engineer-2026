// The two GitHub addresses of the connect flow. Pure, so they can be tested. The host is fixed (github.com) and the pieces that end up
// in the address are checked, so a bad setting can never send a person somewhere else. null = a setting is not valid.
const APP_SLUG = /^[A-Za-z0-9][A-Za-z0-9-]{0,98}$/;
const CLIENT_ID = /^[A-Za-z0-9._-]{5,100}$/;

// Step 1: "who are you?" GitHub asks the person to authorize the app (instant when they already did) and sends them back to the
// app's registered Callback URL with ?code=...&state=... . No redirect_uri on purpose: GitHub uses the registered one.
export function githubAuthorizeUrl(clientId: string, state: string): string | null {
  if (!CLIENT_ID.test(clientId)) return null;
  return `https://github.com/login/oauth/authorize?client_id=${encodeURIComponent(clientId)}&state=${encodeURIComponent(state)}`;
}

// Step 2, only when the app is not installed yet: GitHub's install page.
export function githubInstallUrl(appSlug: string, state: string): string | null {
  if (!APP_SLUG.test(appSlug)) return null;
  return `https://github.com/apps/${appSlug}/installations/new?state=${encodeURIComponent(state)}`;
}
