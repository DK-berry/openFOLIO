"use client";

import { libraryFetch } from "../api";
import { PublicationHint } from "./paper-review";
import { useEffect, useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import {
  ArrowUpRight,
  ChevronRight,
  FileUp,
  LoaderCircle,
  Search,
} from "lucide-react";
import { z } from "zod";
import {
  apiError,
  paper,
  PAPER_IMPORTANCE_OPTIONS,
  paperImportance,
  type Paper,
  type PaperCollection,
  type PaperImportance,
} from "@/shared";
import { Dialog, useToast } from "../ui/feedback";
import { Select } from "../ui/select";
import {
  paperSearchAddResponse,
  paperSearchResponse,
  type PaperSearchCandidate,
} from "./paper-search-contract";
import styles from "./library.module.css";
import modal from "./import-modal.module.css";

const importResult = z.strictObject({
  paper,
  created: z.boolean(),
  parsedPagesCount: z.int().nonnegative(),
});
const tabs = [
  ["search", "联网检索添加"],
  ["pdf", "上传本地 PDF"],
  ["manual", "手动填写"],
] as const;

async function readResponse<T>(
  response: Response,
  schema: z.ZodType<T>,
): Promise<T> {
  const data: unknown = await response.json();
  if (!response.ok) {
    throw new Error(
      apiError.safeParse(data).data?.error.message ?? "操作失败，请稍后重试",
    );
  }
  return schema.parse(data);
}

export function ImportModal({
  close,
  onImported,
  collections,
}: {
  close: () => void;
  onImported: (imported: Paper, openReader?: boolean) => Promise<void>;
  collections: PaperCollection[];
}) {
  const toast = useToast();
  const [mode, setMode] = useState<(typeof tabs)[number][0]>("search");
  const [importance, setImportance] = useState<PaperImportance>(2);
  const [collectionId, setCollectionId] = useState("");
  const [searchResult, setSearchResult] =
    useState<z.infer<typeof paperSearchResponse>>();
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState("");
  const [adding, setAdding] = useState<string | null>(null);
  const [added, setAdded] = useState<Record<string, string>>({});
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [pdfTitle, setPdfTitle] = useState("");
  const [dragging, setDragging] = useState(false);
  const searchAbortRef = useRef<AbortController | null>(null);
  const searchSeqRef = useRef(0);

  useEffect(() => {
    return () => {
      searchAbortRef.current?.abort();
    };
  }, []);

  const choices = {
    importance,
    collectionIds: collectionId ? [collectionId] : [],
  };

  function pickFile(picked: File | null) {
    setFile(picked);
    if (picked && !pdfTitle.trim())
      setPdfTitle(picked.name.replace(/\.pdf$/i, ""));
  }

  async function search(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const query = new URLSearchParams();
    for (const [key, value] of new FormData(event.currentTarget)) {
      if (typeof value === "string" && value.trim())
        query.set(key, value.trim());
    }
    if (!query.has("q")) return;
    // Cancel any previous in-flight search instead of dropping the new query or flashing blank
    searchAbortRef.current?.abort();
    const controller = new AbortController();
    searchAbortRef.current = controller;
    const seq = ++searchSeqRef.current;

    setSearchError("");
    setSearching(true);
    try {
      const response = await libraryFetch(`/api/papers/search?${query}`, {
        cache: "no-store",
        signal: controller.signal,
      });
      const parsed = await readResponse(response, paperSearchResponse);
      if (controller.signal.aborted || seq !== searchSeqRef.current) return;
      setSearchResult(parsed);
    } catch (error) {
      if (
        controller.signal.aborted ||
        (error instanceof DOMException && error.name === "AbortError")
      ) {
        return;
      }
      if (seq !== searchSeqRef.current) return;
      setSearchError(
        error instanceof Error ? error.message : "检索失败，请稍后重试",
      );
    } finally {
      if (seq === searchSeqRef.current) {
        searchAbortRef.current = null;
        setSearching(false);
      }
    }
  }

  async function saveMetadata(fields: Record<string, unknown>) {
    return readResponse(
      await libraryFetch("/api/papers/search", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...fields, ...choices }),
      }),
      paperSearchAddResponse,
    );
  }

  async function addCandidate({
    uniqueKey,
    title,
    authors,
    abstract,
    doi,
    arxivId,
    venueName,
    year,
    url,
    openAccessPdfUrl,
    citationCount,
    evidence,
  }: PaperSearchCandidate) {
    if (adding) return;
    setAdding(uniqueKey);
    try {
      const result = await saveMetadata({
        title,
        authors,
        abstract,
        doi,
        arxivId,
        venueName,
        year,
        url,
        openAccessPdfUrl,
        citationCount,
        evidence,
      });
      setAdded((current) => ({ ...current, [uniqueKey]: result.paper.id }));
      await onImported(result.paper);
    } catch (error) {
      toast(
        error instanceof Error ? error.message : "加入文库失败，请重试",
        true,
      );
    } finally {
      setAdding(null);
    }
  }

  async function submitLocal(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting) return;
    const form = new FormData(event.currentTarget);
    const openAfter =
      (event.nativeEvent as SubmitEvent).submitter?.getAttribute("value") ===
      "open";
    setError("");
    setSubmitting(true);
    try {
      if (mode === "pdf") {
        if (!file) throw new Error("请先选择一个 PDF 文件");
        form.set("file", file);
        const result = await readResponse(
          await libraryFetch("/api/papers/import", { method: "POST", body: form }),
          importResult,
        );
        toast(
          result.created
            ? `已添加论文并整理 PDF（共 ${result.parsedPagesCount} 页）`
            : "文献库中已有这篇论文，已保留原件",
        );
        await onImported(result.paper, openAfter);
      } else {
        const value = (key: string) => String(form.get(key) ?? "").trim();
        const result = await saveMetadata({
          title: value("title"),
          authors: value("authors")
            .split(/[,，;\n]/)
            .map((name) => name.trim())
            .filter(Boolean),
          abstract: value("abstract") || undefined,
          venueName: value("venueName") || undefined,
          year: value("year") ? Number(value("year")) : undefined,
          url: value("url") || undefined,
          downloadOaPdf: false,
        });
        toast(
          result.alreadyExists
            ? "文献库中已有这篇论文"
            : "已添加到「我的文献」",
        );
        await onImported(result.paper, openAfter);
      }
      close();
    } catch (error) {
      setError(
        error instanceof Error ? error.message : "添加失败，请检查输入后重试",
      );
    } finally {
      setSubmitting(false);
    }
  }

  const options = (
    <div className={modal.options}>
      <label>
        {mode === "search" ? "默认星级" : "重要度"}
        <Select
          size="lg"
          fullWidth
          value={importance}
          onChange={(event) =>
            setImportance(paperImportance.parse(Number(event.target.value)))
          }
        >
          {PAPER_IMPORTANCE_OPTIONS.map(({ value, stars, label }) => (
            <option key={value} value={value}>
              {stars} {label}
            </option>
          ))}
        </Select>
      </label>
      {collections.length > 0 && (
        <label>
          归入分组
          <Select
            size="lg"
            fullWidth
            value={collectionId}
            onChange={(event) => setCollectionId(event.target.value)}
          >
            <option value="">不分组</option>
            {collections.map(({ id, name }) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </Select>
        </label>
      )}
    </div>
  );

  return (
    <Dialog title="添加论文" close={close}>
      <div className={modal.addPaperModal}>
        <div className="tabs" role="group" aria-label="添加方式">
          {tabs.map(([value, label]) => (
            <button
              key={value}
              type="button"
              aria-pressed={mode === value}
              disabled={submitting}
              onClick={() => {
                setMode(value);
                setError("");
              }}
            >
              {label}
            </button>
          ))}
        </div>

        <section hidden={mode !== "search"} className={modal.searchPanel}>
          <form
            className={modal.searchForm}
            onSubmit={(event) => void search(event)}
          >
            <div className={modal.query}>
              <input
                name="q"
                aria-label="论文题目、DOI、PMID 或 arXiv ID"
                placeholder="论文题目、DOI、PMID 或 arXiv ID"
                maxLength={512}
                required
              />
              <button type="submit" className="primary">
                {searching ? (
                  <LoaderCircle className="animate-spin" />
                ) : (
                  <Search />
                )}
                {searching ? "更新中" : "检索"}
              </button>
            </div>
            <div className={modal.filters}>
              <input
                name="venue"
                aria-label="期刊 / 会议（可选）"
                placeholder="期刊 / 会议（可选）"
                maxLength={256}
              />
              <input
                name="year"
                aria-label="年份（可选）"
                placeholder="年份（可选）"
                inputMode="numeric"
                pattern="[1-9][0-9]{3}"
                maxLength={4}
              />
              <input
                name="author"
                aria-label="作者（可选）"
                placeholder="作者（可选）"
                maxLength={256}
              />
            </div>
          </form>
          {mode === "search" && options}
          <div className={modal.results} aria-busy={searching}>
            {searching && !searchResult && (
              <div
                role="status"
                aria-label="正在检索"
                className={modal.skeletons}
              >
                {Array.from({ length: 3 }, (_, index) => (
                  <div key={index} aria-hidden>
                    <span />
                    <span />
                    <span />
                  </div>
                ))}
              </div>
            )}
            {searching && searchResult && (
              <div
                role="status"
                className={modal.updatingBar}
                data-search-updating="true"
              >
                <LoaderCircle size={13} className="animate-spin" />
                <span>正在更新…</span>
              </div>
            )}
            {searchError && (
              <p role="alert" className={modal.error}>
                {searchError}
              </p>
            )}
            {searchResult && (
              <>
                {searchResult.unavailableSources.length > 0 && (
                  <p className={modal.notice} role="status">
                    {searchResult.unavailableSources.join("、")} 暂时不可用
                  </p>
                )}
                {searchResult.results.length === 0 && (
                  <p className={modal.empty} role="status">
                    没有找到匹配的论文
                  </p>
                )}
                <ul className={modal.resultList}>
                  {searchResult.results.map((result) => {
                    const paperId =
                      added[result.uniqueKey] ?? result.existingPaperId;
                    const authorLine =
                      result.authors.slice(0, 4).join("、") +
                      (result.authors.length > 4 ? " et al." : "");
                    const publication = [
                      result.venueName,
                      result.year,
                      result.citationCount
                        ? `引用 ${result.citationCount}`
                        : null,
                    ]
                      .filter(Boolean)
                      .join(" · ");
                    const hasRadarOnly =
                      result.inRadar && !result.inLibrary && !paperId;
                    const safeOaUrl =
                      result.openAccessPdfUrl &&
                      /^https?:\/\//i.test(result.openAccessPdfUrl)
                        ? result.openAccessPdfUrl
                        : null;
                    return (
                      <li key={result.uniqueKey} className={modal.result}>
                        <div>
                          <h3>{result.title}</h3>
                          <PublicationHint paper={{
                            doi: result.doi ?? null, arxivId: result.arxivId ?? null,
                            uniqueKey: result.uniqueKey, metadata: { publicationEvidence: result.evidence ?? [] },
                          }} />
                          {(result.doi || result.arxivId) && <p>{[result.doi, result.arxivId && "arXiv " + result.arxivId].filter(Boolean).join(" · ")}</p>}
                          {authorLine && <p>{authorLine}</p>}
                          {(publication || safeOaUrl || hasRadarOnly) && (
                            <p className={modal.publication}>
                              {publication && <span>{publication}</span>}
                              {hasRadarOnly && (
                                <span
                                  className={modal.radarBadge}
                                  data-in-radar-badge="true"
                                >
                                  已在雷达库
                                </span>
                              )}
                              {safeOaUrl && (
                                <a
                                  href={safeOaUrl}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className={modal.oaLink}
                                  title="在新标签页预览开放获取 PDF"
                                >
                                  免费 OA 全文
                                  <ArrowUpRight size={11} aria-hidden="true" />
                                </a>
                              )}
                            </p>
                          )}
                          {result.abstract && (
                            <details className={modal.abstract}>
                              <summary aria-label="展开或收起摘要">
                                <span>{result.abstract}</span>
                              </summary>
                            </details>
                          )}
                        </div>
                        <div className={modal.action}>
                          {paperId ? (
                            added[result.uniqueKey] ? (
                              <span className={modal.saved}>
                                已加入 ·{" "}
                                <Link
                                  href={`/reader/${paperId}`}
                                  onClick={close}
                                >
                                  打开精读{" "}
                                  <ArrowUpRight aria-label="↗" size={12} />
                                </Link>
                              </span>
                            ) : (
                              <>
                                <span className={modal.saved}>已在文库</span>
                                <Link
                                  href={`/reader/${paperId}`}
                                  onClick={close}
                                >
                                  打开精读{" "}
                                  <ArrowUpRight aria-label="↗" size={12} />
                                </Link>
                              </>
                            )
                          ) : (
                            <button
                              type="button"
                              className="secondary"
                              disabled={adding !== null}
                              onClick={() => void addCandidate(result)}
                            >
                              {adding === result.uniqueKey && (
                                <LoaderCircle className="animate-spin" />
                              )}
                              加入文库
                            </button>
                          )}
                        </div>
                      </li>
                    );
                  })}
                </ul>
              </>
            )}
          </div>
        </section>

        {mode !== "search" && (
          <form
            className={modal.localForm}
            onSubmit={(event) => void submitLocal(event)}
          >
            <div className="fields">
              {mode === "pdf" ? (
                <>
                  <label
                    className={
                      styles.dropzone +
                      (dragging ? " " + styles.dropzoneActive : "")
                    }
                    onDragOver={(event) => {
                      event.preventDefault();
                      setDragging(true);
                    }}
                    onDragLeave={() => setDragging(false)}
                    onDrop={(event) => {
                      event.preventDefault();
                      setDragging(false);
                      pickFile(event.dataTransfer.files[0] ?? null);
                    }}
                  >
                    <input
                      type="file"
                      accept="application/pdf,.pdf"
                      aria-label="选择本地 PDF 文件"
                      onChange={(event) =>
                        pickFile(event.target.files?.[0] ?? null)
                      }
                    />
                    <FileUp size={24} className="accent" />
                    <span className={styles.dropzoneTitle}>
                      {file
                        ? "点击更换 PDF 文件"
                        : "拖拽 PDF 到此处，或点击选择文件"}
                    </span>
                    <span className={styles.dropzoneHint}>
                      支持 PDF，单个文件最大 50MB
                    </span>
                    {file && (
                      <span className={styles.filePill}>
                        {file.name} ·{" "}
                        {Math.max(1, Math.round(file.size / 1024))} KB
                      </span>
                    )}
                  </label>
                  <details className="advanced-disclosure">
                    <summary>
                      <ChevronRight size={14} />
                      补充信息（一般不用填）
                    </summary>
                    <div className="advanced-disclosure-body">
                      <label>
                        论文标题
                        <input
                          name="title"
                          value={pdfTitle}
                          onChange={(event) => setPdfTitle(event.target.value)}
                        />
                      </label>
                      <label>
                        DOI
                        <input name="doi" maxLength={512} placeholder="可选，用于核对已有版本" />
                      </label>
                      <label>
                        论文作者
                        <input name="authors" placeholder="用逗号分隔" />
                      </label>
                      <label>
                        摘要
                        <textarea name="abstract" rows={2} />
                      </label>
                    </div>
                  </details>
                </>
              ) : (
                <>
                  <label>
                    论文标题
                    <input name="title" maxLength={512} required />
                  </label>
                  <label>
                    论文作者
                    <input name="authors" placeholder="用逗号分隔" />
                  </label>
                  <div className={modal.manualPublication}>
                    <label>
                      期刊 / 会议
                      <input name="venueName" maxLength={512} />
                    </label>
                    <label>
                      年份
                      <input
                        name="year"
                        inputMode="numeric"
                        pattern="[1-9][0-9]{3}"
                        maxLength={4}
                      />
                    </label>
                  </div>
                  <label>
                    论文链接
                    <input name="url" type="url" maxLength={4096} />
                  </label>
                  <label>
                    摘要
                    <textarea name="abstract" rows={2} maxLength={80_000} />
                  </label>
                  {options}
                </>
              )}
              {error && (
                <p role="alert" className={modal.error}>
                  {error}
                </p>
              )}
            </div>
            <footer>
              <button type="button" className="secondary" onClick={close}>
                取消
              </button>
              <button type="submit" className="secondary" disabled={submitting}>
                先保存
              </button>
              <button
                type="submit"
                className="primary"
                value="open"
                disabled={submitting}
              >
                {submitting && <LoaderCircle className="animate-spin" />}{" "}
                保存并打开
              </button>
            </footer>
          </form>
        )}
      </div>
    </Dialog>
  );
}
