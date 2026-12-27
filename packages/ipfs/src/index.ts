import { basename } from "node:path";
import { config, createLogger } from "@rozhlas/core";
import { branchSizes, nodeOver, type Piece } from "./unixfs.ts";

export type { Piece } from "./unixfs.ts";

const log = createLogger("ipfs");

// A Kubo that accepts the connection but never answers would hold a worker slot forever.
const ADD_TIMEOUT_MS = 5 * 60_000;
const VERIFY_TIMEOUT_MS = 60_000;
const READ_TIMEOUT_MS = 5 * 60_000;

export interface AddResult {
  cid: string;
  size: number;
}

export interface VerifyResult {
  streamable: boolean;
  status: number;
  contentType: string | null;
  contentLength: number | null;
}

/** Thin client over the Kubo RPC API (`/api/v0`) + HTTP gateway. */
export class IpfsClient {
  constructor(
    private readonly apiUrl: string,
    private readonly gatewayUrl: string,
  ) {}

  /** Add a local file, pin it, and return its CIDv1. Caller deletes the temp file after. */
  async addFile(path: string): Promise<AddResult> {
    const form = new FormData();
    form.append("file", Bun.file(path), basename(path));

    const url = `${this.apiUrl}/api/v0/add?cid-version=1&pin=true&quieter=true`;
    const res = await fetch(url, { method: "POST", body: form, signal: AbortSignal.timeout(ADD_TIMEOUT_MS) });
    if (!res.ok) {
      throw new Error(`ipfs add failed: ${res.status} ${await res.text()}`);
    }
    // Kubo streams NDJSON; the final line is the root object.
    const text = (await res.text()).trim();
    const lines = text.split("\n").filter(Boolean);
    const last = JSON.parse(lines[lines.length - 1]!) as {
      Hash: string;
      Size: string;
    };
    log.debug("added", { cid: last.Hash, size: last.Size });
    return { cid: last.Hash, size: Number(last.Size) };
  }

  private async rpc(call: string, body?: FormData): Promise<Response> {
    const res = await fetch(`${this.apiUrl}/api/v0/${call}`, { method: "POST", body, signal: AbortSignal.timeout(READ_TIMEOUT_MS) });
    if (!res.ok) throw new Error(`ipfs ${call.split("?")[0]} failed: ${res.status} ${await res.text()}`);
    return res;
  }

  // ---- files made of what is already here ----
  // Nothing pins them, so `ipfs repo gc` would throw them out. They are made again when asked for.

  /** A file as it comes. */
  async stream(cid: string): Promise<ReadableStream<Uint8Array>> {
    return (await this.rpc(`cat?arg=${cid}`)).body!;
  }

  /** A whole file, or its first `length` bytes. */
  async read(cid: string, length?: number): Promise<Uint8Array> {
    const res = await this.rpc(`cat?arg=${cid}${length === undefined ? "" : `&length=${length}`}`);
    return new Uint8Array(await res.arrayBuffer()); // bytes() isn't always a Uint8Array in Bun 1.3
  }

  async has(cid: string): Promise<boolean> {
    return this.rpc(`block/stat?arg=${cid}&offline=true`).then(() => true, () => false);
  }

  async piece(cid: string): Promise<Piece> {
    const stat = (await (await this.rpc(`files/stat?arg=/ipfs/${cid}`)).json()) as { Size: number; CumulativeSize: number };
    return { cid, size: stat.Size, tree: stat.CumulativeSize };
  }

  async addBytes(bytes: Uint8Array): Promise<Piece> {
    const form = new FormData();
    form.append("file", new Blob([bytes as Uint8Array<ArrayBuffer>]));
    const added = (await (await this.rpc("add?cid-version=1&pin=false&quieter=true", form)).json()) as { Hash: string; Size: string };
    return { cid: added.Hash, size: bytes.length, tree: Number(added.Size) };
  }

  /** A file from byte `from` to its end: the blocks it has. Only the one that `from` is in gets cut. */
  async tail(cid: string, from: number): Promise<Piece[]> {
    if (cid.startsWith("bafk")) return [await this.addBytes((await this.read(cid)).subarray(from))]; // a bare block
    const node = (await (await this.rpc(`dag/get?arg=${cid}`)).json()) as {
      Data: { "/": { bytes: string } };
      Links: { Hash: { "/": string }; Tsize: number }[];
    };
    const sizes = branchSizes(Buffer.from(node.Data["/"].bytes, "base64"));
    const branches = node.Links.map((l, i): Piece => ({ cid: l.Hash["/"], size: sizes[i]!, tree: l.Tsize }));
    if (!branches.length) throw new Error(`${cid} has its bytes in the node itself`); // Kubo doesn't make such
    let at = 0;
    const cut = branches.findIndex((b) => (at += b.size) > from);
    if (cut < 0) return [];
    const { cid: inside, size } = branches[cut]!;
    const start = at - size;
    return [...(from === start ? [branches[cut]!] : await this.tail(inside, from - start)), ...branches.slice(cut + 1)];
  }

  /** One file made of several, one after another. */
  async join(pieces: Piece[]): Promise<Piece> {
    const node = {
      Data: { "/": { bytes: Buffer.from(nodeOver(pieces)).toString("base64").replace(/=+$/, "") } },
      Links: pieces.map((p) => ({ Hash: { "/": p.cid }, Name: "", Tsize: p.tree })),
    };
    const form = new FormData();
    form.append("file", new Blob([JSON.stringify(node)]));
    const put = (await (await this.rpc("dag/put?store-codec=dag-pb&input-codec=dag-json&pin=false", form)).json()) as { Cid: { "/": string } };
    const sum = (what: "size" | "tree") => pieces.reduce((all, p) => all + p[what], 0);
    return { cid: put.Cid["/"], size: sum("size"), tree: sum("tree") };
  }

  /** Public gateway URL for streaming a CID. */
  gatewayFor(cid: string): string {
    return `${this.gatewayUrl}/ipfs/${cid}`;
  }

  /**
   * Confirm the CID is streamable through the gateway via a 1-byte range request
   * (cheap; proves range support, which players need for seeking).
   */
  async verifyStreamable(cid: string): Promise<VerifyResult> {
    const res = await fetch(this.gatewayFor(cid), {
      headers: { Range: "bytes=0-0" },
      signal: AbortSignal.timeout(VERIFY_TIMEOUT_MS),
    });
    const streamable = res.status === 206 || res.status === 200;
    const totalFromRange = res.headers
      .get("content-range")
      ?.split("/")
      .pop();
    const contentLength = totalFromRange
      ? Number(totalFromRange)
      : res.headers.get("content-length")
        ? Number(res.headers.get("content-length"))
        : null;
    await res.body?.cancel();
    return {
      streamable,
      status: res.status,
      contentType: res.headers.get("content-type"),
      contentLength: Number.isNaN(contentLength as number) ? null : contentLength,
    };
  }
}

/** Default client built from env config. */
export const ipfs = new IpfsClient(config.IPFS_API_URL, config.IPFS_GATEWAY_URL);
