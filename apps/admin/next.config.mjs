/** @type {import('next').NextConfig} */
// `next build` always produces a static export (served by the API under /admin/),
// while `next dev` runs as a normal server with an /api proxy to the local API.
const COMMAND = process.argv[2] ?? "";
const IS_BUILD = COMMAND === "build";
const API = process.env.API_ORIGIN ?? "http://localhost:8080";

const nextConfig = IS_BUILD
  ? {
      output: "export",
      basePath: "/admin",
      images: { unoptimized: true },
      trailingSlash: true,
      eslint: { ignoreDuringBuilds: true },
      typescript: { ignoreBuildErrors: true },
      // Next 15 + React 19 export prerenders _not-found with useContext — skip it
      experimental: { ppr: false },
    }
  : {
      async rewrites() {
        return [{ source: "/api/:path*", destination: `${API}/api/:path*` }];
      },
    };

export default nextConfig;
