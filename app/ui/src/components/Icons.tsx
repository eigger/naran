import { ICON_PATHS, type IconName } from "./iconPaths";

type IconProps = { size?: number; className?: string };

function makeIcon(name: IconName) {
  return function SvgIcon({ size = 14, className }: IconProps) {
    return (
      <svg
        viewBox="0 0 16 16"
        width={size}
        height={size}
        fill="none"
        stroke="currentColor"
        strokeWidth={1.5}
        strokeLinecap="round"
        strokeLinejoin="round"
        className={className}
        aria-hidden="true"
      >
        {ICON_PATHS[name].map((d) => (
          <path key={d} d={d} />
        ))}
      </svg>
    );
  };
}

export const IconFile = makeIcon("file");
export const IconFolder = makeIcon("folder");
export const IconPlus = makeIcon("plus");
export const IconClose = makeIcon("close");
export const IconSettings = makeIcon("settings");
export const IconArrowUp = makeIcon("arrowUp");
export const IconArrowDown = makeIcon("arrowDown");
export const IconArrowRight = makeIcon("arrowRight");
export const IconArrowLeft = makeIcon("arrowLeft");
export const IconDoubleArrowRight = makeIcon("doubleArrowRight");
export const IconDoubleArrowLeft = makeIcon("doubleArrowLeft");
export const IconUndo = makeIcon("undo");
export const IconRedo = makeIcon("redo");
export const IconRefresh = makeIcon("refresh");
export const IconSwap = makeIcon("swap");
export const IconExpandAll = makeIcon("expandAll");
export const IconCollapseAll = makeIcon("collapseAll");
export const IconChevronDown = makeIcon("chevronDown");
export const IconChevronRight = makeIcon("chevronRight");
