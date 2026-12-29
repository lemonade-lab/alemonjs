import { useEffect, useRef, useState } from 'preact/hooks';
import { Badge } from '@/components/ui/badge';
import { NativeSelect } from '@/components/ui/native-select';
import { Button } from '@/components/ui/button';
import { admin, type ReplyBlock } from '@/api/console';
import { useConsole } from './shared';
import { imagesIn } from '../../../../packages/alemonjs/src/application/runtime/console/bubbles';

type Info = {
  accounts: { key: string; id: string }[];
  bot?: string;
  available?: boolean;
  estimated?: { uploads: number; quotaCost?: number };
  quota?: { limit?: number; used?: number; remaining?: number };
};

export function MediaEstimate({ blocks, platform }: { blocks: ReplyBlock[]; platform: string }) {
  const { token } = useConsole();
  const [bot, select] = useState('');
  const [info, setInfo] = useState<Info>();
  const [accounts, setAccounts] = useState<Info['accounts']>([]);
  const [failed, setFailed] = useState(false);
  const lastRefresh = useRef(0);
  const [revision, refresh] = useState(0);
  const local = blocks.flatMap(imagesIn).filter(image => image.type === 'canvas' || !/^https?:\/\//i.test(image.image));
  const uploads = local.length;
  const dynamic = local.some(
    image =>
      image.type === 'canvas' &&
      image.canvas.layers.some(layer => (layer.type === 'image' ? layer.asset === '@avatar' : layer.type === 'text' && layer.text.includes('{{')))
  );
  useEffect(() => {
    if (!uploads) return;
    let active = true;
    setInfo(undefined);
    setFailed(false);
    const discover = revision !== lastRefresh.current;
    lastRefresh.current = revision;
    admin<Info>(token, 'social', '', { op: 'mediaInfo', platform, uploads, bot, refresh: discover }).then(
      data => {
        if (!active) return;
        setAccounts(data.accounts);
        if (bot && !data.accounts.some(account => account.key === bot)) select('');
        setInfo(data);
      },
      () => {
        if (active) setFailed(true);
      }
    );
    return () => {
      active = false;
    };
  }, [token, platform, uploads, bot, revision]);
  if (!uploads) return <small role='status'>公网图片直接嵌入 Markdown，不占用素材额度</small>;
  const cost = info?.estimated?.quotaCost;
  const q = info?.quota;
  const short = q?.remaining !== undefined && cost !== undefined && q.remaining < cost;
  return (
    <div className='grid min-w-0 gap-1 text-xs' aria-label='图片发送预判'>
      <div className='flex flex-wrap items-center gap-2'>
        {accounts.length === 1 && <Badge variant='outline'>机器人 {accounts[0].id}</Badge>}
        {accounts.length > 1 && (
          <NativeSelect aria-label='预判账号' value={bot} onChange={e => select(e.currentTarget.value)}>
            <option value=''>选择机器人</option>
            {accounts.map(b => (
              <option key={b.key} value={b.key}>
                {b.id}
              </option>
            ))}
          </NativeSelect>
        )}
        {q?.limit !== undefined && q.used !== undefined && (
          <Badge variant={short ? 'destructive' : 'secondary'}>
            素材 {q.used} / {q.limit}
          </Badge>
        )}
        <small role='status'>
          {failed
            ? '额度查询失败，请重试'
            : !info
            ? '正在查询素材额度…'
            : !accounts.length
            ? '暂无在线机器人，无法确认素材额度'
            : info.available === false
            ? '该账号未启用 Markdown 图片'
            : accounts.length > 1 && !bot
            ? '选择账号查看额度'
            : cost === undefined
            ? '本地图片需上传，当前无法确认额度'
            : short
            ? '剩余 ' + q.remaining + ' 张，最多新增 ' + cost + ' 张。剩余额度可能不足，建议使用公网图片或普通图片'
            : '最多新增 ' + cost + ' 张素材' + (q?.remaining === undefined ? '，剩余额度未知' : '，已缓存的图片可复用')}
        </small>
        {(info || failed) && (
          <Button type='button' size='sm' variant='ghost' onClick={() => refresh(n => n + 1)}>
            刷新额度
          </Button>
        )}
      </div>
      {dynamic && <small>头像或变量变化可能生成新素材</small>}
    </div>
  );
}
