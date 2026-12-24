import React, { useEffect, useRef, useState } from "react";
import { useEditPrice } from "../hooks/useEditPrice.js";
import { ModalDialog } from "./ModalDialog.js";
import { ExplorerLink } from "./ExplorerLink.js";

interface Props {
  resourceId: string;
  currentPrice: string;
  apiKey: string;
  onClose: () => void;
  onConfirmed: (price: string) => void;
}

const STATUS_LABELS: Record<string, string> = {
  idle: "",
  preparing: "Building transaction…",
  signing: "Waiting for wallet signature…",
  submitting: "Submitting to Stellar…",
  confirmed: "Price updated!",
  error: "",
};

export function EditPriceModal({ resourceId, currentPrice, apiKey, onClose, onConfirmed }: Props) {
  const [price, setPrice] = useState(currentPrice);
  const { status, newPrice, error, networkWarning, txHash, editPrice } = useEditPrice(
    resourceId,
    apiKey,
  );
  const confirmedRef = useRef(false);

  const busy = ["preparing", "signing", "submitting"].includes(status);

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    editPrice(price);
  }

  useEffect(() => {
    if (status === "confirmed" && newPrice && !confirmedRef.current) {
      confirmedRef.current = true;
      onConfirmed(newPrice);
    }
  }, [status, newPrice, onConfirmed]);

  return (
    <ModalDialog
      title="Edit Price"
      onClose={onClose}
      preventClose={busy}
      closeLabel="Close dialog"
      maxWidthClassName="max-w-sm"
    >
      <form onSubmit={handleSubmit} className="space-y-4">
        <div>
          <label
            htmlFor="price"
            className="block text-sm font-medium text-gray-700 dark:text-gray-300"
          >
            New price (USDC)
          </label>
          <input
            id="price"
            type="number"
            min="0.01"
            step="0.01"
            value={price}
            onChange={(e) => setPrice(e.target.value)}
            disabled={busy}
            className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500 disabled:opacity-50 dark:border-gray-600 dark:bg-gray-700 dark:text-gray-100"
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

        {status === "confirmed" && (
          <p className="text-sm font-medium text-green-600 dark:text-green-400">
            Price updated to {newPrice} USDC on-chain and in the database.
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
              disabled={busy}
              className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {busy ? "Working…" : "Update Price"}
            </button>
          )}
        </div>
      </form>
    </ModalDialog>
  );
}
