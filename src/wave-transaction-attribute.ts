// SPDX-License-Identifier: MPL-2.0

import { transactionNumericValue } from "./wave-transaction-conditions";

export const displayRadices = ["Raw", "Binary", "Decimal", "Hex"] as const;
export type DisplayRadix = (typeof displayRadices)[number];

export function formatTransactionAttribute(item: { format: string; value: string } | undefined, radix: DisplayRadix = "Raw") {
  if (!item || item.format === "unavailable") return "—";
  if (item.format === "tag") return "Present";
  if (radix === "Raw") return item.value;
  const value = transactionNumericValue(item.format, item.value);
  if (value === undefined) return item.value;
  if (radix === "Decimal") return String(value);
  const binary = radix === "Binary";
  const magnitude = (value < 0n ? -value : value).toString(binary ? 2 : 16);
  const width = item.format === "binary" ? Math.ceil(item.value.length / (binary ? 1 : 4)) : 0;
  return (value < 0n ? "-" : "") + (binary ? "0b" : "0x") + magnitude.padStart(width, "0");
}
