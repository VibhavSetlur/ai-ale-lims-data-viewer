import type { NextConfig } from "next";

// Dual-mode config.
//   SERVER build (default):  normal Next.js app with API routes (npm run build).
//   STATIC build:            STATIC_EXPORT=1 -> output a static site under `out/`
//                            for the modelseed.org/annotation/projects/<name> webroot.
//
// Both modes compile the same base path. The dynamic Gen2 portal uses
// NEXT_PUBLIC_BASE_PATH=/portals/<slug>; changing that slug requires a rebuild.
// Static-only image/trailing-slash behavior remains limited to STATIC_EXPORT=1.
const isStatic = process.env.STATIC_EXPORT === "1";
const basePath = process.env.NEXT_PUBLIC_BASE_PATH || "";
// Keep the default .next behavior for dev/build. Ops deploys set a separate
// per-port dist dir so a production build/start cannot clobber a running dev
// server's .next output.
const distDir = process.env.NEXT_DIST_DIR || ".next";

const pathConfig: NextConfig = {
  distDir,
  basePath: basePath || undefined,
  assetPrefix: basePath || undefined,
};

const nextConfig: NextConfig = isStatic
  ? {
      ...pathConfig,
      output: "export",
      images: { unoptimized: true },
      trailingSlash: true,
    }
  : {
      ...pathConfig,
    };

export default nextConfig;