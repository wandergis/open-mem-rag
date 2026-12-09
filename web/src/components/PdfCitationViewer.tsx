import { AlertTriangle, FileText, Loader2, X } from "lucide-react";
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { DocumentGate, Viewer } from "@embedpdf/react/runtime";
import { Stage, stagePlugin, useStage } from "@embedpdf/react/stage";
import { RenderLayer, renderPlugin } from "@embedpdf/react/render";
import { SearchLayer, searchPlugin, useSearch } from "@embedpdf/react/search";
import { localEngine } from "@embedpdf/engine";
import type { Source } from "../api";

const plugins = [stagePlugin(), renderPlugin(), searchPlugin()];

interface PdfCitationViewerProps {
  source: Source;
  onClose: () => void;
}

function CitationNavigator({ pageNo, text }: { pageNo: number | null; text: string }) {
  const stage = useStage();
  const search = useSearch();

  useEffect(() => {
    if (pageNo && pageNo > 0) stage.goToPage(pageNo - 1);
  }, [pageNo, stage]);

  useEffect(() => {
    if (!text) return;
    let active = true;
    void (async () => {
      try {
        await search.search({ text });
        if (!active) return;
        const hits = search.listHits();
        const target = pageNo
          ? hits.find((hit) => hit.pageIndex === pageNo - 1)
          : hits[0];
        if (target) search.goToHit(target);
      } catch {
        // Search is best-effort; the page jump still works.
      }
    })();
    return () => {
      active = false;
      search.clear();
    };
  }, [pageNo, search, text]);

  return null;
}

function citationSearchText(source: Source): string {
  const raw = (source.text || source.snippet)
    .replace(/<!--.*?-->/g, " ")
    .replace(/[#>*`_|]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return raw.slice(0, 36);
}

export default function PdfCitationViewer({ source, onClose }: PdfCitationViewerProps) {
  const [bytes, setBytes] = useState<Uint8Array | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const original = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = original;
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
    const controller = new AbortController();
    setBytes(null);
    setError(null);
    fetch(`/api/documents/${encodeURIComponent(source.docId)}/file`, {
      signal: controller.signal
    })
      .then(async (response) => {
        if (!response.ok) {
          throw new Error(
            response.status === 404 ? "这份资料没有保存原始 PDF。" : `加载原文失败 (${response.status})`
          );
        }
        setBytes(new Uint8Array(await response.arrayBuffer()));
      })
      .catch((caught: unknown) => {
        if (controller.signal.aborted) return;
        setError(caught instanceof Error ? caught.message : String(caught));
      });
    return () => controller.abort();
  }, [source.docId]);

  return createPortal(
    <div className="pdf-modal-backdrop" onClick={onClose}>
      <div
        className="pdf-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="pdf-modal-title"
        onClick={(event) => event.stopPropagation()}
      >
        <header className="pdf-modal-head">
          <div className="pdf-modal-title">
            <FileText size={15} />
            <span id="pdf-modal-title">{source.docName}</span>
            <span className="pdf-modal-meta">
              {source.pageNo ? `第 ${source.pageNo} 页` : "页码未知"}
            </span>
          </div>
          <button
            type="button"
            className="icon-btn"
            aria-label="关闭原文"
            onClick={onClose}
            autoFocus
          >
            <X size={16} />
          </button>
        </header>

        <div className="pdf-modal-body">
          {error ? (
            <div className="pdf-fallback">
              <AlertTriangle size={20} />
              <strong>{error}</strong>
              <span>下面保留本轮命中的原文片段，可继续核对。</span>
              <pre>{source.text}</pre>
            </div>
          ) : !bytes ? (
            <div className="pdf-loading">
              <Loader2 size={18} className="spin" />
              <span>正在加载原文…</span>
            </div>
          ) : (
            <Viewer
              engine={() => localEngine()}
              plugins={plugins}
              initialDocuments={[
                {
                  source: { kind: "bytes", bytes },
                  name: source.docName
                }
              ]}
            >
              <DocumentGate
                fallback={
                  <div className="pdf-loading">
                    <Loader2 size={18} className="spin" />
                    <span>正在打开 PDF…</span>
                  </div>
                }
              >
                <CitationNavigator pageNo={source.pageNo} text={citationSearchText(source)} />
                <Stage className="pdf-stage">
                  {() => (
                    <>
                      <RenderLayer />
                      <SearchLayer />
                    </>
                  )}
                </Stage>
              </DocumentGate>
            </Viewer>
          )}
        </div>
      </div>
    </div>,
    document.body
  );
}