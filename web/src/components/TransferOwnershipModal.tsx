import React, { useEffect, useRef, useState } from "react";
import { useTransferOwnership } from "../hooks/useTransferOwnership.js";
import { ModalDialog } from "./ModalDialog.js";
import { ExplorerLink } from "./ExplorerLink.js";

interface Props {
  resourceId: string;
  apiKey: string;
  onClose: () => void;
  onConfirmed: (newCreator: string) => void;
}

const STATUS_LABELS: Record<string, string> = {
  idle: "",
  preparing: "Building transaction…",
  signing: "Waiting for wallet signature…",
  submitting: "Submitting to Stellar…",
  confirmed: "Ownership transferred!",
  error: "",
};

export function TransferOwnershipModal({ resourceId, apiKey, onClose, onConfirmed }: Props) {
  const [newCreator, setNewCreator] = useState("");
  const { status, newOwner, error, networkWarning, txHash, transferOwnership } =
    useTransferOwnership(resourceId, apiKey);
  const confirmedRef = useRef(false);

  const busy = ["preparing", "signing", "submitting"].includes(status);

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    transferOwnership(newCreator.trim());
  }

  useEffect(() => {
    if (status === "confirmed" && newOwner && !confirmedRef.current) {
      confirmedRef.current = true;
      onConfirmed(newOwner);
    }
  }, [status, newOwner, onConfirmed]);

  return (
    <ModalDialog
      title="Transfer Ownership"
      onClose={onClose}
      preventClose={busy}
      closeLabel="Close dialog"
      maxWidthClassName="max-w-sm"
    >
      <form onSubmit={handleSubmit} className="space-y-4">
        <div>
          <label
            htmlFor="new-creator"
            className="block text-sm font-medium text-gray-700 dark:text-gray-300"
          >
            New owner address (Stellar public key)
          </label>
          <input
            id="new-creator"
            type="text"
            placeholder="G…"
            value={newCreator}
            onChange={(e) => setNewCreator(e.target.value)}
            disabled={busy}
            className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2 font-mono text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500 disabled:opacity-50 dark:border-gray-600 dark:bg-gray-700 dark:text-gray-100"
            required
          />
        </div>

        {STATUS_LABELS[status] && (
          <p role="status" className="text-sm text-indigo-600 dark:text-indigo-400">
            {STATUS_LABELS[status]}
          </p>
        )}

        {networkWarning && (
          <p className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800 dark:bg-amber-950 dark:text-amber-300">
            ⚠️ {networkWarning}
          </p>
        )}

        {error && (
          <p role="alert" className="text-sm text-red-600 dark:text-red-400">
            {error}
          </p>
        )}

        {status === "confirmed" && newOwner && (
          <p className="break-all text-sm font-medium text-green-600 dark:text-green-400">
            Ownership transferred to {newOwner}.
            {txHash && (
              <>
                {" "}
                <ExplorerLink type="tx" value={txHash}>
                  View transaction
                </ExplorerLink>
              </>
            )}
          </p>
        )}

        <div className="flex justify-end gap-2 pt-2">
          <button
            type="button"
            onClick={onClose}
            disabled={busy}
            className="rounded-lg px-4 py-2 text-sm text-gray-600 hover:bg-gray-100 disabled:opacity-50 dark:text-gray-300 dark:hover:bg-gray-700"
          >
            {status === "confirmed" ? "Close" : "Cancel"}
          </button>
          {status !== "confirmed" && (
            <button
              type="submit"
              disabled={busy || !newCreator.trim()}
              className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {busy ? "Working…" : "Transfer"}
            </button>
          )}
        </div>
      </form>
    </ModalDialog>
  );
}
