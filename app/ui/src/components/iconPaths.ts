export const ICON_PATHS = {
  file: ["M3.5 2.25h6l3 3v8.5a1 1 0 0 1-1 1h-8a1 1 0 0 1-1-1v-10.5a1 1 0 0 1 1-1Z", "M9.5 2.25v3h3"],
  folder: ["M2 4.25a1 1 0 0 1 1-1h3.4l1.3 1.5H13a1 1 0 0 1 1 1v6.25a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V4.25Z"],
  plus: ["M8 3.25v9.5", "M3.25 8h9.5"],
  close: ["M4.25 4.25l7.5 7.5", "M11.75 4.25l-7.5 7.5"],
  settings: [
    "M8 5.75a2.25 2.25 0 1 0 0 4.5 2.25 2.25 0 0 0 0-4.5Z",
    "M6.7 2.4h2.6l.35 1.45a4.6 4.6 0 0 1 1.15.66l1.4-.46 1.3 2.25-1.08 1.02c.06.45.06.91 0 1.36l1.08 1.02-1.3 2.25-1.4-.46c-.35.28-.74.5-1.15.66l-.35 1.45H6.7l-.35-1.45a4.6 4.6 0 0 1-1.15-.66l-1.4.46-1.3-2.25 1.08-1.02a4.8 4.8 0 0 1 0-1.36L2.5 6.3l1.3-2.25 1.4.46c.35-.28.74-.5 1.15-.66L6.7 2.4Z",
  ],
  arrowUp: ["M8 12.75V3.5", "M4.25 7L8 3.25 11.75 7"],
  arrowDown: ["M8 3.25v9.25", "M4.25 9L8 12.75 11.75 9"],
  arrowRight: ["M3.25 8h9.25", "M9 4.25L12.75 8 9 11.75"],
  arrowLeft: ["M12.75 8H3.5", "M7 4.25L3.25 8 7 11.75"],
  doubleArrowRight: ["M4 4.25L7.75 8 4 11.75", "M8.5 4.25L12.25 8 8.5 11.75"],
  doubleArrowLeft: ["M12 4.25L8.25 8 12 11.75", "M7.5 4.25L3.75 8 7.5 11.75"],
  undo: ["M4.25 6.5H10a3.25 3.25 0 1 1 0 6.5H7.5", "M6.5 4L3.75 6.5 6.5 9"],
  redo: ["M11.75 6.5H6a3.25 3.25 0 1 0 0 6.5h2.5", "M9.5 4l2.75 2.5L9.5 9"],
  refresh: ["M13 8a5 5 0 1 1-1.35-3.42", "M13 2.75v2.75h-2.75"],
  swap: ["M3.5 5.5h9", "M10.25 3.25L12.5 5.5l-2.25 2.25", "M12.5 10.5h-9", "M5.75 8.25L3.5 10.5l2.25 2.25"],
  expandAll: ["M3 3h10v10H3Z", "M8 5.5v5", "M5.5 8h5"],
  collapseAll: ["M3 3h10v10H3Z", "M5.5 8h5"],
  chevronDown: ["M4.25 6.25L8 10l3.75-3.75"],
  chevronRight: ["M6.25 4.25L10 8l-3.75 3.75"],
} as const;

export type IconName = keyof typeof ICON_PATHS;

const SVG_NS = "http://www.w3.org/2000/svg";

export function createSvgIcon(doc: Document, name: IconName, size = 14): SVGSVGElement {
  const svg = doc.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("width", String(size));
  svg.setAttribute("height", String(size));
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.5");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  for (const d of ICON_PATHS[name]) {
    const path = doc.createElementNS(SVG_NS, "path");
    path.setAttribute("d", d);
    svg.append(path);
  }
  return svg;
}
