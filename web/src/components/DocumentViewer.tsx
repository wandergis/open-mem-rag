import { AlertTriangle, Check, Copy, Download, FileText, Loader2, X } from "lucide-react";
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import type { DocumentInfo } from "../api";
import PdfCitationViewer from "./PdfCitationViewer";

interface DocumentViewerProps {
  doc: DocumentInfo;
  onClose: () => void;
}

function isPdf(doc: DocumentInfo): boolean {
  return (
    doc.mime === "application/pdf" || doc.name.toLowerCase().endsWith(".pdf")
  );
}

function isMarkdown(doc: DocumentInfo): boolean {
  return /\.(md|markdown|mdx)$/i.test(doc.name);
}

function isText(doc: DocumentInfo): boolean {
  return (
    isMarkdown(doc) ||
    /\.(txt|text|log|csv)$/i.test(doc.name) ||
    Boolean(doc.mime?.startsWith("text/"))
  );
}

export default function DocumentViewer({ doc, onClose }: DocumentViewerProps) {
  if (isPdf(doc)) {
    return (
      <PdfCitationViewer
        docId={doc.id}
        docName={doc.name}
        onClose={onClose}
      />
    );
  }
  return <TextViewer doc={doc} onClose={onClose} />;
}

function TextViewer({ doc, onClose }: DocumentViewerProps) {
  const [text, setText] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sourceMode, setSourceMode] = useState(false);
  const [copied, setCopied] = useState(false);
  const fileUrl = `/api/documents/${encodeURIComponent(doc.id)}/file`;
  const canPreview = isText(doc);

  useEffect(() => {
    const original = window.document.body.style.overflow;
    window.document.body.style.overflow = "hidden";
    return () => {
      window.document.body.style.overflow = original;
    };
  }, []);

  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", handler, true);
    return () => window.removeEventListener("keydown", handler, true);
  }, [onClose]);

  useEffect(() => {
    if (!canPreview) return;
    const controller = new AbortController();
    setText(null);
    setError(null);
    fetch(fileUrl, { signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error(`加载原文失败 (${response.status})`);
        setText(await response.text());
      })
      .catch((caught: unknown) => {
        if (controller.signal.aborted) return;
        setError(caught instanceof Error ? caught.message : String(caught));
      });
    return () => controller.abort();
  }, [canPreview, fileUrl]);

  const copy = async () => {
    if (!text) return;
    await navigator.clipboard.writeText(text);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1600);
  };

  return createPortal(
    <div className="pdf-modal-backdrop" onClick={onClose}>
      <div
        className="pdf-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="document-modal-title"
        onClick={(event) => event.stopPropagation()}
      >
        <header className="pdf-modal-head">
          <div className="pdf-modal-title">
            <FileText size={15} />
            <span id="document-modal-title">{doc.name}</span>
            <span className="pdf-modal-meta">
              {canPreview ? "原文" : "该格式暂不支持在线预览"}
            </span>
          </div>
          <div className="document-actions">
            {isMarkdown(doc) && text ? (
              <button
                type="button"
                className="document-toggle"
                onClick={() => setSourceMode((current) => !current)}
              >
                {sourceMode ? "预览" : "源码"}
              </button>
            ) : null}
            {text ? (
              <button
                type="button"
                className="icon-btn"
                aria-label="复制原文"
                title="复制原文"
                onClick={copy}
              >
                {copied ? <Check size={15} /> : <Copy size={15} />}
              </button>
            ) : null}
            <a
              className="icon-btn"
              href={fileUrl}
              download={doc.name}
              aria-label="下载原文件"
              title="下载原文件"
            >
              <Download size={15} />
            </a>
            <button
              type="button"
              className="icon-btn"
              aria-label="关闭原文"
              onClick={onClose}
              autoFocus
            >
              <X size={16} />
            </button>
          </div>
        </header>

        <div className="pdf-modal-body document-viewer-body">
          {!canPreview ? (
            <div className="document-empty">
              <FileText size={22} />
              <strong>这类文件暂不支持在线预览</strong>
              <span>可以下载原文件查看，索引内容仍可正常引用。</span>
              <a className="document-download" href={fileUrl} download={doc.name}>
                <Download size={14} />
                下载 {doc.name}
              </a>
            </div>
          ) : error ? (
            <div className="document-empty">
              <AlertTriangle size={20} />
              <strong>{error}</strong>
            </div>
          ) : text === null ? (
            <div className="pdf-loading">
              <Loader2 size={18} className="spin" />
              <span>正在加载原文…</span>
            </div>
          ) : sourceMode || !isMarkdown(doc) ? (
            <pre className="document-source">{text}</pre>
          ) : (
            <article className="markdown document-markdown">
              <ReactMarkdown remarkPlugins={[remarkGfm]}>{text}</ReactMarkdown>
            </article>
          )}
        </div>
      </div>
    </div>,
    window.document.body
  );
}