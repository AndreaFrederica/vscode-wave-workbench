// SPDX-License-Identifier: MPL-2.0

import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

export async function readNativeVerdiTransactionRows(
  recording: string, stream: string, ids: ReadonlySet<string>, splitMessages: boolean,
  verdiHome: string | undefined, signal: AbortSignal, progress?: (count: number) => void,
) {
  signal.throwIfAborted();
  if (!ids.size) return [];
  const directory = await mkdtemp(join(tmpdir(), "wave-verdi-rows-"));
  const script = join(directory, "rows.tcl");
  const streamHex = Buffer.from(stream.replaceAll(".", "/")).toString("hex");
  const tcl = [
    "pabSetPreference -unfold on",
    `pabSetPreference -win $_pabWnd3 -splitMsg ${splitMessages ? "on" : "off"}`,
    `set streamPath [encoding convertfrom utf-8 [binary format H* {${streamHex}}]]`,
    "set rootedPath $streamPath",
    "if {![string match {$trans_root/*} $streamPath]} { set rootedPath [format {$trans_root/%s} $streamPath] }",
    "pabHierTree -win $_pabWnd3 -selectStream $rootedPath",
    "if {![pabHierTreeDoubleClick -win $_pabWnd3]} {",
    "  if {$rootedPath eq $streamPath} { exit 2 }",
    "  pabHierTree -win $_pabWnd3 -selectStream $streamPath",
    "  if {![pabHierTreeDoubleClick -win $_pabWnd3]} { exit 2 }",
    "}",
    "pabViewAllTime -win $_pabWnd3",
    "set output [open rows.txt w]",
    `set expected ${ids.size}`,
    "set count 0",
    "set seen [dict create]",
    "for {set row 0} {$row <= $expected} {incr row} {",
    "  pabClearObjSelection -win $_pabWnd3",
    "  pabSelectStreams -win $_pabWnd3 -columnIndexes $row",
    "  pabCursorSelection -win $_pabWnd3 -cursorTime 0",
    "  set ids {}",
    "  while {[pabSelectNextObject -win $_pabWnd3]} {",
    "    pabSaveSession -win $_pabWnd3 -f selected.rc",
    "    set session [open selected.rc]",
    "    set data [read $session]",
    "    close $session",
    "    if {![regexp -line {^selectDrawObjectID0 = (-?[0-9]+)$} $data match id] ||",
    "        ![regexp -line {^selectedStreamRows = ([0-9]+)$} $data match selected] ||",
    "        $selected != $row || [dict exists $seen $id]} { break }",
    "    dict set seen $id 1",
    "    lappend ids $id",
    "    incr count",
    "    if {$count > $expected} { exit 2 }",
    '    if {$count % 32 == 0} { puts "WAVE_ROW_PROGRESS $count"; flush stdout }',
    "  }",
    "  if {![llength $ids]} { break }",
    "  puts $output $ids",
    "}",
    "close $output",
    "if {$count != $expected} { exit 2 }",
    "exit 0",
  ].join("\n");
  try {
    await writeFile(script, tcl, { mode: 0o600 });
    const binary = verdiHome ? join(verdiHome, "bin", "verdi") : "verdi";
    const stalled = new AbortController();
    const operation = AbortSignal.any([signal, stalled.signal]);
    const startTimer = () => setTimeout(() => stalled.abort(), 30000);
    let idleTimer = startTimer();
    try {
      const pending = promisify(execFile)(binary, ["-batch", "-ssf", recording, "-workMode", "transactionDebug", "-play", script], {
        cwd: directory, signal: operation, maxBuffer: 4 * 1024 * 1024,
        env: verdiHome ? { ...process.env, VERDI_HOME: verdiHome } : process.env,
      });
      let fragment = "";
      pending.child.stdout?.setEncoding("utf8").on("data", (chunk: string) => {
        const lines = (fragment + chunk).split("\n");
        fragment = lines.pop() ?? "";
        for (const line of lines) {
          const match = /WAVE_ROW_PROGRESS (\d+)\r?$/.exec(line);
          if (!match) continue;
          clearTimeout(idleTimer);
          idleTimer = startTimer();
          progress?.(Number(match[1]));
        }
      });
      await pending;
    } catch {
      signal.throwIfAborted();
      if (stalled.signal.aborted) throw Error("Verdi stopped reporting progress while enumerating transaction rows.");
      throw Error("Verdi could not enumerate all transaction rows in batch mode.");
    } finally {
      clearTimeout(idleTimer);
    }
    signal.throwIfAborted();
    const text = await readFile(join(directory, "rows.txt"), "utf8");
    return verifyVerdiTransactionRows(text.trimEnd().split(/\r?\n/).map(line => line.split(" ")), ids);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

export function verifyVerdiTransactionRows(rows: string[][], ids: ReadonlySet<string>) {
  const remaining = new Set(ids);
  const verified = rows.map(row => {
    for (const id of row)
      if (!remaining.delete(id)) throw Error("Verdi row membership did not match this FSDB stream.");
    return new Set(row);
  });
  if (remaining.size) throw Error("Verdi row membership did not cover this FSDB stream.");
  return verified;
}
