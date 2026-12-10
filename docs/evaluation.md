# 检索评估集

评估集用于判断混合检索、分词、候选数、追问改写和未来 reranker 的改动是否真的有效。它评估检索，不评估回答质量。

## 数据

```text
eval/
├── corpus/                # 7 份中文 Markdown 资料，28 个切片
├── dataset/retrieval.jsonl
├── dataset/rewrite.jsonl  # 20 条带历史的追问
├── run.ts
├── run-rewrite.ts
├── lib.ts                 # 共用的索引与指标
└── results/               # 运行输出，已 gitignore
```

当前 `retrieval.jsonl` 有 47 条查询，覆盖：

- `semantic`：同义表达、口语问法
- `exact`：SKU、型号、编号
- `table`：价格、库存
- `multi-hop`：需要多个文档或多个片段

查询示例：

```json
{
  "id": "pricing-02",
  "type": "exact",
  "query": "A-102 的价格和库存是多少？",
  "expectedDocs": ["pricing.md"],
  "expectedPhrases": ["199 元", "100"]
}
```

字段：

| 字段 | 说明 |
| --- | --- |
| `id` | 唯一标识 |
| `type` | `semantic` / `exact` / `table` / `multi-hop` |
| `query` | 用户问题 |
| `expectedDocs` | 至少应命中的文档 |
| `expectedPhrases` | 证据片段中应出现的文本，可省略 |

## 指标

- `recall@k`：期望文档进入前 k 的比例
- `MRR`：第一个相关文档的倒数排名
- `NDCG@k`：按文档二元相关性计算的排序质量
- `phrase`：期望证据短语是否出现在前 k 个片段中

多个 `expectedDocs` 的查询按比例计算 recall，NDCG 的 ideal 也按期望文档数计算。

## 运行

```bash
# HashEmbedder + 混合检索，适合 CI
npm run eval:ci

# HashEmbedder 纯向量，用于对照
npm run eval:vector

# 真实 bge-m3，需要 Ollama
npm run eval:real

# 指定输出文件
npx tsx eval/run.ts --output eval/results/baseline.json
```

参数：

```text
--embedder hash|ollama
--no-hybrid
--top-k 6
--max-distance 0.9
--candidates 4
--rrf-k 60
--min-recall 0.9
--min-ndcg 0.9
--no-write
```

`eval:ci` 使用 HashEmbedder，不访问网络，阈值是 `recall >= 0.9` 和 `ndcg >= 0.9`。

## 当前基线

| 配置 | Recall | MRR | NDCG | Phrase |
| --- | --- | --- | --- | --- |
| HashEmbedder + 纯向量 | 90.8% | 90.1% | 89.9% | 80.9% |
| HashEmbedder + 混合检索 | 97.2% | 95.4% | 95.4% | 87.2% |
| bge-m3 + 混合检索 | 97.9% | 96.8% | 97.3% | 97.9% |
| bge-small-zh-v1.5（512 维）+ 混合检索 | 97.9% | 94.7% | 95.7% | 100% |

HashEmbedder 是词面模型，不能代表真实语义能力。它主要用于 CI 和回归；判断生产质量要看 bge-m3 或目标 embedding 模型的结果。

`bge-small-zh-v1.5` 是在 Intel CPU 上实测的 CPU 友好选项：recall 与 bge-m3 持平，NDCG 低 1.6 个点，入库速度约快 12 倍。切换维度后必须使用新的 `DB_PATH`。

混合检索对口语化查询的提升主要来自 FTS 关键词兜底。纯向量在“货收到了还能反悔吗”这类没有共享词的问法上会漏召回。

## 多轮改写评估

`dataset/rewrite.jsonl` 有 40 条带历史的追问，覆盖退款、发票、物流、质保、价格、实施和技术支持。每条包含：

| 字段 | 说明 |
| --- | --- |
| `history` | 之前的 user / assistant 消息，至少一轮 |
| `query` | 当前的省略式追问 |
| `expectedRewrite` | 人工写的独立检索问题，作为上限参考 |
| `expectedDocs` / `expectedPhrases` | 与单轮评估相同 |

每次运行会对比三组：

- `baseline`：直接用原追问检索。
- `reference`：用人工改写检索，衡量检索上限。
- `live`：调用真实 `QueryRewriter`，记录改写词、触发率和延迟。

```bash
# 离线：HashEmbedder + reference，CI 使用
npm run eval:rewrite

# 真实：bge-m3 + Magpie 对话模型，跑 baseline/reference/live
OPENAI_BASE_URL=http://127.0.0.1:3425 \
OPENAI_API_KEY=magpie \
OPENAI_MODEL=qwen-token-plan/glm-5.3 \
npm run eval:rewrite:real
```

参数：

```text
--live                     # 调用真实改写模型
--rewrite-mode auto|always|off
--rewrite-timeout 3000
--chat-provider openai|magpie|ollama
--chat-base-url / --chat-api-key / --chat-model
--min-reference-recall 0.9
--min-reference-ndcg 0.9
```

### 当前结果

bge-m3 + Magpie `qwen-token-plan/glm-5.3`，`reasoning_effort=none`，40 条用例：

| 模式 | Recall@6 | MRR | NDCG | Phrase |
| --- | --- | --- | --- | --- |
| baseline 原追问 | 97.5% | 84.6% | 87.9% | 90.0% |
| reference 人工改写 | 100.0% | 100.0% | 100.0% | 100.0% |
| live auto | 100.0% | 98.8% | 99.1% | 100.0% |

`live auto` 触发率 95.0%，改写延迟平均 1116 ms，p95 2083 ms。离线 HashEmbedder 下 baseline 为 recall 90.0% / ndcg 85.1%，reference 为 100% / 100%，CI 以 reference 作为索引回归门槛。

`checkRewriteConsistency` 会拒绝改换版本、添加未出现的 SKU、丢失原问题数字的改写。例如“专业版呢？”被改写成“专业版 A-102 的价格是多少？”时会回退原问题，避免把标准版的 SKU 带到专业版上。最终一轮抽查没有再出现版本或 SKU 混写；剩余风险是 3 秒超时回退和个别改写偏短，需要继续扩充用例观察。

## 已知弱点

- 追问改写已覆盖省略式问题；单轮口语和同义表达仍需要更强的 embedding。
- 改写文本可能混入历史里的其他对象，需要用更多用例和人工抽查继续校准。
- 多文档 multi-hop 查询容易被单文档高分片段挤掉。
- 真实 bge-m3 基线里，“下单后几天能收到货？”没有召回物流文档，是当前最明显的语义漏召回。
- phrase 指标对分块敏感，同一文档的不同章节可能只命中一个。
- 当前没有负样本，不能评估“无资料时拒答”。
- 没有回答忠实度和引用准确率评估。

## 增加用例

1. 往 `eval/corpus/` 加 Markdown 文档。
2. 在 `eval/dataset/retrieval.jsonl` 追加一行 JSON。
3. 同时写 `expectedDocs` 和关键 `expectedPhrases`。
4. 多轮用例追加到 `eval/dataset/rewrite.jsonl`，写清 `history` 和人工 `expectedRewrite`。
5. 运行 `npm run eval:ci`、`npm run eval:rewrite`、`npm run eval:real`；有模型时再跑 `npm run eval:rewrite:real`。
6. 只有指标提升才保留改动。

不要针对单条查询调参。优先增加同类问法，再比较整体指标。

## 下一步

多轮改写评估已补齐。下一步可以：

- 扩充到 60–80 条追问，覆盖更多省略、指代和话题切换。
- 继续补实体一致性检查，减少“普通工单专业版”这类语义混写。
- 在两组评估都稳定的前提下，按 [ROADMAP.md](ROADMAP.md) 评估 reranker。

reranker 仍先用 `npm run eval:real` 记录 bge-m3 基线，再比较候选方案。