// SPDX-License-Identifier: MPL-2.0

import type { Backend } from "./backend";
import type { SearchResult, Signal } from "./shared/protocol";

function signalPath(signal: Signal): string {
  return signal.scope ? `${signal.scope}.${signal.name}` : signal.name;
}

/** Match a signal path with * for any sequence and ? for one character. */
export function wildcardMatch(value: string, pattern: string, caseSensitive = false): boolean {
  const text = Array.from(caseSensitive ? value : value.toLowerCase());
  const mask = Array.from(caseSensitive ? pattern : pattern.toLowerCase());
  let textIndex = 0;
  let maskIndex = 0;
  let starIndex = -1;
  let starTextIndex = -1;

  while (textIndex < text.length) {
    if (
      maskIndex < mask.length &&
      (mask[maskIndex] === "?" || mask[maskIndex] === text[textIndex])
    ) {
      textIndex += 1;
      maskIndex += 1;
      continue;
    }
    if (maskIndex < mask.length && mask[maskIndex] === "*") {
      starIndex = maskIndex;
      starTextIndex = textIndex;
      maskIndex += 1;
      continue;
    }
    if (starIndex < 0) return false;
    maskIndex = starIndex + 1;
    starTextIndex += 1;
    textIndex = starTextIndex;
  }

  while (maskIndex < mask.length && mask[maskIndex] === "*") maskIndex += 1;
  return maskIndex === mask.length;
}

/**
 * Provide wildcard lookup on backends whose native search only supports text
 * matching. The empty-query pages are filtered by the complete hierarchical
 * signal path, then the caller's offset and limit are applied.
 */
export async function searchWaveSignals(
  backend: Backend,
  query: string,
  offset: number,
  limit: number,
): Promise<SearchResult> {
  const matches: Signal[] = [];
  let pageOffset = 0;
  const pageLimit = 1000;

  while (true) {
    const page = await backend.request("search", {
      query: "",
      offset: pageOffset,
      limit: pageLimit,
    });
    for (const signal of page.signals)
      if (wildcardMatch(signalPath(signal), query)) matches.push(signal);
    pageOffset += page.signals.length;
    if (page.signals.length === 0 || pageOffset >= page.total) break;
  }

  return {
    offset,
    signals: matches.slice(offset, offset + limit),
    total: matches.length,
  };
}
