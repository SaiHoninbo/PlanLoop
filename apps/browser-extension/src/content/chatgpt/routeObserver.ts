type RouteObserverWindow = Pick<Window, "addEventListener" | "removeEventListener" | "setInterval" | "clearInterval"> & {
  location: Pick<Location, "pathname">;
};

const DEFAULT_ROUTE_POLL_INTERVAL_MS = 250;

export function createRouteObserver(
  target: RouteObserverWindow,
  onRouteChange: () => void,
  pollIntervalMs = DEFAULT_ROUTE_POLL_INTERVAL_MS,
): () => void {
  let lastPathname = target.location.pathname;
  let stopped = false;

  const checkForRouteChange = (): void => {
    if (stopped) return;
    const nextPathname = target.location.pathname;
    if (nextPathname === lastPathname) return;
    lastPathname = nextPathname;
    onRouteChange();
  };

  target.addEventListener("popstate", checkForRouteChange);
  target.addEventListener("hashchange", checkForRouteChange);
  const pollHandle = target.setInterval(checkForRouteChange, pollIntervalMs);

  return (): void => {
    if (stopped) return;
    stopped = true;
    target.clearInterval(pollHandle);
    target.removeEventListener("popstate", checkForRouteChange);
    target.removeEventListener("hashchange", checkForRouteChange);
  };
}
