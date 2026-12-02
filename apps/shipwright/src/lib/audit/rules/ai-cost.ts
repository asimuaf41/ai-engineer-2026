// AI cost rule: a call to an AI model that has no limit on how much it may write. Pure.
//
// To keep false alarms at zero it only judges what it can see completely:
//  - only files that import an AI package (so prisma.messages.create(...) or db.responses.create(...) are not AI calls);
//  - comments are ignored;
//  - the limit is looked for inside the call's own brackets, one call at a time (a limit in a neighbouring call does not count);
//  - a call whose options come from a variable (generateText(options)) or a spread ({ ...defaults }) is skipped: the limit may be there.
import type { Finding } from "../schema.ts";
import { countNewlines, makeFinding, matchParen, stripJsComments } from "./text.ts";
import type { RuleInputs } from "./types.ts";

// `(?<!function\s+)`: the line that DEFINES a helper called generateText( is not a call.
const AI_CALL = /\b(?:chat\.completions|responses|messages)\.create\s*\(|(?<!function\s+)\b(?:generateText|streamText|generateObject)\s*\(/g;
const TOKEN_LIMIT = /\b(?:max_tokens|max_completion_tokens|max_output_tokens|maxOutputTokens|maxTokens)\b/;
const AI_PACKAGE = /^(?:openai|@anthropic-ai\/sdk|ai|@ai-sdk\/.+|@repo\/ai(?:\/.+)?|@google\/genai|@google\/generative-ai|groq-sdk|@mistralai\/.+|cohere-ai|@openrouter\/.+)$/;
const CODE_PATH = /\.[cm]?[jt]sx?$/;

export function aiCostFindings(inputs: RuleInputs): Finding[] {
  const findings: Finding[] = [];
  for (const file of inputs.files) {
    if (!CODE_PATH.test(file.path) || !file.imports.some((name) => AI_PACKAGE.test(name))) continue;
    for (const chunk of inputs.chunksByPath.get(file.path) ?? []) {
      const code = stripJsComments(chunk.content);
      for (const call of code.matchAll(AI_CALL)) {
        const open = call.index + call[0].length - 1;
        const close = matchParen(code, open);
        if (close === -1) continue; // the call goes on in another chunk: not seen completely
        const args = code.slice(open + 1, close);
        if (!args.trimStart().startsWith("{") || args.includes("...") || TOKEN_LIMIT.test(args)) continue;

        const line = chunk.startLine + countNewlines(code.slice(0, call.index));
        findings.push(
          makeFinding({
            ruleId: "ai.no_max_tokens",
            title: "An AI call has no limit on how much it can write",
            summary:
              "This code asks an AI model for an answer without saying how long the answer may be. One very long request, or one unlucky loop, can produce a huge answer and a big bill, and you pay for every word.",
            fixHint: "Set a maximum for the answer on this call (max_tokens, max_completion_tokens or maxOutputTokens), for example 500.",
            path: file.path,
            line,
            symbol: chunk.symbol,
            quote: chunk.content.split("\n")[line - chunk.startLine] ?? call[0],
            evidenceSummary: `AI call "${call[0].replace(/\s*\($/, "")}" with no token limit`,
          }),
        );
      }
    }
  }
  return findings;
}
