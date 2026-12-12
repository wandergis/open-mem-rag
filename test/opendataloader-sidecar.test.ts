import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { createOpenDataLoaderSidecarParser } from "../src/adapters/opendataloader-sidecar.js";

const servers: Server[] = [];

async function startSidecar(
  handler: (request: import("node:http").IncomingMessage, body: Buffer) => {
    status: number;
    body: string;
  }
): Promise<{ url: string; requests: Array<{ headers: import("node:http").IncomingHttpHeaders; body: Buffer }> }> {
  const requests: Array<{ headers: import("node:http").IncomingHttpHeaders; body: Buffer }> = [];
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      const body = Buffer.concat(chunks);
      requests.push({ headers: request.headers, body });
      const result = handler(request, body);
      response.statusCode = result.status;
      response.setHeader("content-type", "application/json");
      response.end(result.body);
    });
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  return { url: `http://127.0.0.1:${port}`, requests };
}

afterEach(() => {
  for (const server of servers.splice(0)) server.close();
});

describe("OpenDataLoader sidecar parser", () => {
  it("posts the PDF, sends options, and post-processes Markdown", async () => {
    const { url, requests } = await startSidecar(() => ({
      status: 200,
      body: JSON.stringify({
        markdown:
          "<!-- page:1 -->\n# 标题\n第一行\n第二行，这是一段足够长的正文内容用于测试。",
        pageCount: 1,
        pageSignals: [{ pageNo: 1, hasTable: true }]
      })
    }));

    const parser = createOpenDataLoaderSidecarParser({
      url,
      token: "secret",
      tableMethod: "cluster",
      useStructTree: true
    });
    const result = await parser.parse({
      data: Buffer.from("%PDF-1.4\n% test"),
      filename: "manual.pdf",
      maxPages: 10
    });

    expect(requests).toHaveLength(1);
    expect(requests[0]?.headers.authorization).toBe("Bearer secret");
    expect(requests[0]?.headers["x-odl-table-method"]).toBe("cluster");
    expect(requests[0]?.headers["x-odl-use-struct-tree"]).toBe("true");
    expect(requests[0]?.body.toString()).toContain("%PDF-1.4");
    expect(result.pageCount).toBe(1);
    expect(result.markdown).toContain("第一行第二行");
    expect(result.pagesNeedingOcr).toEqual([]);
    expect(result.pageSignals).toEqual([
      expect.objectContaining({ pageNo: 1, hasTable: true })
    ]);
    expect(parser.name).toBe("opendataloader-sidecar");
  });

  it("maps sidecar errors to parser errors", async () => {
    const { url } = await startSidecar(() => ({
      status: 500,
      body: JSON.stringify({ error: "java failed" })
    }));
    const parser = createOpenDataLoaderSidecarParser({ url });

    await expect(
      parser.parse({
        data: Buffer.from("%PDF-1.4\n% test"),
        filename: "broken.pdf",
        maxPages: 10
      })
    ).rejects.toMatchObject({ code: "MALFORMED_DOCUMENT" });
  });

  it("rejects empty Markdown from the sidecar", async () => {
    const { url } = await startSidecar(() => ({
      status: 200,
      body: JSON.stringify({ markdown: "", pageCount: 1 })
    }));
    const parser = createOpenDataLoaderSidecarParser({ url });

    await expect(
      parser.parse({
        data: Buffer.from("%PDF-1.4\n% test"),
        filename: "empty.pdf",
        maxPages: 10
      })
    ).rejects.toMatchObject({ code: "EMPTY_DOCUMENT" });
  });
});