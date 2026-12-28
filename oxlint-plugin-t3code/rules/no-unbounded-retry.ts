import { defineRule, type ESTree, type SourceCode } from "@oxlint/plugins";

import { effectCallName, effectMemberName, laterPipeSteps } from "../effectImports.ts";

const repeating = new Set([
  "cron",
  "exponential",
  "fibonacci",
  "fixed",
  "forever",
  "spaced",
  "windowed",
]);
const limits = new Set(["during", "duration", "recurs", "take", "upTo", "while"]);
const deadlines = new Set(["timeout", "timeoutOption", "timeoutOrElse"]);

function initializer(source: SourceCode, name: Extract<ESTree.Node, { type: "Identifier" }>) {
  const local = source.getScope(name);
  for (let scope: typeof local | null = local; scope; scope = scope.upper) {
    const binding = scope.set.get(name.name);
    if (!binding) continue;
    const declaration = binding.defs[0];
    if (
      binding.defs.length === 1 &&
      declaration?.type === "Variable" &&
      declaration.parent?.type === "VariableDeclaration" &&
      declaration.parent.kind === "const" &&
      declaration.node.type === "VariableDeclarator" &&
      declaration.node.id.type === "Identifier"
    ) {
      return declaration.node.init;
    }
    break;
  }
  return undefined;
}

type Duration = "finite" | "open" | "unknown";

function classify(source: SourceCode, policy: ESTree.Node): Duration {
  const visiting = new Set<ESTree.Node>();
  function inspect(node: ESTree.Node | null | undefined): Duration {
    if (!node || visiting.has(node)) return "unknown";
    if (node.type === "Identifier") {
      visiting.add(node);
      const result = inspect(initializer(source, node));
      visiting.delete(node);
      return result;
    }
    if (
      node.type === "TSAsExpression" ||
      node.type === "TSSatisfiesExpression" ||
      node.type === "ParenthesizedExpression"
    ) {
      return inspect(node.expression);
    }
    if (node.type === "ObjectExpression") {
      let schedule: Duration = "unknown";
      for (const field of node.properties) {
        if (field.type !== "Property" || field.computed) continue;
        const key =
          field.key.type === "Identifier"
            ? field.key.name
            : field.key.type === "Literal"
              ? field.key.value
              : undefined;
        if (key === "times") return "finite";
        if (key === "schedule") schedule = inspect(field.value);
      }
      return schedule;
    }
    if (node.type !== "CallExpression") {
      return effectMemberName(source, node, "Schedule") === "forever" ? "open" : "unknown";
    }
    const method = effectCallName(source, node, "Schedule");
    if (method && repeating.has(method)) return "open";
    if (method && limits.has(method) && node.arguments.length > 0) return "finite";
    const { callee } = node;
    const receiver =
      callee.type === "MemberExpression" &&
      !callee.computed &&
      callee.property.type === "Identifier" &&
      callee.property.name === "pipe"
        ? callee.object
        : undefined;
    if (receiver || (callee.type === "Identifier" && callee.name === "pipe")) {
      const steps = receiver ? node.arguments : node.arguments.slice(1);
      if (steps.some((step) => inspect(step) === "finite")) return "finite";
      return inspect(receiver ?? node.arguments[0]);
    }
    if (method === "both" || method === "max") {
      const operands = node.arguments.map(inspect);
      if (operands.includes("finite")) return "finite";
      if (operands.every((item) => item === "open") && operands.length > 0) return "open";
    }
    return "unknown";
  }
  return inspect(policy);
}

function followsSubscription(source: SourceCode, retry: ESTree.CallExpression) {
  const pipeline = retry.parent;
  if (
    pipeline?.type !== "CallExpression" ||
    pipeline.callee.type !== "MemberExpression" ||
    pipeline.callee.property.type !== "Identifier" ||
    pipeline.callee.property.name !== "pipe"
  ) {
    return false;
  }
  const branch = pipeline.parent;
  const handler = branch?.type === "ConditionalExpression" ? branch.parent : branch;
  if (handler?.type !== "ArrowFunctionExpression") return false;
  const switchStep = handler.parent;
  if (!switchStep || effectCallName(source, switchStep, "Stream") !== "switchMap") return false;
  const outer = switchStep.parent;
  return (
    outer?.type === "CallExpression" &&
    outer.callee.type === "MemberExpression" &&
    outer.callee.property.type === "Identifier" &&
    outer.callee.property.name === "pipe" &&
    effectCallName(source, outer.callee.object, "SubscriptionRef") === "changes"
  );
}

export default defineRule({
  meta: {
    type: "problem",
    docs: {
      description: "Detect retries driven by a repeating schedule without a stop condition.",
    },
  },
  create(context) {
    const source = context.sourceCode;
    return {
      CallExpression(node) {
        const operation = effectCallName(source, node, "Effect");
        const fallback = operation === "retryOrElse";
        const stream = effectCallName(source, node, "Stream") === "retry";
        if (!fallback && operation !== "retry" && !stream) return;
        const policy = node.arguments.at(fallback ? -2 : -1);
        if (!policy || classify(source, policy) !== "open") return;
        const bounded = laterPipeSteps(node).some((step) =>
          deadlines.has(effectCallName(source, step, "Effect") ?? ""),
        );
        if (!bounded && !(stream && followsSubscription(source, node))) {
          context.report({
            node,
            message: "Limit retries with a count, a finite schedule or a timeout after the retry.",
          });
        }
      },
    };
  },
});
