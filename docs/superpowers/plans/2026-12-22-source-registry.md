# Source Registry Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 把来源（CSV、Shopify、WooCommerce、BigCommerce、eBay、快照）的元数据与加载逻辑收敛到注册表，使新增平台只需新增适配器、loader 和清单条目，不再修改 `run.ts`、CLI 参数循环、MCP 描述和 Action 前缀校验。

**Architecture:** 保留现有三层内核与公开 API。新增 `src/sources/`：`types.ts` 定义来源输入/加载类型，`source-registry.json` 作为 CLI、MCP、Action 共享的来源元数据单一事实源，`manifest.ts` 负责读取/校验/生成描述，`registry.ts` 负责前缀解析与按 kind 分派 loader。各平台 loader 从 `run.ts` 搬到独立模块；`run.ts` 只保留来源数量校验、唯一名称校验和诊断编排，并继续 re-export 原有公开类型与 `parseSourceArg`。

**Tech Stack:** TypeScript（strict、exactOptionalPropertyTypes、noUncheckedIndexedAccess）、Node >= 22、ESM、commander 12、Vitest 2、pnpm。无新增运行时依赖。

**Spec:** `docs/superpowers/specs/2026-11-23-v052-optimization-design.md` 阶段 3（来源注册表）；本计划同时落实 `docs/competitive-analysis.md` 中"新增来源扩展点收敛"的结论。

## Global Constraints

- Node `>=22`；不新增运行时依赖；不改变 `package.json` 现有 exports。
- 保持公开签名兼容：`parseSourceArg(value: string): SourceInput`、`loadSource(input, options): Promise<LoadedSource>`、`runDiff`、`explainSku`、`inventoryHealth` 的调用方式不变。
- 保持 `SourceInput` 联合类型的判别字段和现有 kind 值：`csv`、`store`、`woo`、`bigcommerce`、`ebay`、`snapshot`。
- 保持现有前缀和错误文案：`store:`、`woo:`、`bc:`、`ebay:`、`snapshot:`；空前缀错误仍包含 `store:<name>`、`missing the store name`、`missing the account name`、`snapshot:<name>[@<id>]`。
- `quantity: null` 与 `0` 的语义不得在任何 loader/快照路径中丢失。
- stdout 纪律：`src/` 内禁止 `console.log`；CLI 输出走 `process.stdout.write`，MCP 日志走 stderr。
- Action 继续通过 argv 数组传递参数，禁止引入 shell 拼接；快照 `.jsonl` 路径仍需绝对化。
- 新增来源的必改文件限定为：适配器 + `src/sources/<kind>.ts` + `source-registry.json` + `config.ts` 类型/校验；`run.ts`、CLI、MCP、Action 不得因新增平台而修改。

## Review Focus

1. **前缀重叠**：未来若加入 `store-eu:`，`startsWith('store:')` 可能误匹配。清单校验必须拒绝互为前缀的 prefix；测试在 Task 1 覆盖。
2. **未知前缀与 Windows 路径**：`foo:bar` 仍必须按 CSV 路径处理（`C:\x.csv` 不能被前缀逻辑吞掉）；`store:` 空名称必须抛出原有错误。测试在 Task 2 覆盖。
3. **清单与 loader 不一致**：清单出现新 kind 但缺少 loader，或 loader 存在但清单缺失。编译期 `Record<SourceKind, ...>` + 启动期清单校验；测试在 Task 1/2 覆盖。
4. **CLI 动态参数**：多个 `--store`/`--csv` 仍需 collect；`--baseline` 仍是单值；空值不能静默变成空名称。测试在 Task 3 覆盖。
5. **Action 路径误解析**：`bc:shop`、`ebay:main` 必须原样传递，`snapshot:a file.csv` 仍需绝对化；新增前缀不得被 `resolve()` 当成本地路径。测试在 Task 5 覆盖。

## File Structure

| 文件 | 职责 |
| --- | --- |
| `source-registry.json`（新建） | 来源元数据单一事实源：kind、prefix、flag、optionKey、argument、summary、mcpDescription、multiple、emptyError |
| `src/sources/types.ts`（新建） | `SourceKind`、`SourceInput`、`LoadedSource`、`LoadOptions`、`SourceLoader` |
| `src/sources/manifest.ts`（新建） | 读取并校验清单；生成 MCP/CLI 描述 |
| `src/sources/registry.ts`（新建） | 前缀解析、按 kind 分派 loader |
| `src/sources/csv.ts`、`snapshot.ts`、`shopify.ts`、`woocommerce.ts`、`bigcommerce.ts`、`ebay.ts`（新建） | 各来源 loader，保持现有行为与错误文案 |
| `src/run.ts`（修改） | 删除来源分支；保留 `loadSource` 包装、re-export 类型与 `parseSourceArg` |
| `src/cli.ts`（修改） | diff/snapshot 命令从清单生成来源 flags 与描述 |
| `src/mcp.ts`（修改） | 从清单生成 source 描述 |
| `scripts/run-action.mjs`（修改） | 从清单读取 pass-through 前缀 |
| `test/source-registry.test.ts`（新建） | 清单校验、解析、描述、parity 测试 |
| `test/cli-source-flags.test.ts`（新建） | CLI 动态 flags/帮助/错误路径 |
| `test/action-smoke.test.ts`、`test/mcp.test.ts`、`test/pack-smoke.test.ts`（修改） | 扩展现有契约测试 |

---

## Task 1: 来源清单与共享类型

**Files:**
- Create: `source-registry.json`
- Create: `src/sources/types.ts`
- Create: `src/sources/manifest.ts`
- Modify: `package.json`（`files` 增加 `source-registry.json`）
- Test: `test/source-registry.test.ts`

**Interfaces:**
- Produces:
  - `SOURCE_KINDS: readonly ['csv','store','woo','bigcommerce','ebay','snapshot']`
  - `type SourceKind = (typeof SOURCE_KINDS)[number]`
  - `type SourceInput = { kind:'csv'; path:string; name?:string } | { kind:'store'|'woo'|'bigcommerce'|'ebay'; name:string } | { kind:'snapshot'; ref:string }`
  - `interface LoadedSource { name: string; records: InventoryRecord[]; detail: string; warnings?: string[] }`
  - `interface LoadOptions { configPath?: string | undefined; columnMapping?: ColumnMapping | undefined }`
  - `type SourceLoader<K extends SourceKind = SourceKind> = (input: Extract<SourceInput, { kind: K }>, options: LoadOptions) => Promise<LoadedSource>`
  - `interface SourceManifestEntry { kind: SourceKind; prefix: string | null; flag: string | null; optionKey: string | null; argument: string; summary: string; mcpDescription: string; multiple: boolean; emptyError: string | null }`
  - `loadSourceManifest(raw?: unknown): SourceManifest`
  - `const SOURCE_MANIFEST: SourceManifest`
  - `describeSources(): string`
  - `describeSourceArguments(): string`
  - `sourceFlags(): SourceFlagDefinition[]`

- [ ] **Step 1: 写失败测试**

`test/source-registry.test.ts` 先固定清单形状、描述文案和校验规则：

```ts
import { describe, expect, it } from 'vitest';
import { SOURCE_KINDS } from '../src/sources/types.js';
import { describeSources, describeSourceArguments, sourceFlags, SOURCE_MANIFEST } from '../src/sources/manifest.js';

describe('source manifest', () => {
  it('declares the six supported kinds in CLI order', () => {
    expect(SOURCE_MANIFEST.sources.map((source) => [source.kind, source.prefix])).toEqual([
      ['csv', null],
      ['store', 'store:'],
      ['woo', 'woo:'],
      ['bigcommerce', 'bc:'],
      ['ebay', 'ebay:'],
      ['snapshot', 'snapshot:'],
    ]);
    expect(SOURCE_MANIFEST.sources.map((source) => source.kind)).toEqual(SOURCE_KINDS);
  });

  it('generates the MCP description from the manifest', () => {
    expect(describeSources()).toBe(
      'CSV file path, "store:<name>" for a configured Shopify store, "woo:<name>" for a configured WooCommerce store, "bc:<name>" for a configured BigCommerce store, "ebay:<name>" for a configured eBay account, or "snapshot:<name>[@<id>]" for a saved snapshot',
    );
  });

  it('generates the source argument help from the manifest', () => {
    expect(describeSourceArguments()).toContain('store:<name>');
    expect(describeSourceArguments()).toContain('bc:<name>');
    expect(describeSourceArguments()).toContain('ebay:<name>');
  });

  it('exposes only flagged sources with non-null option keys', () => {
    const flags = sourceFlags();
    expect(flags.map((source) => source.flag)).toEqual(['--csv', '--store', '--woo', '--bc', '--ebay']);
    expect(flags.every((source) => source.optionKey !== null)).toBe(true);
  });
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `pnpm vitest run test/source-registry.test.ts`
Expected: FAIL，模块 `../src/sources/types.js` / `manifest.js` 不存在。

- [ ] **Step 3: 新建 `source-registry.json`**

按以下内容创建（`snapshot` 的 `flag` 先为 `null`，`--baseline` 仍由 CLI 单独处理；`emptyError` 保留现有文案）：

```json
{
  "version": 1,
  "sources": [
    {
      "kind": "csv",
      "prefix": null,
      "flag": "--csv",
      "optionKey": "csv",
      "argument": "path",
      "summary": "CSV file (mix with --store)",
      "mcpDescription": "CSV file path",
      "multiple": true,
      "emptyError": null
    },
    {
      "kind": "store",
      "prefix": "store:",
      "flag": "--store",
      "optionKey": "store",
      "argument": "name",
      "summary": "configured Shopify store (use twice for store-vs-store)",
      "mcpDescription": "\"store:<name>\" for a configured Shopify store",
      "multiple": true,
      "emptyError": "source \"store:\" is missing the store name, expected \"store:<name>\""
    },
    {
      "kind": "woo",
      "prefix": "woo:",
      "flag": "--woo",
      "optionKey": "woo",
      "argument": "name",
      "summary": "configured WooCommerce store (mix with --store/--csv)",
      "mcpDescription": "\"woo:<name>\" for a configured WooCommerce store",
      "multiple": true,
      "emptyError": "source \"woo:\" is missing the store name, expected \"woo:<name>\""
    },
    {
      "kind": "bigcommerce",
      "prefix": "bc:",
      "flag": "--bc",
      "optionKey": "bc",
      "argument": "name",
      "summary": "configured BigCommerce store (mix with --store/--csv)",
      "mcpDescription": "\"bc:<name>\" for a configured BigCommerce store",
      "multiple": true,
      "emptyError": "source \"bc:\" is missing the store name, expected \"bc:<name>\""
    },
    {
      "kind": "ebay",
      "prefix": "ebay:",
      "flag": "--ebay",
      "optionKey": "ebay",
      "argument": "name",
      "summary": "configured eBay account (mix with --store/--csv)",
      "mcpDescription": "\"ebay:<name>\" for a configured eBay account",
      "multiple": true,
      "emptyError": "source \"ebay:\" is missing the account name, expected \"ebay:<name>\""
    },
    {
      "kind": "snapshot",
      "prefix": "snapshot:",
      "flag": null,
      "optionKey": null,
      "argument": "ref",
      "summary": "a saved snapshot",
      "mcpDescription": "\"snapshot:<name>[@<id>]\" for a saved snapshot",
      "multiple": false,
      "emptyError": "source \"snapshot:\" is missing the reference, expected \"snapshot:<name>[@<id>]\""
    }
  ]
}
```

- [ ] **Step 4: 新建 `src/sources/types.ts`**

定义 `SOURCE_KINDS`、`SourceKind`、`SourceInput`、`LoadedSource`、`LoadOptions`、`SourceLoader`。`SourceInput` 保持现有联合类型形状；`LoadOptions.columnMapping` 继续引用 `src/adapters/csv/generic.ts` 的 `ColumnMapping`。

- [ ] **Step 5: 新建 `src/sources/manifest.ts`**

实现：
- 用 `readFileSync(new URL('../../source-registry.json', import.meta.url), 'utf8')` 读取清单；该相对路径在 `src/` 与编译后的 `dist/sources/` 下都指向包根目录。`loadSourceManifest(raw: unknown = readSourceRegistryFile())` 允许测试传入原始对象。
- `loadSourceManifest(raw)` 校验：`version === 1`；kind 必须属于 `SOURCE_KINDS` 且不重复；prefix 为 `null` 或 `/^[a-z]+:$/` 且不重复；非空 prefix 不得是另一个 prefix 的前缀；flag/optionKey 唯一且成对出现；`mcpDescription`/`summary` 非空。
- `SOURCE_MANIFEST = loadSourceManifest()`。
- `describeSources()`：按清单顺序拼接 `mcpDescription`，最后一个用 `, or ` 连接，输出必须与 Step 1 的期望字符串完全一致。
- `describeSourceArguments()`：生成 `CSV file path, store:<name>, woo:<name>, bc:<name>, ebay:<name> or snapshot:<name>[@<id>]` 风格的帮助文案。
- `sourceFlags()`：返回 `flag !== null && optionKey !== null` 的条目，类型收窄为 `SourceFlagDefinition`。

- [ ] **Step 6: 将清单加入 npm 包**

修改 `package.json` 的 `files`，加入 `"source-registry.json"`，保证发布产物可读取清单。

- [ ] **Step 7: 运行测试与类型检查**

Run: `pnpm vitest run test/source-registry.test.ts && pnpm run typecheck && pnpm run typecheck:test`
Expected: 全部 PASS。

- [ ] **Step 8: Commit**

```bash
git add source-registry.json src/sources/types.ts src/sources/manifest.ts test/source-registry.test.ts package.json
git commit -m "refactor(sources): add source manifest and shared types"
```

---

## Task 2: Loader 拆分与注册表分派

**Files:**
- Create: `src/sources/csv.ts`
- Create: `src/sources/snapshot.ts`
- Create: `src/sources/shopify.ts`
- Create: `src/sources/woocommerce.ts`
- Create: `src/sources/bigcommerce.ts`
- Create: `src/sources/ebay.ts`
- Create: `src/sources/registry.ts`
- Modify: `src/run.ts:1-164`
- Test: `test/source-registry.test.ts`、现有 e2e/adapter/integration 测试

**Interfaces:**
- Consumes: Task 1 的 `SourceInput`、`LoadedSource`、`LoadOptions`、`SourceLoader`、`SOURCE_MANIFEST`。
- Produces:
  - `loadCsvSource(input: Extract<SourceInput, { kind: 'csv' }>, options: LoadOptions): Promise<LoadedSource>`
  - `loadSnapshotSource(input: Extract<SourceInput, { kind: 'snapshot' }>, options: LoadOptions): Promise<LoadedSource>`
  - `loadStoreSource(...)`、`loadWooSource(...)`、`loadBigCommerceSource(...)`、`loadEbaySource(...)`，签名同构。
  - `parseSourceArg(value: string): SourceInput`
  - `loadSourceUnchecked(input: SourceInput, options: LoadOptions): Promise<LoadedSource>`

- [ ] **Step 1: 扩展失败测试**

在 `test/source-registry.test.ts` 增加：

```ts
import { parseSourceArg } from '../src/sources/registry.js';
import { loadSourceManifest, type SourceManifestEntry } from '../src/sources/manifest.js';
import type { SourceKind } from '../src/sources/types.js';

const entry = (kind: SourceKind, prefix: string): SourceManifestEntry => ({
  kind, prefix, flag: null, optionKey: null, argument: 'name', summary: kind,
  mcpDescription: kind, multiple: true, emptyError: null,
});

describe('source registry parsing', () => {
  it.each([
    ['store:shop-a', { kind: 'store', name: 'shop-a' }],
    ['woo:shop-b', { kind: 'woo', name: 'shop-b' }],
    ['bc:shop-c', { kind: 'bigcommerce', name: 'shop-c' }],
    ['ebay:main', { kind: 'ebay', name: 'main' }],
    ['snapshot:shop@2026-09-01T08-00-00', { kind: 'snapshot', ref: 'shop@2026-09-01T08-00-00' }],
  ])('parses %s', (value, expected) => {
    expect(parseSourceArg(value)).toEqual(expected);
  });

  it('keeps unknown prefixed values as CSV paths and preserves empty-prefix errors', () => {
    expect(parseSourceArg('data/a.csv')).toEqual({ kind: 'csv', path: 'data/a.csv' });
    expect(parseSourceArg('C:\\exports\\a.csv')).toEqual({ kind: 'csv', path: 'C:\\exports\\a.csv' });
    expect(() => parseSourceArg('store:')).toThrow(/store:<name>/);
    expect(() => parseSourceArg('ebay:')).toThrow(/missing the account name/);
  });

  it('rejects overlapping prefixes at manifest load', () => {
    expect(() => loadSourceManifest({
      version: 1,
      sources: [entry('store', 'store:'), entry('woo', 'store-eu:')],
    })).toThrow(/overlap/);
  });
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `pnpm vitest run test/source-registry.test.ts`
Expected: FAIL，`registry.js` 不存在。

- [ ] **Step 3: 新建各来源 loader**

把 `src/run.ts:92-164` 的现有逻辑按来源拆分，保持行为与错误文案：

- `csv.ts`：读取文件；ENOENT 转为 `CSV file not found: <path>`；名称默认取 basename 去扩展名；调用 `loadCsv`。
- `snapshot.ts`：调用 `loadSnapshot`；名称为 `${snapshot.name}@${snapshot.id}`；detail 为现有快照描述；透传 warnings。
- `shopify.ts`：`loadConfig` → `findStore` → `resolveSecret` → `tokenProviderFor` → `ShopifyClient` → `fetchInventory`。
- `woocommerce.ts`：`loadConfig` → `findWooStore` → `WooClient` → `fetchWooInventory`。
- `bigcommerce.ts`：`loadConfig` → `findBigCommerceStore` → `BigCommerceClient` → `fetchBigCommerceInventory`。
- `ebay.ts`：`loadConfig` → `findEbayStore` → `EbayClient` → `fetchEbayInventory`；`sandbox` 保持 exactOptionalPropertyTypes 写法。

- [ ] **Step 4: 新建 `src/sources/registry.ts`**

实现：
- `const LOADERS: { [K in SourceKind]: SourceLoader<K> } = { csv: loadCsvSource, store: loadStoreSource, woo: loadWooSource, bigcommerce: loadBigCommerceSource, ebay: loadEbaySource, snapshot: loadSnapshotSource };`
- `parseSourceArg` 遍历 `SOURCE_MANIFEST.sources` 的非空 prefix；命中后取剩余部分 `.trim()`，为空时抛 `emptyError`；按 kind 构造 `SourceInput`；未命中返回 `{ kind: 'csv', path: value }`。
- `loadSourceUnchecked` 用 `LOADERS[input.kind]` 分派，并通过一次类型断言统一调用签名。
- 保持 `SourceInput` 联合类型判别字段不变。

- [ ] **Step 5: 修改 `src/run.ts`**

- 删除 `SourceInput`/`LoadedSource`/`LoadOptions` 的本地定义和 `loadSourceUnchecked` 的来源分支。
- 从 `./sources/types.js` 导入类型，并 re-export：

```ts
export { parseSourceArg } from './sources/registry.js';
export type { LoadOptions, LoadedSource, SourceInput } from './sources/types.js';
```

- `loadSource` 继续负责“0 条记录 fail-loud”，内部调用 registry 的 `loadSourceUnchecked`。
- 清理不再使用的 adapter/config/client 导入。

- [ ] **Step 6: 运行全量测试**

Run: `pnpm run typecheck && pnpm run typecheck:test && pnpm test`
Expected: 原有 456 项测试及新增解析测试全部通过。

- [ ] **Step 7: Commit**

```bash
git add src/sources src/run.ts test/source-registry.test.ts
git commit -m "refactor(sources): route loading through the source registry"
```

---

## Task 3: CLI 来源参数从清单生成

**Files:**
- Modify: `src/cli.ts:83-188`（diff 命令）
- Modify: `src/cli.ts:190-214`（snapshot save 描述）
- Test: `test/cli-source-flags.test.ts`

**Interfaces:**
- Consumes: Task 1 的 `sourceFlags()`、`describeSourceArguments()`；Task 2 的 `parseSourceArg`。
- Produces: diff 命令的来源选项由清单生成；`--baseline` 保持单值特例；`snapshot save` 的帮助文案由清单生成。

- [ ] **Step 1: 写失败测试**

`test/cli-source-flags.test.ts`：

```ts
import { describe, expect, it } from 'vitest';
import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const tsx = join('node_modules', '.bin', 'tsx');
const run = (args: string[]) => new Promise<{ code: number; stdout: string; stderr: string }>((resolve, reject) => {
  execFile(tsx, ['src/cli.ts', ...args], (error, stdout, stderr) => {
    if (error && typeof (error as { code?: unknown }).code !== 'number') reject(error);
    resolve({ code: error ? (error as { code?: number }).code ?? 1 : 0, stdout, stderr });
  });
});

describe('CLI source flags from the manifest', () => {
  it('registers every flagged source on diff', async () => {
    const result = await run(['diff', '--help']);
    for (const flag of ['--store', '--woo', '--bc', '--ebay', '--csv']) {
      expect(result.stdout).toContain(flag);
    }
  });

  it('routes --bc and --ebay values through the registry', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'invdoc-cli-flags-'));
    const config = join(dir, 'inventory-doctor.json');
    await writeFile(config, JSON.stringify({ stores: [] }));
    try {
      const bc = await run(['diff', '--bc', 'missing-shop', '--csv', 'fixtures/shopify-store-a.csv', '--config', config]);
      expect(bc.code).toBe(2);
      expect(bc.stderr).toContain('BigCommerce store "missing-shop" not found');
      const ebay = await run(['diff', '--ebay', 'missing-account', '--csv', 'fixtures/shopify-store-a.csv', '--config', config]);
      expect(ebay.code).toBe(2);
      expect(ebay.stderr).toContain('eBay account "missing-account" not found');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('documents every source prefix on snapshot save', async () => {
    const result = await run(['snapshot', 'save', '--help']);
    for (const token of ['store:<name>', 'woo:<name>', 'bc:<name>', 'ebay:<name>', 'snapshot:<name>']) {
      expect(result.stdout).toContain(token);
    }
  });
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `pnpm vitest run test/cli-source-flags.test.ts`
Expected: FAIL —— 现有 `snapshot save` 帮助文案没有 `snapshot:<name>`，说明它仍是硬编码。

- [ ] **Step 3: 改造 diff 选项注册**

在 `src/cli.ts` 中：
- 从 `./sources/manifest.js` 导入 `sourceFlags`、`describeSourceArguments`。
- 用循环替换 `--store`/`--woo`/`--bc`/`--ebay`/`--csv` 的静态 `.option(...)`：

```ts
const diff = program.command('diff').description('Compare inventory across two sources (CSV exports, configured stores, or saved snapshots).');
for (const source of sourceFlags()) {
  diff.option(`${source.flag} <${source.argument}>`, source.summary, source.multiple ? collect : undefined, source.multiple ? [] : undefined);
}
```

- 在 action 中用同一循环收集 `opts[source.optionKey]`：多值选项按数组处理，单值选项按单个字符串处理；每个值必须是字符串，随后按 `source.prefix === null ? parseSourceArg(value) : parseSourceArg(`${source.prefix}${value}`)` 构造 `SourceInput`。
- 保留 positional `[fileA] [fileB]` 的现有处理。
- 保留 `--baseline` 的单值特例：`inputs.push({ kind: 'snapshot', ref: opts.baseline as string })`。
- 错误示例文案可继续保留代表性示例；它们是帮助文案，不参与分派。

- [ ] **Step 4: 改造 snapshot save 描述**

将 `.description(...)` 和 `.argument('<source>', ...)` 改为使用 `describeSourceArguments()`，保证新增平台自动出现在帮助中。

- [ ] **Step 5: 运行测试**

Run: `pnpm vitest run test/cli-source-flags.test.ts test/e2e.test.ts test/action-smoke.test.ts && pnpm run typecheck:test`
Expected: 全部 PASS；现有 CLI e2e 行为不变。

- [ ] **Step 6: Commit**

```bash
git add src/cli.ts test/cli-source-flags.test.ts
git commit -m "refactor(cli): generate source flags from the registry"
```

---

## Task 4: MCP 来源描述从清单生成

**Files:**
- Modify: `src/mcp.ts:19`
- Test: `test/mcp-descriptions.test.ts`（新建）

**Interfaces:**
- Consumes: Task 1 的 `describeSources()`。
- Produces: `SOURCE_DESC = describeSources()`，所有 MCP 工具共享同一生成描述。

- [ ] **Step 1: 写失败测试**

新建 `test/mcp-descriptions.test.ts`，用 mock 证明 MCP 确实消费清单生成器，而不是继续使用静态字符串：

```ts
import { describe, expect, it, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';

vi.mock('../src/sources/manifest.js', () => ({
  describeSources: () => 'SENTINEL_SOURCE_DESCRIPTION',
  describeSourceArguments: () => 'SENTINEL_ARGUMENT_DESCRIPTION',
  sourceFlags: () => [],
  SOURCE_MANIFEST: { version: 1, sources: [] },
}));

describe('MCP source descriptions', () => {
  it('builds tool argument descriptions from the manifest', async () => {
    const { createMcpServer } = await import('../src/mcp.js');
    const server = createMcpServer();
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'mcp-description-test', version: '0.0.1' });
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
    try {
      const list = await client.listTools();
      const serialized = JSON.stringify(list.tools);
      expect(serialized).toContain('SENTINEL_SOURCE_DESCRIPTION');
    } finally {
      await Promise.allSettled([client.close(), server.close()]);
    }
  });
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `pnpm vitest run test/mcp-descriptions.test.ts`
Expected: FAIL —— 当前 `mcp.ts` 仍使用硬编码 `SOURCE_DESC`，mock 的 sentinel 不会出现在工具描述中。

- [ ] **Step 3: 替换静态描述**

在 `src/mcp.ts` 中删除 `SOURCE_DESC` 常量，改为：

```ts
import { describeSources } from './sources/manifest.js';
const SOURCE_DESC = describeSources();
```

保持工具名、参数 schema、分页语义和文本 JSON 输出不变。

- [ ] **Step 4: 运行 MCP 与注册表测试**

Run: `pnpm vitest run test/mcp.test.ts test/mcp-stdio.test.ts test/mcp-descriptions.test.ts test/source-registry.test.ts && pnpm run check:stdout`
Expected: 全部 PASS；stdout 纪律检查通过。

- [ ] **Step 5: Commit**

```bash
git add src/mcp.ts test/mcp-descriptions.test.ts
git commit -m "refactor(mcp): generate source descriptions from the registry"
```

---

## Task 5: Action 从清单读取前缀

**Files:**
- Modify: `scripts/run-action.mjs:1-18`
- Modify: `test/action-smoke.test.ts:70-73`
- Modify: `test/pack-smoke.test.ts`（必需文件列表加入 `source-registry.json`）
- Test: `test/action-smoke.test.ts`

**Interfaces:**
- Consumes: `source-registry.json` 的 `sources[].prefix` 与 `kind`。
- Produces: Action 对所有非 snapshot 前缀原样传递；snapshot 继续走现有绝对化逻辑。

- [ ] **Step 1: 扩展失败测试**

在 `test/action-smoke.test.ts` 的前缀测试中增加 `bc:` 与 `ebay:`：

```ts
for (const ref of ['store:main', 'woo:shop', 'bc:shop', 'ebay:main', 'snapshot:main@id']) {
  expect(runAction({}, 0, ref).args).toContain(ref);
}
```

- [ ] **Step 2: 运行测试确认失败**

Run: `pnpm vitest run test/action-smoke.test.ts`
Expected: `bc:shop` 或 `ebay:main` 被 `resolve()` 当作本地路径，测试失败。

- [ ] **Step 3: 修改 `scripts/run-action.mjs`**

- 引入 `readFileSync`。
- 读取 `new URL('../source-registry.json', import.meta.url)`。
- 生成 `passthroughPrefixes = sources.filter((source) => source.prefix && source.kind !== 'snapshot').map((source) => source.prefix)`。
- `source(value)` 先用该前缀列表判断并原样返回；随后保留 snapshot 分支和默认 `resolve(value)`。
- 不改变 `--extra-args` 的白名单校验和 argv `\0` 传递方式。

- [ ] **Step 4: 将清单加入打包冒烟断言**

在 `test/pack-smoke.test.ts` 的必需文件列表中加入 `'source-registry.json'`。

- [ ] **Step 5: 运行测试**

Run: `pnpm vitest run test/action-smoke.test.ts test/pack-smoke.test.ts && pnpm run check:versions`
Expected: 全部 PASS；打包产物包含清单。

- [ ] **Step 6: Commit**

```bash
git add scripts/run-action.mjs test/action-smoke.test.ts test/pack-smoke.test.ts
git commit -m "refactor(action): read source prefixes from the registry"
```

---

## Task 6: 文档、发布产物与最终验收

**Files:**
- Modify: `README.md`（Architecture 段落、Development 清单）
- Modify: `action.yml`（可选：source 描述改为通用措辞，避免新增平台时的纯文案修改）
- Verify: 全量门禁

- [ ] **Step 1: 更新 README 架构说明**

将“新增来源需要修改 run.ts/CLI/MCP/Action”的表述改为：

> Adding a source means adding one adapter, one loader under `src/sources/`, and one entry in `source-registry.json`. `run.ts`, the CLI flags, MCP descriptions and the GitHub Action read the registry; only provider-specific config types/validation remain in `config.ts`.

同时在 Development 中说明 `source-registry.json` 是 CLI/MCP/Action 的共享来源清单，修改后运行 `pnpm run typecheck:test && pnpm test`。

- [ ] **Step 2: 运行完整门禁**

Run:

```bash
pnpm run check:versions
pnpm run check:stdout
pnpm run typecheck
pnpm run typecheck:test
pnpm test
pnpm build
node dist/cli.js --version
```

Expected: 全部通过；`dist/cli.js --version` 输出 `0.6.0`（若版本已另行升级，则输出当前 `package.json` 版本）。

- [ ] **Step 3: 验证新增平台的真实扩展成本**

在本地临时添加一个测试用来源（不提交）：在 `source-registry.json` 增加 `test-source:`，在 `src/sources/` 增加 loader，并注册到 `LOADERS`。运行：

```bash
pnpm run typecheck:test
pnpm vitest run test/source-registry.test.ts test/cli-source-flags.test.ts
node -e "const m=require('./source-registry.json'); console.log(m.sources.map(s=>s.prefix))"
```

Expected: 除 `config.ts` 的类型/校验外，无需修改 `run.ts`、`cli.ts`、`mcp.ts`、`scripts/run-action.mjs`；若发现仍需修改，记录为注册表设计的缺口并在本任务内修正。

- [ ] **Step 4: Commit**

```bash
git add README.md action.yml
git commit -m "docs: describe the source registry extension point"
```

---

## 回归风险与处理

1. **公开类型移动导致消费者破坏**：`run.ts` 继续 re-export `SourceInput`/`LoadedSource`/`LoadOptions`，`package.json` exports 不变。
2. **前缀顺序/重叠**：清单校验拒绝互为前缀；解析按清单顺序，但重叠已被排除。
3. **CLI 动态选项默认值**：多值选项默认 `[]`，单值选项默认 `undefined`；保留 `--baseline` 特例。
4. **Action 路径处理**：非 snapshot 前缀原样传递；snapshot 分支仍先于默认 `resolve()`。
5. **清单未随包发布**：`package.json files` 与 pack-smoke 测试双重保障。
6. **配置仍需手工扩展**：`config.ts` 的 provider 类型、校验和 `init` 向导保留按平台实现；这是刻意的边界，不在本计划内抽象。
