/// <reference path="../types/freighter.d.ts" />
import React, { useState, useEffect, useRef } from "react";
import { prepareRegisterTx, submitRegisterTx, RegistrationError } from "../api/resources.js";
import { ModalDialog } from "./ModalDialog.js";
import { getActiveWalletAdapter, type WalletAdapter } from "../lib/walletAdapter.js";
import { maskApiKey, copySecretWithAutoClear } from "../lib/apiKeyStorage.js";

interface RegisterModalProps {
  resourceId: string;
  apiKey: string;
  /** Newly generated publisher API key, if issued during registration (#378). */
  generatedApiKey?: string;
  walletAdapter?: WalletAdapter | null;
  onClose: () => void;
  onConfirmed: (txHash: string) => void;
}

type RegistrationState = "preparing" | "signing" | "submitting" | "success" | "failed";

export function RegisterModal({
  resourceId,
  apiKey,
  generatedApiKey,
  walletAdapter,
  onClose,
  onConfirmed,
}: RegisterModalProps) {
  const [state, setState] = useState<RegistrationState>("preparing");
  const [error, setError] = useState<string>("");
  const [nextSteps, setNextSteps] = useState<string[]>([]);
  const [failedTxHash, setFailedTxHash] = useState<string>("");
  const [txHash, setTxHash] = useState<string>("");
  const [unsignedXdr, setUnsignedXdr] = useState<string>("");
  const [networkPassphrase, setNetworkPassphrase] = useState<string>("");
  const [keyRevealed, setKeyRevealed] = useState(false);
  const [keyCopied, setKeyCopied] = useState(false);
  const cancelClipboardClearRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    return () => {
      cancelClipboardClearRef.current?.();
    };
  }, []);

  async function handleCopyGeneratedKey() {
    if (!generatedApiKey) return;
    cancelClipboardClearRef.current?.();
    cancelClipboardClearRef.current = await copySecretWithAutoClear(generatedApiKey, 30_000);
    setKeyCopied(true);
  }

  React.useEffect(() => {
    prepareTransaction();
  }, []);

  async function prepareTransaction() {
    try {
      setState("preparing");
      setError("");
      setNextSteps([]);
      setFailedTxHash("");
      const result = await prepareRegisterTx(resourceId, apiKey);
      setUnsignedXdr(result.unsignedXdr);
      setNetworkPassphrase(result.networkPassphrase);
      setState("signing");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to prepare transaction");
      setState("failed");
    }
  }

  async function signAndSubmit() {
    try {
      setState("submitting");

      const activeAdapter = walletAdapter ?? getActiveWalletAdapter();
      let signedXdr: string;

      if (activeAdapter) {
        const signed = await activeAdapter.signTransaction(unsignedXdr, {
          networkPassphrase,
        });
        signedXdr = signed.signedTxXdr;
      } else {
        // Legacy fallback when RegisterModal is used without a connected adapter
        if (!window.freighterApi) {
          throw new Error("Freighter wallet not found. Please install Freighter extension.");
        }
        const signed = await window.freighterApi.signTransaction(unsignedXdr, {
          networkPassphrase,
        });
        signedXdr = typeof signed === "string" ? signed : signed.signedTxXdr;
      }

      // Submit the signed transaction
      const result = await submitRegisterTx(resourceId, signedXdr, apiKey);
      setTxHash(result.txHash);
      setState("success");
      onConfirmed(result.txHash);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to sign or submit transaction");
      if (err instanceof RegistrationError) {
        setNextSteps(err.nextSteps ?? []);
        setFailedTxHash(err.txHash ?? "");
      }
      setState("failed");
    }
  }

  function getExplorerUrl(hash: string): string {
    const isTestnet = networkPassphrase.includes("Test");
    const baseUrl = isTestnet
      ? "https://stellar.expert/explorer/testnet"
      : "https://stellar.expert/explorer/public";
    return `${baseUrl}/tx/${hash}`;
  }

  return (
    <ModalDialog
      title="Register on Blockchain"
      onClose={onClose}
      preventClose={state === "submitting"}
      closeLabel="Close dialog"
      maxWidthClassName="max-w-md"
    >
      <div className="mb-6">
        {state === "preparing" && (
          <div role="status" aria-busy="true" className="flex items-center gap-3">
            <div className="h-5 w-5 animate-spin rounded-full border-2 border-indigo-600 border-t-transparent" />
            <span className="text-sm text-gray-600 dark:text-gray-300">
              Preparing transaction...
            </span>
          </div>
        )}

        {state === "signing" && (
          <div className="space-y-4">
            <div className="flex items-center gap-3">
              <div className="flex h-8 w-8 items-center justify-center rounded-full bg-indigo-100 dark:bg-indigo-900/50">
                <span className="text-sm font-medium text-indigo-600 dark:text-indigo-300">1</span>
              </div>
              <span className="text-sm text-gray-900 dark:text-gray-100">
                Ready to sign transaction
              </span>
            </div>
            <p className="text-sm text-gray-600 dark:text-gray-300">
              Click "Sign & Submit" to open your Freighter wallet and sign the registration
              transaction.
            </p>
          </div>
        )}

        {state === "submitting" && (
          <div role="status" aria-busy="true" className="space-y-4">
            <div className="flex items-center gap-3">
              <div className="h-5 w-5 animate-spin rounded-full border-2 border-indigo-600 border-t-transparent" />
              <span className="text-sm text-gray-600 dark:text-gray-300">
                Submitting to blockchain...
              </span>
            </div>
            <p className="text-sm text-gray-500 dark:text-gray-400">
              This may take up to 30 seconds. Please wait...
            </p>
          </div>
        )}

        {state === "success" && (
          <div className="space-y-4">
            <div className="flex items-center gap-3">
              <div className="flex h-8 w-8 items-center justify-center rounded-full bg-green-100 dark:bg-green-900/50">
                <span className="text-green-600 dark:text-green-400">✓</span>
              </div>
              <span className="text-sm font-medium text-green-900 dark:text-green-300">
                Registration successful!
              </span>
            </div>
            <p className="text-sm text-gray-600 dark:text-gray-300">
              Your resource has been registered on the Stellar blockchain.
            </p>
            {generatedApiKey && (
              <div className="space-y-2 rounded-lg border border-amber-200 bg-amber-50 p-3 dark:border-amber-800 dark:bg-amber-950/60">
                <p className="text-xs font-medium text-amber-900 dark:text-amber-200">
                  Generated API Key (masked by default — store securely; never saved to localStorage)
                </p>
                <div className="flex items-center gap-2">
                  <code
                    data-testid="generated-api-key"
                    className="flex-1 truncate rounded bg-white px-2 py-1 font-mono text-xs text-gray-900 dark:bg-gray-900 dark:text-gray-100"
                  >
                    {keyRevealed ? generatedApiKey : maskApiKey(generatedApiKey)}
                  </code>
                  <button
                    type="button"
                    onClick={() => setKeyRevealed((prev) => !prev)}
                    aria-label={keyRevealed ? "Hide generated API key" : "Reveal generated API key"}
                    className="rounded border border-amber-300 bg-white px-2 py-1 text-xs font-medium text-amber-900 hover:bg-amber-100 dark:border-amber-700 dark:bg-gray-800 dark:text-amber-200"
                  >
                    {keyRevealed ? "Hide" : "Reveal"}
                  </button>
                  <button
                    type="button"
                    onClick={handleCopyGeneratedKey}
                    aria-label="Copy generated API key"
                    className="rounded border border-amber-300 bg-white px-2 py-1 text-xs font-medium text-amber-900 hover:bg-amber-100 dark:border-amber-700 dark:bg-gray-800 dark:text-amber-200"
                  >
                    Copy
                  </button>
                </div>
                {keyCopied && (
                  <p role="status" className="text-xs text-green-700 dark:text-green-400">
                    Copied — clipboard will auto-clear in 30 seconds.
                  </p>
                )}
              </div>
            )}
            {txHash && (
              <a
                href={getExplorerUrl(txHash)}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-2 rounded-lg bg-indigo-50 px-3 py-2 text-sm font-medium text-indigo-700 hover:bg-indigo-100 dark:bg-indigo-900/40 dark:text-indigo-300"
              >
                View on Stellar Explorer
                <svg
                  className="h-4 w-4"
                  fill="none"
                  stroke="currentColor"
                  viewBox="0 0 24 24"
                  aria-hidden="true"
                >
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeWidth={2}
                    d="M10 6H6a2 2 0 00-2 2v10a2 2 0 002 2h10a2 2 0 002-2v-4M14 4h6m0 0v6m0-6L10 14"
                  />
                </svg>
              </a>
            )}
          </div>
        )}

        {state === "failed" && (
          <div role="alert" className="space-y-4">
            <div className="flex items-center gap-3">
              <div className="flex h-8 w-8 items-center justify-center rounded-full bg-red-100 dark:bg-red-900/50">
                <span className="text-red-600 dark:text-red-400">✕</span>
              </div>
              <span className="text-sm font-medium text-red-900 dark:text-red-300">
                Registration failed
              </span>
            </div>
            <p className="text-sm text-red-600 dark:text-red-400">{error}</p>

            {nextSteps.length > 0 && (
              <div className="rounded-lg bg-amber-50 p-3 dark:bg-amber-950">
                <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-amber-800 dark:text-amber-300">
                  What to do next
                </p>
                <ul className="list-disc space-y-1 pl-5 text-sm text-amber-900 dark:text-amber-200">
                  {nextSteps.map((step, i) => (
                    <li key={i}>{step}</li>
                  ))}
                </ul>
              </div>
            )}

            {failedTxHash && (
              <a
                href={getExplorerUrl(failedTxHash)}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-2 rounded-lg bg-indigo-50 px-3 py-2 text-sm font-medium text-indigo-700 hover:bg-indigo-100 dark:bg-indigo-900/40 dark:text-indigo-300"
              >
                Check transaction status on Stellar Explorer
                <svg
                  className="h-4 w-4"
                  fill="none"
                  stroke="currentColor"
                  viewBox="0 0 24 24"
                  aria-hidden="true"
                >
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeWidth={2}
                    d="M10 6H6a2 2 0 00-2 2v10a2 2 0 002 2h10a2 2 0 002-2v-4M14 4h6m0 0v6m0-6L10 14"
                  />
                </svg>
              </a>
            )}
          </div>
        )}
      </div>

      <div className="flex gap-3">
        {state === "signing" && (
          <button
            type="button"
            onClick={signAndSubmit}
            className="flex-1 rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-700"
          >
            Sign & Submit
          </button>
        )}

        {state === "failed" && (
          <button
            type="button"
            onClick={prepareTransaction}
            className="flex-1 rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-700"
          >
            Try Again
          </button>
        )}

        <button
          type="button"
          onClick={onClose}
          disabled={state === "submitting"}
          className="flex-1 rounded-lg border border-gray-300 px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:cursor-not-allowed disabled:opacity-50 dark:border-gray-600 dark:text-gray-300 dark:hover:bg-gray-700"
        >
          {state === "success" ? "Close" : "Cancel"}
        </button>
      </div>
    </ModalDialog>
  );
}
