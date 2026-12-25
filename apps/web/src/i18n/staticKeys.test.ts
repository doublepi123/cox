import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { parseSync, Visitor, type ESTree } from "vite-plus";

import { en } from "./en";
import { zh } from "./zh";

function recordMissingKeys(
  expression: ESTree.Expression,
  missing: Set<string>,
  file: string,
): void {
  switch (expression.type) {
    case "Literal":
      if (typeof expression.value === "string") recordMissingKey(expression.value, missing, file);
      return;
    case "TemplateLiteral": {
      if (expression.expressions.length > 0) return;
      const cooked = expression.quasis[0]?.value.cooked;
      if (typeof cooked === "string") recordMissingKey(cooked, missing, file);
      return;
    }
    case "ConditionalExpression":
      recordMissingKeys(expression.consequent, missing, file);
      recordMissingKeys(expression.alternate, missing, file);
      return;
    case "ParenthesizedExpression":
    case "TSAsExpression":
    case "TSSatisfiesExpression":
    case "TSNonNullExpression":
      recordMissingKeys(expression.expression, missing, file);
      return;
    default:
      return;
  }
}

function recordMissingKey(key: string, missing: Set<string>, file: string): void {
  const missingInEn = !Object.hasOwn(en, key);
  const missingInZh = !Object.hasOwn(zh, key);
  if (!missingInEn && !missingInZh) return;
  const languages = missingInEn ? (missingInZh ? "en, zh" : "en") : "zh";
  missing.add(`${file}: ${JSON.stringify(key)} missing in ${languages}`);
}

describe("static translation keys", () => {
  it.effect("covers every static t() key in English and Chinese resources", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const webRoot = path.resolve(import.meta.dirname, "../..");
      const sourceRoot = path.join(webRoot, "src");
      const missing = new Set<string>();
      let file = "";
      let translatedCalls = 0;
      const visitor = new Visitor({
        CallExpression(node) {
          if (node.callee.type !== "Identifier" || node.callee.name !== "t") return;
          const argument = node.arguments[0];
          if (argument === undefined || argument.type === "SpreadElement") return;
          translatedCalls += 1;
          recordMissingKeys(argument, missing, file);
        },
      });
      const sourceFiles = (yield* fs.glob("**/*.ts*", { root: sourceRoot }))
        .filter(
          (file) =>
            /\.tsx?$/.test(file) && !/\.(?:test|spec|stor(?:y|ies))\.tsx?$|\.d\.ts$/.test(file),
        )
        .sort();
      for (const sourceFile of sourceFiles) {
        const sourcePath = path.join(sourceRoot, sourceFile);
        const source = yield* fs.readFileString(sourcePath);
        if (!/\bt\s*\(/.test(source)) continue;
        file = path.relative(webRoot, sourcePath);
        visitor.visit(parseSync(sourcePath, source).program);
      }
      expect(translatedCalls).toBeGreaterThan(0);
      expect([...missing]).toEqual([]);
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});
