export function Avatar({ name }: { name: string }) {
  return (
    <span aria-hidden='true' className='relative flex h-10 w-10 shrink-0 overflow-hidden rounded-full'>
      <span className='flex h-full w-full items-center justify-center rounded-full bg-accent font-medium text-accent-foreground'>
        {Array.from(name.trim())[0]?.toUpperCase() || '?'}
      </span>
    </span>
  );
}
