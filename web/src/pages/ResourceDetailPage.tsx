import React from "react";
import { fetchResourceMeta, type ResourceMeta } from "../api/resources.js";
import { ErrorBanner } from "../components/ErrorBanner.js";
import { ExplorerLink } from "../components/ExplorerLink.js";
import { useAsync } from "../hooks/useAsync.js";
import type { CatalogResource } from "../types/resource.js";

export interface ResourceDetailPageProps {
  resourceId: string;
  onBack: () => void;
  onBuy: (resource: CatalogResource) => void;
  onCopyUrl: (url: string) => void;
}

function metaToCatalogResource(meta: ResourceMeta): CatalogResource {
  return {
    id: meta.id,
    title: meta.title,
    description: meta.description,
    price: meta.price,
    resourceType: meta.resourceType,
    publisherName: meta.publisherName,
    walletAddress: meta.publisherWallet,
    verificationStatus: meta.verificationStatus,
    onchainStatus: meta.onchainStatus,
    onchainTxHash: meta.onchainTxHash ?? undefined,
    listed: true,
    accessUrl: meta.accessUrl,
  };
}

export default function ResourceDetailPage({
  resourceId,
  onBack,
  onBuy,
  onCopyUrl,
}: ResourceDetailPageProps) {
  const { status, data, error, retry } = useAsync(
    (signal) => fetchResourceMeta(resourceId, signal),
    [resourceId],
  );

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <div className="flex items-center justify-between gap-4">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex items-center gap-1.5 rounded-lg border border-gray-200 bg-white px-3 py-1.5 text-sm font-medium text-gray-700 hover:bg-gray-100 dark:border-gray-700 dark:bg-gray-800 dark:text-gray-200 dark:hover:bg-gray-700"
        >
          ← Back to Catalog
        </button>
        <button
          type="button"
          onClick={() => onCopyUrl(window.location.href)}
          className="rounded-lg border border-gray-200 bg-white px-3 py-1.5 text-sm font-medium text-gray-700 hover:bg-gray-100 dark:border-gray-700 dark:bg-gray-800 dark:text-gray-200 dark:hover:bg-gray-700"
        >
          Share link
        </button>
      </div>

      {(status === "idle" || status === "loading") && (
        <div
          role="status"
          aria-busy="true"
          className="space-y-4 rounded-xl border border-gray-200 bg-white p-6 shadow-sm dark:border-gray-700 dark:bg-gray-800"
        >
          <div className="h-6 w-2/3 animate-pulse rounded bg-gray-200 dark:bg-gray-700" />
          <div className="h-4 w-1/3 animate-pulse rounded bg-gray-200 dark:bg-gray-700" />
          <div className="h-24 w-full animate-pulse rounded bg-gray-200 dark:bg-gray-700" />
          <span className="sr-only">Loading resource details…</span>
        </div>
      )}

      {status === "error" && (
        <ErrorBanner message={error ?? "Failed to load resource details."} onRetry={retry} />
      )}

      {status === "success" && data && (
        <article className="space-y-6 rounded-xl border border-gray-200 bg-white p-6 shadow-sm dark:border-gray-700 dark:bg-gray-800">
          {data.thumbnailUrl && (
            <img
              src={data.thumbnailUrl}
              alt={`${data.title} thumbnail`}
              className="max-h-64 w-full rounded-lg object-cover"
            />
          )}

          <div className="flex flex-wrap items-start justify-between gap-4">
            <div>
              <h2 className="text-2xl font-bold text-gray-900 dark:text-gray-100">{data.title}</h2>
              {data.publisherName && (
                <p className="mt-1 text-sm text-gray-500 dark:text-gray-400">
                  by {data.publisherName}
                </p>
              )}
            </div>
            <span className="rounded-xl bg-indigo-50 px-4 py-2 text-lg font-semibold text-indigo-700 dark:bg-indigo-950 dark:text-indigo-300">
              {data.price} USDC
            </span>
          </div>

          <div className="flex flex-wrap gap-2">
            <span className="rounded-full bg-green-100 px-2.5 py-0.5 text-xs font-medium text-green-700 dark:bg-green-900/50 dark:text-green-300">
              {data.verificationStatus}
            </span>
            <span className="rounded-full bg-indigo-100 px-2.5 py-0.5 text-xs font-medium text-indigo-700 dark:bg-indigo-900/50 dark:text-indigo-300">
              {data.onchainStatus === "none" ? "not on-chain" : data.onchainStatus}
            </span>
            <span className="rounded-full bg-gray-100 px-2.5 py-0.5 text-xs font-medium text-gray-700 dark:bg-gray-700 dark:text-gray-200">
              {data.resourceType}
            </span>
            {data.mimeType && (
              <span className="rounded-full bg-gray-100 px-2.5 py-0.5 text-xs font-mono text-gray-600 dark:bg-gray-700 dark:text-gray-300">
                {data.mimeType}
              </span>
            )}
          </div>

          <div>
            <h3 className="text-sm font-medium text-gray-700 dark:text-gray-300">Description</h3>
            <p className="mt-1 text-sm text-gray-600 dark:text-gray-400">
              {data.description || "No description provided."}
            </p>
          </div>

          <dl className="grid gap-4 rounded-lg bg-gray-50 p-4 text-sm sm:grid-cols-2 dark:bg-gray-900">
            <div>
              <dt className="text-xs font-medium uppercase text-gray-500 dark:text-gray-400">
                Publisher wallet
              </dt>
              <dd className="mt-1 truncate font-mono text-xs text-gray-800 dark:text-gray-200">
                <ExplorerLink type="account" value={data.publisherWallet}>
                  {data.publisherWallet}
                </ExplorerLink>
              </dd>
            </div>
            <div>
              <dt className="text-xs font-medium uppercase text-gray-500 dark:text-gray-400">
                On-chain registration
              </dt>
              <dd className="mt-1 text-gray-800 dark:text-gray-200">
                {data.onchainStatus === "registered" && data.onchainTxHash ? (
                  <ExplorerLink
                    type="tx"
                    value={data.onchainTxHash}
                    className="text-indigo-600 hover:underline dark:text-indigo-400"
                  >
                    View transaction on Stellar Explorer ↗
                  </ExplorerLink>
                ) : (
                  <span>{data.onchainStatus === "none" ? "Not registered" : data.onchainStatus}</span>
                )}
              </dd>
            </div>
          </dl>

          {data.contentHash && (
            <div>
              <h3 className="text-sm font-medium text-gray-700 dark:text-gray-300">
                Content integrity (SHA-256)
              </h3>
              <div className="mt-1 flex items-start gap-2 rounded-lg bg-gray-50 p-3 dark:bg-gray-900">
                <code className="break-all font-mono text-xs text-gray-800 dark:text-gray-200">
                  {data.contentHash}
                </code>
                <button
                  type="button"
                  onClick={() => navigator.clipboard?.writeText(data.contentHash ?? "")}
                  className="shrink-0 rounded px-2 py-0.5 text-xs font-medium text-indigo-600 hover:bg-indigo-50 dark:text-indigo-400 dark:hover:bg-gray-800"
                >
                  Copy
                </button>
              </div>
            </div>
          )}

          <div className="flex flex-wrap justify-end gap-3 border-t border-gray-200 pt-4 dark:border-gray-700">
            <button
              type="button"
              onClick={() => onCopyUrl(data.accessUrl)}
              className="rounded-lg border border-gray-300 px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-100 dark:border-gray-600 dark:text-gray-200 dark:hover:bg-gray-700"
            >
              Copy access URL
            </button>
            <button
              type="button"
              onClick={() => onBuy(metaToCatalogResource(data))}
              className="rounded-lg bg-green-600 px-5 py-2 text-sm font-medium text-white hover:bg-green-700"
            >
              Buy {data.price} USDC
            </button>
          </div>
        </article>
      )}
    </div>
  );
}
