export function Progress({ label, value }: { label: string; value: number }) {
  const percent = Math.min(100, Math.max(0, value || 0));
  return (
    <div role='progressbar' aria-label={label} aria-valuenow={Math.round(percent)} className='relative h-2 w-full overflow-hidden rounded-full bg-secondary'>
      <div className='h-full w-full bg-primary motion-safe:transition-transform' style={{ transform: 'translateX(-' + (100 - percent) + '%)' }} />
    </div>
  );
}
