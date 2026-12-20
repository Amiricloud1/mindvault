import { useCallback, useEffect, useMemo, useState } from "react";
import { parseRoute, type AppRoute } from "../lib/router.js";

const NAVIGATE_EVENT = "mindvault:navigate";

export interface RouterLocation {
  pathname: string;
  search: string;
}

function readWindowLocation(): RouterLocation {
  return {
    pathname: window.location.pathname || "/",
    search: window.location.search || "",
  };
}

export interface NavigateOptions {
  replace?: boolean;
}

export interface RouterState {
  route: AppRoute;
  pathname: string;
  search: string;
  navigate: (to: string, options?: NavigateOptions) => void;
  goBack: (fallbackPath?: string) => void;
}

/**
 * Lightweight History API router synced with window.location and popstate.
 */
export function useRouter(): RouterState {
  const [location, setLocation] = useState<RouterLocation>(readWindowLocation);

  useEffect(() => {
    const sync = () => setLocation(readWindowLocation());
    window.addEventListener("popstate", sync);
    window.addEventListener(NAVIGATE_EVENT, sync);
    return () => {
      window.removeEventListener("popstate", sync);
      window.removeEventListener(NAVIGATE_EVENT, sync);
    };
  }, []);

  const navigate = useCallback((to: string, options: NavigateOptions = {}) => {
    const url = new URL(to, window.location.origin);
    const nextPathname = url.pathname || "/";
    const nextSearch = url.search || "";
    const target = `${nextPathname}${nextSearch}`;
    const current = `${window.location.pathname || "/"}${window.location.search || ""}`;

    if (target === current) return;

    if (options.replace) {
      window.history.replaceState(null, "", target);
    } else {
      window.history.pushState(null, "", target);
    }

    setLocation({ pathname: nextPathname, search: nextSearch });
    window.dispatchEvent(new Event(NAVIGATE_EVENT));
  }, []);

  const goBack = useCallback(
    (fallbackPath = "/") => {
      if (window.history.length > 1) {
        window.history.back();
      } else {
        navigate(fallbackPath);
      }
    },
    [navigate],
  );

  const route = useMemo(() => parseRoute(location.pathname), [location.pathname]);

  return {
    route,
    pathname: location.pathname,
    search: location.search,
    navigate,
    goBack,
  };
}
