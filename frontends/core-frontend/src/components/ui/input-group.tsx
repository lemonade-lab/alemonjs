import type { ComponentChildren } from 'preact';
import { Search, X } from 'lucide-preact';
import { useRef } from 'preact/hooks';
import { Button } from './button';
import { Input } from './input';

type SearchProps = {
  placeholder: string;
  'aria-label'?: string;
  value: string;
  onValueChange: (value: string) => void;
};

export function SearchInput({ placeholder, 'aria-label': label = placeholder, value, onValueChange }: SearchProps) {
  const field = useRef<HTMLInputElement>(null);
  function clear() {
    onValueChange('');
    field.current?.focus();
  }
  return (
    <div data-slot='input-group' className='search-field'>
      <Search size={16} aria-hidden='true' />
      <Input
        ref={field}
        type='search'
        placeholder={placeholder}
        aria-label={label}
        value={value}
        onInput={e => onValueChange(e.currentTarget.value)}
        onKeyDown={e => {
          if (e.key !== 'Escape' || e.isComposing || !value) return;
          e.preventDefault();
          e.stopPropagation();
          clear();
        }}
      />
      {value && (
        <Button size='icon' variant='ghost' aria-label='清空搜索' onClick={clear}>
          <X aria-hidden='true' />
        </Button>
      )}
    </div>
  );
}

export function FilterBar({ children, active, reset }: { children: ComponentChildren; active: boolean; reset: () => void }) {
  const bar = useRef<HTMLDivElement>(null);
  return (
    <div ref={bar} className='actions filter-bar' role='group' aria-label='列表筛选'>
      {children}
      {active && (
        <Button
          variant='ghost'
          onClick={() => {
            reset();
            bar.current?.querySelector<HTMLInputElement>('input[type=search]')?.focus();
          }}
        >
          <X aria-hidden='true' />
          重置筛选
        </Button>
      )}
    </div>
  );
}
