import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import { resolveAPIUrl } from '@/api/runtime';
import { Alert } from '@/components/ui/alert';
import { useDraft } from './drafts';

export function AppPanel({ name, title }: { name: string; title: string }) {
  const url = new URL(resolveAPIUrl('apps/' + encodeURIComponent(name) + '/'));
  const frame = useRef<HTMLIFrameElement>(null);
  const [dirty, mark] = useState(false);
  useDraft(dirty);
  useLayoutEffect(() => {
    const receive = (event: MessageEvent) => {
      if (event.origin !== location.origin || event.source !== frame.current?.contentWindow) return;
      if (event.data?.type === 'panel:dirty') mark(event.data.dirty === true);
    };
    window.addEventListener('message', receive);
    return () => window.removeEventListener('message', receive);
  }, []);
  if (url.origin !== location.origin) return <Alert>请通过与框架同源的地址访问应用面板。</Alert>;
  return <iframe ref={frame} title={title} src={url.href} style={{ display: 'block', width: '100%', height: 'calc(100dvh - 112px)', minHeight: 440, border: 0 }} />;
}
