# Current Uncommitted Features and README Rule Alignment Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking.

**Goal:** 盘点当前未提交功能，保留用户已有改动，并将 README 的诊断规则表与当前 11 条注册规则准确对齐。

**Architecture:** 本次只做功能清单、文档对齐和验证，不重构运行时代码。规则表以 `src/core/diagnose.ts` 的 `RULES` 注册顺序为唯一事实来源，具体行为以各规则实现为准。

**Tech Stack:** Markdown / TypeScript (strict) / Node >= 22 / pnpm / Vitest。

**Spec:** `docs/superpowers/specs/2026-11-23-v052-optimization-design.md` 阶段 0 中的“梳理未提交改动、README 规则数量对齐”范围。

## Global Constraints

- 不执行 `git add`、`git commit`、`git reset`、`git rebase` 或其他 Git 历史/暂存区修改。
- 不覆盖、删除或改写用户已有未提交功能；本次运行时代码保持不动。
- 不修改历史计划中对旧版本规则数量的描述。
- 保持 `quantity: null` 与 `quantity: 0` 的现有语义和 README 表述。
- 构建只更新已被忽略的 `dist` 产物，不强制跟踪或提交产物。

## Review Focus

1. 规则 ID、顺序必须与 `RULES` 完全一致，不能只把标题从 nine 改成 eleven。
2. `quantity-basis-mismatch` 必须表达 available/on_hand/inventory/unknown 的语义不可直接比较，而不是数量本身一定不同。
3. `location-orphan` 必须限定为两个来源都有 location 维度时的单侧库位缺失。
4. 严重度范围必须来自当前规则实现，不能照抄其他规则。
5. 未跟踪文件必须纳入功能清单，不能只检查 `git diff` 的已跟踪文件。

---

## 当前未提交功能清单

| 功能 | 主要实现 | 测试 | 文档/集成 |
| --- | --- | --- | --- |
| Amazon Active Listings / FBA 报告 CSV | `src/adapters/csv/aliases.ts`、`generic.ts` | `test/adapters/amazon.test.ts` | README、竞品分析 |
| BigCommerce 只读适配器 | `src/adapters/bigcommerce/`、`config.ts`、`run.ts`、`cli.ts` | `test/adapters/bigcommerce.test.ts` | README、MCP、Action |
| eBay 只读适配器 | `src/adapters/ebay/`、`config.ts`、`run.ts`、`cli.ts` | `test/adapters/ebay.test.ts` | README、MCP、Action |
| 交互式 `init` | `src/init.ts`、`cli.ts`、配置校验导出 | `test/init.test.ts` | README |
| Slack / Discord webhook | `src/notify.ts`、`cli.ts`、`config.ts` | `test/notify-format.test.ts`、现有通知测试 | README |
| 快照 HTML 趋势图 | `src/report/snapshot-html.ts`、`run.ts`、`cli.ts` | `test/snapshot-html.test.ts` | README |
| bundle 嵌套与循环检测 | `bundle-availability.ts`、`config.ts` | `test/core/bundle-availability.test.ts`、`config.test.ts` | README、竞品分析 |
| `nightly-zero` 按库位检测 | `src/core/rules/nightly-zero.ts` | `test/core/nightly-zero.test.ts` | README、竞品分析 |
| Action 新来源前缀 | `scripts/run-action.mjs` | 现有 `test/action-smoke.test.ts` 仅直接覆盖 `store:` / `woo:` / `snapshot:`；`bc:` / `ebay:` 无直接 Action 断言 | 脚本已接受新前缀；`action.yml` 描述尚未同步，列为后续项 |

### Task 1: 核对功能清单和 README 规则差异

**Files:**
- Read: `src/core/diagnose.ts:17-47`
- Read: `src/core/rules/quantity-basis-mismatch.ts`
- Read: `src/core/rules/location-orphan.ts`
- Read: `README.md:245-259`

**Interfaces:**
- Consumes: 当前工作区已跟踪 diff 与未跟踪文件清单。
- Produces: 上面的功能清单；README 需要新增的规则 ID 和准确描述。

- [x] **Step 1: 确认规则表与注册表的差异**

Run: `git diff -- README.md`，并读取 `RULES`。
Expected: README 标题仍写 nine，表内缺少 `quantity-basis-mismatch` 和 `location-orphan`。

- [x] **Step 2: 确认历史文档不属于本次修改范围**

Run: 搜索 Markdown 中的规则数量表述。
Expected: 旧实施计划保留历史版本描述；只修改当前 README。

### Task 2: 对齐 README 的 11 条规则

**Files:**
- Modify: `README.md:245-259`

**Interfaces:**
- Consumes: `RULES` 注册顺序及两个规则实现的触发条件与严重度。
- Produces: 标题为 “The eleven diagnostic rules”，表格按注册顺序列出 11 个唯一规则 ID。

- [x] **Step 1: 更新标题并新增 R10、R11 两行**

将标题改为 eleven；在 `bundle-availability` 后依次加入：
- `quantity-basis-mismatch`：不同或未知 quantity basis 提醒数值不可直接比较，严重度 `info → warning`。
- `location-orphan`：双方都有 location 维度时，同一 SKU 的库位只在一侧存在，严重度 `warning`。

- [x] **Step 2: 自动比较 README 表格与 `RULES`**

Run: 用 Node 脚本提取 README 规则表的 ID 数组，并与 `src/core/diagnose.ts` 的 `RULES` 数组比较。
Expected: 数组长度均为 11，ID 和顺序完全一致。

- [x] **Step 3: 检查文档格式**

Run: `git diff --check -- README.md`
Expected: 无空白错误；表格仍位于 “Blank vs 0” 段落之前。

### Task 3: 验证当前未提交功能和最终差异

**Files:**
- Verify: 全部当前源码、测试、README 和构建产物。
- Modify: 仅被忽略的 `dist/` 由标准构建重新生成。

**Interfaces:**
- Consumes: Task 2 的 README 和当前工作区全部功能。
- Produces: 可复现的测试、类型检查、构建和 demo 验证结果。

- [x] **Step 1: 运行静态检查和完整测试**

Run: `pnpm run check:versions && pnpm run check:stdout && pnpm run typecheck && pnpm test`
Expected: 全部通过；记录实际测试文件和测试数量，不写死旧数量。

- [x] **Step 2: 构建并验证最新 CLI**

Run: `pnpm build && node dist/cli.js --help`
Expected: 构建成功；帮助中包含 `init`，`diff --help` 包含 BigCommerce 和 eBay 参数。

- [x] **Step 3: 验证 JSON demo**

Run: `pnpm exec tsx src/cli.ts demo --format json`，解析 stdout 为 JSON。
Expected: 输出可解析，包含 sources、healthScore、recordCounts 和 findings；合成数据说明写入 stderr。

- [x] **Step 4: 审查最终工作区**

Run: `git diff --check && git status --short`
Expected: 无空白错误；原有未提交功能均保留，没有暂存或提交；最终说明本次实际新增/修改的文档和构建验证结果。
