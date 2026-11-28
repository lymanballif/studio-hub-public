import compression from "compression";
import { constants } from "node:zlib";
import { relative, sep } from "node:path";
import type { Response } from "express";

// Keep credential and invitation responses out of compression. Business state
// and public application files benefit from smaller transfers on real networks.
export const compressDelivery = () =>
  compression({
    threshold: 1024,
    level: 4,
    brotli: { params: { [constants.BROTLI_PARAM_QUALITY]: 4 } },
    filter(request, response) {
      const path = request.path.toLowerCase();
      if (path === "/api" || path.startsWith("/api/")) {
        const businessResponse =
          (request.method === "GET" &&
            [
              "/api/state",
              "/api/studio-data/export",
              "/api/time/reports",
            ].includes(path)) ||
          (request.method === "POST" && path === "/api/actions");
        if (!businessResponse) return false;
      }
      return compression.filter(request, response);
    },
  });

// Only content-addressed build assets can be reused indefinitely. The document,
// logos, and every private API response retain their existing no-store policy.
export const staticDeliveryHeaders =
  (staticDir: string) => (response: Response, file: string) => {
    const path = relative(staticDir, file).split(sep).join("/");
    if (path.startsWith("assets/") && /-[A-Za-z0-9_-]{8,}\.[^/]+$/.test(path)) {
      response.setHeader(
        "Cache-Control",
        "public, max-age=31536000, immutable",
      );
    }
  };
