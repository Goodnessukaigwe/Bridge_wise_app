import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db/dexie";
import { addType, createProduct } from "@/lib/db/products";
import { addPhotos, makeCover, removePhoto, syncPhotos } from "@/lib/photos/client";
import { groupPhotos, PHOTO_MAX_BYTES } from "@/lib/photos/model";
import { deleteAccount, signUp } from "@/lib/server/authService";
import { setMailerForTests } from "@/lib/server/mailer";
import { deletePhoto, photoFolder, savePhoto } from "@/lib/server/photoService";
import { publicShop, publishShop } from "@/lib/server/shopService";
import { memoryStore } from "@/lib/server/storeMemory";
import { buildPublishItems } from "@/lib/shop/publish";
import { groupKey } from "@/lib/stock/model";

let calls: string[] = [];
let status = 200;

vi.mock("@/lib/auth/client", () => ({
  currentAccount: () => ({ userId: "u1", email: "v@example.com" }),
  authFetch: async (url: string, init?: RequestInit) => {
    calls.push(`${init?.method} ${url}`);
    const id = new URL(url, "http://x").searchParams.get("id");
    return new Response(JSON.stringify({ url: `https://photos.test/f/${id}.jpg` }), { status });
  },
}));

const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2]);
const blob = () => new Blob([jpeg], { type: "image/jpeg" });
const ID = "a".repeat(32);

beforeEach(async () => {
  process.env.AUTH_JWT_SECRET = "test-secret-that-is-long-enough-for-hs256";
  await db.delete();
  await db.open();
  calls = [];
  status = 200;
  vi.stubGlobal("navigator", { onLine: true });
});
afterEach(async () => {
  vi.unstubAllGlobals();
  setMailerForTests(null);
  await db.delete();
});

const product = async () => {
  const [sku] = await createProduct({ name: "Bag", price: 100 });
  return groupKey(sku);
};
const photosNow = async () => groupPhotos(await db.inventory.toArray());

describe("photos on the phone", () => {
  it("keeps at most three and stores no extra files", async () => {
    const key = await product();
    expect(await addPhotos(key, [blob(), blob()])).toBe(2);
    expect(await addPhotos(key, [blob(), blob()])).toBe(1);
    expect(await photosNow()).toHaveLength(3);
    expect(await db.photo_blobs.count()).toBe(3);
  });

  it("shares photos with every type, including one added later", async () => {
    const [a] = await createProduct({ name: "Shoe", types: [{ label: "S" }, { label: "M" }] });
    await addPhotos(groupKey(a), [blob()]);
    await addType(groupKey(a), { label: "L" });
    const items = await db.inventory.toArray();
    expect(items.filter((s) => s.photos?.length === 1)).toHaveLength(2);
    expect(groupPhotos(items)).toHaveLength(1);
  });

  it("uploads, publishes only uploaded photos, and removes them online", async () => {
    const key = await product();
    await addPhotos(key, [blob(), blob()]);
    expect(buildPublishItems(await db.inventory.toArray())[0].photos).toBeUndefined();
    await syncPhotos();
    const [first, second] = await photosNow();
    expect(buildPublishItems(await db.inventory.toArray())[0].photos).toEqual([first.url, second.url]);

    await makeCover(key, second.id);
    expect((await photosNow())[0].id).toBe(second.id);

    await removePhoto(key, first.id);
    await syncPhotos();
    expect(calls.at(-1)).toBe(`DELETE /api/store/photo?id=${first.id}`);
    expect(await db.photo_blobs.get(first.id)).toBeUndefined();
  });

  it("keeps a photo waiting when the upload fails", async () => {
    const key = await product();
    await addPhotos(key, [blob()]);
    status = 503;
    await syncPhotos();
    expect((await photosNow())[0].url).toBeUndefined();
    expect((await db.photo_blobs.toArray())[0].state).toBe("upload");
    status = 200;
    await syncPhotos();
    expect((await photosNow())[0].url).toBeTruthy();
  });
});

describe("photos on the server", () => {
  it("accepts only small JPEGs with a safe id", async () => {
    const { store, files } = memoryStore();
    expect((await savePhoto(store, "u1", "../../x", jpeg)).ok).toBe(false);
    expect((await savePhoto(store, "u1", ID, new Uint8Array([1, 2, 3, 4]))).ok).toBe(false);
    const big = new Uint8Array(PHOTO_MAX_BYTES + 1);
    big.set(jpeg);
    expect((await savePhoto(store, "u1", ID, big)).ok).toBe(false);
    expect(files.size).toBe(0);
    expect((await savePhoto(store, "u1", ID, jpeg)).ok).toBe(true);
    await deletePhoto(store, "u2", ID); // another vendor cannot remove it
    expect(files.size).toBe(1);
  });

  it("shows buyers only the vendor's own photo addresses", async () => {
    const { store } = memoryStore();
    const mine = store.photos.url(`${photoFolder("u1")}/${ID}.jpg`);
    const theirs = store.photos.url(`${photoFolder("u2")}/${ID}.jpg`);
    const r = await publishShop(store, "u1", {
      enabled: true,
      whatsapp_number: "08030001111",
      items: [{ sku_id: "s1", name: "Bag", price: 100, photos: [theirs, "https://evil.example/a.jpg", mine] }],
    });
    if (!r.ok) throw new Error(r.error);
    expect((await publicShop(store, r.slug))?.items[0].photos).toEqual([mine]);
  });

  it("deletes a vendor's photos with the account", async () => {
    const { store, files, users } = memoryStore();
    setMailerForTests(() => {});
    await signUp(store, { email: "v@example.com", password: "password123", consent: true, ip: "1" });
    const userId = [...users.keys()][0];
    await savePhoto(store, userId, ID, jpeg);
    expect((await deleteAccount(store, { userId, password: "password123" })).ok).toBe(true);
    expect(files.size).toBe(0);
  });
});
