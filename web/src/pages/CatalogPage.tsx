import React, { useEffect, useMemo, useRef } from "react";
import { useTranslation } from "react-i18next";
import type { CatalogFilters } from "../api/resources.js";
import { CatalogSearch } from "../components/CatalogSearch.js";
import { CatalogStaleBanner } from "../components/CatalogStaleBanner.js";
import { ErrorBanner } from "../components/ErrorBanner.js";
import { ExplorerLink } from "../components/ExplorerLink.js";
import { ResourceGridSkeleton } from "../components/ResourceCardSkeleton.js";
import { useCatalog } from "../hooks/useCatalog.js";
import { routeToPath } from "../lib/router.js";
import type { CatalogResource } from "../types/resource.js";

export interface CatalogPageProps {
  filters: CatalogFilters;
  overrides: Record<string, Partial<CatalogResource>>;
  refreshKey: number;
  onFiltersChange: (next: CatalogFilters) => void;
  onResetFilters: () => void;
  onPreview: (resource: CatalogResource) => void;
  onOpenResource: (resourceId: string) => void;
  onBuy: (resource: CatalogResource) => void;
  onCopyUrl: (url: string) => void;
}

export default function CatalogPage({
  filters,
  overrides,
  refreshKey,
  onFiltersChange,
  onResetFilters,
  onPreview,
  onOpenResource,
  onBuy,
  onCopyUrl,
}: CatalogPageProps) {
  const { t } = useTranslation();
  const {
    status: resourcesStatus,
    data: rawResources,
    error: resourcesError,
    retry: retryResources,
    stale: catalogStale,
    syncedAt: catalogSyncedAt,
  } = useCatalog<CatalogResource>(filters);

  const prevRefreshKeyRef = useRef(refreshKey);
  useEffect(() => {
    if (refreshKey !== prevRefreshKeyRef.current) {
      prevRefreshKeyRef.current = refreshKey;
      retryResources();
    }
  }, [refreshKey, retryResources]);

  const allResources: CatalogResource[] = useMemo(() => {
    if (!rawResources) return [];
    return rawResources.map((r) => ({ ...r, ...(overrides[r.id] ?? {}) }));
  }, [rawResources, overrides]);

  const filteredResources: CatalogResource[] = useMemo(() => {
    const tagQuery = filters.tag?.trim().toLowerCase();
    if (!tagQuery) return allResources;
    return allResources.filter((r) => {
      if (r.tags?.some((tag) => tag.toLowerCase().includes(tagQuery))) return true;
      if (r.title.toLowerCase().includes(tagQuery)) return true;
      if (r.description?.toLowerCase().includes(tagQuery)) return true;
      return r.resourceType.toLowerCase().includes(tagQuery);
    });
  }, [allResources, filters.tag]);

  const isLoading = resourcesStatus === "idle" || resourcesStatus === "loading";
  const hasActiveFilters =
    !!filters.search ||
    !!filters.tag ||
    (filters.verificationStatus && filters.verificationStatus !== "all") ||
    (filters.resourceType && filters.resourceType !== "all") ||
    !!filters.minPrice ||
    !!filters.maxPrice ||
    (filters.sort && filters.sort !== "newest");

  return (
    <>
      {catalogStale && resourcesStatus === "success" && (
        <CatalogStaleBanner syncedAt={catalogSyncedAt} />
      )}

      {!isLoading && resourcesStatus === "success" && (
        <CatalogSearch
          filters={filters}
          total={allResources.length}
          filtered={filteredResources.length}
          onChange={onFiltersChange}
          onReset={onResetFilters}
        />
      )}

      {isLoading && <ResourceGridSkeleton count={6} />}

      {resourcesStatus === "error" && (
        <ErrorBanner
          message={resourcesError ?? "Failed to load resources."}
          onRetry={retryResources}
        />
      )}

      {resourcesStatus === "success" && (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {filteredResources.length === 0 && hasActiveFilters ? (
            <div className="col-span-full py-12 text-center text-sm text-gray-400 dark:text-gray-500">
              {t("catalog.no_matches")}{" "}
              <button
                type="button"
                onClick={onResetFilters}
                className="text-indigo-500 underline hover:text-indigo-700 dark:text-indigo-400"
              >
                {t("catalog.clear_filters")}
              </button>
            </div>
          ) : filteredResources.length === 0 ? (
            <div className="col-span-full flex flex-col items-center gap-4 py-20 text-center">
              <div className="flex h-16 w-16 items-center justify-center rounded-2xl bg-indigo-50 dark:bg-indigo-950">
                <svg
                  xmlns="http://www.w3.org/2000/svg"
                  className="h-8 w-8 text-indigo-400 dark:text-indigo-500"
                  fill="none"
                  viewBox="0 0 24 24"
                  stroke="currentColor"
                  strokeWidth={1.5}
                  aria-hidden="true"
                >
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    d="M20 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2Z"
                  />
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    d="M16 3H8a2 2 0 0 0-2 2v2h12V5a2 2 0 0 0-2-2ZM12 12v4M10 14h4"
                  />
                </svg>
              </div>
              <div className="max-w-sm space-y-1">
                <p className="text-base font-semibold text-gray-700 dark:text-gray-200">
                  {t("catalog.empty_title")}
                </p>
                <p className="text-sm text-gray-400 dark:text-gray-500">
                  {t("catalog.empty_description")}
                </p>
              </div>
              <a
                href="https://docs.mindvault.app/publishing"
                target="_blank"
                rel="noopener noreferrer"
                className="mt-1 inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white shadow-sm hover:bg-indigo-700 focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:ring-offset-2 dark:bg-indigo-500 dark:hover:bg-indigo-600"
              >
                {t("catalog.publish_cta")}
                <svg
                  xmlns="http://www.w3.org/2000/svg"
                  className="h-3.5 w-3.5"
                  fill="none"
                  viewBox="0 0 24 24"
                  stroke="currentColor"
                  strokeWidth={2}
                  aria-hidden="true"
                >
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    d="M13.5 6H5.25A2.25 2.25 0 0 0 3 8.25v10.5A2.25 2.25 0 0 0 5.25 21h10.5A2.25 2.25 0 0 0 18 18.75V10.5m-10.5 6L21 3m0 0h-5.25M21 3v5.25"
                  />
                </svg>
              </a>
            </div>
          ) : (
            filteredResources.map((r) => {
              const detailHref = routeToPath({ name: "resource", resourceId: r.id });
              return (
                <div
                  key={r.id}
                  className="rounded-xl border border-gray-200 bg-white p-5 shadow-sm dark:border-gray-700 dark:bg-gray-800"
                >
                  <a
                    href={detailHref}
                    onClick={(e) => {
                      if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) {
                        return;
                      }
                      e.preventDefault();
                      onOpenResource(r.id);
                    }}
                    className="font-semibold text-gray-900 hover:text-indigo-600 hover:underline dark:text-gray-100 dark:hover:text-indigo-400"
                  >
                    {r.title}
                  </a>
                  {r.publisherName && (
                    <p className="mt-1 text-sm text-gray-500 dark:text-gray-400">
                      by {r.publisherName}
                    </p>
                  )}
                  <p
                    className="mt-1 truncate text-xs text-gray-400 dark:text-gray-500"
                    title={r.walletAddress}
                  >
                    Owner:{" "}
                    <ExplorerLink
                      type="account"
                      value={r.walletAddress}
                      className="text-gray-500 dark:text-gray-400"
                    >
                      {r.walletAddress}
                    </ExplorerLink>
                  </p>

                  <div className="mt-2 flex flex-wrap gap-1">
                    <span
                      className={`inline-block rounded-full px-2 py-0.5 text-xs font-medium ${
                        r.verificationStatus === "verified"
                          ? "bg-green-100 text-green-700"
                          : r.verificationStatus === "rejected"
                            ? "bg-red-100 text-red-700"
                            : "bg-gray-100 text-gray-600"
                      }`}
                    >
                      {r.verificationStatus}
                    </span>
                    <span
                      className={`inline-block rounded-full px-2 py-0.5 text-xs font-medium ${
                        r.onchainStatus === "registered"
                          ? "bg-indigo-100 text-indigo-700"
                          : r.onchainStatus === "failed"
                            ? "bg-red-100 text-red-700"
                            : r.onchainStatus === "pending"
                              ? "bg-yellow-100 text-yellow-700"
                              : "bg-gray-100 text-gray-500"
                      }`}
                    >
                      {r.onchainStatus === "none" ? "not on-chain" : r.onchainStatus}
                    </span>
                    {r.onchainStatus === "registered" && r.onchainTxHash && (
                      <ExplorerLink
                        type="tx"
                        value={r.onchainTxHash}
                        className="inline-flex items-center rounded-full bg-indigo-50 px-2 py-0.5 text-xs font-medium"
                      >
                        View on Explorer ↗
                      </ExplorerLink>
                    )}
                  </div>

                  <div className="mt-3 flex items-center justify-between">
                    <span className="text-sm font-medium text-indigo-600 dark:text-indigo-400">
                      {r.price} USDC
                    </span>
                    <div className="flex gap-1">
                      <button
                        type="button"
                        onClick={() => onPreview(r)}
                        className="rounded-lg bg-indigo-100 px-3 py-1 text-xs font-medium text-indigo-700 hover:bg-indigo-200 dark:bg-indigo-900/50 dark:text-indigo-300 dark:hover:bg-indigo-900/75"
                      >
                        Preview
                      </button>
                      <button
                        type="button"
                        onClick={() => onBuy(r)}
                        className="rounded-lg bg-green-600 px-3 py-1 text-xs font-medium text-white hover:bg-green-700"
                      >
                        Buy
                      </button>
                      <button
                        type="button"
                        onClick={() => onCopyUrl(r.accessUrl)}
                        className="rounded-lg bg-gray-100 px-3 py-1 text-xs font-medium text-gray-700 hover:bg-gray-200 dark:bg-gray-700 dark:text-gray-200 dark:hover:bg-gray-600"
                      >
                        Copy URL
                      </button>
                    </div>
                  </div>
                </div>
              );
            })
          )}
        </div>
      )}
    </>
  );
}
