import { describe, it, expect } from "vitest";
import {
  DEFAULT_CATALOG_FILTERS,
  parseCatalogFiltersFromSearch,
  parsePreviewIdFromSearch,
  parseRoute,
  routeToPath,
  serializeCatalogFiltersToSearch,
} from "./router.js";

describe("router utilities", () => {
  it("parses all application routes including deep-linked resource pages", () => {
    expect(parseRoute("/")).toEqual({ name: "catalog" });
    expect(parseRoute("/resources/res-123")).toEqual({
      name: "resource",
      resourceId: "res-123",
    });
    expect(parseRoute("/resources/my%20file%2F1")).toEqual({
      name: "resource",
      resourceId: "my file/1",
    });
    expect(parseRoute("/creator")).toEqual({ name: "creator" });
    expect(parseRoute("/dashboard")).toEqual({ name: "creator" });
    expect(parseRoute("/purchases")).toEqual({ name: "purchases" });
    expect(parseRoute("/analytics")).toEqual({ name: "analytics" });
    expect(parseRoute("/leaderboard")).toEqual({ name: "leaderboard" });
    expect(parseRoute("/agent")).toEqual({ name: "agent" });
    expect(parseRoute("/unknown-path")).toEqual({ name: "catalog" });
  });

  it("formats canonical paths for each route", () => {
    expect(routeToPath({ name: "catalog" })).toBe("/");
    expect(routeToPath({ name: "resource", resourceId: "res-42" })).toBe("/resources/res-42");
    expect(routeToPath({ name: "creator" })).toBe("/creator");
    expect(routeToPath({ name: "purchases" })).toBe("/purchases");
    expect(routeToPath({ name: "analytics" })).toBe("/analytics");
    expect(routeToPath({ name: "leaderboard" })).toBe("/leaderboard");
    expect(routeToPath({ name: "agent" })).toBe("/agent");
  });

  it("hydrates catalog filters from URLSearchParams cleanly", () => {
    expect(parseCatalogFiltersFromSearch("")).toEqual(DEFAULT_CATALOG_FILTERS);

    expect(
      parseCatalogFiltersFromSearch(
        "?q=stellar&tag=defi&type=file&verified=true&sort=price_asc&minPrice=1&maxPrice=10",
      ),
    ).toEqual({
      search: "stellar",
      tag: "defi",
      resourceType: "file",
      verificationStatus: "verified",
      sort: "price_asc",
      minPrice: "1",
      maxPrice: "10",
    });

    expect(parseCatalogFiltersFromSearch("?verified=pending&type=invalid&sort=bogus")).toEqual({
      ...DEFAULT_CATALOG_FILTERS,
      verificationStatus: "pending",
    });
  });

  it("serializes only active catalog filters and optional preview id", () => {
    expect(serializeCatalogFiltersToSearch(DEFAULT_CATALOG_FILTERS)).toBe("");

    const qs = serializeCatalogFiltersToSearch(
      {
        search: "soroban",
        tag: "sdk",
        resourceType: "link",
        verificationStatus: "verified",
        sort: "price_desc",
        minPrice: "2",
        maxPrice: "20",
      },
      "res-9",
    );

    const params = new URLSearchParams(qs);
    expect(params.get("q")).toBe("soroban");
    expect(params.get("tag")).toBe("sdk");
    expect(params.get("type")).toBe("link");
    expect(params.get("verified")).toBe("verified");
    expect(params.get("sort")).toBe("price_desc");
    expect(params.get("minPrice")).toBe("2");
    expect(params.get("maxPrice")).toBe("20");
    expect(params.get("preview")).toBe("res-9");
    expect(parsePreviewIdFromSearch(qs)).toBe("res-9");
  });
});
