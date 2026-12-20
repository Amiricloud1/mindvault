import React from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { PublishModal } from "./PublishModal.js";
import { publishFileResource, publishLinkResource } from "../api/resources.js";
import { MAX_FILE_SIZE_BYTES, createAbortError } from "../lib/fileUpload.js";

vi.mock("../api/resources.js", () => ({
  publishLinkResource: vi.fn(),
  publishFileResource: vi.fn(),
}));

describe("PublishModal", () => {
  const onClose = vi.fn();
  const onPublished = vi.fn();
  const apiKey = "test-api-key";

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("renders the publish form with required fields", () => {
    render(<PublishModal apiKey={apiKey} onClose={onClose} onPublished={onPublished} />);

    expect(screen.getByRole("dialog", { name: /publish a resource/i })).toHaveAttribute(
      "aria-modal",
      "true",
    );
    expect(screen.getByRole("heading", { name: /publish a resource/i })).toBeInTheDocument();
    expect(screen.getByLabelText(/title/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/price/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/external url/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^publish$/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /close/i })).toBeInTheDocument();
  });

  it("publishes a link resource on happy path", async () => {
    vi.mocked(publishLinkResource).mockResolvedValue({ id: "res-1" });
    const user = userEvent.setup();

    render(<PublishModal apiKey={apiKey} onClose={onClose} onPublished={onPublished} />);

    await user.type(screen.getByLabelText(/title/i), "My Dataset");
    await user.type(screen.getByLabelText(/price/i), "0.50");
    await user.type(screen.getByLabelText(/external url/i), "https://example.com/data.csv");
    await user.click(screen.getByRole("button", { name: /^publish$/i }));

    await waitFor(() => {
      expect(publishLinkResource).toHaveBeenCalledWith(
        {
          title: "My Dataset",
          description: undefined,
          price: "0.50",
          externalUrl: "https://example.com/data.csv",
        },
        apiKey,
      );
    });

    expect(screen.getByText(/published!/i)).toBeInTheDocument();
    expect(onPublished).toHaveBeenCalled();
  });

  it("shows error state when publish fails", async () => {
    vi.mocked(publishLinkResource).mockRejectedValue(new Error("API rate limited"));
    const user = userEvent.setup();

    render(<PublishModal apiKey={apiKey} onClose={onClose} onPublished={onPublished} />);

    await user.type(screen.getByLabelText(/title/i), "My Dataset");
    await user.type(screen.getByLabelText(/price/i), "0.50");
    await user.type(screen.getByLabelText(/external url/i), "https://example.com/data.csv");
    await user.click(screen.getByRole("button", { name: /^publish$/i }));

    await waitFor(() => {
      expect(screen.getByText(/api rate limited/i)).toBeInTheDocument();
    });
    expect(onPublished).not.toHaveBeenCalled();
  });

  it("closes when cancel is clicked", async () => {
    const user = userEvent.setup();
    render(<PublishModal apiKey={apiKey} onClose={onClose} onPublished={onPublished} />);

    await user.click(screen.getByRole("button", { name: /cancel/i }));
    expect(onClose).toHaveBeenCalled();
  });

  it("switches to file upload mode and shows the file input and dropzone", async () => {
    const user = userEvent.setup();

    render(<PublishModal apiKey={apiKey} onClose={onClose} onPublished={onPublished} />);

    expect(screen.getByLabelText(/external url/i)).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /file upload/i }));

    expect(document.querySelector('input[type="file"]')).toBeInTheDocument();
    expect(screen.getByTestId("file-dropzone")).toBeInTheDocument();
    expect(screen.queryByLabelText(/external url/i)).not.toBeInTheDocument();
  });

  it("shows an immediate inline validation error for oversized files without any network call", async () => {
    const user = userEvent.setup();
    render(<PublishModal apiKey={apiKey} onClose={onClose} onPublished={onPublished} />);

    await user.click(screen.getByRole("button", { name: /file upload/i }));

    const hugeFile = new File(["x"], "huge.pdf", { type: "application/pdf" });
    Object.defineProperty(hugeFile, "size", { value: MAX_FILE_SIZE_BYTES + 1024 });

    const dropzone = screen.getByTestId("file-dropzone");
    fireEvent.drop(dropzone, { dataTransfer: { files: [hugeFile] } });

    expect(await screen.findByRole("alert")).toHaveTextContent(/exceeds the maximum allowed size/i);
    expect(screen.getByRole("button", { name: /^publish$/i })).toBeDisabled();
    expect(publishFileResource).not.toHaveBeenCalled();
  });

  it("shows an immediate inline validation error for disallowed MIME types without any network call", async () => {
    const user = userEvent.setup();
    render(<PublishModal apiKey={apiKey} onClose={onClose} onPublished={onPublished} />);

    await user.click(screen.getByRole("button", { name: /file upload/i }));

    const exeFile = new File(["MZ"], "payload.exe", { type: "application/x-msdownload" });
    const dropzone = screen.getByTestId("file-dropzone");
    fireEvent.drop(dropzone, { dataTransfer: { files: [exeFile] } });

    expect(await screen.findByRole("alert")).toHaveTextContent(/unsupported file type/i);
    expect(screen.getByRole("button", { name: /^publish$/i })).toBeDisabled();
    expect(publishFileResource).not.toHaveBeenCalled();
  });

  it("computes and previews client-side SHA-256 digest on drag-and-drop before submission", async () => {
    const user = userEvent.setup();
    render(<PublishModal apiKey={apiKey} onClose={onClose} onPublished={onPublished} />);

    await user.click(screen.getByRole("button", { name: /file upload/i }));

    // SHA-256("hello") = 2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824
    const validFile = new File(["hello"], "notes.txt", { type: "text/plain" });
    fireEvent.drop(screen.getByTestId("file-dropzone"), {
      dataTransfer: { files: [validFile] },
    });

    const hashNode = await screen.findByTestId("file-sha256");
    expect(hashNode).toHaveTextContent(
      "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824",
    );
    expect(screen.getByText("notes.txt")).toBeInTheDocument();
  });

  it("updates upload progress bar smoothly and cancels an in-flight upload cleanly with resume support", async () => {
    let capturedOnProgress: ((p: { loaded: number; total: number; percent: number }) => void) | undefined;
    let capturedSignal: AbortSignal | undefined;
    let capturedIdempotencyKey: string | undefined;

    vi.mocked(publishFileResource).mockImplementation((_formData, _key, options: any) => {
      capturedOnProgress = options?.onProgress;
      capturedSignal = options?.signal;
      capturedIdempotencyKey = options?.idempotencyKey;
      return new Promise((_resolve, reject) => {
        options?.signal?.addEventListener("abort", () => {
          reject(createAbortError("Upload cancelled"));
        });
      });
    });

    const user = userEvent.setup();
    render(<PublishModal apiKey={apiKey} onClose={onClose} onPublished={onPublished} />);

    await user.click(screen.getByRole("button", { name: /file upload/i }));
    await user.type(screen.getByLabelText(/title/i), "Stellar Whitepaper");
    await user.type(screen.getByLabelText(/price/i), "2.50");

    const file = new File(["hello"], "whitepaper.txt", { type: "text/plain" });
    fireEvent.drop(screen.getByTestId("file-dropzone"), { dataTransfer: { files: [file] } });
    await screen.findByTestId("file-sha256");

    await user.click(screen.getByRole("button", { name: /^publish$/i }));

    // Progress bar appears and updates smoothly
    const progressBar = await screen.findByRole("progressbar", { name: /upload progress/i });
    expect(progressBar).toHaveAttribute("aria-valuenow", "0");

    capturedOnProgress?.({ loaded: 3, total: 5, percent: 60 });
    await waitFor(() => {
      expect(screen.getByRole("progressbar", { name: /upload progress/i })).toHaveAttribute(
        "aria-valuenow",
        "60",
      );
    });
    expect(screen.getByText(/uploading… 60%/i)).toBeInTheDocument();

    // Clicking Cancel upload aborts the signal and preserves form state for resume
    await user.click(screen.getByRole("button", { name: /cancel upload/i }));

    expect(capturedSignal?.aborted).toBe(true);
    expect(await screen.findByText(/upload cancelled/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /resume upload/i })).toBeInTheDocument();

    // Resuming reuses the same Idempotency-Key and succeeds
    const firstKey = capturedIdempotencyKey;
    vi.mocked(publishFileResource).mockResolvedValueOnce({ id: "res-99" });

    await user.click(screen.getByRole("button", { name: /resume upload/i }));

    await waitFor(() => {
      expect(screen.getByText(/published!/i)).toBeInTheDocument();
    });
    const secondCallOptions = vi.mocked(publishFileResource).mock.calls[1][2] as {
      idempotencyKey?: string;
    };
    expect(secondCallOptions.idempotencyKey).toBe(firstKey);
    expect(onPublished).toHaveBeenCalledTimes(1);
  });

  it("traps keyboard Tab focus inside PublishModal and restores focus on Escape", async () => {
    const user = userEvent.setup();

    const Trigger = () => {
      const [open, setOpen] = React.useState(false);
      return (
        <div>
          <button type="button" onClick={() => setOpen(true)}>
            Open Publish
          </button>
          <button type="button">Outside Action</button>
          {open && (
            <PublishModal
              apiKey={apiKey}
              onClose={() => setOpen(false)}
              onPublished={onPublished}
            />
          )}
        </div>
      );
    };

    render(<Trigger />);
    const trigger = screen.getByRole("button", { name: /open publish/i });
    const outside = screen.getByRole("button", { name: /outside action/i });
    await user.click(trigger);

    const dialog = screen.getByRole("dialog", { name: /publish a resource/i });
    expect(dialog).toHaveAttribute("aria-modal", "true");
    expect(dialog).toHaveAttribute("aria-labelledby");

    for (let i = 0; i < 12; i++) {
      await user.tab();
      expect(dialog.contains(document.activeElement)).toBe(true);
      expect(document.activeElement).not.toBe(outside);
    }

    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(document.activeElement).toBe(trigger);
  });
});
