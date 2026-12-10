// Reads code with the real parser instead of matching words, so comments, strings and regexes can't fool a check. Pure.
import { parseSync } from "oxc-parser";

export type Node = { type: string } & Record<string, unknown>;

export const isNode = (value: unknown): value is Node => typeof value === "object" && value !== null && "type" in value && typeof value.type === "string";

export function parseModule(path: string, text: string): Node | null {
  const result = parseSync(path, text, /\.(?:jsx?|mjs|cjs)$/i.test(path) ? { lang: "jsx" } : {});
  const program: unknown = result.program;
  return result.errors.length === 0 && isNode(program) ? program : null;
}

// Every node, with the node above it and the name of the field it sits in.
export function walk(node: Node, visit: (node: Node, parent: Node | null, key: string) => void, parent: Node | null = null, key = ""): void {
  visit(node, parent, key);
  for (const [name, value] of Object.entries(node)) {
    for (const child of Array.isArray(value) ? value : [value]) if (isNode(child)) walk(child, visit, node, name);
  }
}

const textOf = (node: unknown): string | null => (isNode(node) && node.type === "Literal" && typeof node.value === "string" ? node.value : null);

// Every module a file imports: import, export from, import() and require().
export function moduleNames(path: string, text: string): string[] {
  const program = parseModule(path, text);
  if (!program) return [];
  const names: string[] = [];
  walk(program, (node) => {
    let source: unknown;
    if (node.type === "ImportDeclaration" || node.type === "ExportNamedDeclaration" || node.type === "ExportAllDeclaration" || node.type === "ImportExpression") source = node.source;
    else if (node.type === "CallExpression" && isNode(node.callee) && node.callee.name === "require" && Array.isArray(node.arguments)) source = node.arguments[0];
    const name = textOf(source);
    if (name !== null) names.push(name);
  });
  return names;
}
