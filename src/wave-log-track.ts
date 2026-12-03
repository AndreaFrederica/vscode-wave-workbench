// SPDX-License-Identifier: MPL-2.0

import type * as vscode from "vscode";
import { basename } from "node:path";
import {
  trackRelatedVerificationLog,
  trackVerificationLog,
  type LogTrackMatch,
} from "./verification-log-track";

type Search = Awaited<ReturnType<typeof trackVerificationLog>>;

export async function showLogTrack(
  code: typeof vscode,
  file: string,
  startLine?: number,
  keyword?: string,
) {
  const title = "Track log · " + basename(file);
  const history = new Set<number>();
  const searches: {
    name: string;
    result: Search;
    query: Record<string, unknown>;
  }[] = [];
  const saved = new Map<number, LogTrackMatch>();
  const lineItem = (match: LogTrackMatch) => ({
    label: "Line " + match.line,
    detail: match.text.trim().slice(0, 400),
    match,
  });
  const openLine = async (line: number) => {
    const document = await code.workspace.openTextDocument(file);
    const position = new code.Position(line - 1, 0);
    await code.window.showTextDocument(document, {
      selection: new code.Range(position, position),
    });
  };
  const search = async (query: Record<string, unknown>, startLine?: number) =>
    code.window.withProgress(
      {
        location: code.ProgressLocation.Notification,
        title: "Searching simulator log",
        cancellable: true,
      },
      async (_progress, token) => {
        const abort = new AbortController();
        const listener = token.onCancellationRequested(() => abort.abort());
        try {
          if (!token.isCancellationRequested)
            return await trackVerificationLog(
              file,
              { ...query, startLine },
              abort.signal,
            );
        } catch (error) {
          if (!abort.signal.aborted) throw error;
        } finally {
          listener.dispose();
        }
      },
    );
  const related = async () =>
    code.window.withProgress(
      {
        location: code.ProgressLocation.Notification,
        title: "Collecting related log messages",
        cancellable: true,
      },
      async (_progress, token) => {
        const abort = new AbortController();
        const listener = token.onCancellationRequested(() => abort.abort());
        try {
          if (!token.isCancellationRequested) {
            const mode = await code.window.showQuickPick(
              ["Any selected attribute", "All selected attributes"],
              { title: "Match related log attributes" },
            );
            if (!mode) return;
            const keyInput = await code.window.showInputBox({
              title: "Related attribute keys",
              prompt: "Enter comma-separated NAME keys, or leave blank to use every key on the anchor line.",
              placeHolder: "SRC, ID, ADDR",
            });
            if (keyInput === undefined) return;
            const attributeKeys = keyInput
              .split(",")
              .map((key) => key.trim())
              .filter(Boolean);
            const result = await trackRelatedVerificationLog(
              file,
              {
                anchorLine: startLine ?? Number.MAX_SAFE_INTEGER,
                lookback: 4096,
                attributeMode: mode.startsWith("All") ? "all" : "any",
                ...(attributeKeys.length ? { attributeKeys } : {}),
              },
              abort.signal,
            );
            const entry = {
              name:
                "Related attributes (" + result.attributeMode + ") · " +
                Object.entries(result.attributes)
                  .map(([key, value]) => key + "=" + value)
                  .join(", "),
              result: {
                file,
                startLine: result.anchorLine,
                matches: result.matches,
                total: result.matches.length,
                nextStartLine: undefined,
              },
              query: { related: true },
            };
            searches.unshift(entry);
            await browse(entry);
          }
        } catch (error) {
          if (!abort.signal.aborted) throw error;
        } finally {
          listener.dispose();
        }
      },
    );
  const browse = async ({ name, result, query }: (typeof searches)[number]) => {
    for (;;) {
      const page = result;
      const choice = await code.window.showQuickPick(
        [
          ...page.matches.map(lineItem),
          ...(page.matches.length
            ? [{ label: "Add matches to summary…", action: "add" }]
            : []),
          ...(page.nextStartLine
            ? [{ label: "Earlier matches", action: "earlier" }]
            : []),
          { label: "Back to searches", action: "back" },
        ],
        {
          title:
            name +
            " · " +
            page.matches.length +
            " of " +
            page.total +
            " matches through line " +
            page.startLine,
          matchOnDetail: true,
        },
      );
      if (!choice) return;
      if ("match" in choice) {
        await openLine(choice.match.line);
      } else if (choice.action === "add") {
        const selected = await code.window.showQuickPick(
          page.matches.map(lineItem),
          {
            title: "Add matches to log summary",
            canPickMany: true,
            matchOnDetail: true,
          },
        );
        for (const { match } of selected ?? []) saved.set(match.line, match);
      } else if (choice.action === "earlier") {
        const earlier = await search(query, page.nextStartLine);
        if (earlier) result = earlier;
      } else return;
    }
  };

  for (;;) {
    const selection = await code.window.showQuickPick(
      [
        { label: "New search…", action: "search" },
        { label: "Collect related attribute messages…", action: "related" },
        {
          label: "Start line…",
          description: startLine?.toString() ?? "End of log",
          action: "start",
        },
        ...(saved.size
          ? [
              {
                label: "Log summary",
                description: saved.size + " saved",
                action: "summary",
              },
            ]
          : []),
        ...searches.map((entry) => ({
          label: entry.name,
          description: entry.result.total + " matches",
          entry,
        })),
      ],
      { title, matchOnDescription: true },
    );
    if (!selection) return;
    if ("entry" in selection) {
      await browse(selection.entry);
    } else if (selection.action === "related") {
      await related();
    } else if (selection.action === "search") {
      const includes = await code.window.showInputBox({
        title: "Include keywords",
        value: keyword,
        prompt:
          "Separate literal keywords with |. Leave blank to match every line.",
      });
      if (includes === undefined) continue;
      const excludes = await code.window.showInputBox({
        title: "Exclude keywords",
        prompt:
          "Separate literal keywords with |. Leave blank to exclude none.",
      });
      if (excludes === undefined) continue;
      const terms = (text: string) =>
        text
          .split("|")
          .map((term) => term.trim())
          .filter(Boolean);
      const include = terms(includes);
      const exclude = terms(excludes);
      if (!include.length && !exclude.length) continue;
      const mode =
        include.length > 1
          ? await code.window.showQuickPick(
              ["Any include keyword", "All include keywords"],
              {
                title: "Match include keywords",
              },
            )
          : "Any include keyword";
      if (!mode) continue;
      const query = {
        include,
        exclude,
        includeMode: mode.startsWith("All") ? "all" : "any",
      };
      const result = await search(query, startLine);
      if (result) {
        history.add(result.startLine);
        const name = [
          include.join(query.includeMode === "all" ? " + " : " | "),
          exclude.length && "Exclude " + exclude.join(" | "),
        ]
          .filter(Boolean)
          .join(" · ");
        const entry = { name, result, query };
        searches.unshift(entry);
        await browse(entry);
      }
    } else if (selection.action === "start") {
      const choice = await code.window.showQuickPick(
        [
          "Enter a line number…",
          "End of log",
          ...Array.from(history).reverse().map(String),
        ],
        { title: "Choose log start line" },
      );
      if (!choice) continue;
      if (startLine !== undefined) history.add(startLine);
      if (choice === "Enter a line number…") {
        const input = await code.window.showInputBox({
          title: "Log start line",
          value: startLine?.toString(),
          validateInput: (value) =>
            /^\d+$/.test(value) &&
            Number.isSafeInteger(Number(value)) &&
            Number(value) > 0
              ? undefined
              : "Enter a positive line number.",
        });
        if (input !== undefined) startLine = Number(input);
      } else startLine = choice === "End of log" ? undefined : Number(choice);
    } else {
      const matches = [...saved.values()].sort(
        (left, right) => right.line - left.line,
      );
      const choice = await code.window.showQuickPick(
        [
          ...matches.map(lineItem),
          { label: "Remove saved lines…", action: "remove" },
          { label: "Copy summary", action: "copy" },
        ],
        { title: "Log summary", matchOnDetail: true },
      );
      if (!choice) continue;
      if ("match" in choice) await openLine(choice.match.line);
      else if (choice.action === "copy")
        await code.env.clipboard.writeText(
          matches
            .map(({ line, text }) => file + ":" + line + "\t" + text)
            .join("\n"),
        );
      else {
        const remove = await code.window.showQuickPick(matches.map(lineItem), {
          title: "Remove saved lines",
          canPickMany: true,
          matchOnDetail: true,
        });
        for (const { match } of remove ?? []) saved.delete(match.line);
      }
    }
  }
}
