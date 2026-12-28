import { LoaderCircle } from 'lucide-preact';
export function Spinner() {
  return <LoaderCircle data-slot='spinner' aria-hidden='true' size={16} className='shrink-0 motion-safe:animate-spin' />;
}
