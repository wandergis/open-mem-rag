import {
  AlertTriangle,
  CheckCircle2,
  Eye,
  FileText,
  Loader2,
  RefreshCw,
  Trash2,
  Upload
} from "lucide-react";
import { lazy, Suspense, useEffect, useRef, useState } from "react";
import {
  deleteDocument,
  getTask,
  ingestFile,
  type DocumentInfo,
  type IngestTask,
  type PublicConfig
} from "../api";
import { cx, formatBytes, formatDate, makeId } from "../util";

const DocumentViewer = lazy(() => import("../components/DocumentViewer"));

interface UploadRow {
  localId: string;
  fileName: string;
  status: "uploading" | "processing" | "completed" | "failed";
  message?: string;
  task?: IngestTask;
}

interface LibraryViewProps {
  visible: boolean;
  documents: DocumentInfo[];
  config: PublicConfig | null;
  uploadSignal: number;
  hiddenIds: Set<string>;
  onRefresh: () => Promise<void>;
  onDocumentHidden: (id: string, hidden: boolean) => void;
  notify: (
    tone: "success" | "error" | "info",
    message: string,
    action?: { label: string; onClick: () => void },
    duration?: number
  ) => void;
}

const ACCEPT =
  ".pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.odt,.ods,.odp,.rtf,.epub,.csv,.md,.markdown,.mdx,.txt,.text,.log";

export function LibraryView({
  visible,
  documents,
  config,
  uploadSignal,
  hiddenIds,
  onRefresh,
  onDocumentHidden,
  notify
}: LibraryViewProps) {
  const [uploads, setUploads] = useState<UploadRow[]>([]);
  const [viewerDocument, setViewerDocument] = useState<DocumentInfo | null>(null);
  const [dragging, setDragging] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const timers = useRef(new Map<string, number>());
  const consumedUpload = useRef(0);

  useEffect(() => {
    if (uploadSignal > 0 && uploadSignal !== consumedUpload.current) {
      consumedUpload.current = uploadSignal;
      inputRef.current?.click();
    }
  }, [uploadSignal]);

  const updateUpload = (localId: string, patch: Partial<UploadRow>) => {
    setUploads((current) =>
      current.map((row) => (row.localId === localId ? { ...row, ...patch } : row))
    );
  };

  const pollTask = async (taskId: string, localId: string) => {
    for (let attempt = 0; attempt < 600; attempt++) {
      const task = await getTask(taskId);
      if (task.status === "completed") {
        updateUpload(localId, { status: "completed", task, message: undefined });
        await onRefresh();
        notify("success", `${task.result?.name ?? "文件"} 已入库`);
        return;
      }
      if (task.status === "failed") {
        updateUpload(localId, { status: "failed", task, message: task.error?.message });
        const pages = task.error?.pages?.length
          ? `，扫描页：${task.error.pages.join(", ")}`
          : "";
        notify("error", `${task.error?.message ?? "入库失败"}${pages}`);
        return;
      }
      updateUpload(localId, {
        status: "processing",
        task,
        message: `解析、切片、写入索引 · 已等待 ${attempt + 1} 秒`
      });
      await new Promise((resolve) => window.setTimeout(resolve, 1000));
    }
    updateUpload(localId, { status: "failed", message: "任务超过 10 分钟仍未完成" });
    notify("error", "入库任务超时，请稍后重试");
  };

  const handleFiles = async (files: FileList | File[]) => {
    const list = Array.from(files);
    for (const file of list) {
      const limit = config?.limits.maxUploadBytes ?? 50 * 1024 * 1024;
      if (file.size > limit) {
        notify("error", `${file.name} 超过 ${formatBytes(limit)} 限制`);
        continue;
      }
      const localId = makeId();
      setUploads((current) => [
        { localId, fileName: file.name, status: "uploading" },
        ...current
      ]);
      try {
        const taskId = await ingestFile(file);
        updateUpload(localId, { status: "processing" });
        await pollTask(taskId, localId);
      } catch (caught) {
        const message = caught instanceof Error ? caught.message : String(caught);
        updateUpload(localId, { status: "failed", message });
        notify("error", message);
      }
    }
  };

  const handleDelete = (document: DocumentInfo) => {
    if (timers.current.has(document.id)) return;

    onDocumentHidden(document.id, true);
    const timer = window.setTimeout(async () => {
      timers.current.delete(document.id);
      try {
        await deleteDocument(document.id);
        await onRefresh();
        notify("success", `${document.name} 已删除`);
      } catch (caught) {
        onDocumentHidden(document.id, false);
        notify("error", caught instanceof Error ? caught.message : String(caught));
        return;
      }
      onDocumentHidden(document.id, false);
    }, 5000);

    timers.current.set(document.id, timer);
    notify(
      "info",
      `${document.name} 将在 5 秒后删除`,
      {
        label: "撤销",
        onClick: () => {
          const pending = timers.current.get(document.id);
          if (pending) window.clearTimeout(pending);
          timers.current.delete(document.id);
          onDocumentHidden(document.id, false);
          notify("success", "已撤销删除");
        }
      },
      5600
    );
  };

  const visibleDocuments = documents.filter((document) => !hiddenIds.has(document.id));
  const totalChunks = visibleDocuments.reduce(
    (sum, document) => sum + document.chunkCount,
    0
  );
  const totalPages = visibleDocuments.reduce(
    (sum, document) => sum + (document.pageCount ?? 0),
    0
  );

  return (
    <section
      className={cx("view library-view", visible && "is-visible")}
      aria-hidden={visible ? undefined : true}
    >
      <header className="view-head">
        <div>
          <p className="eyebrow">LIBRARY / 入库与索引</p>
          <h1>资料库</h1>
          <p className="lede">文本类文档会切片、向量化并写入本地索引；扫描页会明确标出页码。</p>
        </div>
        <div className="head-actions">
          <button type="button" className="btn btn-ghost" onClick={() => void onRefresh()}>
            <RefreshCw size={15} />
            刷新
          </button>
        </div>
      </header>

      <div className="library-body">
        <div className="metric-strip">
          <div>
            <span>资料</span>
            <strong>{String(visibleDocuments.length).padStart(2, "0")}</strong>
          </div>
          <div>
            <span>切片</span>
            <strong>{totalChunks}</strong>
          </div>
          <div>
            <span>页数</span>
            <strong>{totalPages || "—"}</strong>
          </div>
          <div>
            <span>PDF 解析</span>
            <strong className={config?.pdf.inspector ? "metric-ok" : "metric-warn"}>
              {config?.pdf.inspector ? "pdf-inspector" : "anydoc fallback"}
            </strong>
          </div>
        </div>

        <div
          className={cx("upload-zone", dragging && "is-dragging")}
          onDragOver={(event) => {
            event.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(event) => {
            event.preventDefault();
            setDragging(false);
            void handleFiles(event.dataTransfer.files);
          }}
          onClick={() => inputRef.current?.click()}
          role="button"
          tabIndex={0}
          aria-describedby="upload-help"
          onKeyDown={(event) => {
            if (event.key === "Enter" || event.key === " ") inputRef.current?.click();
          }}
        >
          <input
            ref={inputRef}
            id="library-file"
            name="file"
            type="file"
            accept={ACCEPT}
            multiple
            hidden
            onChange={(event) => {
              if (event.target.files) void handleFiles(event.target.files);
              event.target.value = "";
            }}
            onClick={(event) => event.stopPropagation()}
          />
          <div className="upload-icon">
            <Upload size={21} />
          </div>
          <div>
            <strong>拖入文件，或点击选择</strong>
            <span id="upload-help">
              支持 PDF、Word、Excel、PowerPoint、EPUB、CSV、Markdown、TXT，单文件不超过{" "}
              {formatBytes(config?.limits.maxUploadBytes ?? 50 * 1024 * 1024)}
            </span>
          </div>
        </div>

        {uploads.length > 0 ? (
          <div className="upload-list">
            {uploads.map((upload) => (
              <div key={upload.localId} className="upload-row">
                <span className={cx("upload-state", `is-${upload.status}`)}>
                  {upload.status === "failed" ? (
                    <AlertTriangle size={15} />
                  ) : upload.status === "completed" ? (
                    <CheckCircle2 size={15} />
                  ) : (
                    <Loader2 size={15} className="spin" />
                  )}
                </span>
                <div className="upload-copy">
                  <strong>{upload.fileName}</strong>
                  <span>
                    {upload.message ??
                      (upload.status === "uploading"
                        ? "正在上传"
                        : upload.status === "processing"
                          ? "解析、切片、写入索引"
                          : "已完成")}
                  </span>
                </div>
                {upload.task?.result ? (
                  <span className="upload-result">{upload.task.result.chunks} 段</span>
                ) : null}
              </div>
            ))}
          </div>
        ) : null}

        <div className="document-block">
          <div className="block-head">
            <h2>已索引资料</h2>
            <span className="block-note">删除会同时移除切片与向量</span>
          </div>

          {visibleDocuments.length === 0 ? (
            <div className="panel-empty library-empty">
              <FileText size={20} />
              <strong>资料库还是空的</strong>
              <span>上传第一份文件，索引完成后就能在对话里引用。</span>
            </div>
          ) : (
            <div className="document-list">
              {visibleDocuments.map((document) => (
                <div key={document.id} className="document-row">
                  <div className="doc-icon">
                    <FileText size={17} />
                  </div>
                  <div className="doc-copy">
                    <strong>{document.name}</strong>
                    <span>
                      {formatBytes(document.size)}
                      <span>·</span>
                      {document.pageCount ? `${document.pageCount} 页` : "单文档"}
                      <span>·</span>
                      {formatDate(document.createdAt)}
                    </span>
                  </div>
                  <span className="chunk-count">{document.chunkCount} 段</span>
                  <span className="doc-status">已就绪</span>
                  <div className="doc-actions">
                    {document.fileAvailable ? (
                      <button
                        type="button"
                        className="icon-btn"
                        aria-label={`查看原文 ${document.name}`}
                        title="查看原文"
                        onClick={() => setViewerDocument(document)}
                      >
                        <Eye size={15} />
                      </button>
                    ) : document.name.startsWith("Wiki · ") ? (
                      <span className="doc-generated" title="由 Wiki 编译器生成，可在 Wiki 页查看">
                        Wiki 生成
                      </span>
                    ) : (
                      <button
                        type="button"
                        className="doc-file-action"
                        title="重新上传同一文件，保存原文后即可查看"
                        onClick={() => inputRef.current?.click()}
                      >
                        补存原文
                      </button>
                    )}
                    <button
                      type="button"
                      className="icon-btn"
                      aria-label={`删除 ${document.name}`}
                      title="删除后 5 秒内可撤销"
                      onClick={() => handleDelete(document)}
                    >
                      <Trash2 size={15} />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {viewerDocument ? (
        <Suspense fallback={null}>
          <DocumentViewer
            key={viewerDocument.id}
            doc={viewerDocument}
            onClose={() => setViewerDocument(null)}
          />
        </Suspense>
      ) : null}
    </section>
  );
}