/**
 * Redis Cache Layer for High Traffic Optimization
 * Provides L2 caching with Redis Cluster support
 */

import { createClient, createCluster, RedisClientType } from 'redis';

// A single generic client type covers both the standalone and cluster
// clients; they share the same command surface.
let redisClient: RedisClientType | null = null;
let isConnected = false;

interface CacheOptions {
  ttl?: number; // TTL in seconds
  tags?: string[]; // For cache invalidation
}

interface CacheEntry<T> {
  data: T;
  timestamp: number;
  tags: string[];
  ttl: number;
}

/**
 * Initialize Redis connection with cluster support
 */
export async function initRedis(): Promise<RedisClientType> {
  if (redisClient && isConnected) {
    return redisClient;
  }

  const redisUrl = process.env.REDIS_URL || 'redis://localhost:6379';

  let client: RedisClientType;

  if (process.env.REDIS_CLUSTER === 'true') {
    // Parse cluster nodes from REDIS_CLUSTER_NODES env var
    // Format: "host1:port1,host2:port2,host3:port3"
    const nodes = process.env.REDIS_CLUSTER_NODES?.split(',').map(node => {
      const [host, port] = node.trim().split(':');
      return { host, port: parseInt(port) };
    }) || [{ host: 'localhost', port: 6379 }];

    const cluster = createCluster({
      rootNodes: nodes.map(node => ({ url: `redis://${node.host}:${node.port}` }))
    });

    // The cluster client exposes the same command surface as a single client.
    client = cluster as unknown as RedisClientType;
  } else {
    client = createClient({ url: redisUrl });
  }

  client.on('error', (err) => {
    console.error('Redis Client Error:', err);
    isConnected = false;
  });

  client.on('connect', () => {
    isConnected = true;
    console.log('Redis connected');
  });

  client.on('reconnecting', () => {
    console.log('Redis reconnecting...');
  });

  await client.connect();
  redisClient = client;
  isConnected = true;
  return client;
}

export function getRedisClient(): RedisClientType | null {
  return redisClient;
}

export function isRedisConnected(): boolean {
  return isConnected && redisClient !== null;
}

async function getClient(): Promise<RedisClientType> {
  if (!redisClient || !isConnected) {
    await initRedis();
  }
  if (!redisClient || !isConnected) {
    throw new Error('Redis not connected');
  }
  return redisClient;
}

/**
 * Generic cache get/set with TTL and tag-based invalidation
 */
export async function cacheGet<T>(key: string): Promise<T | null> {
  try {
    const client = await getClient();
    const data = await client.get(`cache:${key}`);
    if (!data) return null;

    const entry: CacheEntry<unknown> = JSON.parse(data);
    // Check if expired
    if (entry.timestamp && Date.now() - entry.timestamp > (entry.ttl || 300) * 1000) {
      await cacheDelete(key);
      return null;
    }
    return entry.data as T;
  } catch (error) {
    console.error('Cache get error:', error);
    return null;
  }
}

export async function cacheSet<T>(key: string, data: T, options: CacheOptions = {}): Promise<void> {
  try {
    const client = await getClient();
    const entry: CacheEntry<T> = {
      data,
      timestamp: Date.now(),
      tags: options.tags || [],
      ttl: options.ttl || 300
    };
    const ttl = options.ttl || 300;
    await client.setEx(`cache:${key}`, ttl, JSON.stringify({ ...entry, ttl: options.ttl || 300 }));
  } catch (error) {
    console.error('Cache set error:', error);
  }
}

export async function cacheDelete(key: string): Promise<void> {
  try {
    const client = await getClient();
    await client.del(`cache:${key}`);
  } catch (error) {
    console.error('Cache delete error:', error);
  }
}

/**
 * Invalidate cache by tags
 */
export async function invalidateByTags(tags: string[]): Promise<void> {
  try {
    const client = await getClient();
    // Use SCAN to find keys with matching tags
    // This is a simplified version - in production, use a separate index
    for (const tag of tags) {
      const keys = await client.keys(`cache:*`);
      for (const key of keys) {
        const data = await client.get(key);
        if (data) {
          try {
            const entry = JSON.parse(data);
            if (entry.tags && entry.tags.some((t: string) => tags.includes(t))) {
              await client.del(`cache:${key}`);
            }
          } catch {
            // Ignore parse errors
          }
        }
      }
    }
  } catch (error) {
    console.error('Cache invalidate error:', error);
  }
}

/**
 * Cache with automatic refresh (stale-while-revalidate pattern)
 */
export async function getOrSet<T>(
  key: string,
  fetcher: () => Promise<T>,
  options: CacheOptions = {}
): Promise<T> {
  const cached = await cacheGet<T>(key);
  if (cached !== null) {
    return cached;
  }

  const data = await fetcher();
  await cacheSet(key, data, options);
  return data;
}

/**
 * Session store with Redis (for distributed sessions)
 */
export async function setSession(sessionId: string, data: unknown, ttlSeconds: number = 86400): Promise<void> {
  try {
    const client = await getClient();
    await client.setEx(`session:${sessionId}`, ttlSeconds, JSON.stringify(data));
  } catch (error) {
    console.error('Session set error:', error);
  }
}

export async function getSession(sessionId: string): Promise<unknown | null> {
  try {
    const client = await getClient();
    const data = await client.get(`session:${sessionId}`);
    return data ? JSON.parse(data) : null;
  } catch (error) {
    console.error('Session get error:', error);
    return null;
  }
}

export async function deleteSession(sessionId: string): Promise<void> {
  try {
    const client = await getClient();
    await client.del(`session:${sessionId}`);
  } catch (error) {
    console.error('Session delete error:', error);
  }
}

/**
 * Distributed lock using Redis
 */
export async function acquireLock(lockName: string, ttlMs: number = 10000): Promise<boolean> {
  try {
    const client = await getClient();
    const result = await client.set(`lock:${lockName}`, '1', {
      PX: ttlMs,
      NX: true
    });
    return result === 'OK';
  } catch (error) {
    console.error('Lock acquire error:', error);
    return false;
  }
}

export async function releaseLock(lockName: string): Promise<void> {
  try {
    const client = await getClient();
    await client.del(`lock:${lockName}`);
  } catch (error) {
    console.error('Lock release error:', error);
  }
}

/**
 * Pub/Sub for cache invalidation across instances
 */
export async function publishCacheInvalidation(channel: string, message: unknown): Promise<void> {
  try {
    const client = await getClient();
    await client.publish(`cache:invalidate:${channel}`, JSON.stringify(message));
  } catch (error) {
    console.error('Publish error:', error);
  }
}

export function subscribeToInvalidation(channel: string, handler: (message: string) => void): void {
  if (!redisClient) return;
  const subscriber = redisClient.duplicate();
  subscriber.connect().then(() => {
    subscriber.subscribe(`cache:invalidate:${channel}`, (message) => {
      handler(message);
    });
  });
}

export async function closeRedis(): Promise<void> {
  if (redisClient && isConnected) {
    await redisClient.quit();
    redisClient = null;
    isConnected = false;
  }
}

export default {
  initRedis,
  getRedisClient,
  isRedisConnected,
  cacheGet,
  cacheSet,
  cacheDelete,
  invalidateByTags,
  getOrSet,
  setSession,
  getSession,
  deleteSession,
  acquireLock,
  releaseLock,
  publishCacheInvalidation,
  subscribeToInvalidation,
  closeRedis
};