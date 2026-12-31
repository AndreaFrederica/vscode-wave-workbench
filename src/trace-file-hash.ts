// SPDX-License-Identifier: MPL-2.0

import { createHash } from "node:crypto";
import type { BigIntStats } from "node:fs";
import { open, realpath, stat } from "node:fs/promises";

type FileHash = { fingerprint: string; hash: Promise<string> };
const fileHashes = new Map<string, FileHash>();
// A large source inventory should never displace the waveform digest.
const sourceHashes = new Map<string, FileHash>();

export function hashFingerprint(info: BigIntStats) {
  return [info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].join(":");
}

export async function waveformHash(file: string) {
  const filename = await realpath(file);
  const info = await stat(filename, { bigint: true });
  return checkedFileHash(filename, info, fileHashes, 32);
}

export function traceSourceHash(filename: string, info: BigIntStats) {
  return checkedFileHash(filename, info, sourceHashes, 4096);
}

async function checkedFileHash(
  filename: string,
  info: BigIntStats,
  hashes: Map<string, FileHash>,
  limit: number,
) {
  if (!info.isFile())
    throw Error("Expected a regular file for SHA-256 verification.");
  const fingerprint = hashFingerprint(info);
  const cached = hashes.get(filename);
  if (cached?.fingerprint === fingerprint) return cached.hash;
  const hash = (async () => {
    const handle = await open(filename);
    try {
      if (hashFingerprint(await handle.stat({ bigint: true })) !== fingerprint)
        throw Error("File changed before SHA-256 verification.");
      const digest = createHash("sha256");
      for await (const chunk of handle.createReadStream({ autoClose: false }))
        digest.update(chunk);
      if (
        hashFingerprint(await handle.stat({ bigint: true })) !== fingerprint ||
        hashFingerprint(await stat(filename, { bigint: true })) !== fingerprint
      )
        throw Error("File changed during SHA-256 verification.");
      return digest.digest("hex");
    } finally {
      await handle.close();
    }
  })();
  hashes.set(filename, { fingerprint, hash });
  if (hashes.size > limit) hashes.delete(hashes.keys().next().value!);
  try {
    return await hash;
  } catch (error) {
    if (hashes.get(filename)?.hash === hash) hashes.delete(filename);
    throw error;
  }
}
