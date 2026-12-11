import { extname } from "node:path";
import { parse as parseYaml, stringify as stringifyYaml } from "yaml";
import type { BrainDatabase } from "./db.js";
import type {
  WikiGraph,
  WikiGraphEdge,
  WikiLinkRecord,
  WikiNoteDetail,
  WikiNoteLink,
  WikiNoteRecord,
  WikiNoteSummary
} from "./types.js";

const WIKI_EXTENSIONS = new Set([".md", ".markdown", ".mdx"]);

export function isWikiFilename(filename: string): boolean {
  return WIKI_EXTENSIONS.has(extname(filename).toLowerCase());
}

export interface ParsedWikiNote {
  note: WikiNoteRecord;
  links: Array<{ targetKey: string; label: string }>;
}

export function parseWikiNote(
  docId: string,
  filename: string,
  markdown: string,
  updatedAt = new Date().toISOString()
): ParsedWikiNote {
  const { frontmatter, body } = splitFrontmatter(markdown);
  const heading = body.match(/^\s*#\s+(.+?)\s*$/m)?.[1]?.trim();
  const fallbackTitle = filename.replace(/\.[^.]+$/, "").trim() || "Untitled";
  const title =
    stringValue(frontmatter.title)?.trim() || heading || fallbackTitle;
  const aliases = stringArray(frontmatter.aliases ?? frontmatter.alias);
  const tags = unique([
    ...stringArray(frontmatter.tags),
    ...extractInlineTags(body)
  ]);
  const links = extractWikiLinks(body);
  const slug =
    stringValue(frontmatter.slug)?.trim() || slugify(title) || docId.slice(0, 8);

  return {
    note: {
      docId,
      title,
      titleKey: normalizeWikiKey(title),
      slug,
      body,
      tags,
      aliases,
      frontmatter: frontmatter as Record<string, unknown>,
      updatedAt
    },
    links
  };
}

export function normalizeWikiKey(value: string): string {
  return value
    .normalize("NFKC")
    .trim()
    .replace(/\.(md|markdown|mdx)$/i, "")
    .replace(/\s+/g, " ")
    .toLowerCase();
}

export function slugify(value: string): string {
  return value
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-+|-+$/g, "");
}

export class WikiService {
  constructor(private readonly db: BrainDatabase) {}

  list(): WikiNoteSummary[] {
    const notes = this.db.listWikiNotes();
    const links = this.db.listWikiLinks();
    const index = buildIndex(notes);
    const counts = backlinkCounts(notes, links, index);
    return notes.map((note) => summary(note, counts.get(note.docId) ?? 0));
  }

  get(docId: string): WikiNoteDetail | null {
    const notes = this.db.listWikiNotes();
    const links = this.db.listWikiLinks();
    const note = notes.find((item) => item.docId === docId);
    if (!note) return null;

    const index = buildIndex(notes);
    const counts = backlinkCounts(notes, links, index);
    const outgoing = links
      .filter((link) => link.sourceDocId === docId)
      .map((link) => resolveLink(link, index))
      .filter((link): link is WikiNoteLink => Boolean(link));
    const backlinks = links
      .filter((link) => {
        const target = index.get(normalizeWikiKey(link.targetKey));
        return target?.docId === docId && link.sourceDocId !== docId;
      })
      .map((link) => notes.find((item) => item.docId === link.sourceDocId))
      .filter((item): item is WikiNoteRecord => Boolean(item))
      .map((item) => summary(item, counts.get(item.docId) ?? 0));

    return {
      ...summary(note, counts.get(note.docId) ?? 0),
      body: note.body,
      markdown: composeWikiMarkdown(note),
      aliases: note.aliases,
      frontmatter: note.frontmatter,
      links: outgoing,
      backlinks
    };
  }

  graph(): WikiGraph {
    const notes = this.db.listWikiNotes();
    const links = this.db.listWikiLinks();
    const index = buildIndex(notes);
    const edges: WikiGraphEdge[] = [];
    const seen = new Set<string>();

    for (const link of links) {
      const target = index.get(normalizeWikiKey(link.targetKey));
      if (!target || target.docId === link.sourceDocId) continue;
      const key = `${link.sourceDocId}->${target.docId}`;
      if (seen.has(key)) continue;
      seen.add(key);
      edges.push({
        source: link.sourceDocId,
        target: target.docId,
        label: link.label
      });
    }

    return {
      nodes: notes.map((note) => ({
        id: note.docId,
        title: note.title,
        slug: note.slug,
        tags: note.tags
      })),
      edges
    };
  }
}

export function composeWikiMarkdown(note: WikiNoteRecord): string {
  if (Object.keys(note.frontmatter).length === 0) return note.body;
  return `---\n${stringifyYaml(note.frontmatter).trimEnd()}\n---\n\n${note.body}`;
}

function summary(note: WikiNoteRecord, backlinkCount: number): WikiNoteSummary {
  return {
    docId: note.docId,
    title: note.title,
    slug: note.slug,
    tags: note.tags,
    updatedAt: note.updatedAt,
    backlinkCount
  };
}

function buildIndex(notes: WikiNoteRecord[]): Map<string, WikiNoteRecord> {
  const index = new Map<string, WikiNoteRecord>();
  for (const note of notes) {
    for (const key of [note.titleKey, note.slug, ...note.aliases.map(normalizeWikiKey)]) {
      const normalized = normalizeWikiKey(key);
      if (normalized && !index.has(normalized)) index.set(normalized, note);
    }
  }
  return index;
}

function backlinkCounts(
  notes: WikiNoteRecord[],
  links: WikiLinkRecord[],
  index: Map<string, WikiNoteRecord>
): Map<string, number> {
  const counts = new Map<string, number>();
  for (const link of links) {
    const target = index.get(normalizeWikiKey(link.targetKey));
    if (!target || target.docId === link.sourceDocId) continue;
    counts.set(target.docId, (counts.get(target.docId) ?? 0) + 1);
  }
  return counts;
}

function resolveLink(
  link: WikiLinkRecord,
  index: Map<string, WikiNoteRecord>
): WikiNoteLink | null {
  const target = index.get(normalizeWikiKey(link.targetKey));
  return {
    target: link.targetKey,
    label: link.label,
    targetDocId: target?.docId ?? null
  };
}

function splitFrontmatter(markdown: string): {
  frontmatter: Record<string, unknown>;
  body: string;
} {
  const normalized = markdown.replace(/\r\n/g, "\n");
  if (!normalized.startsWith("---\n")) {
    return { frontmatter: {}, body: normalized.trim() };
  }
  const end = normalized.indexOf("\n---", 4);
  if (end === -1) return { frontmatter: {}, body: normalized.trim() };

  const raw = normalized.slice(4, end);
  const body = normalized.slice(end + 4).replace(/^\n/, "");
  try {
    const parsed = parseYaml(raw) as unknown;
    const frontmatter =
      parsed && typeof parsed === "object" && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : {};
    return { frontmatter, body: body.trim() };
  } catch {
    return { frontmatter: {}, body: normalized.trim() };
  }
}

function stringValue(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function stringArray(value: unknown): string[] {
  if (typeof value === "string") return [value.trim()].filter(Boolean);
  if (!Array.isArray(value)) return [];
  return value
    .filter((item): item is string => typeof item === "string")
    .map((item) => item.trim())
    .filter(Boolean);
}

function unique(values: string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const value of values) {
    const key = value.toLowerCase();
    if (!value || seen.has(key)) continue;
    seen.add(key);
    result.push(value);
  }
  return result;
}

function extractInlineTags(body: string): string[] {
  const tags: string[] = [];
  let inFence = false;
  for (const line of body.split("\n")) {
    if (/^\s*```/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence || /^\s*#{1,6}\s/.test(line)) continue;
    for (const match of line.matchAll(/(^|\s)#([\p{L}\p{N}_/-]+)/gu)) {
      if (match[2]) tags.push(match[2]);
    }
  }
  return tags;
}

function extractWikiLinks(body: string): Array<{ targetKey: string; label: string }> {
  const links: Array<{ targetKey: string; label: string }> = [];
  const seen = new Set<string>();
  for (const match of body.matchAll(/!?\[\[([^\]\n]+)\]\]/g)) {
    const inner = match[1] ?? "";
    const [targetPart, alias] = inner.split("|", 2);
    const target = (targetPart ?? "").split("#", 1)[0]?.trim() ?? "";
    if (!target) continue;
    const targetKey = normalizeWikiKey(target);
    if (!targetKey || seen.has(targetKey)) continue;
    seen.add(targetKey);
    links.push({ targetKey, label: (alias ?? target).trim() || target });
  }
  return links;
}