// Which kinds of files the audit agents (and the rules) get chunk text for. Pure, so db.ts (server only) and the tests share it.
export const AUDIT_CHUNK_KINDS = ["migration", "route", "server_action", "lib", "config", "page"] as const;
