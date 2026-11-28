// SPDX-License-Identifier: MPL-2.0

import type { DecoderTransaction, Json } from "../decoder-runtime/types";

function canonical(value: Json): Json {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [key, canonical(value[key])]),
    );
  return value;
}

export function protocolTransactionKey(item: DecoderTransaction) {
  return JSON.stringify(
    canonical([
      item.start,
      item.end,
      item.kind ?? null,
      item.label,
      item.fields ?? {},
      (item.points ?? []).map((point) => [
        point.tick,
        point.label,
        point.channel ?? null,
        point.fields ?? {},
      ]),
    ]),
  );
}
