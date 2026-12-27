// A ZIP that doesn't compress, recordings don't get smaller. It's the files as they are, with a
// header before each and a list of them at the end, so only those are made here.

export interface Entry {
  name: string;
  size: number;
  crc: number;
  at: Date;
}

const LIMIT = 0xffffffff; // more needs ZIP64, the largest show has 2 GB
const UTF8_NAMES = 0x0800;

/** What both the header and the list say about a file. */
function fields({ name, size, crc, at }: Entry): Buffer {
  const b = Buffer.alloc(26);
  const year = Math.max(at.getUTCFullYear() - 1980, 0); // time starts there
  b.writeUInt16LE(20, 0); // the version that is needed: 2.0
  b.writeUInt16LE(UTF8_NAMES, 2);
  b.writeUInt16LE((at.getUTCHours() << 11) | (at.getUTCMinutes() << 5), 6);
  b.writeUInt16LE((year << 9) | ((at.getUTCMonth() + 1) << 5) | at.getUTCDate(), 8);
  b.writeUInt32LE(crc, 10);
  b.writeUInt32LE(size, 14);
  b.writeUInt32LE(size, 18);
  b.writeUInt16LE(Buffer.byteLength(name), 22);
  return b;
}

export const fileHeader = (e: Entry): Buffer => Buffer.concat([Buffer.from("PK\x03\x04"), fields(e), Buffer.from(e.name)]);

/** The end of the ZIP: what is in it and where. */
export function directory(entries: Entry[]): Buffer {
  let at = 0;
  const list = entries.map((e) => {
    const place = Buffer.alloc(14);
    place.writeUInt32LE(at, 10);
    at += fileHeader(e).length + e.size;
    return Buffer.concat([Buffer.from("PK\x01\x02\x14\0"), fields(e), place, Buffer.from(e.name)]);
  });
  if (at > LIMIT) throw new Error(`A ZIP of ${at} bytes`);
  const end = Buffer.alloc(22);
  end.write("PK\x05\x06");
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(list.reduce((sum, b) => sum + b.length, 0), 12);
  end.writeUInt32LE(at, 16);
  return Buffer.concat([...list, end]);
}
