import { useEffect, useEffectEvent, useRef, type CSSProperties } from 'react';

interface ReasoningEffortControlProps {
  label: string;
  efforts: readonly string[];
  index: number;
  disabled: boolean;
  onPreview: (index: number | null) => void;
  onCommit: (index: number) => void;
}

/** 档位由模型目录决定。拖动只更新面板预览，释放或键盘切换时才保存设置。 */
export function ReasoningEffortControl({ label, efforts, index, disabled, onPreview, onCommit }: ReasoningEffortControlProps) {
  const sliderRef = useRef<HTMLInputElement>(null);
  const last = Math.max(1, efforts.length - 1);
  const commit = useEffectEvent((next: number) => {
    onPreview(null);
    if (!disabled) onCommit(next);
  });

  useEffect(() => {
    const slider = sliderRef.current;
    if (!slider) return;
    const change = () => commit(slider.valueAsNumber);
    slider.addEventListener('change', change);
    return () => slider.removeEventListener('change', change);
  }, []);

  return (
    <div className="session-effort-slider">
      <div className="session-effort-track" aria-hidden="true" style={{ '--session-effort-progress': index / last } as CSSProperties}>
        {efforts.map((effort, step) => (
          <span key={effort} data-filled={step <= index} style={{ '--session-effort-step': step / last } as CSSProperties} />
        ))}
      </div>
      <input
        ref={sliderRef}
        type="range"
        min={0}
        max={last}
        step={1}
        value={index}
        disabled={disabled}
        aria-label={label}
        aria-valuetext={efforts[index]}
        onPointerCancel={() => onPreview(null)}
        onChange={(event) => onPreview(event.currentTarget.valueAsNumber)}
      />
    </div>
  );
}
