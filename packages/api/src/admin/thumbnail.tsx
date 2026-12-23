// The picture of a selection or a category: a form field and what a submitted form means for it.
// Stored either as a pinned upload (cid) or as an external URL, never both.
import { createLogger } from "@rozhlas/core";
import { ipfs } from "@rozhlas/ipfs";
import { discardTemp, thumbnailFromBuffer } from "@rozhlas/media";
import { streamUrl } from "../queries.ts";
import { Control, Cover } from "./layout.tsx";

const log = createLogger("admin:thumbnail");
const MAX_BYTES = 8 * 1024 * 1024; // refuse oversized uploads

export interface Thumbnail {
  thumbnailUrl: string | null;
  thumbnailCid: string | null;
}

/** `shown` is the picture used now, `automatic` says where it comes from when none was set. */
export function ThumbnailField({ current, shown, automatic }: { current?: Thumbnail; shown: string | null; automatic: string }) {
  const own = current?.thumbnailCid ? "Nahraný obrázek" : current?.thumbnailUrl ? "Obrázek z adresy" : null;
  return (
    <fieldset class="thumb">
      <legend>Obrázek</legend>
      <Cover url={shown} id="thumb-preview" />
      <div class="thumb__source">
        <p class="hint">{own ?? automatic}</p>
        <label class="btn">
          Nahrát obrázek
          <input class="vh" type="file" name="thumbnailFile" accept="image/*" data-preview="thumb-preview" />
        </label>
      </div>
      <Control label="Nebo adresa obrázku" id="thumbnailUrl" hint="Nahraný obrázek má přednost, ořízne se na čtverec a uloží do IPFS.">
        <input class="input" type="url" id="thumbnailUrl" name="thumbnailUrl" value={current?.thumbnailUrl ?? ""} placeholder="https://" aria-describedby="thumbnailUrl-hint" />
      </Control>
      {own ? (
        <label class="check">
          <input type="checkbox" name="removeThumbnail" value="1" />
          Odebrat obrázek
        </label>
      ) : null}
    </fieldset>
  );
}

/** Apply the picture chosen in a submitted form. The most explicit choice wins: remove → upload
 *  (resized and pinned to IPFS) → URL → no change. Returns what went wrong, if anything did. */
export async function applyThumbnail(name: string, body: Record<string, unknown>, current: Thumbnail, save: (t: Thumbnail) => Promise<void>): Promise<string | undefined> {
  if (body.removeThumbnail === "1" || body.removeThumbnail === "on") {
    await save({ thumbnailCid: null, thumbnailUrl: null });
    return;
  }
  const file = body.thumbnailFile;
  if (file instanceof File && file.size > 0) {
    if (file.size > MAX_BYTES) return "Obrázek je moc velký, vejde se nejvýš 8 MB. Ostatní změny jsou uložené.";
    try {
      const thumb = await thumbnailFromBuffer(Buffer.from(await file.arrayBuffer()), name);
      try {
        const { cid } = await ipfs.addFile(thumb.path);
        await save({ thumbnailCid: cid, thumbnailUrl: null });
      } finally {
        await discardTemp(thumb.path);
      }
    } catch (err) {
      log.error("thumbnail upload failed", { name, err: String(err) });
      return "Obrázek se nepodařilo nahrát. Ostatní změny jsou uložené.";
    }
    return;
  }
  // Only write when the URL changed, and clear any pinned cid so the URL takes effect.
  const url = typeof body.thumbnailUrl === "string" && body.thumbnailUrl.trim() ? body.thumbnailUrl.trim() : null;
  if (url !== current.thumbnailUrl || (url && current.thumbnailCid)) await save({ thumbnailCid: null, thumbnailUrl: url });
}

export const thumbnailUrl = (t: Thumbnail): string | null => streamUrl(t.thumbnailCid) ?? t.thumbnailUrl;
