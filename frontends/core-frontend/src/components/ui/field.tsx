import type { ComponentChildren } from 'preact';
import { useId, useState } from 'preact/hooks';
import { cn } from '@/lib/utils';

export function FieldGroup({ children, className }: { children: ComponentChildren; className?: string }) {
  return (
    <div data-slot='field-group' className={cn('grid min-w-0 gap-3', className)}>
      {children}
    </div>
  );
}

type Control = { id: string; 'aria-describedby'?: string; 'aria-required'?: boolean; 'aria-invalid'?: boolean };
export function Field({
  label,
  description,
  required,
  error,
  children
}: {
  label: string;
  description?: string;
  required?: boolean;
  error?: string;
  children: (props: Control) => ComponentChildren;
}) {
  const id = useId();
  const [touched, touch] = useState(false);
  const invalid = !!error && touched;
  const hint = description ? id + '-hint' : '';
  const warning = invalid ? id + '-error' : '';
  return (
    <div data-slot='field' className='min-w-0 text-sm' onFocusOut={() => touch(true)}>
      <label className='block font-medium' htmlFor={id}>
        {label}
        {required && (
          <span aria-hidden='true' className='ml-1 text-[var(--bad)]'>
            *
          </span>
        )}
      </label>
      {children({
        id,
        'aria-required': required,
        'aria-invalid': invalid || undefined,
        'aria-describedby': [hint, warning].filter(Boolean).join(' ') || undefined
      })}
      {description && (
        <small id={hint} className='mt-1 block'>
          {description}
        </small>
      )}
      {invalid && (
        <div id={warning} role='alert' className='mt-1 text-xs text-[var(--bad)]'>
          {error}
        </div>
      )}
    </div>
  );
}
