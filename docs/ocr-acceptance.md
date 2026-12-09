# Classic OCR 实测记录

## 环境

- 主机：Intel i7-9750H，12 线程
- 内存：16 GB
- Docker：linux/amd64，2 vCPU，7.8 GB，61 GB 可用磁盘
- Sidecar：PaddleOCR 3.8.0，PP-StructureV3
- PaddlePaddle：3.2.2，CPU
- 页面渲染：pypdfium2，scale 2
- 公式识别：默认关闭

## 样本

公开 PaddleOCR 演示资料：

1. 中文报纸扫描页，1524 x 1368 PNG，转成单页 PDF。
2. PP-StructureV3 低质扫描与公式 PDF，取第 2、3 页。
   - 第 2 页：中英文化学方程式
   - 第 3 页：常用损失函数表格

## 结果

| 场景 | 耗时 | 容器内存 | 结果 |
| --- | --- | --- | --- |
| 报纸页，冷启动后首请求 | 65.4 秒 | 3.3 GB | 2581 字 Markdown |
| 报纸页，热请求 | 44.1 秒 | 3.3 GB | 2581 字，无 HTML 图片占位符 |
| 表格页 | 53.8 秒 | 约 3.3 GB | 表格转 pipe table，输出 1772 字 |
| 公式页，开启公式识别 | 超过 12 分钟未完成 | 4.3 GB | 已停止 |

表格输出示例：

```markdown
| 损失函数 | 定义 | 特点 |
| --- | --- | --- |
| L1损失 | ... | 与向量的L1范数具有相近的形式，常用于回归任务。 |
| MSE损失 | ... | 与L1损失相比，在各处均可微分... |
```

## Node 全页 OCR

在 Intel Mac 上使用：

```ts
createRagModule({
  pdfInspector: null,
  onScannedPages: "ocr",
  ocrAllPages: true,
  ocrProvider: new HttpOcrProvider({
    url: "http://127.0.0.1:8081/ocr",
    mode: "classic"
  })
});
```

结果：

- PDFium WASM 读取页数成功。
- 单页扫描 PDF 入库耗时 91.6 秒，包含 sidecar 冷启动。
- 产生 7 个切片，页码为 1。
- 检索“厄立特里亚 孔子学院”命中 top 1，score 1.000。
- 这条路径不需要 `pdf-inspector` 原生包。

## PaddleOCR-VL

`sidecars/paddleocr-vl/` 已实现 `PaddleOCRVL` 管线和 llama-server 远程 VLM 接口，但还没有真实模型和 GPU 验收。复杂表格、公式和双栏质量待补。

## 结论

- 这台机器可以启动并跑通 classic OCR sidecar，表格识别有效。
- 2 vCPU 下单页 40 到 60 秒，适合批处理，不适合交互式同步上传。
- 公式识别在 CPU 上不可接受，默认关闭。复杂公式应使用 GPU classic 或 PaddleOCR-VL。
- 首次请求包含模型加载，冷启动明显更慢。
- PaddlePaddle 3.3.x 在 CPU + oneDNN 下会崩溃，因此锁定 3.2.2。

## 后续

1. 4 vCPU 或 GPU 环境复测单页耗时和内存。
2. 准备 10 到 20 页真实业务扫描件，统计 CER 和表格完整率。
3. 公式页走 GPU 或 VL，不纳入 CPU classic 默认路径。
4. 批量入库配合 `OCR_CLASSIC_CONCURRENCY=1` 和持久任务队列。
5. 如需交互式上传，考虑异步任务进度而不是同步等待 OCR。