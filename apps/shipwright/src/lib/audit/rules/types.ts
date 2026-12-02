// What the rules read: the same two things loadAuditInputs returns. Type-only imports, so nothing server-only is loaded at run time.
import type { CodeFileRow } from "../../code-index/db.ts";
import type { AuditChunkRow } from "../db.ts";

export type { AuditChunkRow, CodeFileRow };
export type RuleInputs = { files: CodeFileRow[]; chunksByPath: Map<string, AuditChunkRow[]> };
