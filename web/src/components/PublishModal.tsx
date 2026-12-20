import React, { useEffect, useId, useRef, useState } from "react";
import { publishLinkResource, publishFileResource } from "../api/resources.js";
import {
  ACCEPT_FILE_TYPES,
  DEFAULT_MAX_FILE_SIZE_MB,
  buildUploadIdempotencyKey,
  computeFileSha256,
  formatFileSize,
  isAbortError,
  validateUploadFile,
  type UploadProgressEvent,
} from "../lib/fileUpload.js";
import { ModalDialog } from "./ModalDialog.js";

interface Props {
  apiKey: string;
  onClose: () => void;
  onPublished: () => void;
}

type PublishType = "link" | "file";
type Step = "form" | "submitting" | "success" | "error";
type HashStatus = "idle" | "hashing" | "ready" | "error";

export function PublishModal({ apiKey, onClose, onPublished }: Props) {
  const [publishType, setPublishType] = useState<PublishType>("link");
  const [step, setStep] = useState<Step>("form");
  const [errorMsg, setErrorMsg] = useState("");

  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [price, setPrice] = useState("");
  const [externalUrl, setExternalUrl] = useState("");

  // File upload state (#373)
  const [file, setFile] = useState<File | null>(null);
  const [fileMime, setFileMime] = useState<string>("");
  const [fileError, setFileError] = useState<string>("");
  const [isDragging, setIsDragging] = useState(false);

  // Client-side SHA-256 preview state
  const [sha256, setSha256] = useState<string | null>(null);
  const [hashStatus, setHashStatus] = useState<HashStatus>("idle");
  const [hashProgress, setHashProgress] = useState(0);
  const [copiedHash, setCopiedHash] = useState(false);

  // Upload progress & resumable retry state
  const [uploadProgress, setUploadProgress] = useState<UploadProgressEvent>({
    loaded: 0,
    total: 0,
    percent: 0,
  });
  const [cancelledMsg, setCancelledMsg] = useState("");
  const [canResume, setCanResume] = useState(false);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const hashAbortRef = useRef<AbortController | null>(null);
  const uploadAbortRef = useRef<AbortController | null>(null);
  const idempotencyKeyRef = useRef<string | null>(null);
  const successTitleId = useId();

  // Abort any in-flight hashing or upload on unmount.
  useEffect(() => {
    return () => {
      hashAbortRef.current?.abort();
      uploadAbortRef.current?.abort();
    };
  }, []);

  function resetFileState() {
    hashAbortRef.current?.abort();
    setFile(null);
    setFileMime("");
    setFileError("");
    setSha256(null);
    setHashStatus("idle");
    setHashProgress(0);
    setCancelledMsg("");
    setCanResume(false);
    idempotencyKeyRef.current = null;
    if (fileInputRef.current) {
      fileInputRef.current.value = "";
    }
  }

  function handleSelectFile(selected: File | null) {
    hashAbortRef.current?.abort();
    setCancelledMsg("");
    setCanResume(false);
    setErrorMsg("");
    idempotencyKeyRef.current = null;

    if (!selected) {
      resetFileState();
      return;
    }

    const validation = validateUploadFile(selected);
    if (!validation.ok) {
      setFile(null);
      setFileMime("");
      setSha256(null);
      setHashStatus("idle");
      setHashProgress(0);
      setFileError(validation.error);
      return;
    }

    setFileError("");
    setFile(selected);
    setFileMime(validation.mimeType);
    setSha256(null);
    setHashStatus("hashing");
    setHashProgress(0);
    setCopiedHash(false);

    const controller = new AbortController();
    hashAbortRef.current = controller;

    computeFileSha256(selected, {
      signal: controller.signal,
      onProgress: (percent) => {
        if (!controller.signal.aborted) {
          setHashProgress(percent);
        }
      },
    })
      .then((digest) => {
        if (controller.signal.aborted) return;
        setSha256(digest);
        setHashStatus("ready");
      })
      .catch((err) => {
        if (controller.signal.aborted || isAbortError(err)) return;
        setHashStatus("error");
      });
  }

  function handleDragOver(e: React.DragEvent<HTMLDivElement>) {
    e.preventDefault();
    e.stopPropagation();
    if (!isDragging) setIsDragging(true);
  }

  function handleDragLeave(e: React.DragEvent<HTMLDivElement>) {
    e.preventDefault();
    e.stopPropagation();
    if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
    setIsDragging(false);
  }

  function handleDrop(e: React.DragEvent<HTMLDivElement>) {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(false);
    if (step === "submitting") return;
    const dropped = e.dataTransfer?.files?.[0] ?? null;
    if (dropped) {
      handleSelectFile(dropped);
    }
  }

  function handleCancelUpload() {
    uploadAbortRef.current?.abort();
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setErrorMsg("");
    setCancelledMsg("");

    if (publishType === "file") {
      if (fileError) return;
      if (!file) {
        setFileError("Please select a file to upload.");
        return;
      }
      const validation = validateUploadFile(file);
      if (!validation.ok) {
        setFileError(validation.error);
        return;
      }
    }

    setStep("submitting");

    try {
      if (publishType === "link") {
        await publishLinkResource(
          { title, description: description || undefined, price, externalUrl },
          apiKey,
        );
      } else {
        const selectedFile = file!;
        const formData = new FormData();
        formData.append("title", title);
        if (description) formData.append("description", description);
        formData.append("price", price);
        formData.append("file", selectedFile);

        const controller = new AbortController();
        uploadAbortRef.current = controller;
        idempotencyKeyRef.current ??= buildUploadIdempotencyKey(sha256, selectedFile, title, price);
        setUploadProgress({ loaded: 0, total: selectedFile.size, percent: 0 });

        await publishFileResource(formData, apiKey, {
          signal: controller.signal,
          idempotencyKey: idempotencyKeyRef.current,
          onProgress: (progress) => setUploadProgress(progress),
        });
      }
      idempotencyKeyRef.current = null;
      setCanResume(false);
      setStep("success");
      onPublished();
    } catch (err: any) {
      if (isAbortError(err)) {
        setStep("form");
        setCanResume(true);
        setCancelledMsg(
          "Upload cancelled. Your file and form details are preserved so you can resume anytime.",
        );
        return;
      }
      setErrorMsg(err?.message ?? "Publish failed");
      if (publishType === "file") {
        setCanResume(true);
      }
      setStep("error");
    } finally {
      uploadAbortRef.current = null;
    }
  }

  if (step === "success") {
    return (
      <ModalDialog
        title="Published!"
        titleId={successTitleId}
        hideHeader
        onClose={onClose}
        closeLabel="Close"
        maxWidthClassName="max-w-lg"
      >
        <div className="text-center">
          <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-full bg-green-100 dark:bg-green-900">
            <svg
              className="h-6 w-6 text-green-600 dark:text-green-400"
              fill="none"
              viewBox="0 0 24 24"
              stroke="currentColor"
              strokeWidth={2}
              aria-hidden="true"
            >
              <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
            </svg>
          </div>
          <h2
            id={successTitleId}
            className="text-lg font-semibold text-gray-900 dark:text-gray-100"
          >
            Published!
          </h2>
          <p className="mt-2 text-sm text-gray-500 dark:text-gray-400">
            Your resource has been submitted for verification. Once verified, you can register it
            on-chain.
          </p>
          <button
            type="button"
            onClick={onClose}
            className="mt-6 rounded-lg bg-indigo-600 px-6 py-2 text-sm font-medium text-white hover:bg-indigo-700"
          >
            Done
          </button>
        </div>
      </ModalDialog>
    );
  }

  const isUploading = step === "submitting";
  const submitDisabled = isUploading || (publishType === "file" && (!!fileError || !file));

  return (
    <ModalDialog
      title="Publish a Resource"
      onClose={onClose}
      preventClose={isUploading}
      closeLabel="Close"
      maxWidthClassName="max-w-lg"
    >
      {/* Type toggle */}
      <div className="mb-4 flex gap-2">
        <TypeButton
          active={publishType === "link"}
          disabled={isUploading}
          onClick={() => {
            setPublishType("link");
            setFileError("");
            setCancelledMsg("");
          }}
        >
          Link
        </TypeButton>
        <TypeButton
          active={publishType === "file"}
          disabled={isUploading}
          onClick={() => setPublishType("file")}
        >
          File Upload
        </TypeButton>
      </div>

      <form onSubmit={handleSubmit} className="space-y-4">
        <Field label="Title" required>
          <input
            type="text"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            disabled={isUploading}
            required
            className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm disabled:opacity-50 dark:border-gray-600 dark:bg-gray-700 dark:text-gray-100"
            placeholder="My Dataset"
          />
        </Field>

        <Field label="Description">
          <textarea
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            disabled={isUploading}
            rows={2}
            className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm disabled:opacity-50 dark:border-gray-600 dark:bg-gray-700 dark:text-gray-100"
            placeholder="Optional description"
          />
        </Field>

        <Field label="Price (USDC)" required>
          <input
            type="text"
            value={price}
            onChange={(e) => setPrice(e.target.value)}
            disabled={isUploading}
            required
            pattern="^\d+(\.\d+)?$"
            className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm disabled:opacity-50 dark:border-gray-600 dark:bg-gray-700 dark:text-gray-100"
            placeholder="0.50"
          />
        </Field>

        {publishType === "link" ? (
          <Field label="External URL" required>
            <input
              type="url"
              value={externalUrl}
              onChange={(e) => setExternalUrl(e.target.value)}
              disabled={isUploading}
              required
              className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm disabled:opacity-50 dark:border-gray-600 dark:bg-gray-700 dark:text-gray-100"
              placeholder="https://example.com/data.csv"
            />
          </Field>
        ) : (
          <div className="space-y-2">
            <span className="block text-sm font-medium text-gray-700 dark:text-gray-300">
              File <span className="text-red-500">*</span>
            </span>

            {/* Drag-and-drop file selection zone (#373) */}
            <div
              data-testid="file-dropzone"
              onDragEnter={handleDragOver}
              onDragOver={handleDragOver}
              onDragLeave={handleDragLeave}
              onDrop={handleDrop}
              className={`rounded-xl border-2 border-dashed p-4 text-center transition-colors ${
                isDragging
                  ? "border-indigo-500 bg-indigo-50 dark:border-indigo-400 dark:bg-indigo-950/40"
                  : fileError
                    ? "border-red-300 bg-red-50/50 dark:border-red-800 dark:bg-red-950/30"
                    : "border-gray-300 bg-gray-50 hover:border-indigo-400 dark:border-gray-600 dark:bg-gray-900/40 dark:hover:border-indigo-500"
              }`}
            >
              <input
                ref={fileInputRef}
                type="file"
                aria-label="Choose file to upload"
                accept={ACCEPT_FILE_TYPES}
                disabled={isUploading}
                onChange={(e) => handleSelectFile(e.target.files?.[0] ?? null)}
                className="sr-only"
              />

              <p className="text-sm text-gray-700 dark:text-gray-200">
                Drag &amp; drop a file here, or{" "}
                <button
                  type="button"
                  disabled={isUploading}
                  onClick={() => fileInputRef.current?.click()}
                  className="font-medium text-indigo-600 underline hover:text-indigo-700 disabled:opacity-50 dark:text-indigo-400"
                >
                  browse files
                </button>
              </p>
              <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">
                Max {DEFAULT_MAX_FILE_SIZE_MB} MB · PDF, PNG, JPEG, GIF, WebP, TXT, MD, JSON, ZIP,
                MP4, MP3
              </p>
            </div>

            {/* Instant client-side validation error */}
            {fileError && (
              <p
                role="alert"
                className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700 dark:border-red-900 dark:bg-red-950 dark:text-red-400"
              >
                {fileError}
              </p>
            )}

            {/* Selected file telemetry & SHA-256 preview */}
            {file && !fileError && (
              <div className="space-y-2 rounded-lg border border-gray-200 bg-gray-50 p-3 text-xs dark:border-gray-700 dark:bg-gray-900">
                <div className="flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <p className="truncate font-medium text-gray-900 dark:text-gray-100">
                      {file.name}
                    </p>
                    <p className="text-gray-500 dark:text-gray-400">
                      {formatFileSize(file.size)} · {fileMime}
                    </p>
                  </div>
                  {!isUploading && (
                    <button
                      type="button"
                      onClick={resetFileState}
                      className="shrink-0 rounded px-2 py-1 text-xs font-medium text-gray-500 hover:bg-gray-200 hover:text-gray-700 dark:text-gray-400 dark:hover:bg-gray-700 dark:hover:text-gray-200"
                    >
                      Remove
                    </button>
                  )}
                </div>

                {/* SHA-256 integrity preview */}
                <div className="border-t border-gray-200 pt-2 dark:border-gray-700">
                  {hashStatus === "hashing" && (
                    <p
                      role="status"
                      className="flex items-center gap-2 text-indigo-600 dark:text-indigo-400"
                    >
                      <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-indigo-600 border-t-transparent" />
                      Computing SHA-256… ({hashProgress}%)
                    </p>
                  )}

                  {hashStatus === "ready" && sha256 && (
                    <div className="space-y-1">
                      <div className="flex items-center justify-between">
                        <span className="font-medium text-gray-700 dark:text-gray-300">
                          SHA-256 Preview
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            navigator.clipboard?.writeText(sha256);
                            setCopiedHash(true);
                          }}
                          className="text-indigo-600 hover:underline dark:text-indigo-400"
                        >
                          {copiedHash ? "Copied" : "Copy hash"}
                        </button>
                      </div>
                      <code
                        data-testid="file-sha256"
                        className="block break-all rounded bg-white p-1.5 font-mono text-[11px] text-gray-800 dark:bg-gray-800 dark:text-gray-200"
                      >
                        {sha256}
                      </code>
                      <p className="text-[11px] text-gray-500 dark:text-gray-400">
                        Matches the content hash registered on-chain.
                      </p>
                    </div>
                  )}

                  {hashStatus === "error" && (
                    <p className="text-gray-500 dark:text-gray-400">
                      SHA-256 preview unavailable in this browser context.
                    </p>
                  )}
                </div>
              </div>
            )}

            {/* Real-time upload progress bar + Cancel upload button */}
            {isUploading && (
              <div className="space-y-2 rounded-lg border border-indigo-200 bg-indigo-50/70 p-3 dark:border-indigo-900 dark:bg-indigo-950/40">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-medium text-indigo-700 dark:text-indigo-300">
                    Uploading… {uploadProgress.percent}%
                  </span>
                  <span className="text-gray-600 dark:text-gray-400">
                    {formatFileSize(uploadProgress.loaded)} / {formatFileSize(uploadProgress.total)}
                  </span>
                </div>
                <div
                  role="progressbar"
                  aria-label="Upload progress"
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={uploadProgress.percent}
                  className="h-2 w-full overflow-hidden rounded-full bg-indigo-100 dark:bg-indigo-900"
                >
                  <div
                    className="h-full rounded-full bg-indigo-600 transition-all duration-150 dark:bg-indigo-400"
                    style={{ width: `${uploadProgress.percent}%` }}
                  />
                </div>
              </div>
            )}
          </div>
        )}

        {cancelledMsg && (
          <div
            role="status"
            className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-300"
          >
            {cancelledMsg}
          </div>
        )}

        {step === "error" && (
          <div
            role="alert"
            className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700 dark:border-red-900 dark:bg-red-950 dark:text-red-400"
          >
            {errorMsg}{" "}
            <button
              type="button"
              onClick={() => setStep("form")}
              className="font-medium underline hover:no-underline"
            >
              Try again
            </button>
          </div>
        )}

        <div className="flex justify-end gap-2 pt-2">
          {isUploading && publishType === "file" ? (
            <button
              type="button"
              onClick={handleCancelUpload}
              className="rounded-lg border border-red-300 px-4 py-2 text-sm font-medium text-red-700 hover:bg-red-50 dark:border-red-800 dark:text-red-400 dark:hover:bg-red-950"
            >
              Cancel upload
            </button>
          ) : (
            <button
              type="button"
              onClick={onClose}
              disabled={isUploading}
              className="rounded-lg border border-gray-300 px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50 dark:border-gray-600 dark:text-gray-300 dark:hover:bg-gray-700"
            >
              Cancel
            </button>
          )}
          <button
            type="submit"
            disabled={submitDisabled}
            className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {isUploading
              ? "Publishing..."
              : canResume && publishType === "file"
                ? "Resume upload"
                : "Publish"}
          </button>
        </div>
      </form>
    </ModalDialog>
  );
}

function TypeButton({
  active,
  disabled,
  onClick,
  children,
}: {
  active: boolean;
  disabled?: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className={`rounded-lg px-4 py-1.5 text-sm font-medium transition-colors disabled:opacity-50 ${
        active
          ? "bg-indigo-600 text-white"
          : "bg-gray-100 text-gray-700 hover:bg-gray-200 dark:bg-gray-700 dark:text-gray-200 dark:hover:bg-gray-600"
      }`}
    >
      {children}
    </button>
  );
}

function Field({
  label,
  required,
  children,
}: {
  label: string;
  required?: boolean;
  children: React.ReactNode;
}) {
  return (
    <label className="block">
      <span className="mb-1 block text-sm font-medium text-gray-700 dark:text-gray-300">
        {label}
        {required && <span className="text-red-500"> *</span>}
      </span>
      {children}
    </label>
  );
}
