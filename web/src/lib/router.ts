import type { CatalogFilters, CatalogSort } from "../api/resources.js";

export type AppRoute =
  | { name: "catalog" }
  | { name: "resource"; resourceId: string }
  | { name: "creator" }
  | { name: "purchases" }
  | { name: "analytics" }
  | { name: "leaderboard" }
  | { name: "agent" };

export const DEFAULT_CATALOG_FILTERS: CatalogFilters = {
  search: "",
  tag: "",
  minPrice: "",
  maxPrice: "",
  verificationStatus: "all",
  resourceType: "all",
  sort: "newest",
};

const VALID_RESOURCE_TYPES = new Set(["file", "link"]);
const VALID_VERIFICATION_STATUSES = new Set(["verified", "pending", "rejected"]);
const VALID_SORTS = new Set<CatalogSort>(["newest", "price_asc", "price_desc", "title"]);

export function parseRoute(pathname: string): AppRoute {
  const normalized = pathname.replace(/\/+$/, "") || "/";

  if (normalized === "/") {
    return { name: "catalog" };
  }

  const resourceMatch = /^\/resources\/([^/]+)$/.exec(normalized);
  if (resourceMatch) {
    try {
      return { name: "resource", resourceId: decodeURIComponent(resourceMatch[1]) };
    } catch {
      return { name: "resource", resourceId: resourceMatch[1] };
    }
  }

  if (normalized === "/creator" || normalized === "/dashboard") {
    return { name: "creator" };
  }
  if (normalized === "/purchases") {
    return { name: "purchases" };
  }
  if (normalized === "/analytics") {
    return { name: "analytics" };
  }
  if (normalized === "/leaderboard") {
    return { name: "leaderboard" };
  }
  if (normalized === "/agent") {
    return { name: "agent" };
  }

  return { name: "catalog" };
}

export function routeToPath(route: AppRoute): string {
  switch (route.name) {
    case "catalog":
      return "/";
    case "resource":
      return `/resources/${encodeURIComponent(route.resourceId)}`;
    case "creator":
      return "/creator";
    case "purchases":
      return "/purchases";
    case "analytics":
      return "/analytics";
    case "leaderboard":
      return "/leaderboard";
    case "agent":
      return "/agent";
  }
}

export function parseCatalogFiltersFromSearch(search: string): CatalogFilters {
  const params = new URLSearchParams(search);

  const q = params.get("q") ?? params.get("search") ?? "";
  const tag = params.get("tag") ?? "";
  const minPrice = params.get("minPrice") ?? "";
  const maxPrice = params.get("maxPrice") ?? "";

  const rawType = (params.get("type") ?? params.get("resourceType") ?? "").toLowerCase();
  const resourceType = VALID_RESOURCE_TYPES.has(rawType)
    ? (rawType as CatalogFilters["resourceType"])
    : "all";

  const rawVerified = (params.get("verified") ?? params.get("verificationStatus") ?? "").toLowerCase();
  let verificationStatus: CatalogFilters["verificationStatus"] = "all";
  if (rawVerified === "true" || rawVerified === "1" || rawVerified === "verified") {
    verificationStatus = "verified";
  } else if (VALID_VERIFICATION_STATUSES.has(rawVerified)) {
    verificationStatus = rawVerified as CatalogFilters["verificationStatus"];
  }

  const rawSort = (params.get("sort") ?? "").toLowerCase() as CatalogSort;
  const sort: CatalogSort = VALID_SORTS.has(rawSort) ? rawSort : "newest";

  return {
    search: q,
    tag,
    minPrice,
    maxPrice,
    verificationStatus,
    resourceType,
    sort,
  };
}

export function serializeCatalogFiltersToSearch(
  filters: CatalogFilters,
  previewId?: string | null,
): string {
  const params = new URLSearchParams();

  if (filters.search) params.set("q", filters.search);
  if (filters.tag) params.set("tag", filters.tag);
  if (filters.resourceType && filters.resourceType !== "all") {
    params.set("type", filters.resourceType);
  }
  if (filters.verificationStatus && filters.verificationStatus !== "all") {
    params.set("verified", filters.verificationStatus);
  }
  if (filters.sort && filters.sort !== "newest") {
    params.set("sort", filters.sort);
  }
  if (filters.minPrice) params.set("minPrice", filters.minPrice);
  if (filters.maxPrice) params.set("maxPrice", filters.maxPrice);
  if (previewId) params.set("preview", previewId);

  const qs = params.toString();
  return qs ? `?${qs}` : "";
}

export function parsePreviewIdFromSearch(search: string): string | null {
  const value = new URLSearchParams(search).get("preview");
  return value && value.trim() ? value : null;
}
