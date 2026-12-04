// SPDX-License-Identifier: MPL-2.0

export const isVirtualFsdb = (filename: string) => /\.vf$/i.test(filename);
export const isFsdb = (filename: string) => /\.(?:fsdb|vf)$/i.test(filename);

export function validTransactionId(id: unknown): id is string {
  if (typeof id !== "string") return false;
  const match = /^(?:[1-9]\d{0,3}:)?(0|[1-9]\d{0,18})$/.exec(id);
  return !!match && BigInt(match[1]) < (1n << 63n);
}
