import type { ComponentProps } from 'preact';
export function Slider(props: Omit<ComponentProps<'input'>, 'type'>) {
  return (
    <input
      type='range'
      data-slot='slider'
      className='h-9 min-w-0 flex-1 cursor-pointer accent-primary disabled:cursor-default disabled:opacity-50'
      {...props}
    />
  );
}
