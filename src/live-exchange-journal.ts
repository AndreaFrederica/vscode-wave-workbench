// SPDX-License-Identifier: MPL-2.0

import { createHash, randomUUID } from "node:crypto";
import { link, lstat, mkdir, open, readFile, readdir, unlink } from "node:fs/promises";
import * as path from "node:path";
import { isExchangeResponse, pushCount, readExchange, type Exchange } from "./live-exchanges";

export interface ExchangeRecord extends Exchange {
  response: string;
  pushThrough?: number;
}

export interface ExchangeJournalReference {
  id: string;
  prefixSha256: string;
}

const initialDigest = createHash("sha256").digest("hex");

function digestEntry(previous: string, entry: ExchangeRecord) {
  return createHash("sha256").update(previous)
    .update(JSON.stringify([entry.ordinal, entry.tick, entry.request, entry.response,
      ...(entry.collect ? [true] : []), ...(entry.pushThrough === undefined ? [] : [entry.pushThrough])])).digest("hex");
}

async function syncDirectory(directory: string) {
  const handle = await open(directory, "r");
  try { await handle.sync(); } finally { await handle.close(); }
}

async function durableWrite(file: string, text: string) {
  const handle = await open(file, "wx", 0o600);
  try {
    await handle.writeFile(text);
    await handle.sync();
  } finally { await handle.close(); }
}

export class LiveExchangeJournal {
  readonly records: ExchangeRecord[] = [];
  private readonly hashes = [initialDigest];
  private pushThrough = 0;

  private constructor(private readonly directory: string, readonly id: string, readonly pushResume: boolean) {}

  static async start(
    directory: string,
    socket: string,
    executableSha256: string | undefined,
    restore?: { reference: ExchangeJournalReference; ordinal: number },
    pushResume = false,
  ) {
    if (!executableSha256) throw Error("The exchange journal requires a verified harness executable.");
    const manifest = path.join(directory, "journal.json");
    if (!restore) {
      const id = randomUUID();
      await mkdir(directory, { mode: 0o700 });
      await durableWrite(manifest, JSON.stringify({ schemaVersion: 1, id, socket, executableSha256, pushResume }) + "\n");
      await syncDirectory(directory);
      await syncDirectory(path.dirname(directory));
      return new LiveExchangeJournal(directory, id, pushResume);
    }
    const info = await lstat(manifest);
    if (!info.isFile() || info.size > 16384) throw Error("Invalid external exchange journal manifest.");
    const header = JSON.parse(await readFile(manifest, "utf8"));
    if (header?.schemaVersion !== 1 || header.id !== restore.reference.id ||
        header.socket !== socket || header.executableSha256 !== executableSha256 ||
        (header.pushResume ?? false) !== pushResume)
      throw Error("The checkpoint requires the matching external exchange journal, socket and executable.");
    const journal = new LiveExchangeJournal(directory, header.id, pushResume);
    await journal.load();
    journal.verify(restore.reference, restore.ordinal);
    return journal;
  }

  private async load() {
    const files = await readdir(this.directory);
    const entries = files.filter(file => /^(?:0|[1-9]\d*)\.json$/.test(file));
    const reservations = new Set(entries);
    if (files.some(file => /^(?:0|[1-9]\d*)\.json\.reply$/.test(file) &&
        !reservations.has(file.slice(0, -6))))
      throw Error("The external exchange journal has a reply without its reservation.");
    for (let ordinal = 0; ordinal < entries.length; ordinal++) {
      const entry = await this.completed(ordinal);
      if (!entry) {
        if (ordinal === entries.length - 1) return;
        throw Error("The external exchange journal has an unresolved gap.");
      }
      this.append(entry);
    }
  }

  reference(ordinal: number): ExchangeJournalReference {
    const prefixSha256 = this.hashes[ordinal];
    if (!prefixSha256) throw Error("The external exchange journal does not cover the checkpoint cursor.");
    return { id: this.id, prefixSha256 };
  }

  verify(reference: ExchangeJournalReference, ordinal: number) {
    const actual = this.reference(ordinal);
    if (actual.id !== reference.id || actual.prefixSha256 !== reference.prefixSha256)
      throw Error("The external exchange journal prefix differs from the checkpoint.");
  }

  async reserve(ordinal: number) {
    // Claim the ordinal before sending. Existing claims can only be reconciled.
    try { await durableWrite(this.file(ordinal), ""); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
      throw error;
    }
    await syncDirectory(this.directory);
    return true;
  }

  async completed(ordinal: number) {
    const reservation = this.file(ordinal);
    const legacy = await this.readRecord(reservation, ordinal);
    if (legacy) return legacy;
    try { return await this.readRecord(reservation + ".reply", ordinal); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw error;
    }
  }

  async bindPushCollection(entry: Exchange, pushAfter: number, fresh: boolean) {
    const file = this.file(entry.ordinal) + ".collect";
    const expected = JSON.stringify({ tick: entry.tick, pushAfter }) + "\n";
    if (fresh) {
      await durableWrite(file, expected);
      await syncDirectory(this.directory);
    } else {
      const info = await lstat(file).catch(error => {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
        throw error;
      });
      if (!info?.isFile() || info.size !== Buffer.byteLength(expected) ||
          await readFile(file, "utf8") !== expected)
        throw Error("The reserved external collection has a different tick or push cursor.");
    }
  }

  private async readRecord(file: string, ordinal: number) {
    const info = await lstat(file);
    if (!info.isFile() || info.size > 2 * 131072 + 512)
      throw Error("Invalid external exchange journal record.");
    const text = await readFile(file, "utf8");
    if (!text && file === this.file(ordinal)) return undefined;
    const row = JSON.parse(text);
    const entry: ExchangeRecord = { ...readExchange(row), response: row.response, pushThrough: row.pushThrough };
    const previous = this.records[ordinal - 1];
    if (entry.ordinal !== ordinal || (previous && BigInt(entry.tick) < BigInt(previous.tick)) ||
        !isExchangeResponse(entry.response, entry.collect) || row.sha256 !== digestEntry(this.hashes[ordinal], entry))
      throw Error("The external exchange journal record differs from its digest at ordinal " + ordinal + ".");
    if (this.pushResume && entry.collect ?
        !Number.isSafeInteger(entry.pushThrough) || entry.pushThrough !== this.pushThrough + pushCount(entry.response)! :
        entry.pushThrough !== undefined)
      throw Error("The external exchange journal has an inconsistent push cursor.");
    return entry;
  }

  private append(entry: ExchangeRecord) {
    this.hashes.push(digestEntry(this.hashes[entry.ordinal], entry));
    this.records.push(entry);
    this.pushThrough = entry.pushThrough ?? this.pushThrough;
  }

  async acceptCompleted(entry: ExchangeRecord) {
    await syncDirectory(this.directory);
    this.append(entry);
  }

  async complete(entry: ExchangeRecord) {
    const file = this.file(entry.ordinal) + ".reply";
    const temporary = file + "." + randomUUID() + ".tmp";
    try {
      const sha256 = digestEntry(this.hashes[entry.ordinal], entry);
      await durableWrite(temporary, JSON.stringify({ ...entry, sha256 }) + "\n");
      try { await link(temporary, file); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
        const existing = await this.readRecord(file, entry.ordinal);
        if (!existing || digestEntry(this.hashes[entry.ordinal], existing) !== sha256)
          throw Error("Conflicting external exchange replies at ordinal " + entry.ordinal + ".");
      }
      await syncDirectory(this.directory);
      this.append(entry);
    } finally {
      await unlink(temporary).catch(() => undefined);
    }
  }

  private file(ordinal: number) {
    return path.join(this.directory, ordinal + ".json");
  }
}
