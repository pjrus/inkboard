import { getDB } from "../storage/db";

/**
 * LRU cache of decoded page images. Pages are decoded lazily as they come
 * near the viewport and released again when the cache grows past `capacity`,
 * so a 300-page import never has 300 bitmaps resident at once.
 */
export class ImageCache {
  /** Insertion order is recency order: a hit re-inserts, eviction takes the first. */
  private entries = new Map<string, ImageBitmap>();
  private loading = new Map<
    string,
    { gen: number; itemGen: number; loadId: number; }
  >();
  private nextLoadId = 0;
  private missing = new Set<string>();
  private pass = 0;
  private lastPass = new Map<string, number>();
  private generation = 0;
  private assetGen = new Map<string, number>();

  constructor(
    private readonly onLoaded: () => void,
    private readonly capacity = 48,
  ) {}

  /** Mark the start of a render pass so visible images are never evicted mid-frame. */
  beginPass(): void {
    this.pass++;
  }

  /** Returns the bitmap if decoded; otherwise kicks off a load and returns undefined. */
  get(assetId: string): ImageBitmap | undefined {
    if (this.pass > 0) this.lastPass.set(assetId, this.pass);
    const bitmap = this.entries.get(assetId);
    if (bitmap) {
      this.entries.delete(assetId);
      this.entries.set(assetId, bitmap);
      return bitmap;
    }
    const itemGen = this.assetGen.get(assetId) ?? 0;
    const active = this.loading.get(assetId);
    const alreadyLoading = active !== undefined
      && active.gen === this.generation
      && active.itemGen === itemGen;
    if (!alreadyLoading && !this.missing.has(assetId)) {
      void this.load(assetId, this.generation, itemGen);
    }
    return undefined;
  }

  isMissing(assetId: string): boolean {
    return this.missing.has(assetId);
  }

  /** Forget a "missing" verdict, e.g. after the asset has just been written. */
  invalidate(assetId: string): void {
    this.assetGen.set(assetId, (this.assetGen.get(assetId) ?? 0) + 1);
    this.missing.delete(assetId);
    this.entries.get(assetId)?.close();
    this.entries.delete(assetId);
    this.lastPass.delete(assetId);
  }

  private isStale(assetId: string, gen: number, itemGen: number): boolean {
    return gen !== this.generation
      || itemGen !== (this.assetGen.get(assetId) ?? 0);
  }

  private async load(assetId: string, gen: number, itemGen: number) {
    const loadId = ++this.nextLoadId;
    this.loading.set(assetId, { gen, itemGen, loadId });
    try {
      const rec = await getDB().assets.get(assetId);
      if (this.isStale(assetId, gen, itemGen)) return;
      if (!rec) {
        this.missing.add(assetId);
        return;
      }
      const bitmap = await createImageBitmap(rec.blob);
      if (this.isStale(assetId, gen, itemGen)) {
        bitmap.close();
        return;
      }
      const prev = this.entries.get(assetId);
      if (prev && prev !== bitmap) prev.close();
      this.entries.set(assetId, bitmap);
      this.evict();
      this.onLoaded();
    } catch (err) {
      if (this.isStale(assetId, gen, itemGen)) return;
      console.error("Failed to decode asset", assetId, err);
      this.missing.add(assetId);
    } finally {
      if (this.loading.get(assetId)?.loadId === loadId) {
        this.loading.delete(assetId);
      }
    }
  }

  private evict() {
    for (const [id, bitmap] of this.entries) {
      if (this.entries.size <= this.capacity) return;
      // Never evict images drawn in the active render pass; otherwise zooming
      // out past `capacity` pages would thrash IndexedDB every frame.
      if (this.pass > 0 && this.lastPass.get(id) === this.pass) continue;
      bitmap.close();
      this.entries.delete(id);
      this.lastPass.delete(id);
    }
  }

  clear() {
    this.generation++;
    for (const b of this.entries.values()) b.close();
    this.entries.clear();
    this.loading.clear();
    this.missing.clear();
    this.lastPass.clear();
  }
}
