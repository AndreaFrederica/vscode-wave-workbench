// SPDX-License-Identifier: MPL-2.0

// Transaction Analyzer palette sampled from Verdi T-2022.06-SP2.
export const verdiTransactionColors = [
  "#000000", "#404040", "#606060", "#808080", "#A0A0A0", "#C0C0C0", "#E0E0E0", "#FFFFFF",
  "#400000", "#800000", "#A55B5B", "#BE4242", "#FF0101", "#FF7373", "#FFA5A5", "#FFCDCD",
  "#402000", "#804000", "#A5805B", "#BE8042", "#FF8001", "#FFB973", "#FFD2A5", "#FFE6CD",
  "#404000", "#808000", "#A5A55B", "#BEBE42", "#FFFF01", "#FFFF73", "#FFFFA5", "#FFFFCD",
  "#004000", "#008000", "#5BA55B", "#42BE42", "#01FF01", "#73FF73", "#A5FFA5", "#CDFFCD",
  "#004040", "#008080", "#5BA5A5", "#42BEBE", "#01FFFF", "#73FFFF", "#A5FFFF", "#CDFFFF",
  "#000040", "#000080", "#5B5BA5", "#4242BE", "#0101FF", "#7373FF", "#A5A5FF", "#CDCDFF",
  "#400040", "#800080", "#A55BA5", "#BE42BE", "#FF01FF", "#FF73FF", "#FFA5FF", "#FFCDFF",
];

export const verdiTransactionColorNames = [
  "BLACK", "GRAY1", "GRAY2", "GRAY3", "GRAY4", "GRAY5", "GRAY6", "WHITE",
  ...["RED", "ORANGE", "YELLOW", "GREEN", "CYAN", "BLUE", "PURPLE"].flatMap(hue =>
    Array.from({ length: 8 }, (_, index) => hue + (index + 1))),
].map(name => "ID_" + name);

export function closestVerdiTransactionColor(color: string) {
  const rgb = (hex: string) => [1, 3, 5].map(i => Number.parseInt(hex.slice(i, i + 2), 16));
  const channels = rgb(color);
  let closest = 0;
  let distance = Infinity;
  for (const [index, candidate] of verdiTransactionColors.entries()) {
    const squared = rgb(candidate).reduce((sum, channel, i) => sum + (channel - channels[i]) ** 2, 0);
    if (squared >= distance) continue;
    closest = index;
    distance = squared;
  }
  return closest;
}
