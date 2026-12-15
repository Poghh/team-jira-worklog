import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  experimental: {
    /**
     * Defaults to true, and caches fetch responses across hot reloads *including*
     * ones marked `cache: 'no-store'`. This is a live view over Jira, so a stale
     * read is a bug — and one that would only appear in dev, which makes it
     * doubly confusing to chase.
     */
    serverComponentsHmrCache: false,
    /**
     * On by default since 16.1: Turbopack keeps its dev cache in .next/dev/cache
     * and never trims it. A dev server left running for days while the code is
     * edited grew it to 170 GB, and every `next dev` start then crawled reading it.
     */
    turbopackFileSystemCacheForDev: false,
  },
};

export default nextConfig;
