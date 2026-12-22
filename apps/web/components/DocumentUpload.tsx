'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, type BondDocument } from '@/lib/api';
import { formatApiError, type FormattedError } from '@/lib/error-formatter';
import { useToast } from '@/components/ToastProvider';

const MAX_FILE_BYTES = 10 * 1024 * 1024;
const MAX_CONCURRENT = 3;
const PAGE_SIZE = 10;

type UploadStatus = 'queued' | 'uploading' | 'success' | 'error';

interface UploadEntry {
  id: string;
  file: File;
  progress: number;
  status: UploadStatus;
  error?: string;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}

export function DocumentUpload({ importerId }: { importerId: string }) {
  const { toast } = useToast();
  const [documents, setDocuments] = useState<BondDocument[]>([]);
  const [loading, setLoading] = useState(true);
  const [listError, setListError] = useState<FormattedError | string | null>(null);
  const [page, setPage] = useState(1);
  const [dragging, setDragging] = useState(false);
  const [queue, setQueue] = useState<UploadEntry[]>([]);
  const [deleteConfirmId, setDeleteConfirmId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const idRef = useRef(0);
  const activeRef = useRef(0);
  const queueRef = useRef<UploadEntry[]>([]);

  const refresh = useCallback(async (p = page) => {
    setListError(null);
    setLoading(true);
    try {
      const r = await api.listDocuments(importerId, { page: p, limit: PAGE_SIZE });
      setDocuments(r.documents || []);
      // if we got an empty page (e.g. after delete), step back
      if ((r.documents || []).length === 0 && p > 1) {
        setPage(p - 1);
      }
    } catch (e) {
      setListError(formatApiError(e));
    } finally {
      setLoading(false);
    }
  }, [importerId, page]);

  useEffect(() => {
    void refresh(page);
  }, [page, refresh]);

  useEffect(() => {
    queueRef.current = queue;
  }, [queue]);

  const totalPages = documents.length < PAGE_SIZE && page === 1 ? 1 : Math.max(page, documents.length === PAGE_SIZE ? page + 1 : page);
  const safePage = page;
  const pageItems = documents;

  const pumpQueue = useCallback(() => {
    while (activeRef.current < MAX_CONCURRENT) {
      const next = queueRef.current.find((e) => e.status === 'queued');
      if (!next) return;
      activeRef.current += 1;
      const entryId = next.id;
      setQueue((prev) => prev.map((e) => (e.id === entryId ? { ...e, status: 'uploading', progress: 0, error: undefined } : e)));

      void (async () => {
        try {
          await api.uploadDocument(next.file, importerId, (percent) => {
            setQueue((prev) => prev.map((e) => (e.id === entryId ? { ...e, progress: percent } : e)));
          });
          setQueue((prev) => prev.map((e) => (e.id === entryId ? { ...e, status: 'success', progress: 100 } : e)));
          await refresh();
        } catch (e) {
          const msg = formatApiError(e);
          const text = typeof msg === 'string' ? msg : msg.userMessage;
          setQueue((prev) => prev.map((e) => (e.id === entryId ? { ...e, status: 'error', error: text } : e)));
        } finally {
          activeRef.current -= 1;
          pumpQueue();
        }
      })();
    }
  }, [importerId, refresh]);

  const enqueueFiles = useCallback((files: FileList | File[]) => {
    const incoming = Array.from(files);
    if (incoming.length === 0) return;
    const additions: UploadEntry[] = [];
    for (const file of incoming) {
      const id = `up-${Date.now()}-${idRef.current++}`;
      if (file.type !== 'application/pdf') {
        additions.push({ id, file, progress: 0, status: 'error', error: 'Only PDF files are accepted.' });
        continue;
      }
      if (file.size > MAX_FILE_BYTES) {
        additions.push({ id, file, progress: 0, status: 'error', error: 'File exceeds the 10 MB limit.' });
        continue;
      }
      additions.push({ id, file, progress: 0, status: 'queued' });
    }
    setQueue((prev) => {
      const next = [...prev, ...additions];
      queueRef.current = next;
      return next;
    });
    // allow state to settle then pump
    window.setTimeout(() => pumpQueue(), 0);
  }, [pumpQueue]);

  const removeUpload = (id: string) => {
    setQueue((prev) => prev.filter((e) => e.id !== id || e.status === 'uploading'));
  };

  const onConfirmDelete = async (docId: string) => {
    setDeletingId(docId);
    try {
      await api.deleteDocument(importerId, docId);
      setDeleteConfirmId(null);
      await refresh();
      toast.success('Document deleted');
    } catch (e) {
      const msg = formatApiError(e);
      toast.error('Could not delete document', typeof msg === 'string' ? msg : msg.userMessage);
    } finally {
      setDeletingId(null);
    }
  };

  return (
    <div className="rounded-lg border border-[var(--border)] bg-[var(--card)] p-4">
      <h2 className="text-sm font-semibold">Documents</h2>
      <p className="mt-1 text-xs text-[var(--muted)]">
        Upload PDF bond documents (max 10 MB each). Files are linked to this importer account.
      </p>

      <div
        onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => { e.preventDefault(); setDragging(false); enqueueFiles(e.dataTransfer.files); }}
        onClick={() => inputRef.current?.click()}
        onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); inputRef.current?.click(); } }}
        role="button"
        tabIndex={0}
        aria-label="Upload PDF documents"
        data-testid="document-dropzone"
        className={`mt-3 cursor-pointer rounded-md border-2 border-dashed px-4 py-8 text-center transition-colors ${dragging ? 'border-[var(--accent)] bg-[var(--accent)]/10' : 'border-[var(--border)] hover:border-[var(--accent)]/50'}`}
      >
        <p className="text-sm text-[var(--muted)]">
          Drag and drop PDF files here, or <span className="text-[var(--accent)]">Browse files</span>
        </p>
        <p className="mt-1 text-xs text-[var(--muted)]">PDF only · up to 10 MB · up to 3 uploads at a time</p>
        <input
          ref={inputRef}
          type="file"
          multiple
          accept="application/pdf"
          className="hidden"
          onChange={(e) => { if (e.target.files) enqueueFiles(e.target.files); e.target.value = ''; }}
        />
      </div>

      {queue.length > 0 ? (
        <ul className="mt-4 space-y-2" aria-label="Upload progress">
          {queue.map((entry) => (
            <li key={entry.id} className="rounded-md border border-[var(--border)] bg-[var(--background)] p-3">
              <div className="flex items-center justify-between gap-3">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium text-[var(--foreground)]">{entry.file.name}</p>
                  <p className="text-xs text-[var(--muted)]">{formatBytes(entry.file.size)}</p>
                </div>
                <div className="flex items-center gap-2">
                  <span className={`text-xs font-medium ${entry.status === 'success' ? 'text-[var(--success)]' : entry.status === 'error' ? 'text-[var(--danger)]' : 'text-[var(--muted)]'}`}>
                    {entry.status === 'queued' ? 'Queued' : entry.status === 'uploading' ? `${entry.progress}%` : entry.status === 'success' ? 'Uploaded' : 'Failed'}
                  </span>
                  {entry.status !== 'uploading' ? (
                    <button type="button" onClick={() => removeUpload(entry.id)} className="text-xs text-[var(--muted)] hover:text-[var(--foreground)]" aria-label={`Remove ${entry.file.name}`}>
                      Remove
                    </button>
                  ) : null}
                </div>
              </div>
              <div className="mt-2 h-2 w-full overflow-hidden rounded-full bg-[var(--border)]" aria-hidden="true">
                <div
                  className={`h-full rounded-full transition-all ${entry.status === 'error' ? 'bg-[var(--danger)]' : 'bg-[var(--accent)]'}`}
                  style={{ width: `${entry.status === 'success' ? 100 : entry.progress}%` }}
                />
              </div>
              {entry.error ? <p className="mt-2 text-xs" style={{ color: 'var(--danger)' }}>{entry.error}</p> : null}
            </li>
          ))}
        </ul>
      ) : null}

      <div className="mt-5">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-[var(--muted)]">Uploaded documents</h3>
          {loading ? <span className="text-xs text-[var(--muted)]">Loading…</span> : null}
        </div>

        {listError ? (
          <p className="mt-2 text-xs text-[var(--danger)]">{typeof listError === 'string' ? listError : listError.userMessage}</p>
        ) : null}

        {!loading && documents.length === 0 ? (
          <p className="mt-3 text-sm text-[var(--muted)]">No documents uploaded yet.</p>
        ) : null}

        {documents.length > 0 ? (
          <>
            <ul className="mt-3 divide-y divide-[var(--border)] rounded-md border border-[var(--border)]">
              {pageItems.map((doc) => (
                <li key={doc.id} className="flex flex-wrap items-center gap-3 px-3 py-3">
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium text-[var(--foreground)]">{doc.filename}</p>
                    <p className="mt-0.5 text-xs text-[var(--muted)]">
                      {formatDate(doc.createdAt)}{typeof doc.sizeBytes === 'number' ? ` · ${formatBytes(doc.sizeBytes)}` : ''}
                    </p>
                  </div>
                  <div className="flex items-center gap-3">
                    {doc.downloadUrl ? (
                      <a href={doc.downloadUrl} target="_blank" rel="noopener noreferrer" className="text-xs font-medium text-[var(--accent)] hover:underline">
                        Download
                      </a>
                    ) : null}
                    {deleteConfirmId === doc.id ? (
                      <span className="flex items-center gap-2">
                        <span className="text-xs text-[var(--muted)]">Delete this document?</span>
                        <button type="button" onClick={() => void onConfirmDelete(doc.id)} disabled={deletingId === doc.id} className="text-xs font-medium text-[var(--danger)] hover:underline disabled:opacity-50">
                          {deletingId === doc.id ? 'Deleting…' : 'Confirm'}
                        </button>
                        <button type="button" onClick={() => setDeleteConfirmId(null)} disabled={deletingId === doc.id} className="text-xs text-[var(--muted)] hover:underline disabled:opacity-50">
                          Cancel
                        </button>
                      </span>
                    ) : (
                      <button type="button" onClick={() => setDeleteConfirmId(doc.id)} className="text-[var(--muted)] hover:text-[var(--danger)]" aria-label={`Delete ${doc.filename}`} title="Delete document">
                        <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" fill="currentColor" className="h-4 w-4" aria-hidden="true">
                          <path fillRule="evenodd" d="M8.75 1A2.75 2.75 0 0 0 6 3.75v.443c-.795.077-1.584.176-2.365.298a.75.75 0 1 0 .23 1.482l.149-.022 1.005 11.36A2.75 2.75 0 0 0 7.758 19h4.484a2.75 2.75 0 0 0 2.739-2.508l1.005-11.36.149.022a.75.75 0 0 0 .23-1.482A41.03 41.03 0 0 0 14 4.193V3.75A2.75 2.75 0 0 0 11.25 1h-2.5ZM10 4c.84 0 1.673.025 2.5.075V3.75c0-.69-.56-1.25-1.25-1.25h-2.5c-.69 0-1.25.56-1.25 1.25v.325C8.327 4.025 9.16 4 10 4ZM8.58 7.72a.75.75 0 0 0-1.5.06l.3 7.5a.75.75 0 1 0 1.5-.06l-.3-7.5Zm4.34.06a.75.75 0 1 0-1.5-.06l-.3 7.5a.75.75 0 1 0 1.5.06l.3-7.5Z" clipRule="evenodd" />
                        </svg>
                      </button>
                    )}
                  </div>
                </li>
              ))}
            </ul>

            <div className="mt-3 flex items-center justify-between gap-2">
              <p className="text-xs text-[var(--muted)]">Page {safePage} of {totalPages}</p>
              <div className="flex items-center gap-2">
                <button type="button" onClick={() => setPage((p) => Math.max(1, p - 1))} disabled={safePage <= 1} className="rounded-md border border-[var(--border)] px-3 py-1.5 text-xs font-medium hover:bg-[var(--background)] disabled:opacity-50">
                  Prev
                </button>
                <button type="button" onClick={() => setPage((p) => Math.min(totalPages, p + 1))} disabled={safePage >= totalPages} className="rounded-md border border-[var(--border)] px-3 py-1.5 text-xs font-medium hover:bg-[var(--background)] disabled:opacity-50">
                  Next
                </button>
              </div>
            </div>
          </>
        ) : null}
      </div>
    </div>
  );
}
