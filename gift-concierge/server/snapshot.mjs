// Read-only access to data/snapshot.sqlite (built by scripts/build-demo-data.mjs), for showing products the app
// refers to by id only, such as a demo recipient's gift history. Missing file or item: null, never an error.
import fs from "node:fs";
import { DatabaseSync } from "node:sqlite";

export function openSnapshot(file) {
  let db = null, mtime = 0;
  const handle = () => {
    try {
      const now = fs.statSync(file).mtimeMs;
      if (!db || now !== mtime) { db?.close(); db = new DatabaseSync(file, { readOnly: true }); mtime = now; }
      return db;
    } catch { db = null; return null; }
  };
  return {
    /** One product as the page shows it: name, price, picture and link. */
    product(id) {
      try {
        const row = handle()?.prepare("SELECT product_id, title, price_cents, image_url, thumbnail_url, product_url, available FROM products WHERE product_id = ?").get(String(id));
        return row ? { id: row.product_id, title: row.title, price: row.price_cents == null ? null : row.price_cents / 100,
          image: row.thumbnail_url || row.image_url || null, url: row.product_url, available: Boolean(row.available) } : null;
      } catch { return null; }
    }
  };
}
