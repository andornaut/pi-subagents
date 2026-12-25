import path from "node:path";

import js from "@eslint/js";
import { defineConfig } from "eslint/config";
import { createNodeResolver } from "eslint-plugin-import-x/node-resolver";
import noCycle from "eslint-plugin-import-x/rules/no-cycle";
import globals from "globals";
import ts from "typescript-eslint";

import { plugins, sourceRules, toolingRules } from "./eslint.config.base.mjs";

// WORKAROUND: typescript-eslint needs the TypeScript 6 API, which TypeScript 7 does not ship
// (https://github.com/typescript-eslint/typescript-eslint/issues/10940). `typescript` aliases
// @typescript/typescript6 for it, and the type checks run tsc from the `@typescript/native` alias.

/** Enforce #src/ and #test/ aliases for cross-directory parent imports. */
const noParentRelativeImports = {
  meta: {
    type: "suggestion",
    fixable: "code",
    messages: {
      noParent:
        'Use the #src/ or #test/ alias instead of a relative parent import ("{{value}}").',
    },
  },
  create(context) {
    return {
      ImportDeclaration(node) {
        const value = node.source.value;
        if (typeof value !== "string" || !value.startsWith("../")) {
          return;
        }

        const resolved = path.resolve(path.dirname(context.filename), value);
        const relative = path.relative(import.meta.dirname, resolved);
        const match = /^(src|test)\/(.+)$/.exec(relative);

        context.report({
          node: node.source,
          messageId: "noParent",
          data: { value },
          fix: match
            ? (fixer) =>
                fixer.replaceText(node.source, `"#${match[1]}/${match[2]}"`)
            : undefined,
        });
      },
    };
  },
};

const localRules = {
  rules: { "no-parent-relative-imports": noParentRelativeImports },
};

const TS_FILES = ["**/*.ts"];
const TOOLING_FILES = ["**/*.mjs", "test/**/*.ts"];
const TEST_FILES = ["test/**/*.ts"];

export default defineConfig(
  {
    ignores: [".git/", ".worktrees/", "coverage/", "dist/", "node_modules/"],
  },
  js.configs.recommended,
  ts.configs.recommended,
  {
    files: TS_FILES,
    extends: [
      ts.configs.recommendedTypeCheckedOnly,
      ts.configs.stylisticTypeCheckedOnly,
    ],
    languageOptions: {
      globals: { ...globals.node },
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
      sourceType: "module",
    },
    plugins: { ...plugins, "local-rules": localRules },
    rules: {
      ...sourceRules,
      "local-rules/no-parent-relative-imports": "error",
      "@typescript-eslint/no-deprecated": "error",
      "@typescript-eslint/no-unnecessary-condition": "error",
      "@typescript-eslint/no-misused-spread": "error",
      "@typescript-eslint/no-mixed-enums": "error",
      "@typescript-eslint/use-unknown-in-catch-callback-variable": "error",
      "@typescript-eslint/return-await": [
        "error",
        "error-handling-correctness-only",
      ],
      "@typescript-eslint/no-unnecessary-type-conversion": "error",
      "@typescript-eslint/no-confusing-void-expression": [
        "error",
        { ignoreArrowShorthand: true },
      ],
      "@typescript-eslint/no-invalid-void-type": [
        "error",
        { allowInGenericTypeArguments: true },
      ],
      "@typescript-eslint/no-non-null-asserted-nullish-coalescing": "error",
      "@typescript-eslint/prefer-literal-enum-member": "error",
      "@typescript-eslint/related-getter-setter-pairs": "error",
      "@typescript-eslint/no-dynamic-delete": "error",
      "@typescript-eslint/no-extraneous-class": "error",
      "@typescript-eslint/no-unnecessary-boolean-literal-compare": "error",
      "@typescript-eslint/no-unnecessary-template-expression": "error",
      "@typescript-eslint/no-unnecessary-type-arguments": "error",
      "@typescript-eslint/no-meaningless-void-operator": "error",
      "@typescript-eslint/no-useless-constructor": "error",
      "@typescript-eslint/no-useless-default-assignment": "error",
      "@typescript-eslint/prefer-reduce-type-parameter": "error",
      "@typescript-eslint/prefer-return-this-type": "error",
      "@typescript-eslint/unified-signatures": "error",
      "@typescript-eslint/no-import-type-side-effects": "error",
      "@typescript-eslint/no-useless-empty-export": "error",
      // Tests type `vi.importActual` with `typeof import()`.
      "@typescript-eslint/consistent-type-imports": [
        "error",
        { disallowTypeAnnotations: false },
      ],
      // A leading underscore marks a parameter that a signature requires.
      "@typescript-eslint/no-unused-vars": [
        "error",
        {
          argsIgnorePattern: "^_",
          varsIgnorePattern: "^_",
          destructuredArrayIgnorePattern: "^_",
        },
      ],
      "@typescript-eslint/prefer-function-type": "error",
      "@typescript-eslint/adjacent-overload-signatures": "error",
      "@typescript-eslint/no-use-before-define": [
        "error",
        { functions: false, classes: false, variables: false, typedefs: false },
      ],
      "no-sequences": "error",
      "no-extra-label": "error",
      "no-lone-blocks": "error",
      "no-unneeded-ternary": "error",
      "no-undef-init": "error",
      "prefer-numeric-literals": "error",
      "prefer-regex-literals": "error",
      "no-inner-declarations": "error",
      "no-eval": "error",
      "no-script-url": "error",
      "prefer-exponentiation-operator": "error",
      "no-labels": "error",
      "no-label-var": "error",
      "no-octal-escape": "error",
      "no-proto": "error",
      "no-restricted-globals": [
        "error",
        { name: "isFinite", message: "Use Number.isFinite instead." },
      ],
      // Schema declarations, contracts and printed reports give these keys meaning.
      "sort-keys": "off",
    },
  },
  {
    files: ["**/*.ts", "**/*.mjs"],
    plugins: { "import-x": { rules: { "no-cycle": noCycle } } },
    rules: { "import-x/no-cycle": "error" },
    settings: {
      "import-x/extensions": [".ts", ".mjs", ".js"],
      "import-x/resolver-next": [
        createNodeResolver({ extensions: [".ts", ".mjs", ".js"] }),
      ],
    },
  },
  {
    files: TOOLING_FILES,
    languageOptions: {
      globals: { ...globals.node },
      sourceType: "module",
    },
    plugins,
    rules: toolingRules,
  },
  {
    files: TEST_FILES,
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
