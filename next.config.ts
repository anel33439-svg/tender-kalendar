import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  agentRules: false,
  logging: { incomingRequests: { ignore: [/^\/api\/(?:auth\/callback\/yandex|integrations\/yandex\/callback)\/?(?:\?|$)/] } },
  experimental: {
    agentUpgrade: false,
  },
};

export default nextConfig;
