import { CaretDownIcon as CaretDown } from '@phosphor-icons/react/dist/csr/CaretDown';
import { useEffect, useEffectEvent, useId, useRef, useState, type CSSProperties } from 'react';
import { Button } from '../ui/Button.js';
import { PopoverSurface } from '../ui/MotionPresence.js';

interface ReasoningEffortControlProps {
  label: string;
  efforts: readonly string[];
  value: string;
  disabled?: boolean;
  onChange: (effort: string) => void | Promise<void>;
}

export function ReasoningEffortControl({ label, efforts, value, disabled, onChange }: ReasoningEffortControlProps) {
  const id = useId();
  const anchor = `--session-effort-${id.replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const sliderRef = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [preview, setPreview] = useState<string | null>(null);
  const previewIndex = preview === null ? -1 : efforts.indexOf(preview);
  const index = previewIndex >= 0 ? previewIndex : Math.max(0, efforts.indexOf(value));
  const lastIndex = efforts.length - 1;
  const current = efforts[index];
  const adjustable = !disabled && lastIndex > 0;

  const commitEffort = useEffectEvent((index: number) => {
    setPreview(null);
    const effort = efforts[index];
    if (adjustable && effort && effort !== value) void onChange(effort);
  });

  useEffect(() => {
    const slider = sliderRef.current;
    if (!slider) return;
    // Native change commits on release. Intermediate drag positions only update the preview.
    const commit = () => commitEffort(slider.valueAsNumber);
    slider.addEventListener('change', commit);
    return () => slider.removeEventListener('change', commit);
  }, []);

  return (
    <span className="session-composer-dropdown session-effort-control" data-open={open}>
      <Button
        unstyled
        type="button"
        className="session-composer-dropdown-trigger"
        aria-label={`${label}：${current}`}
        aria-haspopup={lastIndex > 0 ? 'dialog' : undefined}
        aria-expanded={lastIndex > 0 ? open : undefined}
        aria-controls={id}
        disabled={!adjustable}
        popoverTarget={id}
        style={{ anchorName: anchor }}
      >
        <span>{current}</span>
        {lastIndex > 0 ? <CaretDown size={12} aria-hidden="true" /> : null}
      </Button>
      <PopoverSurface
        id={id}
        popover="auto"
        role="dialog"
        aria-labelledby={`${id}-label`}
        className="session-effort-popover"
        style={{ positionAnchor: anchor }}
        onToggle={(event) => {
          const expanded = event.currentTarget.matches(':popover-open');
          setOpen(expanded);
          if (expanded) sliderRef.current?.focus({ preventScroll: true });
          else setPreview(null);
        }}
      >
        <header>
          <span id={`${id}-label`}>{label}</span>
          <strong>{current}</strong>
        </header>
        <div className="session-effort-slider">
          <div className="session-effort-track" aria-hidden="true" style={{ '--session-effort-progress': `${lastIndex > 0 ? (index / lastIndex) * 100 : 0}%` } as CSSProperties}>
            {efforts.map((effort) => (
              <span key={effort} />
            ))}
          </div>
          <input
            ref={sliderRef}
            type="range"
            min={0}
            max={Math.max(0, lastIndex)}
            step={1}
            value={index}
            disabled={!adjustable}
            aria-labelledby={`${id}-label`}
            aria-valuetext={current}
            onChange={(event) => setPreview(efforts[event.currentTarget.valueAsNumber] ?? null)}
          />
        </div>
        <div className="session-effort-endpoints" aria-hidden="true">
          <span>{efforts[0]}</span>
          <span>{efforts[lastIndex]}</span>
        </div>
      </PopoverSurface>
    </span>
  );
}
