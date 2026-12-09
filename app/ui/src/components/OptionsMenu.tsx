import { useEffect, useId, useRef, useState } from "react";
import styles from "./OptionsMenu.module.css";

export interface OptionItem {
  key: string;
  label: string;
  hint: string;
  checked: boolean;
}

interface Props {
  label: string;
  title: string;
  items: OptionItem[];
  disabled?: boolean;
  /** Number shown in a badge on the button (active options). */
  badge?: number;
  onToggle(key: string): void;
}

/**
 * A button that opens a small panel of checkboxes. Closes on outside click, Escape (focus returns
 * to the button) and when focus leaves the panel; checkboxes are real inputs, so Tab and Space work.
 */
export function OptionsMenu({ label, title, items, disabled, badge = 0, onToggle }: Props) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const panelId = useId();

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [open]);

  useEffect(() => {
    if (disabled) setOpen(false);
  }, [disabled]);

  return (
    <div
      ref={root}
      className={styles.root}
      onKeyDown={(e) => {
        if (e.key === "Escape" && open) {
          e.stopPropagation();
          setOpen(false);
          button.current?.focus();
        }
      }}
      onBlur={(e) => {
        if (open && !root.current?.contains(e.relatedTarget as Node | null)) setOpen(false);
      }}
    >
      <button
        ref={button}
        className={`btn ${badge > 0 ? "active" : ""}`}
        title={title}
        disabled={disabled}
        aria-haspopup="true"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        onClick={() => setOpen(!open)}
      >
        {label}
        {badge > 0 && <span className={styles.badge}>{badge}</span>}
        <span aria-hidden="true">▾</span>
      </button>
      {open && (
        <div id={panelId} className={styles.panel} role="group" aria-label={label}>
          {items.map((item) => (
            <label key={item.key} className={styles.item} title={item.hint}>
              <input type="checkbox" checked={item.checked} onChange={() => onToggle(item.key)} />
              <span className={styles.text}>
                <span>{item.label}</span>
                <span className={styles.hint}>{item.hint}</span>
              </span>
            </label>
          ))}
        </div>
      )}
    </div>
  );
}
