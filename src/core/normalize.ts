/**
 * Clean up markdown produced by pdf-inspector / anydoc.
 *
 * pdf-inspector can emit inline `<u>` tags and split a CJK numeral from the
 * heading that follows it (`一` then `## 、退款政策`). Both are artifacts of
 * how the text runs are laid out in the PDF.
 */
export function normalizeMarkdown(input: string): string {
  let text = input.replace(/\r\n?/g, "\n");

  // pdf-inspector sometimes marks underlined runs as HTML.
  text = text.replace(/<\/?u\s*>/gi, "");

  // Zero-width characters and soft hyphens.
  text = text.replace(/[\u200B-\u200D\uFEFF\u00AD]/g, "");

  // Merge a lone CJK numeral line with the following heading line.
  text = text.replace(
    /^([一二三四五六七八九十百千]+)[ \t]*\n+(#{1,6}[ \t]*)([、.．])[ \t]*/gm,
    "$2$1$3"
  );

  // If pdf-inspector loses the numeral entirely, drop the orphan punctuation.
  text = text.replace(/^(#{1,6})[ \t]+[、.．][ \t]*/gm, "$1 ");

  // Full-width spaces are common in Chinese PDFs; keep them as normal spaces.
  text = text.replace(/\u3000/g, " ");

  text = text
    .split("\n")
    .map((line) => line.replace(/[ \t]+$/g, ""))
    .join("\n");

  text = text.replace(/\n{3,}/g, "\n\n");
  return text.trim();
}

/** Remove page marker comments before chunking if a caller wants plain text. */
export function stripPageMarkers(markdown: string): string {
  return markdown.replace(/^[ \t]*<!--\s*page:\s*\d+\s*-->[ \t]*\n?/gm, "");
}