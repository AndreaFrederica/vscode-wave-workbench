// SPDX-License-Identifier: MPL-2.0

import type * as vscode from "vscode";
import { dirname } from "node:path";
import { findExactSignal, findSignal, normalName } from "./signal-lookup";
import { parseVerdiAssertionReport, readVerdiAssertionReport } from "./verdi-assertion-operations";
import { femtosecondsPerTick } from "./wave-compare";
import { editWaveView } from "./wave-view-tools";
import type { ReportError } from "./wave-extension-types";
import type { createWaveFiles } from "./wave-files";
import type { createWaveSourceNavigation } from "./wave-source-navigation";
import type { Viewer } from "./viewer";

const command = "waveWorkbench.assertionOperations";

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
      if (!parseVerdiAssertionReport(document.getText(), dirname(document.uri.fsPath))) return [];
      return [new api.CodeLens(new api.Range(0, 0, 0, 0), {
        title: "Inspect assertion operations", command, arguments: [document.uri],
      })];
    } },
  ));
  context.subscriptions.push(api.commands.registerCommand(command, async (uri?: vscode.Uri) => {
    try {
      const document = uri ? await api.workspace.openTextDocument(uri) : api.window.activeTextEditor?.document;
      if (!document) throw Error("Open a rerun result containing collected Verdi assertion analysis.");
      const { analysis: evidence, operations } = await readVerdiAssertionReport(document.uri.fsPath, AbortSignal.timeout(30000));
      const items = operations.map(operation => ({
        label: operation.expression + (operation.bitIndex === undefined ? "" : "[" + operation.bitIndex + "]") + " = " + operation.value,
        description: [operation.local ? "Local " + operation.local : operation.declaration, operation.section,
          operation.tick === undefined ? undefined : BigInt(operation.tick) * BigInt(evidence.scaleFs) + " fs",
        ].filter(Boolean).join(" · "),
        detail: "Native annotation · line " + operation.line +
          (operation.declarationLine && operation.declarationLine !== operation.line
            ? " · declaration line " + operation.declarationLine : ""),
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
          if (physical % scale === 0n && target >= BigInt(viewer.meta.start) && target <= BigInt(viewer.meta.end))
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
            const fullname = normalName(signal.scope + "." + signal.name, ".");
            const displayed = operation.bitIndex === undefined ? signal :
              await findSignal(viewer.backend, fullname + "[" + operation.bitIndex + "]", ".").catch(() => signal);
            await viewer.ui("addSignals", { signals: [displayed] });
            await viewer.ui("selectSignals", { signals: [displayed], reveal: true });
            try {
              await openKdbSource(viewer, fullname, "declaration", sourceColumn);
              return;
            } catch {
              // The native annotation remains navigable when source files are unavailable.
            }
          }
        }
      }
      const annotations = await api.workspace.openTextDocument(evidence.annotations);
      const position = new api.Position((operation?.declarationLine ?? operation?.line ?? 1) - 1, 0);
      await api.window.showTextDocument(annotations, {
        viewColumn: sourceColumn, selection: new api.Range(position, position),
      });
    } catch (error) {
      report(error);
    }
  }));
}
