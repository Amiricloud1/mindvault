import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import App from "./App.js";
import {
  fetchCatalog,
  fetchLeaderboard,
  fetchRegistryStatus,
  fetchResourceMeta,
} from "./api/resources.js";
import type { CatalogFilters } from "./api/resources.js";
import { fetchAgentStatus } from "./api/agent.js";

vi.mock("./api/resources.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./api/resources.js")>();
  return {
    ...actual,
    fetchCatalog: vi.fn(),
    fetchMyResources: vi.fn(),
    fetchRegistryStatus: vi.fn(),
    fetchResourceMeta: vi.fn(),
    fetchLeaderboard: vi.fn(),
  };
});

vi.mock("./api/agent.js", () => ({
  fetchAgentStatus: vi.fn(),
}));

function resource(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    id: "1",
    title: "Atlas of Stellar Networks",
    price: "5.00",
    resourceType: "file",
    walletAddress: "GABC",
    verificationStatus: "verified",
    onchainStatus: "registered",
    listed: true,
    accessUrl: "https://example.com/resource/1",
    ...overrides,
  };
}

const mockResource = resource();

const mockResourceMeta = {
  id: "42",
  title: "Deep Linked Soroban Guide",
  description: "Complete guide to Soroban contracts",
  price: "12.50",
  resourceType: "file",
  mimeType: "application/pdf",
  verificationStatus: "verified",
  publisherName: "Ada",
  publisherWallet: "GADA1234567890",
  onchainStatus: "registered",
  onchainTxHash: "tx-deep-42",
  contentHash: "b".repeat(64),
  createdAt: "2026-01-01T00:00:00Z",
  accessUrl: "https://example.com/resource/42",
};

describe("App catalog empty states", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    sessionStorage.clear();
    window.history.replaceState(null, "", "/");
    vi.mocked(fetchRegistryStatus).mockResolvedValue({ resourceCount: 0 });
  });

  it("shows the catalog-is-empty state when no resources are returned", async () => {
    vi.mocked(fetchCatalog).mockResolvedValue([]);

    render(<App />);

    expect(await screen.findByText("The catalog is empty")).toBeInTheDocument();
    expect(screen.getByText(/No resources have been published yet/)).toBeInTheDocument();
    const cta = screen.getByRole("link", { name: /Publish a resource/ });
    expect(cta).toHaveAttribute("href", "https://docs.mindvault.app/publishing");
  });

  it("shows the no-matches state when filters exclude every resource", async () => {
    vi.mocked(fetchCatalog).mockImplementation(async (filters?: CatalogFilters) => {
      if (filters?.search) return [];
      return [mockResource];
    });

    render(<App />);

    const search = await screen.findByLabelText("Search resources");
    await userEvent.type(search, "nonexistent-title");

    expect(await screen.findByText(/No resources match your filters\./)).toBeInTheDocument();
    expect(screen.queryByText("The catalog is empty")).not.toBeInTheDocument();
  });

  it("clearing filters from the no-matches state restores the resource list", async () => {
    vi.mocked(fetchCatalog).mockImplementation(async (filters?: CatalogFilters) => {
      if (filters?.search) return [];
      return [mockResource];
    });

    render(<App />);

    const search = await screen.findByLabelText("Search resources");
    await userEvent.type(search, "nonexistent-title");
    const emptyState = await screen.findByText(/No resources match your filters\./);

    await userEvent.click(
      within(emptyState.parentElement!).getByRole("button", { name: "Clear filters" }),
    );

    await waitFor(() => {
      expect(screen.queryByText(/No resources match your filters\./)).not.toBeInTheDocument();
    });
    expect(screen.getByText("Atlas of Stellar Networks")).toBeInTheDocument();
  });

  it("opens the in-browser x402 purchase modal from the Buy button (#168, #219)", async () => {
    vi.mocked(fetchCatalog).mockResolvedValue([mockResource]);

    render(<App />);

    const buyButton = await screen.findByRole("button", { name: "Buy" });
    await userEvent.click(buyButton);

    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByRole("heading", { name: "Buy resource" })).toBeInTheDocument();
    expect(within(dialog).getByText("Atlas of Stellar Networks")).toBeInTheDocument();
    expect(within(dialog).getByText("5.00 USDC")).toBeInTheDocument();
  });
});

describe("App URL routing, deep links, and query-param hydration (#370)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    sessionStorage.clear();
    window.history.replaceState(null, "", "/");
    vi.mocked(fetchRegistryStatus).mockResolvedValue({ resourceCount: 3 });
    vi.mocked(fetchCatalog).mockResolvedValue([mockResource]);
    vi.mocked(fetchResourceMeta).mockResolvedValue(mockResourceMeta);
    vi.mocked(fetchLeaderboard).mockResolvedValue([]);
    vi.mocked(fetchAgentStatus).mockResolvedValue({
      agent: { name: "MindVault Verifier", walletAddress: "GAGENT123", network: "testnet" },
      stats: { totalVerifications: 0, approved: 0, rejected: 0, totalEarnedUsdc: "0" },
      recentActivity: [],
    } as any);
  });

  it("hydrates catalog filters (q, tag, type, verified, sort) from URL query params on load", async () => {
    window.history.replaceState(
      null,
      "",
      "/?q=stellar&tag=soroban&type=file&verified=true&sort=price_asc",
    );

    render(<App />);

    await waitFor(() => {
      expect(fetchCatalog).toHaveBeenCalledWith(
        expect.objectContaining({
          search: "stellar",
          tag: "soroban",
          resourceType: "file",
          verificationStatus: "verified",
          sort: "price_asc",
        }),
      );
    });

    expect(await screen.findByLabelText("Search resources")).toHaveValue("stellar");
    expect(screen.getByLabelText("Filter by tag")).toHaveValue("soroban");
    expect(screen.getByLabelText("Filter by resource type")).toHaveValue("file");
    expect(screen.getByLabelText("Filter by verification status")).toHaveValue("verified");
    expect(screen.getByLabelText("Sort resources")).toHaveValue("price_asc");
  });

  it("deep-links directly to /resources/:id and renders resource details", async () => {
    window.history.replaceState(null, "", "/resources/42");

    render(<App />);

    expect(await screen.findByRole("heading", { name: "Deep Linked Soroban Guide" })).toBeInTheDocument();
    expect(fetchResourceMeta).toHaveBeenCalledWith("42", expect.any(AbortSignal));
    expect(screen.getByText("12.50 USDC")).toBeInTheDocument();
    expect(screen.getByText("Complete guide to Soroban contracts")).toBeInTheDocument();
  });

  it("deep-links to /leaderboard, /purchases, /agent, /creator, and /analytics routes", async () => {
    window.history.replaceState(null, "", "/leaderboard");
    const { unmount } = render(<App />);
    expect(await screen.findByRole("heading", { name: "Creator Leaderboard" })).toBeInTheDocument();
    unmount();

    window.history.replaceState(null, "", "/purchases");
    const purchasesView = render(<App />);
    expect(await screen.findByRole("heading", { name: "My Purchases" })).toBeInTheDocument();
    purchasesView.unmount();

    window.history.replaceState(null, "", "/agent");
    const agentView = render(<App />);
    expect(await screen.findByRole("heading", { name: "Verification Agent" })).toBeInTheDocument();
    agentView.unmount();

    window.history.replaceState(null, "", "/creator");
    const creatorView = render(<App />);
    expect(await screen.findByRole("heading", { name: "Creator Dashboard" })).toBeInTheDocument();
    creatorView.unmount();

    window.history.replaceState(null, "", "/analytics");
    render(<App />);
    expect(await screen.findByRole("heading", { name: "Creator Analytics" })).toBeInTheDocument();
  });

  it("preserves open preview modal via ?preview= query param on reload", async () => {
    window.history.replaceState(null, "", "/?q=atlas&preview=42");

    render(<App />);

    const dialog = await screen.findByRole("dialog", { name: "Resource Preview" });
    expect(within(dialog).getByText("Deep Linked Soroban Guide")).toBeInTheDocument();
    expect(screen.getByLabelText("Search resources")).toHaveValue("atlas");
  });

  it("syncs filter changes to URL and supports browser Back/Forward navigation across views", async () => {
    const user = userEvent.setup();
    render(<App />);

    const typeSelect = await screen.findByLabelText("Filter by resource type");
    await user.selectOptions(typeSelect, "file");
    expect(window.location.search).toContain("type=file");

    // Navigate to Leaderboard tab
    await user.click(screen.getByRole("link", { name: "Leaderboard" }));
    expect(window.location.pathname).toBe("/leaderboard");
    expect(await screen.findByRole("heading", { name: "Creator Leaderboard" })).toBeInTheDocument();

    // Simulate Browser Back returning to filtered catalog
    act(() => {
      window.history.replaceState(null, "", "/?type=file");
      window.dispatchEvent(new PopStateEvent("popstate"));
    });

    expect(await screen.findByLabelText("Filter by resource type")).toHaveValue("file");
    expect(window.location.pathname).toBe("/");

    // Simulate Browser Forward returning to Leaderboard
    act(() => {
      window.history.replaceState(null, "", "/leaderboard");
      window.dispatchEvent(new PopStateEvent("popstate"));
    });

    expect(await screen.findByRole("heading", { name: "Creator Leaderboard" })).toBeInTheDocument();
  });
});
