import Redis from "ioredis";

// Separate from customer REDIS_URLs: this connection holds platform routing and WAF state.
let cached: { url: string; client: Redis } | undefined;
export function platformRedis(): Redis | null {
  const url = process.env.PLATFORM_REDIS_URL;
  if (!url) return null;
  if (!/^rediss?:\/\//.test(url)) throw new Error("PLATFORM_REDIS_URL must use redis:// or rediss://");
  if (cached?.url !== url) {
    cached?.client.disconnect();
    const client = new Redis(url, {
      lazyConnect: true,
      enableOfflineQueue: false,
      connectTimeout: 1000,
      commandTimeout: 1000,
      maxRetriesPerRequest: 1,
      retryStrategy: () => null,
    });
    // Callers implement their own fallback; never emit credentials through an unhandled event.
    client.on("error", () => {});
    cached = { url, client };
  }
  return cached.client;
}

export async function connectedPlatformRedis(): Promise<Redis | null> {
  const client = platformRedis();
  if (client && (client.status === "wait" || client.status === "end")) await client.connect();
  if (client && client.status !== "ready") {
    await new Promise<void>((resolve, reject) => {
      const ready = () => { cleanup(); resolve(); };
      const error = () => { cleanup(); reject(new Error("Platform Redis unavailable")); };
      const timer = setTimeout(error, 1100);
      const cleanup = () => { clearTimeout(timer); client.off("ready", ready); client.off("error", error); };
      client.once("ready", ready);
      client.once("error", error);
    });
  }
  return client;
}
