import { TTLCache } from '@isaacs/ttlcache';

export function createWebhookDeduplicator() {
  // Preserve the inclusive ten-minute window and refresh it on every delivery.
  const seen = new TTLCache<string, boolean>({ ttl: 600_001, checkAgeOnHas: true, updateAgeOnHas: true });

  return {
    check(id: string) {
      if (!id) { return false; }
      if (seen.has(id)) { return true; }
      seen.set(id, true);

      return false;
    },
    forget: (id: string) => seen.delete(id),
    clear: () => seen.clear()
  };
}
