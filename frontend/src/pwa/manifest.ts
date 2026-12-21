/** The web app manifest. Chrome offers to install an app whose manifest has these fields. */
export const manifest = {
  id: "/",
  name: "Speis",
  short_name: "Speis",
  description: "Vorräte im Haushalt",
  lang: "de",
  start_url: "/",
  scope: "/",
  display: "standalone" as const,
  theme_color: "#2e6a4c",
  background_color: "#f5f2ea",
  icons: [
    { src: "pwa-192x192.png", sizes: "192x192", type: "image/png" },
    { src: "pwa-512x512.png", sizes: "512x512", type: "image/png" },
    {
      src: "maskable-icon-512x512.png",
      sizes: "512x512",
      type: "image/png",
      purpose: "maskable",
    },
  ],
  shortcuts: [
    {
      name: "Auspacken",
      short_name: "Auspacken",
      description: "Bon scannen oder Vorrat hinzufügen",
      url: "/open/add",
      icons: [{ src: "pwa-192x192.png", sizes: "192x192", type: "image/png" }],
    },
    {
      name: "Einkaufsliste",
      short_name: "Einkaufen",
      description: "Geteilte Einkaufsliste öffnen",
      url: "/open/shopping",
      icons: [{ src: "pwa-192x192.png", sizes: "192x192", type: "image/png" }],
    },
    {
      name: "Kühlschrank-Check",
      short_name: "Check",
      description: "Vorräte kurz prüfen",
      url: "/open/check",
      icons: [{ src: "pwa-192x192.png", sizes: "192x192", type: "image/png" }],
    },
  ],
  share_target: {
    action: "/share-target",
    method: "POST" as const,
    enctype: "multipart/form-data" as const,
    params: {
      files: [
        {
          name: "files",
          accept: ["application/pdf", ".pdf", "image/*"],
        },
      ],
    },
  },
};
