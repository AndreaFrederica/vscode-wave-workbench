// SPDX-License-Identifier: MPL-2.0

import { localize } from "../shared/localization";
import { uvmSequenceTrackKey, type UvmSequenceExecution, type UvmSequenceTrack } from "../shared/uvm-sequence-track";

export function showUvmSequenceTracks(
  container: HTMLElement,
  tracks: UvmSequenceTrack[],
  first: bigint,
  last: bigint,
  recordingEnd: bigint,
  labelTime: (fs: string) => string,
  remove: (track: UvmSequenceTrack) => void,
  select: (track: UvmSequenceTrack, execution: UvmSequenceExecution, open: boolean) => void,
) {
  const span = Number(last - first);
  if (span <= 0) {
    container.replaceChildren();
    return;
  }
  const lanes = tracks.map(track => {
    const lane = document.createElement("div");
    lane.className = "decoderTrack uvmSequenceTrack";
    lane.dataset.track = uvmSequenceTrackKey(track);
    const controls = document.createElement("div");
    controls.className = "decoderTrackControls";
    const name = document.createElement("strong");
    name.className = "decoderTrackName";
    name.textContent = "UVM · " + track.stream.replace(/^\$trans_root\./, "");
    name.title = name.textContent + "\n" + track.recording;
    const close = document.createElement("button");
    close.textContent = "×";
    close.title = localize("Remove UVM sequence track");
    close.setAttribute("aria-label", close.title);
    close.onclick = () => remove(track);
    controls.append(name, close);
    const plot = document.createElement("div");
    plot.className = "decoderTrackPlot";
    const items = document.createElement("div");
    items.className = "decoderTrackItems";
    plot.append(items);
    lane.append(controls, plot);

    const lineHeight = 26;
    const rows: bigint[] = [];
    const ordered = track.executions.map(event => ({
      event, start: BigInt(event.startFs),
      end: event.endFs === undefined ? recordingEnd : BigInt(event.endFs),
    })).sort((a, b) => a.start < b.start ? -1 : a.start > b.start ? 1 : 0);
    for (const { event, start, end } of ordered) {
      if (end < start || end < first || start > last) continue;
      const left = start < first ? first : start;
      const right = end > last ? last : end;
      if (left === right && start !== end && start !== last) continue;
      let row = rows.findIndex(previous => previous <= left);
      if (row < 0) row = rows.length;
      // Instantaneous transactions at the same tick each need a clickable row.
      rows[row] = right === left ? right + 1n : right;
      const button = document.createElement("button");
      button.className = "decoderTransaction";
      button.dataset.executionId = event.id;
      button.classList.toggle("openExecution", event.endFs === undefined);
      button.textContent = event.name;
      button.title = event.name + " · " + labelTime(event.startFs) + " → " +
        (event.endFs === undefined ? localize("Open") : labelTime(event.endFs)) + " · #" + event.id;
      button.style.top = row * lineHeight + "px";
      button.style.height = lineHeight - 1 + "px";
      button.style.left = "min(" + (Number(left - first) / span) * 100 + "%, calc(100% - 3px))";
      button.style.width = (Number(right - left) / span) * 100 + "%";
      button.onclick = () => select(track, event, false);
      button.ondblclick = () => select(track, event, true);
      items.append(button);
    }
    plot.style.minHeight = Math.max(1, rows.length) * lineHeight + 6 + "px";
    return lane;
  });
  container.replaceChildren(...lanes);
}
