import { forwardRef, useEffect, useImperativeHandle, useRef, useState, type ReactNode } from "react";

export interface VirtualListHandle {
  focus(): void;
  scrollToIndex(i: number): void;
}

interface Props {
  count: number;
  rowHeight: number;
  overscan?: number;
  className?: string;
  renderRow(index: number, style: React.CSSProperties): ReactNode;
  onKeyDown?(e: React.KeyboardEvent): void;
}

/** Fixed row height windowing: only rows near the viewport are in the DOM. */
export const VirtualList = forwardRef<VirtualListHandle, Props>(function VirtualList(
  { count, rowHeight, overscan = 8, className, renderRow, onKeyDown },
  ref,
) {
  const el = useRef<HTMLDivElement>(null);
  const [top, setTop] = useState(0);
  const [height, setHeight] = useState(600);

  useEffect(() => {
    const node = el.current!;
    const ro = new ResizeObserver(() => setHeight(node.clientHeight));
    ro.observe(node);
    setHeight(node.clientHeight);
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
      if (y < node.scrollTop) node.scrollTop = y;
      else if (y + rowHeight > node.scrollTop + node.clientHeight) node.scrollTop = y + rowHeight - node.clientHeight;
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
      tabIndex={0}
      style={{ overflow: "auto", position: "relative", flex: 1, minHeight: 0 }}
      onScroll={(e) => setTop(e.currentTarget.scrollTop)}
      onKeyDown={onKeyDown}
    >
      <div style={{ height: count * rowHeight, position: "relative", minWidth: 760 }}>{rows}</div>
    </div>
  );
});
