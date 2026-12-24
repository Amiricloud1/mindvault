import { describe, it, expect, vi, beforeEach } from "vitest";

const { mockOrderBy } = vi.hoisted(() => ({
  mockOrderBy: vi.fn(),
}));

vi.mock("../db/client.js", () => ({
  db: {
    select: () => ({
      from: () => ({
        innerJoin: () => ({
          where: () => ({
            orderBy: mockOrderBy,
          }),
        }),
      }),
    }),
  },
}));

vi.mock("../storage/supabaseStorage.js", () => ({
  uploadFile: vi.fn(),
  deleteFile: vi.fn(),
}));

import {
  listCatalog,
  listCatalogPage,
  encodeCatalogCursor,
  decodeCatalogCursor,
  computeSearchRank,
  InvalidCursorError,
  __resetCatalogCache,
} from "./resourceService.js";

function makeRow(
  id: string,
  overrides: Partial<{
    title: string;
    description: string | null;
    price: string;
    resourceType: "file" | "link";
    verificationStatus: "verified" | "pending" | "rejected";
    tags: string[];
    createdAt: Date;
  }> = {},
) {
  return {
    id,
    title: overrides.title ?? `Resource ${id}`,
    description: overrides.description ?? null,
    price: overrides.price ?? "1.00",
    resourceType: overrides.resourceType ?? "file",
    mimeType: "application/pdf",
    thumbnailPath: null,
    verificationStatus: overrides.verificationStatus ?? "verified",
    publisherName: "Alice",
    walletAddress: "GALICE",
    tags: overrides.tags ?? [],
    createdAt: overrides.createdAt ?? new Date("2026-01-01T00:00:00.000Z"),
  };
}

describe("resourceService cursor pagination & FTS ranking (#349)", () => {
  beforeEach(() => {
    __resetCatalogCache();
    mockOrderBy.mockReset();
  });

  describe("cursor encode/decode", () => {
    it("round-trips valid cursors and rejects malformed cursors", () => {
      const ts = new Date("2026-06-01T12:00:00.000Z");
      const cursor = encodeCatalogCursor(ts, "res-42");
      const decoded = decodeCatalogCursor(cursor);
      expect(decoded).toEqual({ createdAt: ts, id: "res-42" });

      expect(decodeCatalogCursor("")).toBeNull();
      expect(decodeCatalogCursor("not-valid-base64!!!")).toBeNull();
      expect(
        decodeCatalogCursor(Buffer.from(JSON.stringify({ c: "not-a-date", i: "id" })).toString("base64url")),
      ).toBeNull();
      expect(
        decodeCatalogCursor(Buffer.from(JSON.stringify({ c: ts.toISOString(), i: "" })).toString("base64url")),
      ).toBeNull();
    });

    it("throws InvalidCursorError on malformed cursor in listCatalog and listCatalogPage", async () => {
      mockOrderBy.mockResolvedValue([]);
      await expect(listCatalog({ cursor: "invalid-cursor" })).rejects.toBeInstanceOf(InvalidCursorError);
      await expect(listCatalogPage({ cursor: "invalid-cursor" })).rejects.toBeInstanceOf(InvalidCursorError);
    });
  });

  describe("keyset cursor stability under concurrent inserts", () => {
    it("returns zero duplicate or skipped rows when a newer resource is inserted mid-pagination", async () => {
      const sameTs = new Date("2026-05-01T10:00:00.000Z");
      const initialRows = [
        makeRow("res-5", { createdAt: new Date("2026-05-01T12:00:00.000Z") }),
        makeRow("res-4", { createdAt: new Date("2026-05-01T11:00:00.000Z") }),
        makeRow("res-3", { createdAt: sameTs }),
        makeRow("res-2", { createdAt: sameTs }),
        makeRow("res-1", { createdAt: new Date("2026-05-01T09:00:00.000Z") }),
      ];

      mockOrderBy.mockResolvedValueOnce(initialRows);
      const page1 = await listCatalogPage({ limit: 2 });
      expect(page1.items.map((r) => r.id)).toEqual(["res-5", "res-4"]);
      expect(page1.hasMore).toBe(true);
      expect(page1.nextCursor).toBeTruthy();

      // Simulate concurrent insert of a brand-new resource at the head of the catalog
      __resetCatalogCache();
      const withConcurrentInsert = [
        makeRow("res-6-new", { createdAt: new Date("2026-05-01T13:00:00.000Z") }),
        ...initialRows,
      ];
      mockOrderBy.mockResolvedValueOnce(withConcurrentInsert);

      const page2 = await listCatalogPage({ limit: 2, cursor: page1.nextCursor! });
      expect(page2.items.map((r) => r.id)).toEqual(["res-3", "res-2"]);
      expect(page2.hasMore).toBe(true);
      expect(page2.nextCursor).toBeTruthy();

      const page3 = await listCatalogPage({ limit: 2, cursor: page2.nextCursor! });
      expect(page3.items.map((r) => r.id)).toEqual(["res-1"]);
      expect(page3.hasMore).toBe(false);
      expect(page3.nextCursor).toBeNull();
    });
  });

  describe("full-text search ranking", () => {
    it("ranks exact title matches above partial title matches and description-only matches", async () => {
      const rows = [
        makeRow("desc-only", {
          title: "General Handbook",
          description: "Covers Soroban smart contracts in depth",
          createdAt: new Date("2026-05-03T00:00:00.000Z"),
        }),
        makeRow("partial-title", {
          title: "Advanced Soroban Guide",
          description: "Tips and tricks",
          createdAt: new Date("2026-05-02T00:00:00.000Z"),
        }),
        makeRow("exact-title", {
          title: "Soroban",
          description: "Quick reference",
          createdAt: new Date("2026-05-01T00:00:00.000Z"),
        }),
      ];
      mockOrderBy.mockResolvedValue(rows);

      const results = await listCatalog({ search: "soroban" });
      expect(results.map((r) => r.id)).toEqual(["exact-title", "partial-title", "desc-only"]);
      expect(computeSearchRank("Soroban", "Quick reference", "soroban")).toBeGreaterThan(
        computeSearchRank("General Handbook", "Covers Soroban", "soroban"),
      );
    });
  });

  describe("filter combinations (tag, type, verified, price range)", () => {
    it("filters by tag, resourceType, verificationStatus, and price range simultaneously", async () => {
      mockOrderBy.mockResolvedValue([
        makeRow("match", {
          price: "2.50",
          resourceType: "file",
          verificationStatus: "verified",
          tags: ["stellar", "defi"],
        }),
        makeRow("wrong-tag", {
          price: "2.50",
          resourceType: "file",
          verificationStatus: "verified",
          tags: ["rust"],
        }),
        makeRow("wrong-type", {
          price: "2.50",
          resourceType: "link",
          verificationStatus: "verified",
          tags: ["stellar"],
        }),
        makeRow("unverified", {
          price: "2.50",
          resourceType: "file",
          verificationStatus: "pending",
          tags: ["stellar"],
        }),
        makeRow("too-expensive", {
          price: "10.00",
          resourceType: "file",
          verificationStatus: "verified",
          tags: ["stellar"],
        }),
      ]);

      const page = await listCatalogPage({
        tag: "STELLAR",
        resourceType: "file",
        verificationStatus: "verified",
        minPrice: "1.00",
        maxPrice: "5.00",
        limit: 10,
      });

      expect(page.total).toBe(1);
      expect(page.items.map((r) => r.id)).toEqual(["match"]);
      expect(page.hasMore).toBe(false);
    });
  });
});
