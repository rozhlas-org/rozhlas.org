// A file in IPFS is a tree. Its bytes are in the leaves, and a node above them says how much of the
// file is under each of its branches (UnixFS, a protobuf). So a new file can be made of the blocks of
// others without copying them: it's one more node over what is already there.

export interface Piece {
  cid: string;
  size: number; // of the file
  tree: number; // of all its blocks, roughly (Kubo's Tsize)
}

/** A protobuf whole number, seven bits in a byte. */
const varint = (n: number): number[] => (n < 128 ? [n] : [(n % 128) + 128, ...varint(Math.floor(n / 128))]);

const FILE = 2;
const SIZE = 0x18; // the third field of the message, a number
const BRANCH = 0x20; // the fourth, one for each branch

/** What the node over `pieces` says about them. */
export const nodeOver = (pieces: Piece[]): Uint8Array =>
  Uint8Array.from([0x08, FILE, SIZE, ...varint(pieces.reduce((sum, p) => sum + p.size, 0)), ...pieces.flatMap((p) => [BRANCH, ...varint(p.size)])]);

/** How much of the file is under each branch of a node. */
export function branchSizes(node: Uint8Array): number[] {
  const sizes: number[] = [];
  let at = 0;
  const number = (): number => {
    for (let n = 0, unit = 1; ; unit *= 128) {
      const byte = node[at++]!;
      n += (byte % 128) * unit;
      if (byte < 128) return n;
    }
  };
  while (at < node.length) {
    const field = number();
    const value = number();
    if (field === BRANCH) sizes.push(value);
    if (field % 8 === 2) at += value; // bytes, and the number was their length
  }
  return sizes;
}
