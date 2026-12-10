import { useEffect, useMemo, useRef, useState } from "react";
import type { CompareController, Mode } from "../editor/compareController";
import styles from "./Minimap.module.css";

interface Props {
  ctrl: CompareController | null;
  /** Changes whenever chunks or geometry changed. */
  version: number;
  mode: Mode;
}

/** Overview ruler: change positions for the whole file, a viewport thumb, click/drag to scroll. */
export function Minimap({ ctrl, version, mode }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const [thumb, setThumb] = useState({ top: 0, height: 1 });
  const markers = useMemo(() => ctrl?.markers() ?? [], [ctrl, version]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const sc = ctrl?.scroller;
    if (!sc) return;
    const update = () => {
      const h = Math.max(1, sc.scrollHeight);
      setThumb({ top: sc.scrollTop / h, height: Math.min(1, sc.clientHeight / h) });
    };
    update();
    sc.addEventListener("scroll", update, { passive: true });
    const ro = new ResizeObserver(update);
    ro.observe(sc);
    return () => {
      sc.removeEventListener("scroll", update);
      ro.disconnect();
    };
  }, [ctrl, version]);

  const scrollTo = (clientY: number) => {
    const sc = ctrl?.scroller;
    const el = ref.current;
    if (!sc || !el) return;
    const r = el.getBoundingClientRect();
    const frac = Math.min(1, Math.max(0, (clientY - r.top) / r.height));
    sc.scrollTop = frac * sc.scrollHeight - sc.clientHeight / 2;
  };

  const onDown = (e: React.MouseEvent) => {
    e.preventDefault();
    scrollTo(e.clientY);
    const move = (ev: MouseEvent) => scrollTo(ev.clientY);
    const up = () => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  };

  return (
    <div ref={ref} className={`${styles.map} ${styles[mode]}`} onMouseDown={onDown} aria-hidden="true">
      {markers.map((m, i) => (
        <div
          key={i}
          className={`${styles.mark} ${styles[m.kind]}`}
          style={{ top: `${m.top * 100}%`, height: `${m.height * 100}%` }}
        />
      ))}
      <div className={styles.thumb} style={{ top: `${thumb.top * 100}%`, height: `${thumb.height * 100}%` }} />
    </div>
  );
}
