"use client";

import { ImagePlus, X } from "lucide-react";
import { useEffect, useState, type ChangeEvent } from "react";
import { Hint } from "@/components/ui/Sheet";
import { db } from "@/lib/db/dexie";
import { addPhotos, makeCover, removePhoto, shrinkPhoto } from "@/lib/photos/client";
import { groupPhotos, MAX_PHOTOS } from "@/lib/photos/model";
import type { ProductGroup } from "@/lib/stock/model";
import type { ProductPhoto } from "@/types/bridgewise";

const BAD_FILE = "We could not read that picture. Try a JPG or PNG photo.";

/** What to show for each photo: the copy on this phone if there is one, else the online one. */
export function usePhotoSources(photos: ProductPhoto[]): Record<string, string> {
  const [sources, setSources] = useState<Record<string, string>>({});
  const key = photos.map((p) => `${p.id} ${p.url ?? ""}`).join("|");
  useEffect(() => {
    let cancelled = false;
    const made: string[] = [];
    void (async () => {
      const next: Record<string, string> = {};
      for (const p of photos) {
        const blob = (await db.photo_blobs.get(p.id))?.blob;
        if (cancelled) return;
        if (blob) {
          const local = URL.createObjectURL(blob);
          made.push(local);
          next[p.id] = local;
        } else if (p.url) next[p.id] = p.url;
      }
      setSources(next);
    })();
    return () => {
      cancelled = true;
      made.forEach((u) => URL.revokeObjectURL(u));
    };
    // `key` stands for `photos`, which is a new array on every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return sources;
}

function Slots({
  photos,
  busy,
  onPick,
  onRemove,
  onCover,
}: {
  photos: { id: string; src?: string; waiting?: boolean }[];
  busy: boolean;
  onPick: (files: File[]) => void;
  onRemove: (id: string) => void;
  onCover: (id: string) => void;
}) {
  function picked(e: ChangeEvent<HTMLInputElement>) {
    const files = Array.from(e.target.files ?? []);
    e.target.value = ""; // so the same file can be picked again
    if (files.length) onPick(files);
  }
  return (
    <div>
      <p className="text-[14px] font-extrabold text-[#0F1A14]">Photos (optional)</p>
      <p className="hint mb-2">Up to {MAX_PHOTOS}. Buyers see them on your shop link. The first one is the cover.</p>
      <ul className="grid grid-cols-3 gap-2">
        {photos.map((p, i) => (
          <li key={p.id} className="flex flex-col gap-1">
            <div className="relative aspect-square overflow-hidden rounded-2xl bg-[#EEF3F0]">
              {p.src ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={p.src} alt={`Product photo ${i + 1}`} className="size-full object-cover" />
              ) : (
                <span className="flex size-full items-center justify-center p-1 text-center text-[11px] text-[#5D6B63]">
                  Not uploaded yet
                </span>
              )}
              <button
                type="button"
                onClick={() => onRemove(p.id)}
                aria-label={`Remove photo ${i + 1}`}
                className="absolute right-1 top-1 flex size-8 items-center justify-center rounded-full bg-black/60 text-white"
              >
                <X className="size-4" aria-hidden />
              </button>
              {p.waiting ? (
                <span className="absolute inset-x-0 bottom-0 bg-black/60 py-0.5 text-center text-[10.5px] font-bold text-white">
                  Waiting to upload
                </span>
              ) : null}
            </div>
            {i === 0 ? (
              <span className="py-1.5 text-center text-[12px] font-bold text-[#0B4D35]">Cover</span>
            ) : (
              <button type="button" onClick={() => onCover(p.id)} className="py-1.5 text-[12px] font-bold text-[#5D6B63] underline">
                Make cover
              </button>
            )}
          </li>
        ))}
        {photos.length < MAX_PHOTOS ? (
          <li>
            <label className="flex aspect-square cursor-pointer flex-col items-center justify-center gap-1 rounded-2xl border-2 border-dashed border-[#C9D6CF] text-[#0B4D35] focus-within:ring-4 focus-within:ring-[#0B4D35]/15">
              <ImagePlus className="size-6" aria-hidden />
              <span className="text-[12px] font-bold">{busy ? "Adding…" : "Add photo"}</span>
              <input type="file" accept="image/*" multiple className="sr-only" onChange={picked} disabled={busy} />
            </label>
          </li>
        ) : null}
      </ul>
    </div>
  );
}

async function shrinkAll(files: File[], room: number): Promise<{ blobs: Blob[]; problem: string | null }> {
  const blobs: Blob[] = [];
  let problem = files.length > room ? `Only ${MAX_PHOTOS} photos fit. The extra ones were left out.` : null;
  for (const f of files.slice(0, room)) {
    try {
      blobs.push(await shrinkPhoto(f));
    } catch {
      problem = BAD_FILE;
    }
  }
  return { blobs, problem };
}

/** Photos of a product that already exists. Changes are saved straight away. */
export function ProductPhotos({ group }: { group: ProductGroup }) {
  const photos = groupPhotos(group.items);
  const sources = usePhotoSources(photos);
  const [busy, setBusy] = useState(false);
  const [hint, setHint] = useState<string | null>(null);

  async function run(work: () => Promise<unknown>) {
    setHint(null);
    try {
      await work();
    } catch {
      setHint("Could not save the photo. Your phone may be low on space.");
    }
  }

  async function pick(files: File[]) {
    setBusy(true);
    await run(async () => {
      const { blobs, problem } = await shrinkAll(files, MAX_PHOTOS - photos.length);
      await addPhotos(group.key, blobs);
      setHint(problem);
    });
    setBusy(false);
  }

  return (
    <div className="flex flex-col gap-2">
      <Slots
        photos={photos.map((p) => ({ id: p.id, src: sources[p.id], waiting: !p.url && !!sources[p.id] }))}
        busy={busy}
        onPick={(f) => void pick(f)}
        onRemove={(id) => void run(() => removePhoto(group.key, id))}
        onCover={(id) => void run(() => makeCover(group.key, id))}
      />
      {hint ? <Hint>{hint}</Hint> : null}
    </div>
  );
}

export type DraftPhoto = { id: number; blob: Blob; src: string };
let draftId = 0;

/** Photos picked while adding a product, before it is saved. */
export function DraftPhotos({ photos, onChange }: { photos: DraftPhoto[]; onChange: (p: DraftPhoto[]) => void }) {
  const [busy, setBusy] = useState(false);
  const [hint, setHint] = useState<string | null>(null);

  async function pick(files: File[]) {
    setBusy(true);
    const { blobs, problem } = await shrinkAll(files, MAX_PHOTOS - photos.length);
    onChange([...photos, ...blobs.map((blob) => ({ id: ++draftId, blob, src: URL.createObjectURL(blob) }))]);
    setHint(problem);
    setBusy(false);
  }

  return (
    <div className="flex flex-col gap-2">
      <Slots
        photos={photos.map((p) => ({ id: String(p.id), src: p.src }))}
        busy={busy}
        onPick={(f) => void pick(f)}
        onRemove={(id) => onChange(photos.filter((p) => String(p.id) !== id))}
        onCover={(id) => onChange([...photos].sort((a, b) => Number(String(b.id) === id) - Number(String(a.id) === id)))}
      />
      {hint ? <Hint>{hint}</Hint> : null}
    </div>
  );
}
