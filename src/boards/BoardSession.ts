import { CanvasDocument } from "../document/crdt";
import { DocumentPersistence } from "../document/persistence";
import type { Viewport } from "../document/schema";
import { type BoardRecord, getDB } from "../storage/db";
import { boardRepository } from "./BoardRepository";

/**
 * Everything needed to work on one open board: the CRDT document and its
 * persistence pipeline. The document lives in this browser and nowhere else.
 */
export class BoardSession {
  private viewportTimer: ReturnType<typeof setTimeout> | null = null;
  private closed = false;
  private closePromise: Promise<void> | null = null;

  private constructor(
    readonly board: BoardRecord,
    readonly doc: CanvasDocument,
    readonly persistence: DocumentPersistence,
  ) {}

  static async open(boardId: string): Promise<BoardSession> {
    const board = await boardRepository.get(boardId);
    if (!board) throw new Error("Board not found");
    const doc = new CanvasDocument();
    const persistence = new DocumentPersistence(boardId, doc);
    await persistence.load();
    persistence.start();
    doc.ensureBackground();
    return new BoardSession(board, doc, persistence);
  }

  /** Debounced: the viewport changes on every pan frame. */
  saveViewport(vp: Viewport) {
    if (this.closed) return;
    if (this.viewportTimer) clearTimeout(this.viewportTimer);
    this.viewportTimer = setTimeout(() => {
      this.viewportTimer = null;
      void boardRepository.saveViewport(this.board.id, vp);
    }, 400);
  }

  async close(finalViewport?: Viewport) {
    if (this.closePromise) return this.closePromise;
    this.closed = true;
    this.closePromise = (async () => {
      if (this.viewportTimer) clearTimeout(this.viewportTimer);
      if (finalViewport) {
        await boardRepository.saveViewport(this.board.id, finalViewport);
      }
      await this.persistence.destroy();
      await this.sweepOrphanedAssets();
      this.doc.destroy();
    })();
    return this.closePromise;
  }

  /** Delete IndexedDB assets no longer referenced by any object on this board. */
  private async sweepOrphanedAssets() {
    try {
      const referenced = new Set<string>();
      for (const o of this.doc.getAll()) {
        if (o.type === "image") referenced.add(o.assetId);
      }
      this.doc.pdfDocuments.forEach((m) => {
        const src = m.get("sourceAssetId");
        if (typeof src === "string") referenced.add(src);
      });
      const db = getDB();
      const allAssetIds = await db.assets
        .where("boardId")
        .equals(this.board.id)
        .primaryKeys();
      const orphanIds = allAssetIds.filter((id) => !referenced.has(id));
      if (orphanIds.length > 0) {
        await db.assets.bulkDelete(orphanIds);
      }
    } catch (err) {
      console.warn("Could not sweep orphaned assets on close", err);
    }
  }
}
