import { describe, expect, it } from "vitest";
import {
  VlmOcrProvider,
  type VlmOcrProviderOptions,
  type VlmPageEvent
} from "../src/adapters/vlm-ocr.js";
import type {
  OcrPageResult,
  OcrProvider,
  OcrRequest
} from "../src/core/types.js";
import { createOcrProvider } from "../src/core/ocr.js";
import type { renderPdfPagesToJpeg } from "../src/core/pdfium.js";

const fakeRender = (async (_pdf, pages) =>
  pages.map((pageNo) => ({
    pageNo,
    width: 10,
    height: 10,
    data: Buffer.from([0xff, 0xd8, 0xff, 0xd9])
  }))) as typeof renderPdfPagesToJpeg;

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" }
  });
}

function baseOptions(
  fetchImpl: typeof globalThis.fetch,
  overrides: Partial<VlmOcrProviderOptions> = {}
): VlmOcrProviderOptions {
  return {
    baseUrl: "http://vlm.test/v1",
    model: "vision-model",
    apiKey: "secret",
    maxTokens: 8192,
    reasoningEffort: "low",
    maxRetries: 1,
    concurrency: 2,
    renderPages: fakeRender,
    fetch: fetchImpl,
    ...overrides
  };
}

describe("VLM OCR provider", () => {
  it("is created from OCR provider config", () => {
    const provider = createOcrProvider({
      provider: "vlm",
      vlm: { baseUrl: "http://vlm.test/v1", model: "vision-model" }
    });
    expect(provider).toBeInstanceOf(VlmOcrProvider);
  });

  it("renders pages, sends JPEG data URLs, and returns page Markdown", async () => {
    const calls: Array<{ url: string; body: any }> = [];
    const events: VlmPageEvent[] = [];
    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
      calls.push({
        url: String(input),
        body: JSON.parse(String(init?.body))
      });
      return jsonResponse({
        choices: [{ message: { content: "# 页面内容" }, finish_reason: "stop" }],
        usage: { prompt_tokens: 100, completion_tokens: 20 }
      });
    }) as typeof fetch;

    const provider = new VlmOcrProvider(
      baseOptions(fetchImpl, {
        onPage: (event: VlmPageEvent) => events.push(event)
      })
    );
    const results = await provider.ocrPages({
      pdf: Buffer.from("%PDF-1.4"),
      pages: [2, 1],
      signals: [{ pageNo: 1, needsOcr: true }]
    });

    expect(results).toHaveLength(2);
    expect(results.map((result) => result.pageNo)).toEqual([1, 2]);
    expect(results[0]?.provider).toBe("vlm");
    expect(results[0]?.markdown).toBe("# 页面内容");
    expect(events).toHaveLength(2);
    expect(events[0]?.usage?.promptTokens).toBe(100);
    expect(events[0]?.usage?.completionTokens).toBe(20);
    expect(events[0]?.finishReason).toBe("stop");
    expect(calls).toHaveLength(2);
    expect(calls[0]?.url).toBe("http://vlm.test/v1/chat/completions");
    expect(calls[0]?.body.model).toBe("vision-model");
    expect(calls[0]?.body.max_tokens).toBe(8192);
    expect(calls[0]?.body.reasoning_effort).toBe("low");
    expect(calls[0]?.body.messages[0].content[1].image_url.url).toMatch(
      /^data:image\/jpeg;base64,/
    );
  });

  it("cleans table line breaks and outer code fences", async () => {
    const fetchImpl = (async () =>
      jsonResponse({
        choices: [
          {
            message: {
              content: "```markdown\n|a<br>b|\n|---|---|\n|1|2|\n```"
            },
            finish_reason: "stop"
          }
        ]
      })) as typeof fetch;

    const provider = new VlmOcrProvider(baseOptions(fetchImpl));
    const [result] = await provider.ocrPages({
      pdf: Buffer.from("%PDF-1.4"),
      pages: [1]
    });

    expect(result?.markdown).toContain("|a b|");
    expect(result?.markdown).not.toContain("<br>");
    expect(result?.markdown).not.toContain("```");
  });

  it("retries truncated output with a larger token budget", async () => {
    const tokens: number[] = [];
    let call = 0;
    const fetchImpl = (async (_input: string | URL | Request, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      tokens.push(body.max_tokens);
      call += 1;
      if (call === 1) {
        return jsonResponse({
          choices: [{ message: { content: "" }, finish_reason: "length" }]
        });
      }
      return jsonResponse({
        choices: [{ message: { content: "完整内容" }, finish_reason: "stop" }]
      });
    }) as typeof fetch;

    const provider = new VlmOcrProvider(baseOptions(fetchImpl));
    const results = await provider.ocrPages({
      pdf: Buffer.from("%PDF-1.4"),
      pages: [1]
    });

    expect(tokens).toEqual([8192, 16384]);
    expect(results[0]?.markdown).toBe("完整内容");
  });

  it("uses classic/VL fallback when the VLM fails", async () => {
    const requests: OcrRequest[] = [];
    const fallback: OcrProvider = {
      async ocrPages(request: OcrRequest): Promise<OcrPageResult[]> {
        requests.push(request);
        return request.pages.map((pageNo) => ({
          pageNo,
          markdown: `fallback ${pageNo}`,
          provider: "classic"
        }));
      }
    };
    const fetchImpl = (async () =>
      jsonResponse({ error: "model down" }, 500)) as typeof fetch;

    const provider = new VlmOcrProvider(
      baseOptions(fetchImpl, { maxRetries: 0, fallback })
    );
    const results = await provider.ocrPages({
      pdf: Buffer.from("%PDF-1.4"),
      pages: [3]
    });

    expect(requests[0]?.pages).toEqual([3]);
    expect(results[0]?.provider).toBe("classic");
    expect(results[0]?.markdown).toBe("fallback 3");
    expect(results[0]?.warnings?.some((warning) => warning.includes("vlm fallback"))).toBe(
      true
    );
  });

  it("throws OCR_FAILED when the VLM fails without a fallback", async () => {
    const fetchImpl = (async () =>
      jsonResponse({ error: "model down" }, 500)) as typeof fetch;
    const provider = new VlmOcrProvider(baseOptions(fetchImpl, { maxRetries: 0 }));

    await expect(
      provider.ocrPages({ pdf: Buffer.from("%PDF-1.4"), pages: [1] })
    ).rejects.toMatchObject({ code: "OCR_FAILED", details: { pages: [1] } });
  });
});