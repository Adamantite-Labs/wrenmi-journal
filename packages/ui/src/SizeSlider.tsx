import { mb } from './format.js';

export function SizeSlider({
  stops,
  index,
  onChange,
  label,
  onFocus,
  startLabel,
}: {
  stops: readonly number[];
  index: number;
  onChange: (index: number) => void;
  label: string;
  onFocus?: () => void;
  startLabel?: string;
}) {
  return (
    <div className="size-slider">
      <input
        type="range"
        min={0}
        max={stops.length - 1}
        step={1}
        value={index}
        aria-label={label}
        aria-valuetext={mb(stops[index]!)}
        onChange={(event) => onChange(Number(event.target.value))}
        onFocus={onFocus}
      />
      <span className="size-ends" aria-hidden="true">
        <span>{startLabel ?? mb(stops[0]!)}</span>
        <span>{mb(stops[stops.length - 1]!)}</span>
      </span>
    </div>
  );
}
