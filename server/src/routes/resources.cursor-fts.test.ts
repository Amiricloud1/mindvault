import { describe, it, expect, vi, beforeEach } from "vitest";
import express from "express";
import request from "supertest";

const { mockListCatalog, mockCountCatalog } = vi.hoisted(() => ({
  mockListCatalog: vi.fn(),
  mockCountCatalog: vi.fn(),
}));

vi.mock("../services/resourceService.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../services/resourceService.js")>();
  return {
    ...actual,
    listCatalog: mockListCatalog,
    countCatalog: mockCountCatalog,
  };
});

import resourcesRouter from "./resources.js";
import { encodeCatalogCursor } from "../services/resourceService.js";

function createApp() {
  const app = express();
  app.use(express.json());
  app.use(resourcesRouter);
  return app;
}

describe("GET /resources cursor pagination & filters (#349)", () => {
  beforeEach(() => {
    mockListCatalog.mockReset();
    mockCountCatalog.mockReset();
  });

  it("rejects malformed cursors with HTTP 400", async () => {
    const res = await request(createApp()).get("/resources?cursor=not-a-valid-cursor");
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/invalid cursor/i);
    expect(mockListCatalog).not.toHaveBeenCalled();
  });

  it("returns X-Next-Cursor, X-Has-More, and X-Total-Count headers for cursor pagination", async () => {
    const cursor = encodeCatalogCursor(new Date("2026-05-01T12:00:00.000Z"), "res-10");
    // Route requests limit + 1 (3 rows) when cursor is present to compute hasMore
    mockListCatalog.mockResolvedValue([
      { id: "res-9", title: "Nine", createdAt: new Date("2026-05-01T11:00:00.000Z") },
      { id: "res-8", title: "Eight", createdAt: new Date("2026-05-01T10:00:00.000Z") },
      { id: "res-7", title: "Seven", createdAt: new Date("2026-05-01T09:00:00.000Z") },
    ]);
    mockCountCatalog.mockResolvedValue(10);

    const res = await request(createApp()).get(`/resources?limit=2&cursor=${cursor}`);
    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(2);
    expect(res.body.map((r: { id: string }) => r.id)).toEqual(["res-9", "res-8"]);
    expect(res.headers["x-total-count"]).toBe("10");
    expect(res.headers["x-limit"]).toBe("2");
    expect(res.headers["x-has-more"]).toBe("true");
    expect(res.headers["x-next-cursor"]).toBe(
      encodeCatalogCursor(new Date("2026-05-01T10:00:00.000Z"), "res-8"),
    );
  });

  it("forwards tag, resourceType, verificationStatus, price range, and search filters", async () => {
    mockListCatalog.mockResolvedValue([]);
    mockCountCatalog.mockResolvedValue(0);

    const res = await request(createApp()).get(
      "/resources?tag=stellar&resourceType=file&verificationStatus=verified&minPrice=1.00&maxPrice=5.00&search=soroban&limit=10",
    );

    expect(res.status).toBe(200);
    expect(res.headers["x-has-more"]).toBe("false");
    expect(res.headers["x-next-cursor"]).toBeUndefined();
    expect(mockListCatalog).toHaveBeenCalledWith(
      expect.objectContaining({
        tag: "stellar",
        resourceType: "file",
        verificationStatus: "verified",
        minPrice: "1.00",
        maxPrice: "5.00",
        search: "soroban",
        limit: 10,
        offset: 0,
      }),
    );
  });
});
