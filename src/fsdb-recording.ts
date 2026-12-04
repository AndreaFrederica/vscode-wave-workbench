// SPDX-License-Identifier: MPL-2.0

import { open, realpath } from "node:fs/promises";
import { createHash } from "node:crypto";
import { dirname, resolve } from "node:path";
import { isVirtualFsdb } from "./shared/fsdb-reference";

export { isFsdb, isVirtualFsdb } from "./shared/fsdb-reference";

const header = "@FSDB rc file Version 1.0";
const manifestLimit = 1024 * 1024;
const memberLimit = 1024;

function virtualMembers(content: string): { mode: "stitch" | "switch"; paths: string[] } | undefined {
  const lines = content.split(/\r?\n/);
  if (lines.shift()?.trim() !== header) return;
  let section = "";
  let type: string | undefined;
  let version: string | undefined;
  const members = new Map<number, string>();
  for (const source of lines) {
    const line = source.trim();
    if (!line || line.startsWith("#")) continue;
    const heading = /^\[([^\]]+)\]$/.exec(line);
    if (heading) {
      section = heading[1];
      continue;
    }
    const entry = /^([^=]+?)\s*=\s*(.+)$/.exec(line);
    if (!entry) return;
    const [, key, value] = entry;
    if (section === "VRTL_FILE_HEADER" && key === "Version" && version === undefined) {
      version = value;
    } else if (section === "VRTL_FILE_SOURCE" && key === "FileType" && type === undefined) {
      type = value;
    } else if (section === "VRTL_FILE_SOURCE") {
      const member = /^File([1-9]\d{0,3})$/.exec(key);
      const number = member ? Number(member[1]) : 0;
      if (!number || members.has(number) || /[\0\r\n]/.test(value)) return;
      members.set(number, value);
    } else return;
  }
  if (version !== "1" || (type !== "stitch" && type !== "switch") || !members.size || members.size > memberLimit) return;
  const paths = Array.from({ length: members.size }, (_, index) => members.get(index + 1));
  if (paths.every((path): path is string => path !== undefined)) return { mode: type, paths };
}

// The native reader can skip a missing segment and still report a finalized recording.
export async function inspectFsdbRecording(filename: string) {
  let remaining = memberLimit;
  const ancestors = new Set<string>();
  const segments: string[] = [];
  const manifests: string[] = [];
  const modes = new Set<"stitch" | "switch">();
  const visit = async (path: string, member: boolean): Promise<{ identity: string; segmented: boolean } | undefined> => {
    const file = await open(path, "r").catch(() => undefined);
    if (!file) {
      if (member || isVirtualFsdb(path)) throw Error(`Cannot read FSDB ${member ? "segment" : "manifest"} ${path}`);
      return;
    }
    let metadata: string;
    let members: ReturnType<typeof virtualMembers>;
    try {
      const info = await file.stat({ bigint: true });
      if (!info.isFile()) throw Error(`Not an FSDB file ${path}`);
      const { dev, ino, size, mtimeNs, ctimeNs } = info;
      metadata = [dev, ino, size, mtimeNs, ctimeNs].join(":");
      const prefix = Buffer.alloc(header.length);
      const { bytesRead } = await file.read(prefix, 0, prefix.length, 0);
      if (bytesRead !== prefix.length || prefix.toString() !== header) {
        if (isVirtualFsdb(path)) throw Error(`Invalid virtual FSDB manifest ${path}`);
        if (member) segments.push(path);
        return { identity: metadata, segmented: false };
      }
      if (size > manifestLimit || ancestors.size >= 8 || ancestors.has(metadata))
        throw Error(`Unsupported virtual FSDB manifest ${path}`);
      const content = Buffer.alloc(Number(size));
      const read = await file.read(content, 0, content.length, 0);
      if (read.bytesRead !== content.length) throw Error(`FSDB manifest changed while reading ${path}`);
      members = virtualMembers(content.toString("utf8"));
      if (!members) throw Error(`Unsupported virtual FSDB manifest ${path}`);
    } finally {
      await file.close();
    }
    ancestors.add(metadata);
    manifests.push(path);
    const hash = createHash("sha256").update(metadata);
    const folder = dirname(await realpath(path));
    if (members.paths.length > 1) modes.add(members.mode);
    for (const name of members.paths) {
      if (--remaining < 0) throw Error(`Too many virtual FSDB segments in ${filename}`);
      const segment = resolve(folder, name);
      const snapshot = await visit(segment, true);
      hash.update(JSON.stringify([segment, snapshot!.identity]));
    }
    ancestors.delete(metadata);
    return { identity: hash.digest("hex"), segmented: true };
  };
  const recording = await visit(filename, false);
  return recording && { ...recording, segments, manifests, modes: [...modes] };
}

export async function assertFsdbRecordingIdentity(filename: string, identity: string | undefined) {
  if (identity !== undefined && identity !== (await inspectFsdbRecording(filename))?.identity)
    throw Error("The FSDB recording changed. Read the current recording before reusing record numbers or transaction IDs.");
}
