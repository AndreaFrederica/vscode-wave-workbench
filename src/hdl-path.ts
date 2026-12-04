// SPDX-License-Identifier: MPL-2.0

export function splitHdlPath(path: string, separators: string) {
  const parts: string[] = [];
  let start = 0;
  let escaped = false;
  for (let index = 0; index < path.length; index++) {
    const character = path[index];
    if (escaped) {
      if (/\s/.test(character)) escaped = false;
      continue;
    }
    if (character === "\\") escaped = true;
    else if (separators.includes(character)) {
      if (index > start) parts.push(path.slice(start, index));
      start = index + 1;
    }
  }
  if (start < path.length) parts.push(path.slice(start));
  return parts;
}
