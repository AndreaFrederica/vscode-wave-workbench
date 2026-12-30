// SPDX-License-Identifier: MPL-2.0

import { femtosecondsPerTick } from "../wave-time";
interface WaveRow {
  name: string;
  path: string;
  group?: string;
  color?: string;
  format?: "bin" | "oct" | "hex" | "unsigned" | "signed" | "ascii";
  width: number;
  real?: boolean;
}
interface Trace extends WaveRow {
  events: [string, string][];
  truncated: boolean;
}
interface PaneState {
  index: number;
  label: string;
  available: boolean;
  scale: string;
  axis: string;
  minimum: string;
  maximum: string;
  start: string;
  end: string;
  cursor: string | null;
  cursorB: string | null;
  markers: { name: string; time: string; color?: string }[];
  rows: WaveRow[];
  totalRows: number;
}
interface ViewState {
  title: string;
  revision: number;
  panes: PaneState[];
  annotations: {
    id: string;
    timestamp: string;
    markdown: string;
    confidence?: string;
    evidence?: string[];
  }[];
}
interface WindowTicks {
  start: bigint;
  end: bigint;
}
interface Surface {
  pane: PaneState;
  section: HTMLElement;
  range: HTMLElement;
  notice: HTMLElement;
  canvas: HTMLCanvasElement;
  ticks: WindowTicks;
  events: Trace[];
  pending: number;
  received?: number;
  pageError?: string;
  request: number;
  timer?: ReturnType<typeof setTimeout>;
  drag?: { start: WindowTicks; x: number };
}

const panes = document.querySelector<HTMLDivElement>("#panes")!;
const statusText = document.querySelector<HTMLParagraphElement>("#status")!;
const notes = document.querySelector<HTMLDetailsElement>("#notes")!;
const unread = document.querySelector<HTMLSpanElement>("#unread")!;
const reset = document.querySelector<HTMLButtonElement>("#reset")!;
const title = document.querySelector<HTMLHeadingElement>("h1")!;
const surfaces: Surface[] = [];
const rowHeight = 30;
const groupHeight = 22;
const axisHeight = 43;
let queue = Promise.resolve();
let running = true;
let revision: number | undefined;
let drawnNotes = 0;
let readNotes = 0;
let sentActual = "";
let lastApplied = 0;
let failures = 0;

function element<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  text?: string,
  className?: string,
) {
  const item = document.createElement(tag);
  if (text !== undefined) item.textContent = text;
  if (className) item.className = className;
  return item;
}

function viewport(pane: PaneState): WindowTicks {
  return { start: BigInt(pane.start), end: BigInt(pane.end) };
}

function delta(window: WindowTicks) {
  return window.end - window.start;
}

function fraction(value: bigint, numerator: number) {
  return (value * BigInt(Math.round(numerator * 10000))) / 10000n;
}

function clamp(ticks: WindowTicks, pane: PaneState): WindowTicks {
  const min = BigInt(pane.minimum);
  const max = BigInt(pane.maximum);
  const length = delta(ticks);
  if (length >= max - min || max <= min) return { start: min, end: max };
  const start =
    ticks.start < min
      ? min
      : ticks.start > max - length
        ? max - length
        : ticks.start;
  return { start, end: start + length };
}

function color(value: string | undefined, fallback: string) {
  return value && /^#[a-f\d]{6}$/i.test(value) ? value : fallback;
}

function textValue(raw: string, trace: Trace) {
  if (trace.width === 1 || !/^[01]+$/.test(raw) || trace.format === "bin")
    return raw;
  if (trace.format === "ascii") {
    const padded = raw.padStart(Math.ceil(raw.length / 8) * 8, "0");
    return (padded.match(/.{8}/g) ?? [])
      .map((bits) => {
        const byte = Number.parseInt(bits, 2);
        return byte >= 32 && byte <= 126 ? String.fromCharCode(byte) : ".";
      })
      .join("");
  }
  let value = BigInt("0b" + raw);
  if (trace.format === "signed" && raw[0] === "1")
    value -= 1n << BigInt(raw.length);
  if (trace.format === "unsigned" || trace.format === "signed")
    return value.toString();
  return trace.format === "oct"
    ? "0o" + value.toString(8)
    : "0x" + value.toString(16).toUpperCase();
}

type Coordinates = (tick: string | bigint) => number;

function digital(
  ctx: CanvasRenderingContext2D,
  trace: Trace,
  x: Coordinates,
  y: number,
  right: number,
  left: number,
  ticks: WindowTicks,
) {
  for (const [index, [time, value]] of trace.events.entries()) {
    const next = trace.events[index + 1]?.[0];
    const a = Math.max(left, x(time));
    const b = Math.min(right, next !== undefined ? x(next) : right);
    if (
      b <= left ||
      a >= right ||
      (next !== undefined && BigInt(next) <= ticks.start)
    )
      continue;
    if (trace.width === 1) {
      const level = (bit: string) =>
        /^[1h]$/i.test(bit) ? y + 6 : /^[0l]$/i.test(bit) ? y + 24 : y + 15;
      ctx.beginPath();
      ctx.moveTo(a, level(value));
      ctx.lineTo(b, level(value));
      if (next !== undefined && b < right)
        ctx.lineTo(b, level(trace.events[index + 1][1]));
      ctx.stroke();
      if (!/^[01lh]$/i.test(value) && b - a > 12)
        ctx.fillText(value, a + 4, y + 12);
    } else {
      const inset = Math.min(4, (b - a) / 2);
      ctx.beginPath();
      ctx.moveTo(a, y + 15);
      ctx.lineTo(a + inset, y + 6);
      ctx.lineTo(b - inset, y + 6);
      ctx.lineTo(b, y + 15);
      ctx.lineTo(b - inset, y + 24);
      ctx.lineTo(a + inset, y + 24);
      ctx.closePath();
      ctx.stroke();
      if (b - a >= 22)
        ctx.fillText(textValue(value, trace), a + 6, y + 19, b - a - 12);
    }
  }
}

function analog(
  ctx: CanvasRenderingContext2D,
  trace: Trace,
  x: Coordinates,
  y: number,
) {
  const values = trace.events
    .map(([, value]) => Number(value))
    .filter(Number.isFinite);
  if (!values.length) return;
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min || 1;
  let previous: { x: number; y: number } | undefined;
  ctx.beginPath();
  for (const [tick, raw] of trace.events) {
    const value = Number(raw);
    if (!Number.isFinite(value)) {
      previous = undefined;
      continue;
    }
    const point = { x: x(tick), y: y + 24 - (18 * (value - min)) / span };
    if (previous) ctx.lineTo(point.x, point.y);
    else ctx.moveTo(point.x, point.y);
    previous = point;
  }
  if (previous && values.length === 1)
    ctx.lineTo(ctx.canvas.clientWidth, previous.y);
  ctx.stroke();
}

function draw(surface: Surface) {
  const { canvas, pane, ticks } = surface;
  const rows = pane.rows;
  const groups = rows.filter(
    (row, index) => !!row.group && row.group !== rows[index - 1]?.group,
  ).length;
  const height =
    axisHeight + Math.max(1, rows.length) * rowHeight + groups * groupHeight;
  const width = Math.floor(canvas.getBoundingClientRect().width);
  if (width <= 0) return;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  if (canvas.width !== Math.floor(width * dpr))
    canvas.width = Math.floor(width * dpr);
  if (canvas.height !== Math.floor(height * dpr))
    canvas.height = Math.floor(height * dpr);
  canvas.style.height = height + "px";
  const ctx = canvas.getContext("2d")!;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, width, height);
  ctx.fillStyle = "#111923";
  ctx.fillRect(0, 0, width, height);
  const left = Math.max(85, Math.min(176, width * 0.32));
  const right = width - 8;
  const span = delta(ticks) || 1n;
  const position: Coordinates = (tick) =>
    left +
    (Number(((BigInt(tick) - ticks.start) * 1000000n) / span) / 1000000) *
      (right - left);
  ctx.font = "12px ui-monospace, monospace";
  for (let column = 0; column <= 5; column++) {
    const x = left + ((right - left) * column) / 5;
    ctx.strokeStyle = "#344354";
    ctx.beginPath();
    ctx.moveTo(x, axisHeight);
    ctx.lineTo(x, height);
    ctx.stroke();
    if (column === 5) continue;
    ctx.fillStyle = "#a9bacc";
    ctx.fillText(
      String(ticks.start + (span * BigInt(column)) / 5n),
      x + 3,
      36,
      (right - left) / 5 - 8,
    );
  }
  let y = axisHeight;
  for (const [index, row] of rows.entries()) {
    if (row.group && row.group !== rows[index - 1]?.group) {
      ctx.fillStyle = "#213043";
      ctx.fillRect(0, y, width, groupHeight);
      ctx.fillStyle = "#d2e0ed";
      ctx.fillText(row.group, 8, y + 15, left - 12);
      y += groupHeight;
    }
    ctx.fillStyle = color(row.color, "#d8e4ef");
    ctx.fillText(row.name, 8, y + 20, left - 15);
    ctx.strokeStyle = "#2c3a49";
    ctx.beginPath();
    ctx.moveTo(0, y + rowHeight - 1);
    ctx.lineTo(width, y + rowHeight - 1);
    ctx.stroke();
    const trace = surface.events[index];
    if (trace?.name === row.name) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(left, y, right - left, rowHeight);
      ctx.clip();
      ctx.fillStyle = ctx.strokeStyle = color(
        row.color,
        row.real ? "#88cde3" : "#86d598",
      );
      ctx.lineWidth = 1.4;
      if (trace.real) analog(ctx, trace, position, y);
      else digital(ctx, trace, position, y, right, left, ticks);
      ctx.restore();
    }
    y += rowHeight;
  }
  if (!rows.length) {
    ctx.fillStyle = "#a9bacc";
    ctx.fillText(
      "Attach signals to this view to display traces.",
      8,
      axisHeight + 20,
    );
  }
  const markers = [
    ...pane.markers.map((marker) => ({ ...marker, primary: false })),
    ...(pane.cursor !== null
      ? [{ name: "A", time: pane.cursor, color: "#f0c674", primary: true }]
      : []),
    ...(pane.cursorB !== null
      ? [{ name: "B", time: pane.cursorB, color: "#b5a0f7", primary: true }]
      : []),
  ];
  for (const marker of markers) {
    const x = position(marker.time);
    if (x < left || x > right) continue;
    ctx.fillStyle = ctx.strokeStyle = color(marker.color, "#f29d75");
    ctx.setLineDash(marker.primary ? [] : [3, 3]);
    ctx.beginPath();
    ctx.moveTo(x, axisHeight - 2);
    ctx.lineTo(x, height);
    ctx.stroke();
    ctx.setLineDash([]);
    if (right - x > 12)
      ctx.fillText(
        marker.name,
        x + 4,
        marker.primary ? 11 : 23,
        Math.min(130, right - x - 5),
      );
  }
  surface.range.textContent = `${ticks.start} – ${ticks.end} ticks · ${pane.scale}/tick`;
  canvas.ariaLabel = `${pane.label}, ${rows.length} signal tracks, ${surface.range.textContent}`;
}

function reportActual() {
  if (
    revision === undefined ||
    !surfaces.length ||
    surfaces.some((surface) => surface.received !== revision)
  )
    return;
  const page_error =
    surfaces.find((surface) => surface.pageError)?.pageError ?? null;
  if (!page_error) lastApplied = revision;
  const actual = {
    applied_revision: lastApplied,
    page_ready: !page_error,
    page_error,
    displayed_signals: [
      ...new Set(
        surfaces.flatMap((surface) => surface.events.map((row) => row.path)),
      ),
    ],
  };
  const body = JSON.stringify(actual);
  if (body === sentActual) return;
  sentActual = body;
  void fetch("./api/view-state/actual", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body,
    signal: AbortSignal.timeout(5000),
  })
    .then((response) => {
      if (!response.ok && sentActual === body) sentActual = "";
    })
    .catch(() => {
      if (sentActual === body) sentActual = "";
    });
}

function loadTraces(surface: Surface) {
  clearTimeout(surface.timer);
  const request = ++surface.request;
  surface.received = undefined;
  const query = new URLSearchParams({
    pane: String(surface.pane.index),
    start: String(surface.ticks.start),
    end: String(surface.ticks.end),
  });
  if (!surface.pane.available || !surface.pane.rows.length) {
    surface.events = [];
    surface.received = surface.pending;
    surface.pageError = !surface.pane.available
      ? "This waveform is closed."
      : undefined;
    draw(surface);
    reportActual();
    return;
  }
  surface.timer = setTimeout(() => {
    queue = queue
      .then(async () => {
        if (!running || request !== surface.request) return;
        try {
          const reply = await fetch(`./traces?${query}`, {
            signal: AbortSignal.timeout(30000),
          });
          if (reply.status === 429) {
            if (request === surface.request) loadTraces(surface);
            return;
          }
          const data = (await reply.json()) as {
            revision: number;
            traces: Trace[];
            totalRows: number;
            error?: string;
          };
          if (request !== surface.request) return;
          if (!reply.ok) throw Error(data.error ?? "Waveform read failed.");
          if (data.revision !== surface.pending) return;
          surface.events = data.traces;
          surface.received = data.revision;
          surface.pageError = undefined;
          reportActual();
          const truncated = data.traces.filter(
            (trace) => trace.truncated,
          ).length;
          surface.notice.textContent = [
            data.totalRows > data.traces.length
              ? `${data.traces.length} of ${data.totalRows} tracks shown.`
              : "",
            truncated
              ? `${truncated} traces reached the event limit. Zoom in for more detail.`
              : "",
          ]
            .filter(Boolean)
            .join(" ");
          draw(surface);
        } catch (error) {
          if (request === surface.request) {
            surface.received = surface.pending;
            surface.pageError = (error as Error).message;
            surface.notice.textContent = surface.pageError;
            reportActual();
            surface.timer = setTimeout(() => {
              if (running && !failures && request === surface.request)
                loadTraces(surface);
            }, 3000);
          }
        }
      })
      .catch(() => {});
  }, 100);
}

function timeResolution(pane: PaneState) {
  if (pane.axis !== "time") return;
  try {
    return femtosecondsPerTick(pane.scale);
  } catch {
    return undefined;
  }
}

function change(
  surface: Surface,
  ticks: WindowTicks,
  load = true,
  sync = true,
) {
  surface.ticks = clamp(ticks, surface.pane);
  draw(surface);
  if (load) loadTraces(surface);
  const scale = sync ? timeResolution(surface.pane) : undefined;
  if (!scale) return;
  const start = surface.ticks.start * scale;
  const end = surface.ticks.end * scale;
  for (const peer of surfaces) {
    if (peer === surface || !peer.pane.available) continue;
    const resolution = timeResolution(peer.pane);
    if (!resolution) continue;
    change(
      peer,
      { start: start / resolution, end: (end + resolution - 1n) / resolution },
      load,
      false,
    );
  }
}

function zoom(surface: Surface, multiplier: number, anchor: number) {
  const ticks = surface.ticks;
  const span = delta(ticks);
  const length = fraction(span, multiplier) || 1n;
  const start = ticks.start + fraction(span - length, anchor);
  change(surface, { start, end: start + length });
}

function makeSurface(pane: PaneState): Surface {
  const section = element("section");
  const range = element("p", "", "range");
  const tracks = element("div", "", "tracks");
  const canvas = element("canvas");
  const notice = element("p", "", "notice");
  canvas.tabIndex = 0;
  tracks.append(canvas);
  section.append(element("h2", pane.label), range, tracks, notice);
  panes.append(section);
  const surface: Surface = {
    pane,
    section,
    range,
    notice,
    canvas,
    ticks: viewport(pane),
    events: [],
    pending: 0,
    request: 0,
  };
  new ResizeObserver(() => draw(surface)).observe(tracks);
  canvas.addEventListener(
    "wheel",
    (event) => {
      event.preventDefault();
      const bounds = canvas.getBoundingClientRect();
      const left = Math.max(85, Math.min(176, bounds.width * 0.32));
      zoom(
        surface,
        event.deltaY > 0 ? 1.25 : 0.8,
        Math.max(
          0,
          Math.min(
            1,
            (event.clientX - bounds.left - left) / (bounds.width - left),
          ),
        ),
      );
    },
    { passive: false },
  );
  canvas.addEventListener("pointerdown", (event) => {
    if (event.button !== 0) return;
    surface.drag = { x: event.clientX, start: surface.ticks };
    canvas.setPointerCapture(event.pointerId);
  });
  canvas.addEventListener("pointermove", (event) => {
    if (!surface.drag) return;
    const { start, x } = surface.drag;
    const shift = fraction(
      delta(start),
      (x - event.clientX) / Math.max(1, canvas.clientWidth - 175),
    );
    change(
      surface,
      { start: start.start + shift, end: start.end + shift },
      false,
    );
  });
  const finish = () => {
    if (!surface.drag) return;
    surface.drag = undefined;
    for (const other of surfaces) loadTraces(other);
  };
  canvas.addEventListener("pointerup", finish);
  canvas.addEventListener("pointercancel", finish);
  canvas.addEventListener("keydown", (event) => {
    if (event.key === "+" || event.key === "=") zoom(surface, 0.8, 0.5);
    else if (event.key === "-") zoom(surface, 1.25, 0.5);
    else if (event.key === "0") change(surface, viewport(surface.pane));
    else if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
      const shift = fraction(
        delta(surface.ticks),
        event.key === "ArrowLeft" ? -0.15 : 0.15,
      );
      change(surface, {
        start: surface.ticks.start + shift,
        end: surface.ticks.end + shift,
      });
    } else return;
    event.preventDefault();
  });
  return surface;
}

// Only create text and formatting elements from remote analysis notes.
function inlineText(target: HTMLElement, line: string) {
  let end = 0;
  for (const match of line.matchAll(/`([^`]+)`|\*\*([^*]+)\*\*/g)) {
    target.append(line.slice(end, match.index));
    target.append(
      match[1] ? element("code", match[1]) : element("strong", match[2]),
    );
    end = match.index + match[0].length;
  }
  target.append(line.slice(end));
}

function renderNote(article: HTMLElement, markdown: string) {
  let code: HTMLPreElement | undefined;
  let list: HTMLUListElement | undefined;
  for (const line of markdown.split(/\r?\n/)) {
    if (line.startsWith("```")) {
      list = undefined;
      code = code ? undefined : element("pre");
      if (code) article.append(code);
    } else if (code) {
      code.append(line + "\n");
    } else if (/^[-*] /.test(line)) {
      if (!list) {
        list = element("ul");
        article.append(list);
      }
      const item = element("li");
      inlineText(item, line.slice(2));
      list.append(item);
    } else {
      list = undefined;
      const heading = /^#{1,6} /.exec(line);
      const row = element(heading ? "h3" : "div");
      inlineText(row, line.slice(heading?.[0].length ?? 0));
      if (!line) row.append(element("br"));
      article.append(row);
    }
  }
}

function updateUnread() {
  if (notes.open) readNotes = drawnNotes;
  unread.hidden = readNotes === drawnNotes;
  const label = unread.hidden ? "" : `${drawnNotes - readNotes} new`;
  if (unread.textContent !== label) unread.textContent = label;
}
notes.addEventListener("toggle", updateUnread);

function annotations(items: ViewState["annotations"]) {
  // Notes are append-only for the lifetime of this view. Keep the disclosure
  // state and text selection while the next revision arrives.
  notes.hidden = items.length === 0;
  for (const note of items.slice(drawnNotes)) {
    const article = element("article");
    const heading = [note.timestamp, note.confidence]
      .filter(Boolean)
      .join(" · ");
    article.append(element("small", heading));
    renderNote(article, note.markdown);
    if (note.evidence?.length)
      article.append(element("div", note.evidence.join("\n"), "evidence"));
    notes.append(article);
  }
  drawnNotes = items.length;
  updateUnread();
}

async function poll() {
  try {
    const reply = await fetch("./state", { signal: AbortSignal.timeout(5000) });
    if (!reply.ok) {
      running = ![401, 403, 404, 410].includes(reply.status);
      throw Error(
        running
          ? "The view could not be refreshed."
          : "This waveform view has been closed.",
      );
    }
    const state = (await reply.json()) as ViewState;
    const reconnected = failures > 0;
    if (reconnected) {
      sentActual = "";
      reset.disabled = false;
      if (!panes.childElementCount)
        panes.append(...surfaces.map((surface) => surface.section));
    }
    failures = 0;
    title.textContent = state.title;
    document.title = `${state.title} · Wave Workbench`;
    statusText.textContent = `Revision ${state.revision} · Scroll to zoom, drag to pan. Press +/− or arrow keys on a selected waveform.`;
    for (const pane of state.panes) {
      const existing = surfaces[pane.index];
      const surface = existing ?? (surfaces[pane.index] = makeSurface(pane));
      const old = surface.pane;
      const moved = old.start !== pane.start || old.end !== pane.end;
      const changed = JSON.stringify(old.rows) !== JSON.stringify(pane.rows);
      surface.pending = state.revision;
      surface.pane = pane;
      if (!pane.available) {
        clearTimeout(surface.timer);
        surface.request++;
        surface.events = [];
        surface.received = state.revision;
        surface.pageError = "This waveform is closed.";
        surface.notice.textContent = surface.pageError;
        draw(surface);
        continue;
      }
      if (moved && !surface.drag) surface.ticks = viewport(pane);
      if (changed) surface.events = [];
      if (
        !existing ||
        reconnected ||
        changed ||
        moved ||
        old.available !== pane.available ||
        old.cursor !== pane.cursor ||
        old.cursorB !== pane.cursorB ||
        JSON.stringify(old.markers) !== JSON.stringify(pane.markers)
      )
        draw(surface);
      if (
        !existing ||
        reconnected ||
        changed ||
        moved ||
        old.available !== pane.available ||
        old.maximum !== pane.maximum ||
        (revision !== state.revision && surface.received !== revision)
      ) {
        loadTraces(surface);
      } else if (revision !== state.revision) {
        // An annotation, marker or cursor change does not invalidate the rows.
        surface.received = state.revision;
      }
    }
    revision = state.revision;
    reportActual();
    annotations(state.annotations);
  } catch {
    failures++;
    statusText.textContent = running
      ? "Waveform connection lost. Reconnecting…"
      : "This waveform view has been closed.";
    if (!running || failures === 3) {
      reset.disabled = true;
      for (const surface of surfaces) {
        clearTimeout(surface.timer);
        surface.request++;
        surface.drag = undefined;
      }
      panes.replaceChildren();
      notes.hidden = true;
    }
  }
  if (running)
    setTimeout(
      () => {
        void poll();
      },
      Math.min(15000, 1200 * Math.max(1, failures)),
    );
}

reset.addEventListener("click", () => {
  for (const surface of surfaces)
    change(surface, viewport(surface.pane), true, false);
});
void poll();

export {};
