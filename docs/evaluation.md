# 检索评估集

评估集用于判断混合检索、分词、候选数和未来 reranker 的改动是否真的有效。它只评估检索，不评估回答质量。

## 数据

```text
eval/
├── corpus/                # 7 份中文 Markdown 资料，28 个切片
├── dataset/retrieval.jsonl
├── run.ts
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

HashEmbedder 是词面模型，不能代表真实语义能力。它主要用于 CI 和回归；判断生产质量要看 bge-m3 或目标 embedding 模型的结果。

混合检索对口语化查询的提升主要来自 FTS 关键词兜底。纯向量在“货收到了还能反悔吗”这类没有共享词的问法上会漏召回。

## 已知弱点

- 口语和同义表达仍需要更强的 embedding 或 query rewrite。
- 多文档 multi-hop 查询容易被单文档高分片段挤掉。
- 真实 bge-m3 基线里，“下单后几天能收到货？”没有召回物流文档，是当前最明显的语义漏召回。
- phrase 指标对分块敏感，同一文档的不同章节可能只命中一个。
- 当前没有负样本，不能评估“无资料时拒答”。
- 没有回答忠实度和引用准确率评估。

## 增加用例

1. 往 `eval/corpus/` 加 Markdown 文档。
2. 在 `eval/dataset/retrieval.jsonl` 追加一行 JSON。
3. 同时写 `expectedDocs` 和关键 `expectedPhrases`。
4. 运行 `npm run eval:ci` 和 `npm run eval:real`。
5. 只有指标提升才保留改动。

不要针对单条查询调参。优先增加同类问法，再比较整体指标。

## 下一步

查询改写已实现，但现有 47 条用例都是单轮问题，无法体现改写收益。下一步补一组带历史的追问用例，比较 recall@6、改写触发率和首 token 延迟，再决定 `auto` 的默认值。reranker 仍按 [ROADMAP.md](ROADMAP.md) 单独评估；先用 `npm run eval:real` 记录 bge-m3 基线。