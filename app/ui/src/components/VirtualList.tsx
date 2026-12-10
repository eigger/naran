import { forwardRef, useEffect, useImperativeHandle, useRef, useState, type ReactNode } from "react";

export interface VirtualListHandle {
  focus(): void;
  scrollToIndex(i: number): void;
}

interface Props {
  count: number;
  rowHeight: number;
  minWidth: number;
  header?: ReactNode;
  overscan?: number;
  className?: string;
  role?: string;
  ariaLabel?: string;
  activeDescendant?: string;
  renderRow(index: number, style: React.CSSProperties): ReactNode;
  onKeyDown?(e: React.KeyboardEvent): void;
}

/** Fixed row height windowing: only rows near the viewport are in the DOM. */
export const VirtualList = forwardRef<VirtualListHandle, Props>(function VirtualList(
  { count, rowHeight, minWidth, header, overscan = 8, className, role, ariaLabel, activeDescendant, renderRow, onKeyDown },
  ref,
) {
  const el = useRef<HTMLDivElement>(null);
  const headerEl = useRef<HTMLDivElement>(null);
  const [top, setTop] = useState(0);
  const [height, setHeight] = useState(600);

  useEffect(() => {
    const node = el.current!;
    const updateHeight = () => setHeight(node.clientHeight - (headerEl.current?.offsetHeight ?? 0));
    const ro = new ResizeObserver(updateHeight);
    ro.observe(node);
    if (headerEl.current) ro.observe(headerEl.current);
    updateHeight();
    return () => ro.disconnect();
  }, []);

  useImperativeHandle(ref, () => ({
    focus() {
      el.current?.focus({ preventScroll: true });
    },
    scrollToIndex(i) {
      const node = el.current;
      if (!node) return;
      const y = i * rowHeight;
      const visibleHeight = node.clientHeight - (headerEl.current?.offsetHeight ?? 0);
      if (y < node.scrollTop) node.scrollTop = y;
      else if (y + rowHeight > node.scrollTop + visibleHeight) node.scrollTop = y + rowHeight - visibleHeight;
    },
  }));

  const first = Math.max(0, Math.floor(top / rowHeight) - overscan);
  const last = Math.min(count, Math.ceil((top + height) / rowHeight) + overscan);
  const rows: ReactNode[] = [];
  for (let i = first; i < last; i++) {
    rows.push(renderRow(i, { position: "absolute", top: i * rowHeight, left: 0, right: 0, height: rowHeight }));
  }

  return (
    <div
      ref={el}
      className={className}
      role={role}
      aria-label={ariaLabel}
      aria-activedescendant={activeDescendant}
      tabIndex={0}
      style={{ overflow: "auto", position: "relative", flex: 1, minHeight: 0 }}
      onScroll={(e) => setTop(e.currentTarget.scrollTop)}
      onKeyDown={onKeyDown}
    >
      <div role={role ? "none" : undefined} style={{ minWidth }}>
        {header && <div ref={headerEl} role={role ? "none" : undefined} style={{ position: "sticky", top: 0, zIndex: 1 }}>{header}</div>}
        <div style={{ height: count * rowHeight, position: "relative" }} role={role ? "rowgroup" : undefined}>{rows}</div>
      </div>
    </div>
  );
});
