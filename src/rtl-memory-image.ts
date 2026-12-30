// SPDX-License-Identifier: MPL-2.0

import { createHash } from "node:crypto";
import { open } from "node:fs/promises";
import { setImmediate } from "node:timers/promises";
import type { ObservedTraceWord } from "./rtl-trace-candidates";
import type { readTraceObservations } from "./rtl-trace-observations";

type Observations = Awaited<ReturnType<typeof readTraceObservations>>;
type InitialCallback = { ordinal: number; value: string };
export interface MemorySamples {
  words: readonly ObservedTraceWord[];
  observations: Observations["observations"];
  wholeRoot?: Observations["wholeRoot"];
  initialCallbacks?: ReadonlyMap<number, InitialCallback[]>;
  operation?: AbortSignal;
}

interface ImageLayout {
  name: string;
  width: number;
  start: number;
  end: number;
  radix: 2 | 16;
}

interface ImageWord {
  signal: number;
  index: number;
  line?: number;
  column?: number;
  tokenLength?: number;
  bits?: string;
  observedBits?: string;
  callbacks?: InitialCallback[];
  comparison: "match" | "different" | "outsideImage" | "unavailable";
}

export interface MemoryImageEvidence extends ImageLayout {
  words: ImageWord[];
  limited?: true;
}

// Limit both the file and the number of decoded digits retained in one report.
const MAX_IMAGE_BYTES = 4 * 1024 * 1024;
const MAX_WORDS = 256;

function dataBits(token: string, { radix, width }: ImageLayout, selected: boolean) {
  const digits = token.replaceAll("_", "").toLowerCase();
  if (token.startsWith("_") || !(radix === 16 ? /^[0-9a-fxz]+$/ : /^[01xz]+$/).test(digits))
    return;
  const size = digits.length * (radix === 16 ? 4 : 1);
  if (size < width && /^[xz]/.test(digits)) return;
  // Validate every word, but only expand requested or potentially overflowing digits.
  if (!selected && size <= width) return digits;
  let bits = digits;
  if (radix === 16)
    bits = digits.replace(/[0-9a-fxz]/g, (digit) =>
      digit === "x" || digit === "z"
        ? digit.repeat(4)
        : parseInt(digit, 16).toString(2).padStart(4, "0"),
    );
  if (bits.length > width && /[^0]/.test(bits.slice(0, -width))) return;
  return bits.slice(-width).padStart(width, "0");
}

// Only compare unambiguous ascending, single-dimensional $readmemh/$readmemb
// images. A malformed suffix invalidates earlier matches as well.
async function imageWords(text: string, layout: ImageLayout, wanted: Set<number>, operation?: AbortSignal) {
  const found = new Map<number, { line: number; column: number; tokenLength: number; bits: string }>();
  const token = /\s+|\/\/[^\r\n]*|\/\*[\s\S]*?\*\/|@?[a-zA-Z0-9_]+/y;
  const occupied = text.includes("@") ? new Map<number, number>() : undefined;
  let address = layout.start;
  let line = 1;
  let lineStart = 0;
  let nextYield = 65536;
  let pendingAddress = false;
  while (token.lastIndex < text.length) {
    if (token.lastIndex >= nextYield) {
      await setImmediate();
      operation?.throwIfAborted();
      nextYield = token.lastIndex + 65536;
    }
    const start = token.lastIndex;
    const value = token.exec(text)?.[0];
    if (!value) return;
    if (/^[\s/]/.test(value)) {
      for (let i = start; i < token.lastIndex; i++) {
        if (text[i] !== "\n" && text[i] !== "\r") continue;
        if (text[i] === "\r" && text[i + 1] === "\n") i++;
        lineStart = i + 1;
        line++;
      }
      continue;
    }
    if (value.startsWith("@")) {
      if (!/^@[a-fA-F0-9]{1,8}$/.test(value) || pendingAddress ||
          (start && !/[\s/]/.test(text[start - 1]))) return;
      address = parseInt(value.slice(1), 16);
      pendingAddress = true;
      continue;
    }
    if (address < layout.start || address > layout.end || value.length > 8192)
      return;
    // An overlapping @address invalidates the image regardless of which
    // signals the current query selected. Use a sparse bit set for large gaps.
    if (occupied) {
      const block = Math.floor(address / 32);
      const mask = 1 << (address % 32);
      const filled = occupied.get(block) ?? 0;
      if (filled & mask) return;
      occupied.set(block, filled | mask);
    }
    const selected = wanted.has(address);
    const bits = dataBits(value, layout, selected);
    if (!bits) return;
    if (selected) found.set(address, { line, column: start - lineStart + 1, tokenLength: value.length, bits });
    pendingAddress = false;
    address++;
  }
  if (!pendingAddress) return found;
}

async function verifiedImage(filename: string, sha256: string) {
  const file = await open(filename, "r");
  try {
    const info = await file.stat();
    if (!info.isFile() || !info.size || info.size > MAX_IMAGE_BYTES) return;
    const bytes = Buffer.alloc(info.size);
    const { bytesRead } = await file.read(bytes);
    if (bytesRead !== bytes.length ||
        createHash("sha256").update(bytes).digest("hex") !== sha256)
      return;
    return bytes.toString("utf8");
  } finally {
    await file.close();
  }
}

export async function compareMemoryImage(
  filename: string,
  sha256: string,
  layout: ImageLayout,
  signal: number,
  samples: MemorySamples,
): Promise<MemoryImageEvidence | undefined> {
  const selected = samples.words.filter(({ array }) => array === signal);
  if (!selected.length) return;
  const requests = selected.slice(0, MAX_WORDS);
  const text = await verifiedImage(filename, sha256).catch(() => undefined);
  if (!text) return;
  samples.operation?.throwIfAborted();
  const data = await imageWords(text, layout, new Set(requests.map(word => Number(word.index))), samples.operation);
  if (!data) return;
  const byId = new Map(samples.observations.map(point => [point.signal, point]));
  if (samples.wholeRoot) byId.set(samples.wholeRoot.signal, samples.wholeRoot);
  const words = requests.map(({ id, index }): ImageWord => {
    const word = data.get(Number(index));
    const point = byId.get(id);
    // With several values at tick zero, compare only after a complete,
    // waveform-verified callback sequence establishes the final value.
    const first = point?.history?.[0];
    const ordered = samples.initialCallbacks?.get(id);
    const complete = point && !point.projected && !point.historyTruncated &&
      !point.initial && point.width === layout.width && first?.tick === "0";
    const callbacks = complete && ordered && ordered.length <= 16 ? ordered : undefined;
    const final = complete && point.history.findLast(sample => sample.tick === "0")?.value;
    const observedBits = final && final.length === layout.width && /^[01xz]+$/i.test(final) &&
      (point.history[1]?.tick !== "0" || callbacks?.at(-1)?.value === final.toLowerCase())
        ? final.toLowerCase() : undefined;
    return {
      signal: id,
      index: Number(index),
      ...word,
      observedBits,
      callbacks,
      comparison: !word ? "outsideImage" : !observedBits ? "unavailable" :
        word.bits === observedBits ? "match" : "different",
    };
  });
  return { ...layout, words, ...(selected.length > MAX_WORDS ? { limited: true } : {}) };
}
