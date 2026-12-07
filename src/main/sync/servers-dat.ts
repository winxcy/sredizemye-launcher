import fs from 'fs';
import path from 'path';
import { renameSyncWithRetry } from './mirror-net';

export interface NbtTag {
  type: number;
  value: unknown;
}

export interface NbtListValue {
  elemType: number;
  items: unknown[];
}

export interface NbtStringValue {
  text: string;
  rawBytes?: Buffer;
}

export interface NbtCompoundEntry {
  name: NbtStringValue;
  tag: NbtTag;
}

const MAX_NBT_DEPTH = 32;
const MAX_NBT_LIST_ITEMS = 10_000;

class BufferReader {
  offset = 0;
  constructor(private readonly buf: Buffer) {}

  readUInt8(): number {
    if (this.offset + 1 > this.buf.length) {
      throw new Error(`NBT out-of-bounds readUInt8 at offset=${this.offset}`);
    }
    const v = this.buf.readUInt8(this.offset);
    this.offset += 1;
    return v;
  }

  readUInt16BE(): number {
    if (this.offset + 2 > this.buf.length) {
      throw new Error(`NBT out-of-bounds readUInt16BE at offset=${this.offset}`);
    }
    const v = this.buf.readUInt16BE(this.offset);
    this.offset += 2;
    return v;
  }

  readInt32BE(): number {
    if (this.offset + 4 > this.buf.length) {
      throw new Error(`NBT out-of-bounds readInt32BE at offset=${this.offset}`);
    }
    const v = this.buf.readInt32BE(this.offset);
    this.offset += 4;
    return v;
  }

  readBytes(len: number): Buffer {
    if (len < 0 || this.offset + len > this.buf.length) {
      throw new Error(`NBT out-of-bounds read: len=${len} at offset=${this.offset}`);
    }
    const slice = this.buf.subarray(this.offset, this.offset + len);
    this.offset += len;
    return Buffer.from(slice);
  }

  readNbtString(): NbtStringValue {
    const len = this.readUInt16BE();
    const rawBytes = this.readBytes(len);
    return {
      text: decodeModifiedUtf8(rawBytes),
      rawBytes,
    };
  }
}

/**
 * Decode Java's Modified UTF-8 (including 0xC0 0x80 NUL and 6-byte surrogate pairs)
 * losslessly for matching while keeping original rawBytes for untouched fields.
 */
function decodeModifiedUtf8(buf: Buffer): string {
  const codeUnits: number[] = [];
  let i = 0;
  while (i < buf.length) {
    const b1 = buf[i++];
    if (b1 < 0x80) {
      codeUnits.push(b1);
    } else if ((b1 & 0xe0) === 0xc0 && i < buf.length) {
      const b2 = buf[i++];
      codeUnits.push(((b1 & 0x1f) << 6) | (b2 & 0x3f));
    } else if ((b1 & 0xf0) === 0xe0 && i + 1 < buf.length) {
      const b2 = buf[i++];
      const b3 = buf[i++];
      codeUnits.push(((b1 & 0x0f) << 12) | ((b2 & 0x3f) << 6) | (b3 & 0x3f));
    } else {
      codeUnits.push(0xfffd);
    }
  }
  return String.fromCharCode(...codeUnits);
}

function encodeModifiedUtf8(str: string): Buffer {
  const bytes: number[] = [];
  for (let i = 0; i < str.length; i++) {
    const c = str.charCodeAt(i);
    if (c >= 0x0001 && c <= 0x007f) {
      bytes.push(c);
    } else if (c === 0x0000 || (c >= 0x0080 && c <= 0x07ff)) {
      bytes.push(0xc0 | ((c >> 6) & 0x1f), 0x80 | (c & 0x3f));
    } else {
      bytes.push(0xe0 | ((c >> 12) & 0x0f), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f));
    }
  }
  return Buffer.from(bytes);
}

function readPayload(reader: BufferReader, type: number, depth: number): unknown {
  if (depth > MAX_NBT_DEPTH) {
    throw new Error(`NBT nesting depth exceeded limit (${MAX_NBT_DEPTH})`);
  }
  switch (type) {
    case 0:
      return null;
    case 1:
      return reader.readBytes(1);
    case 2:
      return reader.readBytes(2);
    case 3:
      return reader.readBytes(4);
    case 4:
      return reader.readBytes(8);
    case 5:
      return reader.readBytes(4);
    case 6:
      return reader.readBytes(8);
    case 7: {
      const len = reader.readInt32BE();
      return reader.readBytes(len);
    }
    case 8:
      return reader.readNbtString();
    case 9: {
      const elemType = reader.readUInt8();
      const len = reader.readInt32BE();
      if (len < 0 || len > MAX_NBT_LIST_ITEMS) {
        throw new Error(`Invalid NBT list length: ${len}`);
      }
      if (elemType === 0 && len > 0) {
        throw new Error(`Invalid non-empty NBT TAG_End list of length ${len}`);
      }
      const items: unknown[] = [];
      for (let i = 0; i < len; i++) {
        items.push(readPayload(reader, elemType, depth + 1));
      }
      return { elemType, items } satisfies NbtListValue;
    }
    case 10: {
      const entries: NbtCompoundEntry[] = [];
      while (true) {
        const childType = reader.readUInt8();
        if (childType === 0) break;
        const name = reader.readNbtString();
        const value = readPayload(reader, childType, depth + 1);
        entries.push({ name, tag: { type: childType, value } });
      }
      return entries;
    }
    case 11: {
      const len = reader.readInt32BE();
      if (len < 0 || len > MAX_NBT_LIST_ITEMS * 100) {
        throw new Error(`Invalid NBT int array length: ${len}`);
      }
      return reader.readBytes(len * 4);
    }
    case 12: {
      const len = reader.readInt32BE();
      if (len < 0 || len > MAX_NBT_LIST_ITEMS * 100) {
        throw new Error(`Invalid NBT long array length: ${len}`);
      }
      return reader.readBytes(len * 8);
    }
    default:
      throw new Error(`Unsupported NBT tag type: ${type}`);
  }
}

function writeNbtString(chunks: Buffer[], str: NbtStringValue | string): void {
  const strBuf =
    typeof str === 'string'
      ? encodeModifiedUtf8(str)
      : str.rawBytes
        ? str.rawBytes
        : encodeModifiedUtf8(str.text);
  if (strBuf.length > 0xffff) {
    throw new Error(`NBT string exceeds 65535 bytes: ${strBuf.length}`);
  }
  const lenBuf = Buffer.allocUnsafe(2);
  lenBuf.writeUInt16BE(strBuf.length, 0);
  chunks.push(lenBuf, strBuf);
}

function writePayload(chunks: Buffer[], type: number, value: unknown): void {
  switch (type) {
    case 0:
      return;
    case 1:
    case 2:
    case 3:
    case 4:
    case 5:
    case 6:
      chunks.push(value as Buffer);
      return;
    case 7: {
      const buf = value as Buffer;
      const lenBuf = Buffer.allocUnsafe(4);
      lenBuf.writeInt32BE(buf.length, 0);
      chunks.push(lenBuf, buf);
      return;
    }
    case 8:
      writeNbtString(chunks, value as NbtStringValue | string);
      return;
    case 9: {
      const list = value as NbtListValue;
      const header = Buffer.allocUnsafe(5);
      header.writeUInt8(list.elemType, 0);
      header.writeInt32BE(list.items.length, 1);
      chunks.push(header);
      for (const item of list.items) {
        writePayload(chunks, list.elemType, item);
      }
      return;
    }
    case 10: {
      const entries = value as NbtCompoundEntry[];
      for (const ent of entries) {
        chunks.push(Buffer.from([ent.tag.type]));
        writeNbtString(chunks, ent.name);
        writePayload(chunks, ent.tag.type, ent.tag.value);
      }
      chunks.push(Buffer.from([0]));
      return;
    }
    case 11: {
      const buf = value as Buffer;
      const lenBuf = Buffer.allocUnsafe(4);
      lenBuf.writeInt32BE(Math.floor(buf.length / 4), 0);
      chunks.push(lenBuf, buf);
      return;
    }
    case 12: {
      const buf = value as Buffer;
      const lenBuf = Buffer.allocUnsafe(4);
      lenBuf.writeInt32BE(Math.floor(buf.length / 8), 0);
      chunks.push(lenBuf, buf);
      return;
    }
    default:
      throw new Error(`Unsupported NBT tag type for write: ${type}`);
  }
}

export function parseServersDat(buf: Buffer): { rootName: NbtStringValue; entries: NbtCompoundEntry[] } {
  const reader = new BufferReader(buf);
  const rootType = reader.readUInt8();
  if (rootType !== 10) {
    throw new Error(`Expected root TAG_Compound (10), got ${rootType}`);
  }
  const rootName = reader.readNbtString();
  const entries = readPayload(reader, 10, 0) as NbtCompoundEntry[];
  return { rootName, entries };
}

export function serializeServersDat(rootName: NbtStringValue | string, entries: NbtCompoundEntry[]): Buffer {
  const chunks: Buffer[] = [Buffer.from([10])];
  writeNbtString(chunks, rootName);
  writePayload(chunks, 10, entries);
  return Buffer.concat(chunks);
}

export function buildServersDat(servers: Array<{ ip: string; name: string }>): Buffer {
  const items: NbtCompoundEntry[][] = servers.map((srv) => [
    { name: { text: 'ip' }, tag: { type: 8, value: { text: srv.ip } satisfies NbtStringValue } },
    { name: { text: 'name' }, tag: { type: 8, value: { text: srv.name } satisfies NbtStringValue } },
  ]);
  const rootEntries: NbtCompoundEntry[] = [
    {
      name: { text: 'servers' },
      tag: {
        type: 9,
        value: {
          elemType: 10,
          items,
        } satisfies NbtListValue,
      },
    },
  ];
  return serializeServersDat({ text: '' }, rootEntries);
}

function getStringText(val: unknown): string {
  if (typeof val === 'string') return val;
  if (val && typeof val === 'object' && 'text' in val) {
    return String((val as NbtStringValue).text);
  }
  return '';
}

export function readServerEntriesFromBuffer(buf: Buffer): Array<{ ip: string; name: string }> {
  const { entries } = parseServersDat(buf);
  const serversTag = entries.find((e) => e.name.text === 'servers' && e.tag.type === 9);
  if (!serversTag) return [];
  const list = serversTag.tag.value as NbtListValue;
  if (list.elemType !== 10) return [];
  const out: Array<{ ip: string; name: string }> = [];
  for (const rawItem of list.items) {
    const compound = rawItem as NbtCompoundEntry[];
    const ipEntry = compound.find((e) => e.name.text === 'ip' && e.tag.type === 8);
    const nameEntry = compound.find((e) => e.name.text === 'name' && e.tag.type === 8);
    if (ipEntry && nameEntry) {
      out.push({
        ip: getStringText(ipEntry.tag.value),
        name: getStringText(nameEntry.tag.value),
      });
    }
  }
  return out;
}

const DEFAULT_LEGACY_NAMES = new Set([
  'create aeronautics',
  'средиземье · create: aeronautics',
  'minecraft server',
]);

/**
 * Non-destructively rename matching legacy server entries in an existing `servers.dat`
 * while preserving all other servers, extra NBT tags (`icon`, `acceptTextures`, `hidden`),
 * and untouched Java Modified UTF-8 string bytes.
 */
export function ensureServerEntryName(
  serversDatPath: string,
  hostPort: string,
  desiredName: string,
  legacyNames: string[] = [],
  legacyHostPorts: string[] = [],
): boolean {
  if (!fs.existsSync(serversDatPath)) return false;

  const raw = fs.readFileSync(serversDatPath);
  const { rootName, entries } = parseServersDat(raw);
  const serversTag = entries.find((e) => e.name.text === 'servers' && e.tag.type === 9);
  if (!serversTag) return false;

  const list = serversTag.tag.value as NbtListValue;
  if (list.elemType !== 10) return false;

  const targetAddr = hostPort.trim().toLowerCase();
  const desiredNameLower = desiredName.trim().toLowerCase();
  const legacySet = new Set([
    ...DEFAULT_LEGACY_NAMES,
    ...legacyNames.map((n) => n.trim().toLowerCase()),
  ]);
  const legacyAddrSet = new Set(
    legacyHostPorts
      .map((a) => a.trim().toLowerCase())
      .filter((a) => a && a !== targetAddr),
  );

  let hasTargetAddr = false;
  for (const rawItem of list.items) {
    const compound = rawItem as NbtCompoundEntry[];
    const ipEntry = compound.find((e) => e.name.text === 'ip' && e.tag.type === 8);
    if (ipEntry && getStringText(ipEntry.tag.value).trim().toLowerCase() === targetAddr) {
      hasTargetAddr = true;
      break;
    }
  }

  let changed = false;
  for (const rawItem of list.items) {
    const compound = rawItem as NbtCompoundEntry[];
    const ipEntry = compound.find((e) => e.name.text === 'ip' && e.tag.type === 8);
    if (!ipEntry) continue;
    const addr = getStringText(ipEntry.tag.value).trim().toLowerCase();
    const nameEntry = compound.find((e) => e.name.text === 'name' && e.tag.type === 8);
    const currentName = nameEntry ? getStringText(nameEntry.tag.value) : '';
    const currentNameLower = currentName.trim().toLowerCase();

    if (addr === targetAddr) {
      if (!nameEntry) {
        compound.push({
          name: { text: 'name' },
          tag: { type: 8, value: { text: desiredName } satisfies NbtStringValue },
        });
        changed = true;
        continue;
      }

      if (currentName !== desiredName && legacySet.has(currentNameLower)) {
        nameEntry.tag.value = { text: desiredName } satisfies NbtStringValue;
        changed = true;
      }
      continue;
    }

    // If the server IP/port moved (e.g. changed in pack.yaml) and no entry uses the new address yet,
    // migrate an existing entry matching either a known previous host:port or the server's own name.
    if (
      !hasTargetAddr &&
      (legacyAddrSet.has(addr) || currentNameLower === desiredNameLower || legacySet.has(currentNameLower))
    ) {
      ipEntry.tag.value = { text: hostPort.trim() } satisfies NbtStringValue;
      if (!nameEntry) {
        compound.push({
          name: { text: 'name' },
          tag: { type: 8, value: { text: desiredName } satisfies NbtStringValue },
        });
      } else if (currentName !== desiredName && legacySet.has(currentNameLower)) {
        nameEntry.tag.value = { text: desiredName } satisfies NbtStringValue;
      }
      hasTargetAddr = true;
      changed = true;
    }
  }

  if (!changed) return false;

  const out = serializeServersDat(rootName, entries);
  fs.mkdirSync(path.dirname(serversDatPath), { recursive: true });
  const tmp = `${serversDatPath}.srz-tmp-${process.pid}`;
  fs.writeFileSync(tmp, out);
  renameSyncWithRetry(tmp, serversDatPath);
  return true;
}
