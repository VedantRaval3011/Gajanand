import type { NextConfig } from "next";

// The Personal Day Book is a separate Vercel project, served under this domain.
// Set PERSONAL_APP_URL (e.g. https://gajanand-personal.vercel.app) in this project's env.
const PERSONAL_APP_URL = (process.env.PERSONAL_APP_URL || "").replace(/\/+$/, "");

const nextConfig: NextConfig = {
  /* config options here */
  eslint: {
    // Warning: This allows production builds to successfully complete even if
    // your project has ESLint errors.
    ignoreDuringBuilds: true,
  },
  async rewrites() {
    if (!PERSONAL_APP_URL) return [];
    return [
      { source: "/personal-day-book", destination: `${PERSONAL_APP_URL}/personal-day-book` },
      { source: "/personal-day-book/:path*", destination: `${PERSONAL_APP_URL}/personal-day-book/:path*` },
    ];
  },
};

export default nextConfig;
