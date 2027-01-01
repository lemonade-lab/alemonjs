import { useState } from 'preact/hooks';
import { nextIndex } from './collection-navigation';
import { Button } from './button';

type ToggleProps<T extends string | number> = {
  label: string;
  items: readonly { value: T; label: string }[];
} & ({ multiple?: false; value: T; onValueChange: (value: T) => void } | { multiple: true; value: T[]; onValueChange: (value: T[]) => void });

export function ToggleGroup<T extends string | number>(props: ToggleProps<T>) {
  const { items, label } = props;
  const [focus, remember] = useState(0);
  const active = props.multiple ? focus : items.findIndex(item => item.value === props.value);
  return (
    <div data-slot='toggle-group' role='group' aria-label={label} className='inline-flex max-w-full flex-wrap items-center gap-1 rounded-lg bg-muted p-1'>
      {items.map((item, i) => {
        const pressed = props.multiple ? props.value.includes(item.value) : props.value === item.value;
        return (
          <Button
            key={item.value}
            size='sm'
            tabIndex={i === (active >= 0 && active < items.length ? active : 0) ? 0 : -1}
            onFocus={() => {
              if (props.multiple) remember(i);
            }}
            onKeyDown={e => {
              const next = nextIndex(e.key, i, items.length);
              if (next === undefined) return;
              e.preventDefault();
              e.currentTarget.parentElement?.querySelectorAll('button')[next]?.focus();
              if (!props.multiple && items[next].value !== props.value) props.onValueChange(items[next].value);
            }}
            aria-pressed={pressed}
            variant={pressed ? 'selected' : 'ghost'}
            onClick={() => {
              if (props.multiple) {
                const selected = new Set(props.value);
                if (pressed) selected.delete(item.value);
                else selected.add(item.value);
                props.onValueChange(items.filter(x => selected.has(x.value)).map(x => x.value));
              } else if (!pressed) props.onValueChange(item.value);
            }}
          >
            {item.label}
          </Button>
        );
      })}
    </div>
  );
}
