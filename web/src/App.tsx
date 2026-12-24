import React, { Suspense, useCallback, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { fetchRegistryStatus, type CatalogFilters } from "./api/resources.js";
import { BuyModal } from "./components/BuyModal.js";
import { EditPriceModal } from "./components/EditPriceModal.js";
import { LanguageSwitcher } from "./components/LanguageSwitcher.js";
import { PublishModal } from "./components/PublishModal.js";
import { RegisterModal } from "./components/RegisterModal.js";
import { ResourcePreviewModal } from "./components/ResourcePreviewModal.js";
import { Toast } from "./components/Toast.js";
import { TransferOwnershipModal } from "./components/TransferOwnershipModal.js";
import { WalletButton } from "./components/WalletButton.js";
import { useAsync } from "./hooks/useAsync.js";
import { useRouter } from "./hooks/useRouter.js";
import { useTheme } from "./hooks/useTheme.js";
import { useWalletConnection } from "./hooks/useWalletConnection.js";
import {
  DEFAULT_CATALOG_FILTERS,
  parseCatalogFiltersFromSearch,
  parsePreviewIdFromSearch,
  routeToPath,
  serializeCatalogFiltersToSearch,
} from "./lib/router.js";
import CatalogPage from "./pages/CatalogPage.js";
import type { CatalogResource } from "./types/resource.js";

const ResourceDetailPage = React.lazy(() => import("./pages/ResourceDetailPage.js"));
const CreatorPage = React.lazy(() => import("./pages/CreatorPage.js"));
const PurchasesPage = React.lazy(() => import("./pages/PurchasesPage.js"));
const AnalyticsPage = React.lazy(() => import("./pages/AnalyticsPage.js"));
const LeaderboardPage = React.lazy(() => import("./pages/LeaderboardPage.js"));
const AgentPage = React.lazy(() => import("./pages/AgentPage.js"));

type ActiveModal =
  | { kind: "editPrice"; resource: CatalogResource }
  | { kind: "transferOwnership"; resource: CatalogResource }
  | { kind: "register"; resource: CatalogResource }
  | { kind: "buy"; resource: CatalogResource }
  | null;

const API_KEY = import.meta.env.VITE_API_KEY ?? "";

function isIncrementalTextEdit(prev: CatalogFilters, next: CatalogFilters): boolean {
  const discreteChanged =
    prev.resourceType !== next.resourceType ||
    prev.verificationStatus !== next.verificationStatus ||
    prev.sort !== next.sort;
  if (discreteChanged) return false;

  const textFields: (keyof Pick<CatalogFilters, "search" | "tag" | "minPrice" | "maxPrice">)[] = [
    "search",
    "tag",
    "minPrice",
    "maxPrice",
  ];
  // Push a history entry when starting a brand-new text query from empty, and
  // replace subsequent keystrokes within that same text query so Back returns
  // cleanly to the pre-search state.
  for (const field of textFields) {
    const before = prev[field] ?? "";
    const after = next[field] ?? "";
    if (before !== after) {
      return before.length > 0 && after.length > 0;
    }
  }
  return false;
}

export default function App() {
  const { route, search, navigate, goBack } = useRouter();
  const [activeModal, setActiveModal] = useState<ActiveModal>(null);
  const [previewResource, setPreviewResource] = useState<CatalogResource | null>(null);
  const [toast, setToast] = useState<{ message: string; fallbackUrl?: string } | null>(null);
  const [overrides, setOverrides] = useState<Record<string, Partial<CatalogResource>>>({});
  const [showPublish, setShowPublish] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [catalogRefreshKey, setCatalogRefreshKey] = useState(0);
  const [creatorRefreshKey, setCreatorRefreshKey] = useState(0);

  const { theme, toggleTheme } = useTheme();
  const wallet = useWalletConnection();
  const { t } = useTranslation();

  // ── URL-synced catalog filters & preview modal state (#370) ───────────────
  const parsedFilters = useMemo(
    () => (route.name === "catalog" ? parseCatalogFiltersFromSearch(search) : DEFAULT_CATALOG_FILTERS),
    [route.name, search],
  );
  const filterQueryKey = useMemo(
    () => serializeCatalogFiltersToSearch(parsedFilters),
    [parsedFilters],
  );
  // Keep a stable filters object reference across ?preview= changes so opening
  // a preview modal does not trigger an unnecessary catalog refetch.
  const filters = useMemo<CatalogFilters>(() => parsedFilters, [filterQueryKey]);
  const previewId = route.name === "catalog" ? parsePreviewIdFromSearch(search) : null;

  // ── Registry status fetch ─────────────────────────────────────────────────
  const {
    status: registryStatus,
    data: registryData,
    retry: retryRegistry,
  } = useAsync<{ resourceCount: number }>((signal) => fetchRegistryStatus(signal), []);

  const handleFiltersChange = useCallback(
    (next: CatalogFilters) => {
      const replace = isIncrementalTextEdit(filters, next);
      const qs = serializeCatalogFiltersToSearch(next, previewId);
      navigate(`/${qs}`, { replace });
    },
    [filters, previewId, navigate],
  );

  const handleResetFilters = useCallback(() => {
    const qs = serializeCatalogFiltersToSearch(DEFAULT_CATALOG_FILTERS, previewId);
    navigate(`/${qs}`);
  }, [previewId, navigate]);

  const handleOpenPreview = useCallback(
    (resource: CatalogResource) => {
      setPreviewResource(resource);
      const qs = serializeCatalogFiltersToSearch(filters, resource.id);
      navigate(`/${qs}`);
    },
    [filters, navigate],
  );

  const handleClosePreview = useCallback(() => {
    setPreviewResource(null);
    const qs = serializeCatalogFiltersToSearch(filters, null);
    navigate(`/${qs}`);
  }, [filters, navigate]);

  const handleCopyUrl = useCallback(
    async (url: string) => {
      try {
        await navigator.clipboard.writeText(url);
        setToast({ message: t("catalog.copied_toast") });
      } catch {
        setToast({
          message: t("catalog.clipboard_fallback"),
          fallbackUrl: url,
        });
      }
    },
    [t],
  );

  function applyOverride(id: string, patch: Partial<CatalogResource>) {
    setOverrides((prev) => ({ ...prev, [id]: { ...(prev[id] ?? {}), ...patch } }));
  }

  function handlePriceConfirmed(id: string, price: string) {
    applyOverride(id, { price });
    setCreatorRefreshKey((key) => key + 1);
  }

  function handleOwnershipConfirmed(id: string, newCreator: string) {
    applyOverride(id, { walletAddress: newCreator });
    setCreatorRefreshKey((key) => key + 1);
  }

  function handleRegistrationConfirmed(id: string, _txHash: string) {
    applyOverride(id, { onchainStatus: "registered" });
    setActiveModal(null);
  }

  function navigateToRoute(path: string) {
    setMobileMenuOpen(false);
    navigate(path);
  }

  const registryCount = registryData?.resourceCount ?? null;
  const activePreviewResource =
    previewId && previewResource?.id === previewId ? previewResource : null;

  return (
    <div className="min-h-screen bg-gray-50 dark:bg-gray-900">
      {/* ── Skip to content link ───────────────────────────────────────────── */}
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:absolute focus:left-4 focus:top-4 focus:z-50 focus:rounded-lg focus:bg-indigo-600 focus:px-4 focus:py-2 focus:text-sm focus:font-medium focus:text-white focus:shadow-lg focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:ring-offset-2"
      >
        Skip to main content
      </a>

      {/* ── Header ─────────────────────────────────────────────────────────── */}
      <div className="p-8">
        <header className="mb-6 flex flex-wrap items-start justify-between gap-4">
          <div className="flex flex-col gap-1">
            <h1 className="text-2xl font-bold text-gray-900 dark:text-gray-100">
              <a
                href="/"
                onClick={(e) => {
                  if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
                  e.preventDefault();
                  navigateToRoute("/");
                }}
                className="hover:text-indigo-600 dark:hover:text-indigo-400"
              >
                {t("app.title")}
              </a>
            </h1>
            {registryStatus === "error" ? (
              <div className="flex items-center gap-1.5 text-sm text-amber-600 dark:text-amber-400">
                <svg
                  xmlns="http://www.w3.org/2000/svg"
                  className="h-4 w-4 shrink-0"
                  fill="none"
                  viewBox="0 0 24 24"
                  stroke="currentColor"
                  strokeWidth={2}
                  aria-hidden="true"
                >
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    d="M12 9v3.75m9-.75a9 9 0 1 1-18 0 9 9 0 0 1 18 0Zm-9 3.75h.008v.008H12v-.008Z"
                  />
                </svg>
                <span>{t("app.registry_unavailable")}</span>
                <button
                  type="button"
                  onClick={retryRegistry}
                  className="ml-1 text-xs font-medium underline hover:no-underline"
                >
                  Retry
                </button>
              </div>
            ) : registryCount !== null ? (
              <p className="text-sm text-gray-500 dark:text-gray-400">
                Registry:{" "}
                <span className="font-semibold text-indigo-600 dark:text-indigo-400">
                  {registryCount}
                </span>{" "}
                resource{registryCount !== 1 ? "s" : ""} registered on-chain
              </p>
            ) : null}
          </div>

          <div className="flex items-center gap-2">
            {/* Mobile menu button */}
            <button
              type="button"
              onClick={() => setMobileMenuOpen(!mobileMenuOpen)}
              aria-expanded={mobileMenuOpen}
              aria-controls="mobile-menu"
              aria-label="Toggle navigation menu"
              className="rounded-lg border border-gray-200 bg-white px-3 py-1.5 text-sm font-medium text-gray-700 hover:bg-gray-100 lg:hidden dark:border-gray-700 dark:bg-gray-800 dark:text-gray-200 dark:hover:bg-gray-700"
            >
              {mobileMenuOpen ? (
                <svg
                  xmlns="http://www.w3.org/2000/svg"
                  className="h-5 w-5"
                  fill="none"
                  viewBox="0 0 24 24"
                  stroke="currentColor"
                  aria-hidden="true"
                >
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeWidth={2}
                    d="M6 18L18 6M6 6l12 12"
                  />
                </svg>
              ) : (
                <svg
                  xmlns="http://www.w3.org/2000/svg"
                  className="h-5 w-5"
                  fill="none"
                  viewBox="0 0 24 24"
                  stroke="currentColor"
                  aria-hidden="true"
                >
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeWidth={2}
                    d="M4 6h16M4 12h16M4 18h16"
                  />
                </svg>
              )}
            </button>

            {/* Desktop navigation */}
            <nav aria-label="Main navigation" className="hidden items-center gap-2 lg:flex">
              <NavTab
                href="/"
                active={route.name === "catalog" || route.name === "resource"}
                onNavigate={navigateToRoute}
              >
                {t("app.tab_catalog")}
              </NavTab>
              <NavTab
                href="/purchases"
                active={route.name === "purchases"}
                onNavigate={navigateToRoute}
              >
                {t("app.tab_purchases")}
              </NavTab>
              <NavTab
                href="/leaderboard"
                active={route.name === "leaderboard"}
                onNavigate={navigateToRoute}
              >
                {t("app.tab_leaderboard")}
              </NavTab>
              <NavTab
                href="/agent"
                active={route.name === "agent"}
                onNavigate={navigateToRoute}
              >
                {t("app.tab_agent")}
              </NavTab>
              {API_KEY && (
                <>
                  <NavTab
                    href="/creator"
                    active={route.name === "creator"}
                    onNavigate={navigateToRoute}
                  >
                    {t("app.tab_dashboard")}
                  </NavTab>
                  <NavTab
                    href="/analytics"
                    active={route.name === "analytics"}
                    onNavigate={navigateToRoute}
                  >
                    {t("app.tab_analytics")}
                  </NavTab>
                  <button
                    type="button"
                    onClick={() => setShowPublish(true)}
                    className="rounded-lg bg-indigo-600 px-4 py-1.5 text-sm font-medium text-white hover:bg-indigo-700"
                  >
                    {t("app.publish")}
                  </button>
                </>
              )}
              <WalletButton wallet={wallet} />
              <LanguageSwitcher />
              <button
                type="button"
                onClick={toggleTheme}
                aria-label="Toggle light/dark theme"
                title={`Switch to ${theme === "dark" ? "light" : "dark"} mode`}
                className="rounded-lg border border-gray-200 bg-white px-3 py-1.5 text-sm font-medium text-gray-700 hover:bg-gray-100 dark:border-gray-700 dark:bg-gray-800 dark:text-gray-200 dark:hover:bg-gray-700"
              >
                {theme === "dark" ? `☀️ ${t("app.theme_light")}` : `🌙 ${t("app.theme_dark")}`}
              </button>
            </nav>
          </div>

          {/* Mobile menu */}
          {mobileMenuOpen && (
            <nav
              id="mobile-menu"
              className="mt-4 w-full rounded-xl border border-gray-200 bg-white p-4 shadow-sm lg:hidden dark:border-gray-700 dark:bg-gray-800"
              aria-label="Mobile navigation"
            >
              <div className="flex flex-col gap-2">
                <NavTab
                  href="/"
                  active={route.name === "catalog" || route.name === "resource"}
                  onNavigate={navigateToRoute}
                  mobile
                >
                  {t("app.tab_catalog")}
                </NavTab>
                <NavTab
                  href="/purchases"
                  active={route.name === "purchases"}
                  onNavigate={navigateToRoute}
                  mobile
                >
                  {t("app.tab_purchases")}
                </NavTab>
                <NavTab
                  href="/leaderboard"
                  active={route.name === "leaderboard"}
                  onNavigate={navigateToRoute}
                  mobile
                >
                  {t("app.tab_leaderboard")}
                </NavTab>
                <NavTab
                  href="/agent"
                  active={route.name === "agent"}
                  onNavigate={navigateToRoute}
                  mobile
                >
                  {t("app.tab_agent")}
                </NavTab>
                {API_KEY && (
                  <>
                    <NavTab
                      href="/creator"
                      active={route.name === "creator"}
                      onNavigate={navigateToRoute}
                      mobile
                    >
                      {t("app.tab_dashboard")}
                    </NavTab>
                    <NavTab
                      href="/analytics"
                      active={route.name === "analytics"}
                      onNavigate={navigateToRoute}
                      mobile
                    >
                      {t("app.tab_analytics")}
                    </NavTab>
                    <button
                      type="button"
                      onClick={() => {
                        setShowPublish(true);
                        setMobileMenuOpen(false);
                      }}
                      className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-700"
                    >
                      {t("app.publish")}
                    </button>
                  </>
                )}
                <div className="flex items-center gap-2 border-t border-gray-200 pt-2 dark:border-gray-700">
                  <WalletButton wallet={wallet} />
                  <LanguageSwitcher />
                  <button
                    type="button"
                    onClick={toggleTheme}
                    aria-label="Toggle light/dark theme"
                    title={`Switch to ${theme === "dark" ? "light" : "dark"} mode`}
                    className="rounded-lg border border-gray-200 bg-white px-3 py-1.5 text-sm font-medium text-gray-700 hover:bg-gray-100 dark:border-gray-700 dark:bg-gray-800 dark:text-gray-200 dark:hover:bg-gray-700"
                  >
                    {theme === "dark" ? `☀️ ${t("app.theme_light")}` : `🌙 ${t("app.theme_dark")}`}
                  </button>
                </div>
              </div>
            </nav>
          )}
        </header>

        {/* ── Main routed content ────────────────────────────────────────────── */}
        <main id="main-content">
          {route.name === "catalog" && (
            <CatalogPage
              filters={filters}
              overrides={overrides}
              refreshKey={catalogRefreshKey}
              onFiltersChange={handleFiltersChange}
              onResetFilters={handleResetFilters}
              onPreview={handleOpenPreview}
              onOpenResource={(resourceId) =>
                navigate(routeToPath({ name: "resource", resourceId }))
              }
              onBuy={(resource) => setActiveModal({ kind: "buy", resource })}
              onCopyUrl={handleCopyUrl}
            />
          )}

          {route.name !== "catalog" && (
            <Suspense fallback={<PageLoader />}>
              {route.name === "resource" && (
                <ResourceDetailPage
                  resourceId={route.resourceId}
                  onBack={() => goBack("/")}
                  onBuy={(resource) => setActiveModal({ kind: "buy", resource })}
                  onCopyUrl={handleCopyUrl}
                />
              )}

              {route.name === "creator" && (
                <CreatorPage
                  key={creatorRefreshKey}
                  apiKey={API_KEY}
                  onEditPrice={(resource) => setActiveModal({ kind: "editPrice", resource })}
                  onTransferOwnership={(resource) =>
                    setActiveModal({ kind: "transferOwnership", resource })
                  }
                  onRegister={(resource) => setActiveModal({ kind: "register", resource })}
                  onBackToCatalog={() => navigate("/")}
                />
              )}

              {route.name === "purchases" && (
                <PurchasesPage initialWallet={wallet.address || ""} />
              )}

              {route.name === "analytics" && (
                <AnalyticsPage apiKey={API_KEY} onBackToCatalog={() => navigate("/")} />
              )}

              {route.name === "leaderboard" && <LeaderboardPage />}

              {route.name === "agent" && <AgentPage />}
            </Suspense>
          )}

          {/* ── URL-synced Preview Modal ──────────────────────────────────────── */}
          {previewId && (
            <ResourcePreviewModal
              resourceId={previewId}
              onClose={handleClosePreview}
              onCopyUrl={handleCopyUrl}
              onOpenFullPage={() => {
                setPreviewResource(null);
                navigate(routeToPath({ name: "resource", resourceId: previewId }));
              }}
              onBuy={
                activePreviewResource
                  ? () => {
                      const selected = activePreviewResource;
                      handleClosePreview();
                      setActiveModal({ kind: "buy", resource: selected });
                    }
                  : undefined
              }
            />
          )}

          {/* ── Action Modals ─────────────────────────────────────────────────── */}
          {activeModal?.kind === "buy" && (
            <BuyModal
              resourceTitle={activeModal.resource.title}
              price={activeModal.resource.price}
              recipient={activeModal.resource.walletAddress}
              accessUrl={activeModal.resource.accessUrl}
              walletAddress={wallet.status === "connected" ? wallet.address : null}
              walletAdapter={wallet.adapter}
              onClose={() => setActiveModal(null)}
              onCopyUrl={handleCopyUrl}
            />
          )}

          {activeModal?.kind === "editPrice" && (
            <EditPriceModal
              resourceId={activeModal.resource.id}
              currentPrice={activeModal.resource.price}
              apiKey={API_KEY}
              onClose={() => setActiveModal(null)}
              onConfirmed={(price) => handlePriceConfirmed(activeModal.resource.id, price)}
            />
          )}

          {activeModal?.kind === "transferOwnership" && (
            <TransferOwnershipModal
              resourceId={activeModal.resource.id}
              apiKey={API_KEY}
              onClose={() => setActiveModal(null)}
              onConfirmed={(newCreator) =>
                handleOwnershipConfirmed(activeModal.resource.id, newCreator)
              }
            />
          )}

          {activeModal?.kind === "register" && (
            <RegisterModal
              resourceId={activeModal.resource.id}
              apiKey={API_KEY}
              walletAdapter={wallet.adapter}
              onClose={() => setActiveModal(null)}
              onConfirmed={(txHash) => handleRegistrationConfirmed(activeModal.resource.id, txHash)}
            />
          )}

          {showPublish && API_KEY && (
            <PublishModal
              apiKey={API_KEY}
              onClose={() => setShowPublish(false)}
              onPublished={() => setCatalogRefreshKey((k) => k + 1)}
            />
          )}

          {toast && (
            <Toast
              message={toast.message}
              fallbackUrl={toast.fallbackUrl}
              onDismiss={() => setToast(null)}
            />
          )}
        </main>
      </div>
    </div>
  );
}

function PageLoader() {
  return (
    <div
      role="status"
      aria-busy="true"
      className="flex justify-center py-20 text-sm text-gray-500 dark:text-gray-400"
    >
      <div className="h-8 w-8 animate-spin rounded-full border-4 border-indigo-500 border-t-transparent" />
      <span className="sr-only">Loading page…</span>
    </div>
  );
}

function NavTab({
  href,
  active,
  onNavigate,
  mobile = false,
  children,
}: {
  href: string;
  active: boolean;
  onNavigate: (path: string) => void;
  mobile?: boolean;
  children: React.ReactNode;
}) {
  return (
    <a
      href={href}
      aria-current={active ? "page" : undefined}
      onClick={(e) => {
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
        e.preventDefault();
        onNavigate(href);
      }}
      className={`rounded-lg px-4 ${mobile ? "py-2 text-left" : "py-1.5"} text-sm font-medium transition-colors ${
        active
          ? "bg-indigo-600 text-white"
          : "bg-gray-100 text-gray-700 hover:bg-gray-200 dark:bg-gray-700 dark:text-gray-200 dark:hover:bg-gray-600"
      }`}
    >
      {children}
    </a>
  );
}
