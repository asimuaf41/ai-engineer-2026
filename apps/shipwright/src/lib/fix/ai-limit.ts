// Did a patch REALLY put a limit on an AI call? Pure. Used when the audit rule stops firing on a patched file: the rule matches
// words, so its silence can be faked (a spread, a nested key, `undefined`, an alias). This reads the parsed code instead.
//   "gone"        a limit can be seen on one more call than before
//   "n/a"         the code can no longer be judged: a human must look
//   "still_there" nothing relevant changed
import { isNode, parseModule, walk, type Node } from "./ast.ts";

const FUNCTIONS = new Set(["generateText", "streamText", "generateObject"]);
const METHODS = /(?:^|\.)(?:chat\.completions|responses|messages)\.create$/;
const LIMIT_KEYS = new Set(["max_tokens", "max_completion_tokens", "max_output_tokens", "maxOutputTokens", "maxTokens"]);
const AI_PACKAGE = /^(?:openai|@anthropic-ai\/sdk|ai|@ai-sdk\/.+|@repo\/ai(?:\/.+)?|@google\/genai|@google\/generative-ai|groq-sdk|@mistralai\/.+|cohere-ai|@openrouter\/.+)$/;

const nameOf = (node: unknown): string => (isNode(node) ? String(node.type === "Literal" ? node.value : (node.name ?? "")) : "");

// "openai.chat.completions.create" for a chain of properties.
function chain(node: unknown): string {
  if (!isNode(node)) return "";
  if (node.type === "MemberExpression") return `${chain(node.object)}.${nameOf(node.property)}`;
  return node.type === "Identifier" ? String(node.name) : "()";
}

const isNothing = (value: unknown) => !isNode(value) || value.name === "undefined" || (value.type === "Literal" && value.value === null) || (value.type === "UnaryExpression" && value.operator === "void");

function tally(path: string, text: string) {
  const program = parseModule(path, text);
  if (!program) return null;
  const counts = { calls: 0, limited: 0, unjudged: 0, aliased: 0, importsAI: false };

  const countCall = (call: Node) => {
    counts.calls += 1;
    const options: unknown = Array.isArray(call.arguments) ? call.arguments[0] : null;
    if (!isNode(options) || options.type !== "ObjectExpression" || !Array.isArray(options.properties)) counts.unjudged += 1;
    else if (options.properties.some((item) => isNode(item) && item.type === "SpreadElement")) counts.unjudged += 1;
    // Only the call's own options count: a key nested deeper does not limit the answer.
    else if (options.properties.some((item) => isNode(item) && LIMIT_KEYS.has(nameOf(item.key)) && !isNothing(item.value))) counts.limited += 1;
  };

  walk(program, (node, parent, key) => {
    if (node.type === "ImportDeclaration" && AI_PACKAGE.test(nameOf(node.source))) counts.importsAI = true;
    if (node.type === "ImportSpecifier" && FUNCTIONS.has(nameOf(node.imported)) && nameOf(node.local) !== nameOf(node.imported)) counts.aliased += 1;
    const isCallee = parent?.type === "CallExpression" && key === "callee";
    const isFunction = node.type === "Identifier" && FUNCTIONS.has(String(node.name)) && parent?.type !== "ImportSpecifier" && !(parent?.type === "MemberExpression" && key === "property") && key !== "key";
    const isMethod = node.type === "MemberExpression" && METHODS.test(chain(node));
    if (!isFunction && !isMethod) return;
    if (isCallee && parent) countCall(parent);
    else counts.aliased += 1; // handed to a variable: calls through it can't be seen
  });
  return counts;
}

export function judgeAiLimit(path: string, before: string, after: string): "gone" | "n/a" | "still_there" {
  const was = tally(path, before);
  const now = tally(path, after);
  if (!was || !now || !now.importsAI) return "n/a";
  if (now.calls !== was.calls || now.unjudged > was.unjudged || now.aliased > was.aliased) return "n/a";
  return now.limited > was.limited ? "gone" : "still_there";
}
