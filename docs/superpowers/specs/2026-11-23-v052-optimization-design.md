# inventory-doctor v0.5.2 优化设计（评审稿）

> 状态：待评审。本文件只定义优化方案，不授权直接实施或发布。

## 1. 背景

当前工作区的诊断内核、CLI、MCP、快照和适配器已经具备较完整能力，本地验证结果为 32 个测试文件、428 项测试通过，源码 typecheck、stdout 和版本检查通过。

当前主要问题不是功能不足，而是：

- 工作区源码、README 和本地 `dist` 不一致，最新能力不等于已发布能力。
- 每次诊断存在重复扫描、分组和规范化；MCP 分页只限制响应，不减少计算。
- `explain_sku` 对全目录执行完整诊断后才筛选目标 SKU。
- 新增来源需要修改配置、来源解析、加载分支、CLI 和 MCP 文案。
- 测试文件类型检查、真实 MCP stdio、API 来源集成和发布产物验证仍有空白。

既有 `2026-10-09-iteration-optimization.md` 负责功能迭代，`2026-11-02-phase3-shopify-app-store.md` 负责 Hosted App。本方案不重复这两项内容，也不越过 Hosted App 的试点启动门槛。

## 2. 目标与边界

### 目标

1. 从干净检出到构建、测试、打包、运行的结果一致。
2. 在不改变诊断语义的前提下减少重复计算，并建立可复现的性能基线。
3. 将 `explain_sku` 改为相关记录诊断，避免对所有 SKU 执行全部规则。
4. 收敛来源扩展点，让新增平台不再修改 `runDiff` 主流程。
5. 保持现有 CLI、MCP 和库 API 的兼容性，补齐关键工程门禁。

### 非目标

- 不重写 11 条诊断规则，不改变默认严重度和健康分公式。
- 不增加库存写回或自动修复。
- 不在本阶段引入数据库、队列、Web 框架或多租户服务。
- 不在没有基准数据前全面流式重写 CSV、API 和快照实现。
- 不新增运行时依赖。

## 3. 方案选择

### 方案 A：渐进式优化（推荐）

先建立发布与测试基线，再共享诊断索引、优化单 SKU 查询，最后收敛来源注册和 MCP 输出。

优点是每一步都可独立验证和回退，最适合当前已有大量未提交改动的工作区。代价是大型目录的极致性能仍需后续专项优化。

### 方案 B：立即流式重构

直接将 CSV、快照和诊断改成流式管道。理论上内存收益更大，但会同时改变解析、错误处理、规则输入和分页边界，回归风险高。只有阶段 2 基准证明渐进优化不足时才启用。

### 方案 C：直接服务化

引入持久化索引、任务队列和远程 API。能解决多租户和长期运行问题，但超出当前需求，并与现有 Hosted App 启动门槛冲突，本阶段不采用。

## 4. 目标架构

保留现有主链路：

```text
CLI / MCP / Action / Library
            ↓
          run.ts
            ↓
 adapters / snapshots
            ↓
     InventoryRecord[]
            ↓
  DiagnoseContext + rules
            ↓
       DiagnoseReport
```

新增两个内部能力，不改变外部定位：

- `DiagnoseContext`：一次诊断内共享来源列表、来源对和 SKU 索引，避免每条规则重复构建。
- 来源注册表：集中维护来源前缀、解析、加载和描述，`run.ts` 不再为每个平台追加独立分支。

`explain_sku` 使用单独的相关记录选择器，不强行把所有规则改成另一种接口。

## 5. 分阶段实施

### 阶段 0：发布基线（0.5～1 天）

改动范围：

- 梳理当前未提交的 BigCommerce、eBay、Amazon、`init`、通知和 HTML 快照改动，按功能边界形成可审查变更。
- README 规则数量与 `src/core/diagnose.ts` 的 11 条规则对齐。
- 重建并检查 `dist`、bin、types、exports 和 fixtures。
- 建立 1 万、10 万行 CSV，以及 30 个快照的性能基线。

验收：

- 干净检出执行 `pnpm test && pnpm typecheck && pnpm build` 通过。
- `npm pack --dry-run` 包含所有 exports 需要的文件。
- 打包后的 CLI 能执行 `demo --format json`，MCP 能启动。
- 基线记录数据规模、Node 版本、执行耗时和峰值 RSS，不写未经验证的性能结论。

### 阶段 1：质量门禁（1～2 天）

改动范围：

- 新增 `tsconfig.test.json`，包含 `test/**/*.ts` 并复用严格编译选项。
- `package.json` 增加 `typecheck:test`，CI 同时执行源码和测试类型检查。
- 用本地 mock HTTP 服务覆盖 `config → loadSource → runDiff` 的 Shopify、WooCommerce、BigCommerce、eBay 链路。
- 启动真实 MCP stdio 子进程，验证 initialize、工具调用和 stdout 纯净性。
- 增加 CLI JSON 输出、`snapshot prune` 安全门和打包产物导入测试。

验收：

- 故意破坏一个来源的凭据解析，集成测试失败。
- 故意向 MCP stdout 写一行日志，真实 stdio 测试失败。
- 故意删除一个 package export 目标文件，发布产物测试失败。
- 既有 428 项测试继续通过，新测试不以减少旧断言为代价。

### 阶段 2：低风险性能优化（3～5 天）

#### 2.1 共享诊断索引

建议内部接口：

```ts
interface DiagnoseContext {
  records: InventoryRecord[];
  options: DiagnoseOptions;
  sources: string[];
  sourcePairs: Array<[string, string]>;
  bySourceSku: Map<string, Map<string, SkuBucket>>;
}
```

`diagnose()` 创建一次上下文，规则只读共享索引。`recordCounts` 改为单次遍历。任何缓存都不得跨调用共享，避免配置、记录或快照之间串数据。

验收：

- 对全部现有 fixtures，优化前后的 `findings`、`healthSummary`、来源顺序和严重度一致；`generatedAt` 单独比较。
- 10 万行 × 2 来源的规则执行耗时目标下降至少 30%，峰值 RSS 相对基线不增加超过 10%。
- 若目标未达到，以 profile 决定下一步，不通过增加更多缓存盲目优化。

#### 2.2 定向 `explain_sku`

建议新增内部选择器：

```ts
function selectExplainRecords(
  sku: string,
  records: InventoryRecord[],
  options: DiagnoseOptions,
): InventoryRecord[];
```

候选集必须覆盖：

- canonical SKU 等于目标值的记录。
- 与目标记录共享 barcode 的记录。
- 满足现有严格前后缀规则的候选 SKU。
- 目标为 bundle 时，递归依赖的组件记录。

然后用候选集执行诊断，并保持现有 `explainSku` 返回结构和 finding 过滤规则。

验收：

- 建立旧实现与新版实现的 golden 对比，覆盖普通 SKU、大小写变体、前后缀、条码冲突、bundle、库位、`null` 和 0。
- 规则执行阶段耗时目标下降至少 80%；端到端耗时单独记录，不把文件或网络耗时算成规则优化收益。
- 第一阶段仍允许加载完整来源，不宣称该任务已经解决全量加载内存问题。

#### 2.3 流式化决策门

只有 10 万行基准仍出现不可接受的内存或执行时间，才另立流式改造计划。流式计划必须单独处理 CSV 结构错误、重复表头、快照损坏和游标完整性，不作为本阶段的附带改动。

### 阶段 3：来源注册表与 MCP 兼容升级（2～3 天）

建议来源定义：

```ts
interface SourceDefinition {
  kind: SourceInput["kind"];
  prefix: string;
  description: string;
  parse(value: string): SourceInput;
  load(input: SourceInput, options: LoadOptions): Promise<LoadedSource>;
}
```

实施要求：

- 先迁移 CSV 和 snapshot，再迁移 API 来源，避免一次性改写所有平台。
- 保留现有 `SourceInput` 联合类型和公开 `parseSourceArg`、`loadSource` 签名。
- 保留现有配置类型校验与错误文案中的可用来源列表。
- MCP 增加 `outputSchema` 和 `structuredContent` 时，暂时保留文本 JSON 兼容输出。
- 将 findings、records、snapshots 的分页游标语义分开，新增字段而非直接重命名旧字段。

验收：

- 新增一个测试专用 mock 来源时，不需要修改 `runDiff` 和来源加载主分支。
- 现有 CLI 参数、MCP 工具名和默认文本响应保持兼容。
- 每种来源的空数据、重复名称、凭据缺失和分页错误行为不变。

## 6. 全局验收

每个阶段独立执行：

```bash
pnpm run check:versions
pnpm run check:stdout
pnpm run typecheck
pnpm run typecheck:test
pnpm test
pnpm build
```

阶段 0 和阶段 3 额外验证打包与 exports；阶段 2 额外运行性能基准和新旧输出对比；MCP 改动额外执行真实 stdio 端到端调用。

性能验收必须同时报告优化前后数据，不使用单次运行或只报告平均值。至少运行 5 次，报告中位数和峰值 RSS。

## 7. 主要回归风险

1. 共享索引被规则意外修改：通过冻结测试输入和比较优化前后输出发现。
2. `explain_sku` 候选集遗漏条码、前后缀或 bundle 组件：由专项 golden 测试覆盖。
3. `null` 被过滤或转成 0：所有新增选择器和索引测试必须包含 blank、0 和负数。
4. 来源注册后错误提示或配置优先级变化：保留现有错误路径测试并补 CLI 集成。
5. MCP 结构化输出破坏旧 Agent：保留文本 JSON，并用现有 SDK 客户端验证兼容读取。

## 8. 发布与回退

- 阶段 0、1 可作为维护版本；阶段 2、3 分别独立评审，不捆绑发布。
- 每个阶段只提交自己需要的文件，不顺手重构无关规则。
- 性能优化出现输出差异时默认回退优化，不通过修改 fixtures 掩盖差异。
- Hosted App 仍遵循既有 G1～G3 启动条件，本方案不构成服务化开工依据。

## 9. 默认假设

- 当前工作区的未提交功能都是需要保留并继续验证的预期工作。
- 当前首要形态仍是本地 CLI、MCP 和 GitHub Action，而不是多租户服务。
- 真实 BigCommerce、eBay 账号验证需要后续由账号所有者执行，不用 mock 测试冒充实测。
- 阶段 2 的性能数值是验收目标，不是当前已经达到的结果。
