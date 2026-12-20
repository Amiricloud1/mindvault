import { describe, it, expect, vi, afterEach } from "vitest";
import {
  MAX_FILE_SIZE_BYTES,
  computeFileSha256,
  formatFileSize,
  isAbortError,
  uploadFormDataWithProgress,
  validateUploadFile,
} from "./fileUpload.js";

describe("validateUploadFile", () => {
  it("accepts allowed MIME types within the size limit", () => {
    const file = new File(["hello world"], "notes.txt", { type: "text/plain" });
    expect(validateUploadFile(file)).toEqual({ ok: true, mimeType: "text/plain" });
  });

  it("normalizes common MIME aliases and infers markdown from extension", () => {
    const jpg = new File([new Uint8Array([0xff, 0xd8, 0xff])], "photo.jpg", { type: "image/jpg" });
    expect(validateUploadFile(jpg)).toEqual({ ok: true, mimeType: "image/jpeg" });

    const md = new File(["# Heading"], "readme.md", { type: "" });
    expect(validateUploadFile(md)).toEqual({ ok: true, mimeType: "text/markdown" });
  });

  it("rejects empty files", () => {
    const empty = new File([], "empty.txt", { type: "text/plain" });
    const res = validateUploadFile(empty);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.code).toBe("empty");
  });

  it("rejects files exceeding the 50 MB server limit", () => {
    const file = new File(["x"], "huge.pdf", { type: "application/pdf" });
    Object.defineProperty(file, "size", { value: MAX_FILE_SIZE_BYTES + 1 });

    const res = validateUploadFile(file);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.code).toBe("too_large");
      expect(res.error).toMatch(/50 MB/i);
    }
  });

  it("rejects disallowed MIME types immediately", () => {
    const exe = new File(["MZ"], "malware.exe", { type: "application/x-msdownload" });
    const res = validateUploadFile(exe);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.code).toBe("unsupported_type");
      expect(res.error).toMatch(/unsupported file type/i);
    }
  });
});

describe("computeFileSha256", () => {
  it("computes the exact SHA-256 hex digest for file contents", async () => {
    // SHA-256("hello") = 2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824
    const file = new File(["hello"], "hello.txt", { type: "text/plain" });
    const progressValues: number[] = [];

    const hash = await computeFileSha256(file, {
      chunkSize: 2,
      onProgress: (p) => progressValues.push(p),
    });

    expect(hash).toBe("2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824");
    expect(progressValues[progressValues.length - 1]).toBe(100);
  });

  it("aborts cleanly when AbortSignal is already aborted", async () => {
    const controller = new AbortController();
    controller.abort();
    const file = new File(["hello"], "hello.txt", { type: "text/plain" });

    const err = await computeFileSha256(file, { signal: controller.signal }).catch((e) => e);
    expect(isAbortError(err)).toBe(true);
  });
});

describe("uploadFormDataWithProgress", () => {
  const OriginalXHR = globalThis.XMLHttpRequest;

  afterEach(() => {
    globalThis.XMLHttpRequest = OriginalXHR;
  });

  it("reports upload progress and resolves parsed JSON response", async () => {
    const listeners: Record<string, ((ev?: any) => void)[]> = {};
    const uploadListeners: Record<string, ((ev?: any) => void)[]> = {};
    const headers: Record<string, string> = {};

    class MockXHR {
      status = 201;
      responseText = JSON.stringify({ id: "res-42" });
      upload = {
        addEventListener: (event: string, cb: (ev?: any) => void) => {
          uploadListeners[event] = [...(uploadListeners[event] ?? []), cb];
        },
      };
      open = vi.fn();
      setRequestHeader = vi.fn((k: string, v: string) => {
        headers[k] = v;
      });
      addEventListener = (event: string, cb: (ev?: any) => void) => {
        listeners[event] = [...(listeners[event] ?? []), cb];
      };
      send = vi.fn(() => {
        uploadListeners["progress"]?.forEach((cb) =>
          cb({ lengthComputable: true, loaded: 50, total: 100 }),
        );
        listeners["load"]?.forEach((cb) => cb());
      });
      abort = vi.fn(() => {
        listeners["abort"]?.forEach((cb) => cb());
      });
    }

    globalThis.XMLHttpRequest = MockXHR as unknown as typeof XMLHttpRequest;

    const progressEvents: number[] = [];
    const formData = new FormData();
    const res = await uploadFormDataWithProgress("/resources", formData, {
      apiKey: "secret-key",
      idempotencyKey: "idem-123",
      onProgress: (ev) => progressEvents.push(ev.percent),
    });

    expect(res).toEqual({ id: "res-42" });
    expect(headers["x-api-key"]).toBe("secret-key");
    expect(headers["Idempotency-Key"]).toBe("idem-123");
    expect(progressEvents).toEqual([50, 100]);
  });

  it("aborts the in-flight XHR when AbortSignal triggers", async () => {
    const listeners: Record<string, ((ev?: any) => void)[]> = {};
    const abortSpy = vi.fn(() => {
      listeners["abort"]?.forEach((cb) => cb());
    });

    class MockXHR {
      status = 0;
      responseText = "";
      upload = { addEventListener: vi.fn() };
      open = vi.fn();
      setRequestHeader = vi.fn();
      addEventListener = (event: string, cb: (ev?: any) => void) => {
        listeners[event] = [...(listeners[event] ?? []), cb];
      };
      send = vi.fn();
      abort = abortSpy;
    }

    globalThis.XMLHttpRequest = MockXHR as unknown as typeof XMLHttpRequest;

    const controller = new AbortController();
    const promise = uploadFormDataWithProgress("/resources", new FormData(), {
      apiKey: "secret-key",
      signal: controller.signal,
    });

    controller.abort();
    const err = await promise.catch((e) => e);
    expect(abortSpy).toHaveBeenCalledTimes(1);
    expect(isAbortError(err)).toBe(true);
  });
});

describe("formatFileSize", () => {
  it("formats byte sizes cleanly", () => {
    expect(formatFileSize(512)).toBe("512 B");
    expect(formatFileSize(2048)).toBe("2.0 KB");
    expect(formatFileSize(5 * 1024 * 1024)).toBe("5.00 MB");
  });
});
