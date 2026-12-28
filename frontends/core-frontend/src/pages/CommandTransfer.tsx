import { useState } from 'preact/hooks';
import { Download, Upload } from 'lucide-preact';
import { admin, type Rule } from '@/api/console';
import { Alert } from '@/components/ui/alert';
import { useConfirm } from '@/components/ui/alert-dialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Dialog, useConsole } from './shared';

type Entry = Pick<Rule, 'trigger' | 'aliases' | 'enabled'> & { scope: 'all' | 'channel' | 'private'; status: 'add' | 'replace' | 'skip'; reason: string };
type Preview = { bundle: unknown; entries: Entry[]; revision: string };
export function CommandTransfer({ visible, imported }: { visible: Rule[]; imported: () => void }) {
  const { state, busy } = useConsole();
  const [mode, open] = useState<'import' | 'export'>();
  return (
    <>
      <Button disabled={busy} onClick={() => open('import')}>
        <Upload />
        导入
      </Button>
      <Button disabled={busy || !state.rules.length} onClick={() => open('export')}>
        <Download />
        导出
      </Button>
      {mode && <TransferDialog exporting={mode === 'export'} visible={visible} imported={imported} close={() => open(undefined)} />}
    </>
  );
}

function TransferDialog({ exporting, visible, imported, close }: { exporting: boolean; visible: Rule[]; imported: () => void; close: () => void }) {
  const { state, save, token, busy } = useConsole();
  const ask = useConfirm();
  const [chosen, select] = useState(() => new Set(visible.map(r => r.trigger)));
  const [preview, show] = useState<Preview>();
  const [replace, overwrite] = useState(false);
  const [error, fail] = useState('');
  const [waiting, wait] = useState(false);
  const entries = preview?.entries ?? [];
  const adds = entries.filter(e => e.status === 'add').length;
  const conflicts = entries.filter(e => e.status === 'replace').length;
  const count = adds + (replace ? conflicts : 0);
  const stale = preview && preview.revision !== state.revision;
  async function run(task: () => Promise<void>) {
    wait(true);
    fail('');
    try {
      await task();
    } catch (e) {
      fail(e instanceof Error ? e.message : '操作失败');
    } finally {
      wait(false);
    }
  }
  function read(file?: File) {
    show(undefined);
    overwrite(false);
    if (!file) return;
    void run(async () => {
      if (file.size > 32 * 1024 * 1024) throw Error('文件超过 32 MiB，请分批导入');
      let bundle: unknown;
      try {
        bundle = JSON.parse((await file.text()).replace(/^\uFEFF/, ''));
      } catch {
        throw Error('无法读取指令文件，请选择有效的 JSON 文件');
      }
      const revision = state.revision;
      const entries = await admin<Entry[]>(token, 'rules-preview', revision, { bundle });
      show({ entries, bundle, revision });
    });
  }
  async function download() {
    const bundle = await admin<unknown>(token, 'rules-export', state.revision, { triggers: [...chosen] });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([JSON.stringify(bundle)], { type: 'application/json' }));
    link.download = 'alemon-commands-' + new Date().toISOString().slice(0, 10) + '.json';
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    close();
  }
  async function apply() {
    if (!preview || !count || stale) return;
    if (
      replace &&
      !(await ask({
        title: '覆盖同名指令',
        description: '将替换 ' + conflicts + ' 条指令的回复、别名、启用状态和权限。其他指令保持不变。',
        action: '确认覆盖',
        destructive: true
      }))
    )
      return;
    if (await save('rules-import', { bundle: preview.bundle, replace })) {
      imported();
      close();
    }
  }
  return (
    <Dialog
      title={exporting ? '导出自定义指令' : '导入自定义指令'}
      close={() => {
        if (!waiting) close();
      }}
    >
      <fieldset disabled={waiting || busy} className='stack min-w-0'>
        {exporting ? (
          <>
            <p>JSON 文件包含选中指令的回复、别名、会话范围、权限名单和引用的本地图片。请妥善保管。</p>
            <div className='row'>
              <label className='inline-flex items-center gap-2'>
                <Checkbox
                  checked={chosen.size === state.rules.length}
                  onInput={e => select(new Set(e.currentTarget.checked ? state.rules.map(r => r.trigger) : []))}
                />
                全选 · {state.rules.length}
              </label>
              {visible.length !== state.rules.length && (
                <Button size='sm' onClick={() => select(new Set(visible.map(r => r.trigger)))}>
                  仅选筛选结果 · {visible.length}
                </Button>
              )}
            </div>
            <div className='max-h-[42dvh] overflow-y-auto'>
              {state.rules.map(r => (
                <label key={r.trigger} className='flex cursor-pointer items-center gap-3 border-b border-solid border-border py-3'>
                  <Checkbox
                    aria-label={'导出 ' + r.trigger}
                    checked={chosen.has(r.trigger)}
                    onInput={e => {
                      const next = new Set(chosen);
                      if (e.currentTarget.checked) next.add(r.trigger);
                      else next.delete(r.trigger);
                      select(next);
                    }}
                  />
                  <span className='min-w-0 flex-1 break-all'>
                    {r.trigger}
                    {!!r.aliases.length && <small className='block'>{r.aliases.join(' · ')}</small>}
                  </span>
                  <small>{r.enabled ? '启用' : '停用'}</small>
                </label>
              ))}
            </div>
          </>
        ) : (
          <>
            <label>
              指令文件
              <Input type='file' accept='.json,application/json' onChange={e => read(e.currentTarget.files?.[0])} />
            </label>
            <small>选择控制台导出的 JSON 文件，最多 32 MiB。只导入可信来源，启用的指令会立即生效。</small>
            {preview && (
              <>
                <div className='row' role='status'>
                  新增 {adds} · 覆盖 {replace ? conflicts : 0} · 跳过 {entries.length - count}
                </div>
                {!!conflicts && (
                  <label className='inline-flex items-center gap-2'>
                    <Checkbox checked={replace} onInput={e => overwrite(e.currentTarget.checked)} />
                    覆盖同名指令 · {conflicts}
                  </label>
                )}
                <div className='max-h-[40dvh] overflow-y-auto'>
                  {entries.map(entry => (
                    <div key={entry.trigger} className='flex items-center gap-2 border-b border-solid border-border py-3'>
                      <div className='min-w-0 flex-1 break-all'>
                        <b>{entry.trigger}</b>{' '}
                        <small>
                          {entry.enabled ? '启用' : '停用'} · {entry.scope === 'channel' ? '仅群聊' : entry.scope === 'private' ? '仅私聊' : '群聊和私聊'}
                        </small>
                        {!!entry.aliases.length && <small className='block'>{entry.aliases.join(' · ')}</small>}
                        {entry.reason && <small className='block'>{entry.reason}</small>}
                      </div>
                      <Badge variant={entry.status === 'add' ? 'success' : 'outline'}>
                        {entry.status === 'add' ? '新增' : entry.status === 'replace' && replace ? '覆盖' : '跳过'}
                      </Badge>
                    </div>
                  ))}
                </div>
              </>
            )}
          </>
        )}
        {(error || stale) && (
          <Alert variant='warning' role='alert'>
            {error || '数据已更新，请重新选择文件。'}
          </Alert>
        )}
        <div className='actions'>
          <Button onClick={close}>取消</Button>
          <Button variant='default' disabled={exporting ? !chosen.size : !count || stale} onClick={() => run(exporting ? download : apply)}>
            {waiting ? '处理中…' : exporting ? '导出所选 · ' + chosen.size : '确认导入 · ' + count}
          </Button>
        </div>
      </fieldset>
    </Dialog>
  );
}
