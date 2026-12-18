import Constants from "expo-constants";

// "mobile/1.0.0": sent as x-shipwright-client so the server's logs and limits can tell the phone from the website.
export const clientName = (): string => `mobile/${Constants.expoConfig?.version ?? "unknown"}`;
