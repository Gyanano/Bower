export interface BoundedLruCacheOptions<K, V> {
  maxEntries: number;
  maxWeight?: number;
  weigh?: (value: V, key: K) => number;
  onEvict?: (value: V, key: K) => void;
}

/**
 * Small deterministic LRU used for renderer-side offline media object URLs. The main-process
 * catalog service enforces the authoritative disk budget (files + total bytes); this cache
 * bounds in-memory blob URLs for the rendered gallery.
 */
export class BoundedLruCache<K, V> {
  private readonly map = new Map<K, { value: V; weight: number }>();
  private readonly maxEntries: number;
  private readonly maxWeight: number;
  private readonly weigh: (value: V, key: K) => number;
  private readonly onEvict?: (value: V, key: K) => void;
  private total = 0;

  constructor(options: BoundedLruCacheOptions<K, V>) {
    this.maxEntries = Math.max(1, Math.floor(options.maxEntries));
    this.maxWeight = Math.max(1, Math.floor(options.maxWeight ?? Number.MAX_SAFE_INTEGER));
    this.weigh = options.weigh ?? (() => 1);
    this.onEvict = options.onEvict;
  }

  get size(): number {
    return this.map.size;
  }

  get totalWeight(): number {
    return this.total;
  }

  get(key: K): V | undefined {
    const entry = this.map.get(key);
    if (!entry) return undefined;
    this.map.delete(key);
    this.map.set(key, entry);
    return entry.value;
  }

  has(key: K): boolean {
    return this.map.has(key);
  }

  set(key: K, value: V): void {
    const existing = this.map.get(key);
    if (existing) {
      this.total -= existing.weight;
      this.map.delete(key);
    }
    const weight = Math.max(0, this.weigh(value, key));
    if (weight > this.maxWeight) {
      this.onEvict?.(value, key);
      return;
    }
    this.map.set(key, { value, weight });
    this.total += weight;
    this.trim();
  }

  delete(key: K): boolean {
    const existing = this.map.get(key);
    if (!existing) return false;
    this.map.delete(key);
    this.total -= existing.weight;
    this.onEvict?.(existing.value, key);
    return true;
  }

  clear(): void {
    const entries = [...this.map.entries()];
    this.map.clear();
    this.total = 0;
    for (const [key, entry] of entries) {
      this.onEvict?.(entry.value, key);
    }
  }

  keys(): K[] {
    return [...this.map.keys()];
  }

  private trim(): void {
    while (this.map.size > this.maxEntries || this.total > this.maxWeight) {
      const oldest = this.map.entries().next().value as
        | [K, { value: V; weight: number }]
        | undefined;
      if (!oldest) break;
      const [key, entry] = oldest;
      this.map.delete(key);
      this.total -= entry.weight;
      this.onEvict?.(entry.value, key);
    }
  }
}
