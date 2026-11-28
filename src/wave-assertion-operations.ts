// SPDX-License-Identifier: MPL-2.0

import type * as vscode from "vscode";
import { dirname, resolve } from "node:path";
import { stat } from "node:fs/promises";
import { findExactSignal, normalName } from "./signal-lookup";
import { parseVerdiAssertionOperations } from "./verdi-assertion-operations";
import { femtosecondsPerTick } from "./wave-compare";
import { editWaveView } from "./wave-view-tools";
import type { ReportError } from "./wave-extension-types";
import type { createWaveFiles } from "./wave-files";
import type { createWaveSourceNavigation } from "./wave-source-navigation";
import type { Viewer } from "./viewer";

const command = "waveWorkbench.assertionOperations";

function readAnalyzerReport(document: vscode.TextDocument) {
  try {
    const { verdiAssertionAnalysis: analysis, waveProject, waveform } = JSON.parse(document.getText());
    const directory = dirname(document.uri.fsPath);
    if (analysis?.status === "collected" && typeof waveform === "string" && analysis.waveform === waveform &&
        waveProject === resolve(directory, "collected.waveproj") &&
        analysis.annotations === resolve(directory, "verdi-assertion", "annotations.txt") &&
        typeof analysis.path === "string" && analysis.path.includes(".") &&
        [analysis.start, analysis.end, analysis.scaleFs].every(
          value => typeof value === "string" && /^\d{1,20}$/.test(value),
        ) && BigInt(analysis.start) <= BigInt(analysis.end) && BigInt(analysis.scaleFs) > 0n) {
      const { annotations, start, end, scaleFs, path } = analysis as Record<
        "annotations" | "start" | "end" | "scaleFs" | "path", string
      >;
      return { annotations, start, end, scaleFs, path, waveform, waveProject: waveProject as string };
    }
  } catch {
    return undefined;
  }
}

export function registerWaveAssertionOperations(
  api: typeof vscode, context: vscode.ExtensionContext,
  { openProject, projectViewer, openKdbSource, report }: {
    openProject: ReturnType<typeof createWaveFiles>["openProject"];
    projectViewer: (project: string) => Viewer | undefined;
    openKdbSource: ReturnType<typeof createWaveSourceNavigation>["openKdbSource"];
    report: ReportError;
  },
) {
  context.subscriptions.push(api.languages.registerCodeLensProvider(
    { scheme: "file", pattern: "**/result.json" },
    { provideCodeLenses(document) {
      if (!readAnalyzerReport(document)) return [];
      return [new api.CodeLens(new api.Range(0, 0, 0, 0), {
        title: "Inspect assertion operations", command, arguments: [document.uri],
      })];
    } },
  ));
  context.subscriptions.push(api.commands.registerCommand(command, async (uri?: vscode.Uri) => {
    try {
      const document = uri ? await api.workspace.openTextDocument(uri) : api.window.activeTextEditor?.document;
      const evidence = document && readAnalyzerReport(document);
      if (!evidence) throw Error("Open a rerun result containing collected Verdi assertion analysis.");
      const info = await stat(evidence.annotations);
      if (!info.isFile() || info.size > 16 * 1024 * 1024)
        throw Error("The native annotations file is missing or exceeds 16 MiB.");
      const annotations = await api.workspace.openTextDocument(evidence.annotations);
      const operations = parseVerdiAssertionOperations(annotations.getText(), evidence.start, evidence.end);
      const items = operations.map(operation => ({
        label: operation.expression + " = " + operation.value,
        description: operation.tick === undefined ? operation.section :
          operation.section + " · " + BigInt(operation.tick) * BigInt(evidence.scaleFs) + " fs",
        detail: "Native annotation · line " + operation.line,
        operation,
      }));
      const choice = await api.window.showQuickPick(
        [...items, { label: "Open native annotations", description: "", detail: "", operation: undefined }],
        { title: evidence.path, placeHolder: "Select a Verdi assertion operation", matchOnDescription: true },
      );
      if (!choice) return;
      const operation = choice.operation;
      const sourceColumn = api.window.activeTextEditor?.viewColumn ?? api.ViewColumn.One;
      const existing = projectViewer(evidence.waveProject);
      const waveColumn = existing?.panel.viewColumn;
      const viewer = operation && await openProject(evidence.waveProject,
        waveColumn !== undefined && waveColumn !== sourceColumn ? waveColumn : api.ViewColumn.Beside,
      );
      if (viewer && viewer.uri.fsPath === evidence.waveform) {
        // For a one-tick attempt its boundary also serves as the waveform context.
        const tick = operation.tick ?? (evidence.start === evidence.end ? evidence.start : undefined);
        if (tick !== undefined) {
          const physical = BigInt(tick) * BigInt(evidence.scaleFs);
          const scale = femtosecondsPerTick(viewer.meta.scale);
          const target = physical / scale;
          if (physical % scale === 0n && Number.isSafeInteger(Number(target)) &&
              target >= BigInt(viewer.meta.start) && target <= BigInt(viewer.meta.end))
            await editWaveView(viewer, { action: "cursor", tick: String(target), reveal: true }, AbortSignal.timeout(30000));
        }
        if (operation.reference) {
          const scope = evidence.path.slice(0, evidence.path.lastIndexOf("."));
          const relative = scope + "." + operation.reference;
          const paths = operation.reference.includes(".") ? [relative, operation.reference] : [relative];
          const signals = (await Promise.all(paths.map(name => findExactSignal(viewer.backend, name))))
            .filter(signal => signal?.supported);
          if (signals.length === 1 && signals[0]) {
            const [signal] = signals;
            await viewer.ui("addSignals", { signals: [signal] });
            await viewer.ui("selectSignals", { signals: [signal], reveal: true });
            const fullname = normalName(signal.scope + "." + signal.name, ".");
            try {
              await openKdbSource(viewer, fullname, "declaration", sourceColumn);
              return;
            } catch {
              // The native annotation remains navigable when source files are unavailable.
            }
          }
        }
      }
      const position = new api.Position((operation?.line ?? 1) - 1, 0);
      await api.window.showTextDocument(annotations, {
        viewColumn: sourceColumn, selection: new api.Range(position, position),
      });
    } catch (error) {
      report(error);
    }
  }));
}
