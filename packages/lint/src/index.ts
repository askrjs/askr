import path from "node:path";
import type { ViteUserConfig } from "vite-plus";
import { definePlugin, defineRule } from "vite-plus/lint/plugins";
import { lintDiagnostics } from "./analysis/lint-session";
import { ANALYZE_RULES } from "./analysis/rules";

const editableRules = new Set([
  "askr/import-subpath",
  "askr/route-path-syntax",
  "askr/route-scope-structure",
]);

const plugin: ReturnType<typeof definePlugin> = definePlugin({
  meta: { name: "@askrjs/lint" },
  rules: Object.fromEntries(
    ANALYZE_RULES.map((rule) => {
      const fixable = editableRules.has(rule.id);
      return [
        rule.id.slice("askr/".length),
        defineRule({
          meta: {
            docs: { description: rule.description },
            ...(fixable ? { fixable: "code" as const } : {}),
          },
          create(context) {
            return {
              Program(program) {
                for (const entry of lintDiagnostics(context, program, rule)) {
                  const fix = entry.fix;
                  const canFix =
                    fixable &&
                    fix &&
                    path.resolve(fix.filePath) === path.resolve(context.physicalFilename) &&
                    fix.expectedContent === context.sourceCode.text;
                  context.report({
                    message: entry.remediation
                      ? `${entry.message} ${entry.remediation}`
                      : entry.message,
                    loc: { line: entry.line, column: entry.column - 1 },
                    ...(canFix
                      ? {
                          fix: (fixer) =>
                            fixer.replaceTextRange([fix.start, fix.end], fix.replacement),
                        }
                      : {}),
                  });
                }
              },
            };
          },
        }),
      ];
    }),
  ),
});

export const recommendedRules: Record<string, "error" | "warn"> = Object.fromEntries(
  ANALYZE_RULES.map(({ id, severity }) => [id, severity === "error" ? "error" : "warn"] as const),
);

export const askrLint = {
  ignorePatterns: ["**/node_modules/**", "**/dist/**", "**/coverage/**"],
  jsPlugins: [{ name: "askr", specifier: "@askrjs/lint" }],
  rules: recommendedRules,
} satisfies NonNullable<ViteUserConfig["lint"]>;

export default plugin;
