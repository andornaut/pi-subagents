import path from "node:path";

import globals from "globals";
import tseslint from "typescript-eslint";

/** Enforce #src/ and #test/ aliases for cross-directory parent imports. */
const noParentRelativeImports = {
  meta: {
    type: "suggestion",
    fixable: "code",
    messages: {
      noParent: 'Use the #src/ or #test/ alias instead of a relative parent import ("{{value}}").',
    },
  },
  create(context) {
    return {
      ImportDeclaration(node) {
        const value = node.source.value;
        if (typeof value !== "string" || !value.startsWith("../")) return;

        const resolved = path.resolve(path.dirname(context.filename), value);
        const relative = path.relative(import.meta.dirname, resolved);
        const match = /^(src|test)\/(.+)$/.exec(relative);

        context.report({
          node: node.source,
          messageId: "noParent",
          data: { value },
          fix: match
            ? (fixer) => fixer.replaceText(node.source, `"#${match[1]}/${match[2]}"`)
            : undefined,
        });
      },
    };
  },
};

const localRulesPlugin = {
  rules: {
    "no-parent-relative-imports": noParentRelativeImports,
  },
};

export default tseslint.config(
  {
    ignores: ["**/dist/**", "**/node_modules/**", "**/coverage/**", ".pi/**", ".worktrees/**"],
  },
  { linterOptions: { reportUnusedDisableDirectives: "error" } },
  {
    files: ["src/**/*.ts", "test/**/*.ts"],
    extends: [
      tseslint.configs.recommendedTypeCheckedOnly,
      tseslint.configs.stylisticTypeCheckedOnly,
    ],
    plugins: { "local-rules": localRulesPlugin },
    rules: {
      "local-rules/no-parent-relative-imports": "error",
      "@typescript-eslint/no-deprecated": "error",
      "@typescript-eslint/no-unnecessary-condition": "error",
      "@typescript-eslint/no-misused-spread": "error",
      "@typescript-eslint/no-mixed-enums": "error",
      "@typescript-eslint/use-unknown-in-catch-callback-variable": "error",
      "no-return-await": "off",
      "@typescript-eslint/return-await": ["error", "error-handling-correctness-only"],
      "@typescript-eslint/no-unnecessary-type-conversion": "error",
      "@typescript-eslint/no-confusing-void-expression": ["error", { ignoreArrowShorthand: true }],
      "@typescript-eslint/no-invalid-void-type": ["error", { allowInGenericTypeArguments: true }],
      "@typescript-eslint/no-non-null-asserted-nullish-coalescing": "error",
      "@typescript-eslint/prefer-literal-enum-member": "error",
      "@typescript-eslint/related-getter-setter-pairs": "error",
      "@typescript-eslint/no-dynamic-delete": "error",
      "@typescript-eslint/no-extraneous-class": "error",
      "@typescript-eslint/no-unnecessary-boolean-literal-compare": "error",
      "@typescript-eslint/no-unnecessary-template-expression": "error",
      "@typescript-eslint/no-unnecessary-type-arguments": "error",
      "@typescript-eslint/no-meaningless-void-operator": "error",
      "no-useless-constructor": "off",
      "@typescript-eslint/no-useless-constructor": "error",
      "@typescript-eslint/no-useless-default-assignment": "error",
      "@typescript-eslint/prefer-reduce-type-parameter": "error",
      "@typescript-eslint/prefer-return-this-type": "error",
      "@typescript-eslint/unified-signatures": "error",
    },
    languageOptions: {
      globals: { ...globals.node },
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
  },
  {
    files: ["test/**/*.ts"],
    rules: {
      "@typescript-eslint/no-unsafe-argument": "off",
      "@typescript-eslint/no-unsafe-assignment": "off",
      "@typescript-eslint/no-unsafe-call": "off",
      "@typescript-eslint/no-unsafe-member-access": "off",
      "@typescript-eslint/no-unsafe-return": "off",
      "@typescript-eslint/no-explicit-any": "off",
      "@typescript-eslint/unbound-method": "off",
      "@typescript-eslint/require-await": "off",
    },
  },
);
