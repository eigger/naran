import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { IconChevronDown } from "./Icons";
import styles from "./OptionsMenu.module.css";

export interface OptionItem {
  key: string;
  label: string;
  hint: string;
  checked: boolean;
}

export interface OptionRadioChoice {
  value: string;
  label: string;
}

export interface OptionRadioGroup {
  key: string;
  label: string;
  hint?: string;
  value: string;
  choices: OptionRadioChoice[];
  onChange(value: string): void;
}

interface Props {
  label: string;
  title: string;
  items: OptionItem[];
  radioGroups?: OptionRadioGroup[];
  disabled?: boolean;
  /** Number shown in a badge on the button (active options). */
  badge?: number;
  /** Spoken after the badge count, e.g. "개 켜짐" / " on". */
  badgeSuffix?: string;
  onToggle(key: string): void;
}

/**
 * A button that opens a small panel of checkboxes. Closes on outside click, Escape (focus returns
 * to the button) and when focus leaves the panel; checkboxes are real inputs, so Tab and Space work.
 */
export function OptionsMenu({ label, title, items, radioGroups, disabled, badge = 0, badgeSuffix = "", onToggle }: Props) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const panelId = useId();

  useLayoutEffect(() => {
    const anchor = root.current;
    const menu = panel.current;
    if (!open || !anchor || !menu) return;
    const fit = () => {
      const { left, bottom } = anchor.getBoundingClientRect();
      menu.style.maxHeight = `${Math.max(0, window.innerHeight - bottom - 12)}px`;
      menu.style.left = `${Math.min(0, window.innerWidth - 8 - left - menu.offsetWidth)}px`;
    };
    fit();
    window.addEventListener("resize", fit);
    return () => window.removeEventListener("resize", fit);
  }, [open]);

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
        aria-label={badge > 0 ? `${label}, ${badge}${badgeSuffix}` : label}
        disabled={disabled}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        onClick={() => setOpen(!open)}
      >
        {label}
        {badge > 0 && <span className={styles.badge} aria-hidden="true">{badge}</span>}
        <IconChevronDown size={12} />
      </button>
      {open && (
        <div ref={panel} id={panelId} className={styles.panel} role="group" aria-label={label}>
          {items.map((item) => (
            <label key={item.key} className={styles.item}>
              <input type="checkbox" checked={item.checked} onChange={() => onToggle(item.key)} />
              <span className={styles.text}>
                <span>{item.label}</span>
                <span className={styles.hint}>{item.hint}</span>
              </span>
            </label>
          ))}
          {radioGroups?.map((group) => {
            const labelId = `${panelId}-${group.key}-label`;
            return (
              <div key={group.key} className={styles.group} role="radiogroup" aria-labelledby={labelId}>
                <div className={styles.groupHeader}>
                  <span id={labelId} className={styles.groupLabel}>{group.label}</span>
                  {group.hint && <span className={styles.hint}>{group.hint}</span>}
                </div>
                {group.choices.map((choice) => (
                  <label key={choice.value} className={styles.radioItem}>
                    <input
                      type="radio"
                      name={`${panelId}-${group.key}`}
                      value={choice.value}
                      checked={choice.value === group.value}
                      onChange={() => group.onChange(choice.value)}
                    />
                    <span>{choice.label}</span>
                  </label>
                ))}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
