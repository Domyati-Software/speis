import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/robots.txt")({
  server: {
    handlers: {
      GET: () => new Response(`User-agent: *\nAllow: /\nSitemap: ${__SITE_URL__}/sitemap.xml\n`),
    },
  },
});
