const routes: Readonly<Record<string, readonly string[]>> = {
  GET: [
    "/companion/",
    "/companion/assets/:asset",
    "/api/v1/account",
    "/api/v1/companion/servers",
    "/api/v1/companion/servers/:id",
    ...[
      "health",
      "incidents",
      "incident-export",
      "quick-start",
      "quick-start/:requestId",
    ].map((path) => `/api/v1/companion/servers/:id/${path}`),
  ],
  POST: [
    "/api/v1/auth/login",
    "/api/v1/auth/challenge",
    "/api/v1/auth/logout",
    ...["incident-note", "incident-mute", "quick-start"].map(
      (path) => `/api/v1/companion/servers/:id/${path}`,
    ),
  ],
};
export function companionRouteAllowed(
  method: string,
  route: string | undefined,
) {
  return Boolean(
    route && routes[method === "HEAD" ? "GET" : method]?.includes(route),
  );
}
