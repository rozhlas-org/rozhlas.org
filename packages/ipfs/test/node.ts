// As much of a Kubo node as the client asks for, in memory. It takes the place of fetch.
import { branchSizes, nodeOver, type Piece } from "../src/unixfs.ts";

const LEAF = 1000; // much less than Kubo's, so that a short file has a tree of several levels
const BRANCHES = 4;

type Node = { sizes: number[]; links: string[] };
const blocks = new Map<string, Uint8Array | Node>();
/** What was asked of the node: "cat", "add"… */
export const asked: string[] = [];

const save = (kind: "bafk" | "bafy", block: Uint8Array | Node): string => {
  const cid = kind + Bun.hash(block instanceof Uint8Array ? block : JSON.stringify(block)).toString(16);
  blocks.set(cid, block);
  return cid;
};
const over = (pieces: Piece[]): Piece => {
  const [sizes, tree] = [pieces.map((p) => p.size), pieces.reduce((sum, p) => sum + p.tree, 50)];
  return { cid: save("bafy", { sizes, links: pieces.map((p) => p.cid) }), size: sizes.reduce((a, b) => a + b), tree };
};
const groups = <T>(items: T[], n: number): T[][] => (items.length ? [items.slice(0, n), ...groups(items.slice(n), n)] : []);

/** Add a file the way Kubo does. */
export function put(file: Uint8Array): Piece {
  let level = Array.from({ length: Math.ceil(file.length / LEAF) || 1 }, (_, i): Piece => {
    const leaf = file.slice(i * LEAF, (i + 1) * LEAF);
    return { cid: save("bafk", leaf), size: leaf.length, tree: leaf.length };
  });
  while (level.length > 1) level = groups(level, BRANCHES).map(over);
  return level[0]!;
}

/** What the gateway would send. */
export function content(cid: string): Buffer {
  const block = blocks.get(cid)!;
  if (block instanceof Uint8Array) return Buffer.from(block);
  const inside = block.links.map(content);
  if (inside.some((b, i) => b.length !== block.sizes[i])) throw new Error(`${cid} says other sizes than its blocks have`);
  return Buffer.concat(inside);
}

const inChunks = (file: Buffer) =>
  new ReadableStream({
    start(c) {
      for (const chunk of groups([...file], 700)) c.enqueue(Uint8Array.from(chunk));
      c.close();
    },
  });

export async function node(url: string | URL | Request, init?: RequestInit): Promise<Response> {
  const { pathname, searchParams: q } = new URL(String(url));
  const call = pathname.replace("/api/v0/", "");
  const cid = q.get("arg")?.replace("/ipfs/", "") ?? "";
  asked.push(call);
  const sent = init?.body ? await ((init.body as FormData).get("file") as Blob).bytes() : new Uint8Array();
  if (call === "add") {
    const { cid: Hash, tree } = put(sent);
    return Response.json({ Hash, Size: String(tree) });
  }
  if (call === "dag/put") {
    const { Data, Links } = JSON.parse(new TextDecoder().decode(sent));
    const block = { sizes: branchSizes(Buffer.from(Data["/"].bytes, "base64")), links: Links.map((l: any) => l.Hash["/"]) };
    return Response.json({ Cid: { "/": save("bafy", block) } });
  }
  const block = blocks.get(cid);
  if (!block) return new Response("block was not found locally", { status: 500 });
  if (call === "cat") return new Response(inChunks(content(cid).subarray(0, Number(q.get("length") ?? Infinity))));
  if (call === "files/stat") return Response.json({ Size: content(cid).length, CumulativeSize: content(cid).length });
  if (call === "block/stat") return Response.json({});
  const { sizes, links } = block as Node; // dag/get
  const bytes = Buffer.from(nodeOver(sizes.map((size) => ({ cid: "", size, tree: 0 })))).toString("base64").replace(/=+$/, "");
  return Response.json({ Data: { "/": { bytes } }, Links: links.map((l, i) => ({ Hash: { "/": l }, Name: "", Tsize: sizes[i] })) });
}
