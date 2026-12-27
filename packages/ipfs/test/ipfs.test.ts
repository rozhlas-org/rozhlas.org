import { afterAll, beforeAll, expect, test } from "bun:test";
import { IpfsClient } from "../src/index.ts";
import { branchSizes, nodeOver } from "../src/unixfs.ts";
import { asked, content, node, put } from "./node.ts";

const ipfs = new IpfsClient("http://node", "http://gateway");
const { fetch } = globalThis;
beforeAll(() => void (globalThis.fetch = node as typeof fetch));
afterAll(() => void (globalThis.fetch = fetch));

const file = new Uint8Array(21_500).map((_, i) => (i * 7919) >> 5); // 22 leaves, 6 nodes over them, 2 over those

test("a node says the same as Kubo's over a file of 600 000 bytes", () => {
  const kubo = "CAIYwM8kIICAECCAgBAgwM8E";
  const pieces = [262144, 262144, 75712].map((size) => ({ cid: "", size, tree: size }));
  expect(Buffer.from(nodeOver(pieces)).toString("base64")).toBe(kubo);
  expect(branchSizes(Buffer.from(kubo, "base64"))).toEqual([262144, 262144, 75712]);
  expect(branchSizes(nodeOver([{ cid: "", size: 3_000_000_000, tree: 0 }]))).toEqual([3_000_000_000]);
});

test("another beginning of a file, the rest is what was there", async () => {
  const { cid } = put(file);
  const head = await ipfs.addBytes(new TextEncoder().encode("something new. "));
  for (const from of [0, 1, 999, 1000, 4000, 15_999, 16_000, 16_001, 21_499, 21_500]) {
    asked.length = 0;
    const whole = await ipfs.join([head, ...(await ipfs.tail(cid, from))]);
    expect(content(whole.cid).equals(Buffer.concat([Buffer.from("something new. "), file.subarray(from)]))).toBe(true);
    expect(whole.size).toBe(15 + file.length - from);
    expect(asked.filter((call) => call === "add").length).toBe(from % 1000 && from < file.length ? 1 : 0); // the block that was cut
  }
});

test("a file of a single block", async () => {
  const { cid } = put(file.subarray(0, 800));
  const [rest] = await ipfs.tail(cid, 300);
  expect(content(rest!.cid).equals(Buffer.from(file.subarray(300, 800)))).toBe(true);
  expect(await ipfs.piece(cid)).toMatchObject({ cid, size: 800 });
  expect([await ipfs.has(cid), await ipfs.has("bafynothing")]).toEqual([true, false]);
  await expect(ipfs.read("bafynothing")).rejects.toThrow("not found");
});
