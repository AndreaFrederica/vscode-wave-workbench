// SPDX-License-Identifier: MPL-2.0

import * as path from "node:path";
import { fileURLToPath } from "node:url";
import type { TraceSourceLink } from "./rtl-trace";

export function inline(value: string) {
  return "`" + value.replace(/[\r\n`]/g, " ") + "`";
}

function sourceFile(uri: string, workspace?: string) {
  // VS Code resolves untitled links from the workspace and saved links
  // from the report directory. Its preview rejects absolute file: URLs.
  if (workspace && uri.startsWith("file:///")) {
    try {
      const file = fileURLToPath(uri);
      const relative = path.relative(workspace, file);
      if (relative && !path.isAbsolute(relative)) {
        const href = relative.split(path.sep).map(encodeURIComponent).join("/");
        return { label: inline(path.basename(file)), href };
      }
    } catch {
      // Preserve coordinates even if the design index supplied a malformed URI.
    }
  }
  return { label: inline(uri) };
}

function sourceAt({ label, href }: ReturnType<typeof sourceFile>, line: number, column?: number) {
  const position = column === undefined ? `L${line}` : `L${line}:${column}`;
  return href ? `[${label} ${position}](<${href}#L${line}>)` : `${label} ${position}`;
}

export function sourceLink(
  { uri, line, column }: { uri: string; line: number; column?: number },
  workspace?: string,
) {
  return sourceAt(sourceFile(uri, workspace), line, column);
}

// A continuation report can link millions of sites in the same few files.
// Resolve each relative URL within its report's own output directory.
export function reportSourceLinks(directory: string, columns = false): TraceSourceLink {
  const files = new Map<string, ReturnType<typeof sourceFile>>();
  return ({ uri, range: { start } }) => {
    let file = files.get(uri);
    if (!file) {
      file = sourceFile(uri, directory);
      if (files.size >= 1024) files.clear();
      files.set(uri, file);
    }
    return sourceAt(file, start.line + 1, columns ? start.character + 1 : undefined);
  };
}

export function sourcePosition({ uri, range }: Parameters<TraceSourceLink>[0], workspace?: string) {
  const { line, character } = range.start;
  return sourceLink({ uri, line: line + 1, column: character + 1 }, workspace);
}
