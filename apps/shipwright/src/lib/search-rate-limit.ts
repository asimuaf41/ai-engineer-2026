// Short limits (Day 12): 30 code searches a minute per person, 1 live re-check a minute per finding, and 5 AI fixes an hour per app
// (Day 18). Server only.
// Counters live in Upstash Redis when it is configured (exact across all servers, same settings as the daily quota in quota.ts).
// Without Redis we count in memory: fine for local dev, looser on Vercel (each server instance counts on its own).
// If Redis is configured but fails, we do NOT let calls through unlimited (they cost money or touch a founder's project): we fall back
// to the memory counter, which still caps each server instance.
import "server-only";
import { Redis } from "@upstash/redis";
import { env } from "@/env";
import { checkWindow, type CounterStore, type WindowResult } from "@/lib/rate-limit-core";

export const SEARCHES_PER_MINUTE = 30;
const MAX_MEMORY_KEYS = 10_000; // a flood of different people can't grow the map for ever

function memoryStore(): CounterStore {
  const values = new Map<string, { value: number; expiresAt: number }>();
  return {
    async incr(key, ttlSeconds) {
      const now = Date.now();
      // Forget finished windows, and if it is still too big (a flood inside one window) the oldest entries first.
      for (const [name, entry] of values) if (entry.expiresAt <= now) values.delete(name);
      for (const oldest of values.keys()) {
        if (values.size < MAX_MEMORY_KEYS) break;
        values.delete(oldest);
      }
      const entry = values.get(key) ?? { value: 0, expiresAt: now + ttlSeconds * 1000 };
      entry.value += 1;
      values.set(key, entry);
      return entry.value;
    },
  };
}

function redisStore(redis: Redis): CounterStore {
  return {
    async incr(key, ttlSeconds) {
      const value = await redis.incr(key);
      if (value === 1) await redis.expire(key, ttlSeconds);
      return value;
    },
  };
}

const local = memoryStore();
let shared: CounterStore | undefined;
function getShared(): CounterStore | null {
  if (shared) return shared;
  const url = env.UPSTASH_REDIS_REST_URL;
  const token = env.UPSTASH_REDIS_REST_TOKEN;
  if (!url || !token) return null;
  shared = redisStore(new Redis({ url, token }));
  return shared;
}

async function allow(key: string, limit: number, windowSeconds = 60): Promise<WindowResult> {
  const input = { key, limit, windowSeconds, nowMs: Date.now() };
  const redis = getShared();
  if (redis) {
    try {
      return await checkWindow(redis, input);
    } catch {
      console.warn("[rate-limit] store unavailable, using the per-server counter");
    }
  }
  return checkWindow(local, input);
}

export const allowSearch = (userId: string): Promise<WindowResult> => allow(`rl:search:${userId}`, SEARCHES_PER_MINUTE);

// The windows are clock minutes: two clicks on either side of a minute boundary can both pass.
export const allowRecheck = (findingId: string): Promise<WindowResult> => allow(`rl:recheck:${findingId}`, 1);

export const AI_FIXES_PER_HOUR = 5;
// Each AI fix costs us money (up to $0.40). Clock hours, like the other windows.
export const allowAiFix = (appId: string): Promise<WindowResult> => allow(`rl:fix:${appId}`, AI_FIXES_PER_HOUR, 60 * 60);

// "Refresh" on a pull request asks GitHub, so once every 10 seconds per fix is plenty.
export const allowPrRefresh = (orgId: string, fixId: string): Promise<WindowResult> => allow(`rl:fixpr:${orgId}:${fixId}`, 1, 10);

// The report API (/api/v1/apps/:appId/report): 60 a minute per person. Web and phone share the same allowance.
export const REPORTS_PER_MINUTE = 60;
export const allowReport = (userId: string): Promise<WindowResult> => allow(`rl:report:${userId}`, REPORTS_PER_MINUTE);

// Team invites send email to any address an admin types, so a workspace gets a ceiling.
export const INVITES_PER_HOUR = 20;
// Counted per person too: anyone can make more workspaces.
export async function allowInvite(orgId: string, userId: string): Promise<WindowResult> {
  const mine = await allow(`rl:invite:user:${userId}`, INVITES_PER_HOUR, 60 * 60);
  return mine.ok ? allow(`rl:invite:org:${orgId}`, INVITES_PER_HOUR, 60 * 60) : mine;
}
