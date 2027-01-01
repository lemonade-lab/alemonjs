import { useNavigation } from './navigation';
import { useState } from 'preact/hooks';
import { Button } from '@/components/ui/button';
export type Rule = { id: string; alias: string; priority: number; cooldown: number };
type Entry = Rule & { trigger: string; app: string; kind: string };
export function CommandTransfer({ disabled, rows, review }: { disabled: boolean; rows: Entry[]; review: (row: Entry) => void }) {
  const { rules, setRules } = useNavigation();
  const [exporting, showExport] = useState(false);
  const [error, fail] = useState('');
  const [reading, wait] = useState(false);
  function download() {
    const payload = rows.map(({ id, alias, priority, cooldown }) => ({ id, alias, priority, cooldown }));
    const url = URL.createObjectURL(new Blob([JSON.stringify({ version: 1, rules: payload }, null, 2)], { type: 'application/json' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = 'alemon-command-rules.json';
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  async function preview(file: File) {
    setRules([]);
    fail('');
    wait(true);
    try {
      if (file.size > 1024 * 1024) throw Error('文件不能超过 1 MiB');
      const obj = JSON.parse(await file.text());
      if (obj?.version !== 1 || !Array.isArray(obj.rules) || !obj.rules.length) throw Error('请使用控制台导出的指令规则文件');
      const seen = new Set<string>();
      for (const r of obj.rules) {
        if (
          typeof r?.id !== 'string' ||
          !r.id ||
          seen.has(r.id) ||
          typeof r.alias !== 'string' ||
          r.alias.length > 80 ||
          r.alias.trim() !== r.alias ||
          !Number.isInteger(r.priority) ||
          Math.abs(r.priority) > 10000 ||
          !Number.isInteger(r.cooldown) ||
          r.cooldown < 0 ||
          r.cooldown > 86400000
        )
          throw Error('存在重复或无效的指令规则');
        seen.add(r.id);
      }
      setRules(obj.rules);
    } catch (e) {
      fail(e instanceof SyntaxError ? '文件不是有效的 JSON' : String(e));
    } finally {
      wait(false);
    }
  }
  const entries = new Map(rows.map(row => [row.id, row]));
  return (
    <section className='rule-transfer'>
      <div className='app-filters'>
        <button type='button' aria-pressed={!exporting} onClick={() => showExport(false)}>
          导入规则
        </button>
        <button type='button' aria-pressed={exporting} onClick={() => showExport(true)}>
          导出规则
        </button>
      </div>
      <p>仅转移优先级、冷却时间与别名。权限沿用本机设置，预览后逐条确认保存。</p>
      {exporting ? (
        <div className='stack'>
          <h2>可导出规则 · {rows.length}</h2>
          <div className='data-list'>
            {rows.map(row => (
              <div className='row' key={row.id}>
                <b>{row.trigger}</b>
                <small>
                  {row.app} · 优先级 {row.priority} · 冷却 {row.cooldown} ms
                </small>
              </div>
            ))}
          </div>
          <Button variant='default' disabled={!rows.length} onClick={download}>
            导出全部规则
          </Button>
        </div>
      ) : !rules.length ? (
        <>
          <div
            className='file-drop'
            onDragOver={e => e.preventDefault()}
            onDrop={e => {
              e.preventDefault();
              if (reading) return;
              const files = e.dataTransfer?.files;
              if (!files || files.length !== 1) {
                fail('请拖入一个 JSON 文件');
                return;
              }
              void preview(files[0]);
            }}
          >
            <p>拖入规则文件，或选择 JSON 文件</p>
            <input
              aria-label='导入指令规则'
              type='file'
              accept='.json'
              disabled={reading}
              onChange={e => {
                const file = e.currentTarget.files?.[0];
                e.currentTarget.value = '';
                if (file) void preview(file);
              }}
            />
          </div>
          {error && <p role='alert'>{error}</p>}
        </>
      ) : (
        <>
          <Button onClick={() => setRules([])}>重新选择文件</Button>
          <div className='data-list'>
            {rules.map(({ id, alias, priority, cooldown }) => {
              const row = entries.get(id);
              const reason = !row
                ? '未注册'
                : row.kind === '正则' && alias
                ? '正则不支持别名'
                : row.alias === alias && row.priority === priority && row.cooldown === cooldown
                ? '无变化'
                : '';
              return (
                <div className='row op-block' key={id}>
                  <span>
                    {row?.trigger ?? id} · 优先级 {priority} · 冷却 {cooldown} ms · {alias || '无别名'}
                  </span>
                  {reason || !row ? (
                    <small>{reason}</small>
                  ) : (
                    <Button disabled={disabled} onClick={() => review({ ...row, alias, priority, cooldown })}>
                      检查变更
                    </Button>
                  )}
                </div>
              );
            })}
          </div>
        </>
      )}
    </section>
  );
}
