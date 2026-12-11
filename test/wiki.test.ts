import { describe, expect, it } from "vitest";
import { MockChatModel } from "../src/core/chat-model.js";
import { normalizeWikiKey, parseWikiNote } from "../src/core/wiki.js";
import { createTestRag } from "./helpers.js";

const alpha = `---
title: Alpha Note
tags: [project, research]
aliases: [A]
---
# Alpha

This links to [[Beta Note|beta page]].

#project
`;

const beta = `# Beta Note

Back to [[Alpha Note]].
`;

describe("wiki notes", () => {
  it("parses frontmatter, tags, aliases, and wiki links", () => {
    const parsed = parseWikiNote("doc-alpha", "alpha.md", alpha);
    expect(parsed.note.title).toBe("Alpha Note");
    expect(parsed.note.tags).toEqual(["project", "research"]);
    expect(parsed.note.aliases).toEqual(["A"]);
    expect(parsed.note.body).not.toContain("title: Alpha Note");
    expect(parsed.links).toEqual([{ targetKey: "beta note", label: "beta page" }]);
    expect(normalizeWikiKey("Beta Note.md")).toBe("beta note");
  });

  it("builds backlinks and a graph from ingested Markdown", async () => {
    const rag = createTestRag();
    try {
      const alphaDoc = await rag.ingest({
        filename: "alpha.md",
        mime: "text/markdown",
        data: Buffer.from(alpha)
      });
      const betaDoc = await rag.ingest({
        filename: "beta.md",
        mime: "text/markdown",
        data: Buffer.from(beta)
      });

      const notes = await rag.listWikiNotes();
      expect(notes).toHaveLength(2);
      const betaSummary = notes.find((note) => note.docId === betaDoc.docId);
      expect(betaSummary?.backlinkCount).toBe(1);

      const alphaNote = await rag.getWikiNote(alphaDoc.docId);
      expect(alphaNote?.title).toBe("Alpha Note");
      expect(alphaNote?.links[0]?.targetDocId).toBe(betaDoc.docId);

      const betaNote = await rag.getWikiNote(betaDoc.docId);
      expect(betaNote?.backlinks.map((item) => item.title)).toContain("Alpha Note");

      const graph = await rag.wikiGraph();
      expect(graph.nodes).toHaveLength(2);
      expect(graph.edges).toEqual(
        expect.arrayContaining([
          { source: alphaDoc.docId, target: betaDoc.docId, label: "beta page" },
          { source: betaDoc.docId, target: alphaDoc.docId, label: "Alpha Note" }
        ])
      );

      await rag.deleteDocument(alphaDoc.docId);
      expect(await rag.listWikiNotes()).toHaveLength(1);
      expect((await rag.wikiGraph()).edges).toHaveLength(0);
    } finally {
      await rag.close();
    }
  });

  it("edits a note in place and reindexes its chunks", async () => {
    const rag = createTestRag();
    try {
      const doc = await rag.ingest({
        filename: "alpha.md",
        mime: "text/markdown",
        data: Buffer.from("# Alpha\n\n旧内容。")
      });
      const updated = await rag.updateWikiNote(
        doc.docId,
        "# Alpha\n\n新的退款资格说明。\n\n关联 [[Beta]]。"
      );
      expect(updated.body).toContain("新的退款资格说明");
      expect(updated.markdown).toContain("# Alpha");

      const sources = await rag.search("新的退款资格说明", { topK: 3 });
      expect(sources.some((source) => source.docId === doc.docId)).toBe(true);
      const sourceNote = await rag.getSourceNote(doc.docId);
      expect(sourceNote?.parser).toBe("manual");
      expect(sourceNote?.markdown).toContain("新的退款资格说明");

      const revisions = await rag.listWikiRevisions(doc.docId);
      expect(revisions).toHaveLength(1);
      const revision = await rag.getWikiRevision(doc.docId, revisions[0]!.id);
      expect(revision?.markdown).toContain("旧内容");
      const restored = await rag.updateWikiNote(doc.docId, revision!.markdown);
      expect(restored.body).toContain("旧内容");
      expect(await rag.listWikiRevisions(doc.docId)).toHaveLength(2);
    } finally {
      await rag.close();
    }
  });

  it("keeps only the latest 50 revisions per note", async () => {
    const rag = createTestRag();
    try {
      const note = await rag.createWikiNote("历史测试");
      for (let index = 0; index < 52; index++) {
        await rag.updateWikiNote(note.docId, `---\ntitle: 历史测试\n---\n\n# 历史测试\n\n版本 ${index}。`);
      }
      expect(await rag.listWikiRevisions(note.docId)).toHaveLength(50);
    } finally {
      await rag.close();
    }
  });

  it("creates notes and preserves inbound links after a rename", async () => {
    const rag = createTestRag();
    try {
      const original = await rag.createWikiNote("旧标题");
      const referring = await rag.ingest({
        filename: "referring.md",
        mime: "text/markdown",
        data: Buffer.from("# Referring\n\n参见 [[旧标题]]。")
      });
      const before = await rag.getWikiNote(referring.docId);
      expect(before?.links[0]?.targetDocId).toBe(original.docId);

      const renamed = await rag.updateWikiNote(
        original.docId,
        "---\ntitle: 新标题\n---\n\n# 新标题\n\n改名后的正文。"
      );
      expect(renamed.title).toBe("新标题");
      expect(renamed.aliases).toContain("旧标题");

      const after = await rag.getWikiNote(referring.docId);
      expect(after?.links[0]?.targetDocId).toBe(original.docId);
      await expect(rag.createWikiNote("旧标题")).rejects.toThrow(/already exists/);
    } finally {
      await rag.close();
    }
  });

  it("compiles a generated note and replaces it on recompile", async () => {
    const chatModel = new MockChatModel({
      answer: () => "退款申请需要订单号和付款凭证。[来源: refund.md] 参见 [[退款政策]]。"
    });
    const rag = createTestRag({ chatModel });
    try {
      await rag.ingest({
        filename: "refund.md",
        mime: "text/markdown",
        data: Buffer.from("# 退款政策\n\n退款需要订单号和付款凭证。")
      });

      const draft = await rag.previewWiki("退款流程");
      expect(draft.sources).toContain("refund.md");
      expect(draft.markdown).toContain("generated: true");

      const first = await rag.compileWiki(draft);
      expect(first.note?.title).toBe("退款流程");
      expect(first.note?.frontmatter.generated).toBe(true);
      expect(first.sources).toContain("refund.md");
      expect(first.note?.body).toContain("[来源: refund.md]");

      const second = await rag.compileWiki(await rag.previewWiki("退款流程"));
      expect(second.docId).toBe(first.docId);
      const generated = (await rag.listDocuments()).filter((document) =>
        document.name.startsWith("Wiki · ")
      );
      expect(generated).toHaveLength(1);
      const sourceNotes = await rag.listSourceNotes();
      expect(sourceNotes.some((note) => note.name === "refund.md")).toBe(true);
      expect(sourceNotes.some((note) => note.name.startsWith("Wiki · "))).toBe(false);
    } finally {
      await rag.close();
    }
  });
});