import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  agentRules: false,
  logging: { incomingRequests: { ignore: [/^\/api\/integrations\/yandex\/callback(?:\?|$)/] } },
  experimental: {
    agentUpgrade: false,
  },
};

export default nextConfig;
