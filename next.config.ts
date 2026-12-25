import type { NextConfig } from "next";

const baseSecurityHeaders = [
  { key: "Referrer-Policy", value: "no-referrer" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  {
    key: "Permissions-Policy",
    value: "camera=(), microphone=(), geolocation=(), payment=()",
  },
];

const noIndexHeader = {
  key: "X-Robots-Tag",
  value: "noindex, nofollow, noarchive",
};

const nextConfig: NextConfig = {
  poweredByHeader: false,
  async headers() {
    return [
      {
        source: "/:path*",
        headers: baseSecurityHeaders,
      },
      {
        source: "/c/:path*",
        headers: [noIndexHeader],
      },
      {
        source: "/manage",
        headers: [noIndexHeader],
      },
      {
        source: "/api/:path*",
        headers: [noIndexHeader],
      },
    ];
  },
};

export default nextConfig;
