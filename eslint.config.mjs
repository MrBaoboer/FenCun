// SPDX-FileCopyrightText: 2026 MrBaoboer
// SPDX-License-Identifier: AGPL-3.0-only
// Additional terms under AGPL-3.0 §7 — see LICENSE.

import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    // 本项目自己的暂存目录。它在 .gitignore 里，所以 `git status` 永远干净，
    // 而 eslint **不读** .gitignore——于是随手往 .scratch 放一个临时 .ts 排查脚本，
    // `npm run lint` 就会红，而且红的是一个 git 看不见的文件。
    // 实测过一次：干净工作树上 npm run lint 报 8 个 error，全部来自这里。
    // 项目自己的 README 与截图流程都在往 .scratch 写东西，这不是意外用法。
    ".scratch/**",
  ]),
  {
    // 全仓已实现 react-hooks/set-state-in-effect 与 react-hooks/purity 零违例，
    // 升回 error 以在 CI 里永久守住渲染纯度与无级联重渲染基线。
    rules: {
      "react-hooks/set-state-in-effect": "error",
      "react-hooks/purity": "error",
    },
  },
]);

export default eslintConfig;
