import { RagError } from "./errors.js";
import type { Logger } from "./logger.js";
import type { BrainDatabase } from "./db.js";
import type { ChatMessage, ChatModel, WikiCompileDraft } from "./types.js";

export interface GeneratedWikiPage extends WikiCompileDraft {
  filename: string;
}

export class WikiCompiler {
  constructor(
    private readonly db: BrainDatabase,
    private readonly chatModel: ChatModel,
    private readonly logger?: Logger
  ) {}

  async generate(topic: string, sourceDocIds?: string[]): Promise<GeneratedWikiPage> {
    const cleanTopic = topic.trim().replace(/\s+/g, " ");
    if (cleanTopic.length < 2 || cleanTopic.length > 80) {
      throw new RagError("INVALID_INPUT", "topic must be between 2 and 80 characters");
    }

    const selected = sourceDocIds && sourceDocIds.length > 0 ? new Set(sourceDocIds) : null;
    const records = this.db
      .listSourceNoteRecords()
      .filter((note) => !note.name.startsWith("Wiki · "))
      .filter((note) => !selected || selected.has(note.docId));

    const chunks: Array<{ docName: string; text: string }> = [];
    let used = 0;
    for (const record of records) {
      const remaining = 14_000 - used;
      if (remaining <= 0) break;
      const text = record.markdown.slice(0, remaining);
      if (!text.trim()) continue;
      chunks.push({ docName: record.name, text });
      used += text.length;
    }
    if (chunks.length === 0) {
      throw new RagError(
        "INVALID_INPUT",
        "no source notes are available; re-upload the document or run the source-note backfill"
      );
    }

    const sourceNames = [...new Set(chunks.map((chunk) => chunk.docName))];
    const noteTitles = this.db.listWikiNotes().map((note) => note.title);
    const messages: ChatMessage[] = [
      {
        role: "system",
        content: [
          "你是本地知识库的 Wiki 编译器。根据 SOURCE_NOTES_JSON 写一篇中文 Markdown 笔记。",
          "",
          "要求：",
          "1. 只使用资料来源中的事实，不补充外部知识。",
          "2. 每个事实段落末尾标注来源，格式为 [来源: 文件名]。",
          "3. 可以用 [[已有笔记标题]] 建立双链，只链接确实相关的已有笔记。",
          "4. 输出标题、3 到 6 个正文段落或要点；不要输出 YAML frontmatter，不要解释写作过程。",
          "5. 资料不足时明确写“资料不足”，不要编造。"
        ].join("\n")
      },
      {
        role: "user",
        content: [
          `主题：${cleanTopic}`,
          "",
          `已有笔记标题：${JSON.stringify(noteTitles)}`,
          "",
          `SOURCE_NOTES_JSON: ${JSON.stringify(
            chunks.map((chunk) => ({ source: chunk.docName, text: chunk.text }))
          )}`
        ].join("\n")
      }
    ];

    let body = "";
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 120_000);
    try {
      for await (const token of this.chatModel.stream(messages, {
        signal: controller.signal,
        temperature: 0.2,
        maxTokens: 1600
      })) {
        body += token;
        if (body.length > 24_000) break;
      }
    } catch (error) {
      if (controller.signal.aborted) {
        throw new RagError("CHAT_MODEL_FAILED", "Wiki compilation timed out");
      }
      throw new RagError(
        "CHAT_MODEL_FAILED",
        error instanceof Error ? error.message : String(error)
      );
    } finally {
      clearTimeout(timer);
    }

    body = cleanGeneratedMarkdown(body);
    if (!body.trim()) {
      throw new RagError("CHAT_MODEL_FAILED", "Wiki compilation returned an empty page");
    }
    const contentOnly = body.replace(/^#+\s+.*$/gm, "").trim();
    if (contentOnly.length < 40) {
      throw new RagError(
        "CHAT_MODEL_FAILED",
        "Wiki compilation returned too little content; try again or reduce the selected sources"
      );
    }

    const title = cleanTopic;
    const filename = wikiFilename(title);
    const frontmatter = [
      "---",
      `title: ${JSON.stringify(title)}`,
      'tags: ["llm-wiki"]',
      "generated: true",
      `sources: ${JSON.stringify(sourceNames)}`,
      "---",
      "",
      `# ${title}`,
      "",
      body,
      "",
      "## 来源",
      "",
      ...sourceNames.map((name) => `- ${name}`)
    ].join("\n");

    this.logger?.info("wiki page generated", {
      title,
      sources: sourceNames.length,
      chars: frontmatter.length
    });

    return { title, filename, markdown: frontmatter, sources: sourceNames };
  }
}

function cleanGeneratedMarkdown(value: string): string {
  let text = value.trim();
  if (text.startsWith("```")) {
    text = text.replace(/^```[a-zA-Z0-9_-]*\s*/, "").replace(/```$/, "").trim();
  }
  if (text.startsWith("---\n")) {
    const end = text.indexOf("\n---", 4);
    if (end !== -1) text = text.slice(end + 4).trim();
  }
  text = text.replace(/^#\s+.*\n+/, "");
  return text.trim();
}

export function wikiFilename(title: string): string {
  return `Wiki · ${safeFilename(title)}.md`;
}

function safeFilename(value: string): string {
  return value
    .replace(/[\\/:*?"<>|]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80);
}