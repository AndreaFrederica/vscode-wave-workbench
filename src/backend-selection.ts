// SPDX-License-Identifier: MPL-2.0

import type * as vscode from "vscode";
import { join } from "node:path";
import { existsSync } from "node:fs";
import { Backend } from "./backend";
import { KdbSession } from "./kdb";
import { isFsdb, isVirtualFsdb } from "./fsdb-recording";
export { isFsdb } from "./fsdb-recording";

export type FsdbBackend = "auto" | "independent" | "verdi";
export type ShmBackend = "auto" | "independent" | "cadence";
export type WaveBackend = FsdbBackend | ShmBackend;

export const backendChoices = [
  {
    value: "auto",
    label: "自动",
    description: "优先使用 Verdi，启动或读盘失败时尝试 WaveBench Reader",
  },
  {
    value: "independent",
    label: "独立后端",
    description: "使用 Rust 直接读取 FSDB 和 KDB",
  },
  {
    value: "verdi",
    label: "Verdi 后端",
    description: "使用本机 Verdi Reader 和 NPI",
  },
] as const;

export const shmBackendChoices = [
  {
    value: "auto",
    label: "自动",
    description: "优先用 Rust 读取，打开失败时尝试 Cadence",
  },
  {
    value: "independent",
    label: "独立后端",
    description: "使用 Rust 直接读取 SHM 和 PSFXL",
  },
  {
    value: "cadence",
    label: "Cadence 后端",
    description: "使用本机 Xcelium / Cadence 读取工具",
  },
] as const;

export function isShm(filename: string) {
  return (
    /\.(?:shm|dsn|trn|psfxl|tran\.dat)$/i.test(filename) ||
    (/\.tran$/i.test(filename) &&
      [".psfxl", ".dat"].some((extension) => existsSync(filename + extension)))
  );
}
export const backendSetting = (filename = "") =>
  isShm(filename) ? "shmBackend" : "fsdbBackend";
export const isWaveform = (filename: string) =>
  /\.(?:fsdb|vf|fst|vcd|wdb|wlf|shm|raw|psfascii|tran|tran\.dat|psfxl|psfbin|psf|ac|dc|noise|info|pz|xf|stb|sparam|sp|sweep)$/i.test(
    filename,
  ) || /\.shm[\\/][^\\/]+\.(?:dsn|trn)$/i.test(filename);

export function backendPlan(
  context: Pick<vscode.ExtensionContext, "asAbsolutePath">,
  cfg: Pick<vscode.WorkspaceConfiguration, "get">,
  filename: string,
  log: (text: string) => void,
  choice: WaveBackend = cfg.get<WaveBackend>(backendSetting(filename)) ??
    "auto",
) {
  const shm = isShm(filename);
  const virtual = isVirtualFsdb(filename);
  if (virtual && choice === "independent") throw Error("Virtual FSDB requires the Verdi backend.");
  if ((choice === "cadence" && !shm) || (choice === "verdi" && shm))
    throw Error("This backend does not support the selected waveform format.");
  const defaultBinary = context.asAbsolutePath(
    `bin/wave-backend${process.platform === "win32" ? ".exe" : ""}`,
  );
  const independent = cfg.get<string>("independentBackendPath");
  const binary = cfg.get<string>("backendPath");
  const home =
    cfg.get<string>("verdiHome") ||
    process.env.VERDI_HOME ||
    process.env.NOVAS_HOME;
  const useBundledVerdi =
    process.platform === "linux" &&
    process.arch === "x64" &&
    existsSync(context.asAbsolutePath("bin/verdi-sdk"));
  const verdiConfigured = Boolean(binary || (home && useBundledVerdi));
  const preferIndependent =
    choice === "independent" || (choice === "auto" && !virtual && !verdiConfigured);
  const standalone = context.asAbsolutePath(
    `bin/wave-backend-independent${process.platform === "win32" ? ".exe" : ""}`,
  );
  const independentBinary = independent || standalone;
  const env = { ...process.env };
  const independentEnv = { ...env };
  const lzo = cfg.get<string>("lzoLibraryPath");
  if (lzo) independentEnv.WAVE_WORKBENCH_LZO_LIBRARY = lzo;
  const independentOptions = {
    args: independent ? [] : ["--independent"],
    env: independentEnv,
    useVerdiLibraries: false,
    onLog: log,
  };
  const createIndependentKdb = () =>
    new KdbSession(independentBinary, undefined, log, independentOptions);
  const proprietary =
    /\.(shm|dsn|trn|wdb|wlf|raw|psfascii|tran|tran\.dat|psfxl|psfbin|psf|ac|dc|noise|info|pz|xf|stb|sparam|sp|sweep)$/i
      .exec(filename)?.[1]
      .toLowerCase();
  if (proprietary) {
    const xcelium = cfg.get<string>("xceliumHome");
    const vivado = cfg.get<string>("vivadoHome") || env.XILINX_VIVADO;
    const converter = cfg.get<string>("wlf2vcdPath");
    if (xcelium && shm) independentEnv.XCELIUM_HOME = xcelium;
    if (proprietary === "wdb" && vivado) {
      independentEnv.XILINX_VIVADO = vivado;
      independentEnv.RDI_DATADIR = join(vivado, "data");
      independentEnv.LD_LIBRARY_PATH = [
        join(vivado, "lib", "lnx64.o"),
        env.LD_LIBRARY_PATH,
      ]
        .filter(Boolean)
        .join(":");
    }
    if (converter && proprietary === "wlf")
      independentEnv.WAVE_WORKBENCH_WLF2VCD = converter;
    const cadence = shm && choice === "cadence";
    return {
      kind: cadence
        ? ("cadence" as const)
        : shm
          ? ("independent" as const)
          : ("analog" as const),
      kdbKind: "independent" as const,
      cadenceShm: cadence,
      label: cadence
        ? "Cadence 后端"
        : shm
          ? "独立后端"
          : (/^(dsn|trn)$/.test(proprietary)
              ? "shm"
              : proprietary
            ).toUpperCase(),
      createWave: () => new Backend(independentBinary, independentOptions),
      createKdb: createIndependentKdb,
    };
  }
  const fsdb = isFsdb(filename);
  if (fsdb && preferIndependent) {
    return {
      kind: "independent" as const,
      kdbKind: "independent" as const,
      label: "独立后端",
      createWave: () => new Backend(independentBinary, independentOptions),
      createKdb: createIndependentKdb,
    };
  }
  if (home) env.VERDI_HOME = home;
  const fst = /\.fst$/i.test(filename);
  const waveBinary =
    !fsdb && existsSync(standalone) ? standalone : defaultBinary;
  return {
    kind: fsdb ? ("verdi" as const) : fst ? ("fst" as const) : ("vcd" as const),
    kdbKind: preferIndependent ? ("independent" as const) : ("verdi" as const),
    label: fsdb ? "Verdi 后端" : fst ? "FST" : "VCD",
    createWave: () =>
      new Backend(binary || waveBinary, {
        env,
        onLog: log,
        useVerdiLibraries: fsdb || Boolean(binary),
      }),
    createKdb: preferIndependent
      ? createIndependentKdb
      : () => {
          if (!home && !binary)
            throw Error(
              "请设置 waveWorkbench.verdiHome 或 VERDI_HOME 后接入 KDB",
            );
          return new KdbSession(binary || defaultBinary, home, log);
        },
  };
}

export function backendFallback(
  filename: string,
  kind: ReturnType<typeof backendPlan>["kind"],
  choice: WaveBackend,
) {
  if (choice !== "auto" || isVirtualFsdb(filename)) return undefined;
  if (kind === "verdi") return "independent";
  if (
    kind === "independent" &&
    isShm(filename) &&
    process.platform === "linux" &&
    process.arch === "x64"
  )
    return "cadence";
  return undefined;
}
