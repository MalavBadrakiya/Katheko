import { defineConfig } from "cf/config";

export default defineConfig({
  worker: {
    name: "katheko",
    compatibilityDate: "2026-12-14",
    assets: {
      htmlHandling: "auto-trailing-slash",
      notFoundHandling: "404-page",
    },
  },
});
