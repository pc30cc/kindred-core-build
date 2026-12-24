/**
 * A number field that keeps its text as it is typed: a lone "-" or an emptied
 * field is no number yet and changes nothing, and a number on its way to one
 * within the limits is not rewritten under the cursor. `onNumber` gets every
 * number typed, brought within `min` and `max` (a whole one unless there is a
 * `step`); leaving the field shows the value in use.
 */
import { useState } from 'react';
import { Input } from '@/components/ui/input';

export function NumberInput({ value, onNumber, min = -Infinity, max = Infinity, step, ...input }: {
  value: number;
  onNumber: (n: number) => void;
  min?: number;
  max?: number;
  step?: number;
  id?: string;
  className?: string;
  disabled?: boolean;
}) {
  const [typed, setTyped] = useState<string | null>(null);
  return (
    <Input
      {...input}
      type="number"
      min={Number.isFinite(min) ? min : undefined}
      max={Number.isFinite(max) ? max : undefined}
      step={step}
      value={typed ?? value}
      onChange={(e) => {
        const text = e.target.value;
        setTyped(text);
        const n = text === '' ? NaN : Number(text);
        if (Number.isFinite(n)) onNumber(Math.max(min, Math.min(max, step ? n : Math.trunc(n))));
      }}
      onBlur={() => setTyped(null)}
    />
  );
}
