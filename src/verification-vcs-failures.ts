// SPDX-License-Identifier: MPL-2.0

import type { VerificationEvent } from "./verification-events";
import { femtosecondsPerTick } from "./wave-compare";

export const vcsDiagnosticHistory = 1024;
export const vcsDiagnosticTail = 32;

export type VcsFailure = {
  code: string;
  type: "constraint" | "nullObject";
  serial?: number;
  partition?: number;
  constraints?: { name: string; file: string; line: number }[];
  dereferenceDepth?: number;
  stack?: string[];
  timeFs?: string;
};

export class VcsFailureReader {
  private active?: VerificationEvent;
  private constraintReport?: Pick<VcsFailure, "serial" | "partition" | "constraints">;
  private constraintRecord = 0;
  private nullObjectReport = false;

  read(line: string, record: number): VerificationEvent | undefined {
    if (record - this.constraintRecord > vcsDiagnosticHistory || /^(?:\$finish|Time:|Chronologic VCS)/.test(line))
      this.constraintReport = undefined;
    if (/^Solver failed when solving following set of constraints\b/.test(line)) {
      this.constraintReport = { constraints: [] };
      this.constraintRecord = record;
    }
    if (this.constraintReport) {
      const attempt = /^from randomize serial (\d+) partition (\d+)\./.exec(line);
      if (attempt) {
        this.constraintReport.serial = Number(attempt[1]);
        this.constraintReport.partition = Number(attempt[2]);
      }
      const declaration = /^constraint\s+(\S+)\s+.*\((.+):(\d+)\)\s*$/.exec(line);
      const constraints = this.constraintReport.constraints!;
      if (declaration && constraints.length < 128)
        constraints.push({ name: declaration[1], file: declaration[2], line: Number(declaration[3]) });
    }
    const header = /^Error-\[(CNST-[A-Z0-9]+|NOA)\](?:\s+(.*))?$/.exec(line);
    if (header) {
      const [, code, message] = header;
      const diagnostic: VcsFailure = code === "NOA"
        ? { code, type: "nullObject" }
        : { code, type: "constraint", ...this.constraintReport };
      this.constraintReport = undefined;
      this.nullObjectReport = false;
      return this.active = { kind: "log", path: code, severity: "ERROR", message: message || code, diagnostic, record };
    }
    const active = this.active;
    if (!active) return;
    if (record > active.record + vcsDiagnosticTail) {
      this.active = undefined;
      return;
    }
    if (record === active.record + 1) {
      const source = /^(.+),\s*(\d+)\s*$/.exec(line);
      if (source) active.source = { file: source[1], line: Number(source[2]) };
    }
    const diagnostic = active.diagnostic!;
    const time = this.nullObjectReport && /^Time:\s*(\d+(?:\.\d+)?)\s*(fs|ps|ns|us|ms|s)\b/.exec(line);
    if (time) {
      const timeFs = Number(time[1]) === 0 ? "0" : String(femtosecondsPerTick(time[1] + time[2]));
      diagnostic.timeFs = timeFs;
      active.nativeTime = { start: timeFs, scaleFs: "1" };
    }
    if (/^(?:Error-|Warning-|Note-|UVM_|\$finish|Time:)/.test(line)) {
      this.active = undefined;
      return;
    }
    if (diagnostic.type === "nullObject") {
      const depth = /dereference depth (\d+)/.exec(line);
      if (depth) diagnostic.dereferenceDepth = Number(depth[1]);
      if (/^#\d+\s+in\s/.test(line)) (diagnostic.stack ??= []).push(line);
      if (/^V\s+C\s+S\s+S\s+i\s+m/.test(line))
        this.nullObjectReport = true;
    }
  }
}
