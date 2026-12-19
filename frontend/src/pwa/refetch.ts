/**
 * Downloads a failed precache file once more past the browser's HTTP cache. Workbox fetches
 * hashed assets with the default cache mode, so a 404 that a browser kept from a rolling deploy
 * would fail every install until it expired.
 */
export async function refetchFailed({
  request,
  response,
}: {
  request: Request;
  response: Response;
}): Promise<Response> {
  return response.ok ? response : fetch(request, { cache: "reload" });
}
