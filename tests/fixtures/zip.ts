import { deflateRawSync } from "node:zlib";

export interface ZipEntryFixture {
  name: string;
  content?: Uint8Array;
  kind?: "file" | "directory" | "symlink" | "fifo";
  compression?: "store" | "deflate" | "unsupported";
  declaredSizeBytes?: number;
  declaredCrc32?: number;
  truncatedPayloadBytes?: number;
  corruptPayload?: boolean;
}

function createCrc32Table(): Uint32Array {
  const table = new Uint32Array(256);
  for (let index = 0; index < table.length; index += 1) {
    let value = index;
    for (let bit = 0; bit < 8; bit += 1) {
      value = (value & 1) !== 0 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    }
    table[index] = value >>> 0;
  }
  return table;
}

const crc32Table = createCrc32Table();

function crc32(data: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of data) {
    crc = (crc >>> 8) ^ (crc32Table[(crc ^ byte) & 0xff] ?? 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

export function createZip(entries: readonly ZipEntryFixture[]): Buffer {
  const localRecords: Buffer[] = [];
  const centralRecords: Buffer[] = [];
  const dataOffsets: number[] = [];
  let localOffset = 0;

  for (const fixture of entries) {
    const name = Buffer.from(fixture.name, "utf8");
    const originalContent = Buffer.from(fixture.content ?? []);
    const content =
      fixture.kind === "directory" ? Buffer.alloc(0) : originalContent;
    const compressionMethod =
      fixture.compression === "deflate"
        ? 8
        : fixture.compression === "unsupported"
          ? 12
          : 0;
    const completePayload =
      compressionMethod === 8 ? deflateRawSync(content) : content;
    const payload =
      fixture.truncatedPayloadBytes === undefined
        ? completePayload
        : completePayload.subarray(
            0,
            Math.max(0, completePayload.length - fixture.truncatedPayloadBytes),
          );
    const declaredSizeBytes = fixture.declaredSizeBytes ?? content.length;
    const checksum = fixture.declaredCrc32 ?? crc32(content);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(compressionMethod, 8);
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0, 12);
    local.writeUInt32LE(checksum, 14);
    local.writeUInt32LE(completePayload.length, 18);
    local.writeUInt32LE(declaredSizeBytes, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    dataOffsets.push(localOffset + local.length + name.length);
    localRecords.push(local, name, payload);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(0x0314, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0, 8);
    central.writeUInt16LE(compressionMethod, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(0, 14);
    central.writeUInt32LE(checksum, 16);
    central.writeUInt32LE(completePayload.length, 20);
    central.writeUInt32LE(declaredSizeBytes, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    const mode =
      fixture.kind === "directory"
        ? 0x41ed
        : fixture.kind === "symlink"
          ? 0xa1ff
          : fixture.kind === "fifo"
            ? 0x11a4
            : 0x81a4;
    central.writeUInt32LE((mode << 16) >>> 0, 38);
    central.writeUInt32LE(localOffset, 42);
    centralRecords.push(central, name);

    localOffset += local.length + name.length + payload.length;
  }

  const localData = Buffer.concat(localRecords);
  const centralDirectory = Buffer.concat(centralRecords);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralDirectory.length, 12);
  end.writeUInt32LE(localData.length, 16);
  end.writeUInt16LE(0, 20);

  const archive = Buffer.concat([localData, centralDirectory, end]);
  if (entries.some((entry) => entry.corruptPayload)) {
    const entryIndex = entries.findIndex((entry) => entry.corruptPayload);
    const offset = dataOffsets[entryIndex];
    if (offset !== undefined && archive.length > offset) {
      archive[offset] = (archive[offset] ?? 0) ^ 0xff;
    }
  }
  return archive;
}
