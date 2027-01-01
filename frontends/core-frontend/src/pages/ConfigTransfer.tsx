import { Alert } from '@/components/ui/alert';
import { Checkbox } from '@/components/ui/checkbox';
import { useConfirm } from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { NativeSelect } from '@/components/ui/native-select';
import { useState } from 'preact/hooks';
import { admin, type Plugin } from '@/api/console';
import { Dialog, useConsole, Task, Sections } from './shared';

export default function ConfigTransfer({ dirty, name, select }: { dirty: boolean; name: string; select: (name: string) => void }) {
  const ask = useConfirm();
  const { state, token, busy, save } = useConsole();
  const location = state.apps.find(app => app.name === name)?.location;
  const files = location ? [...(location.main ? ['alemon.config.yaml'] : []), ...location.fragments] : [];
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const scope = name || '全部配置';
  const disabled = busy || pending || dirty;

  const [picker, setPicker] = useState<{ names: string[]; file?: string; yaml?: string }>();
  const [chosen, setChosen] = useState<string[]>([]);

  function closePicker() {
    setPicker(undefined);
    setChosen([]);
    setError('');
  }

  async function preview(file: File) {
    setError('');
    setPending(true);
    try {
      if (file.size > 1024 * 1024) throw Error('导入文件不能超过 1 MiB');
      const yaml = await file.text();
      const { names } = await admin<{ names: string[] }>(token, 'import-preview', state.revision, { yaml });
      setPicker({ names, file: file.name, yaml });
      setChosen(name && names.includes(name) ? [name] : []);
    } catch (err) {
      setError(err instanceof Error ? err.message : '无法读取文件');
    } finally {
      setPending(false);
    }
  }

  async function transfer(names?: string[]) {
    setError('');
    setPending(true);
    const range = names ? `所选 ${names.length} 个插件` : scope;
    const selection = names ? { names } : { name };
    try {
      if (picker?.file) {
        if (
          !(await ask({
            title: '导入配置',
            action: '合并导入',
            destructive: true,
            description: `将「${picker.file}」合并到「${range}」？同名值和数组将被覆盖，未提供的字段保留。请仅导入可信文件。`
          }))
        )
          return;
        if (await save('import', { ...selection, yaml: picker.yaml })) closePicker();
      } else {
        if (!(await ask({ title: '导出配置', action: '导出', description: `导出「${range}」将包含明文密钥，请妥善保管文件。继续导出？` }))) return;
        const { yaml } = await admin<{ yaml: string }>(token, 'export', state.revision, selection);
        const link = document.createElement('a');
        link.href = URL.createObjectURL(new Blob([yaml], { type: 'application/yaml' }));
        link.download = names ? 'alemon-plugins.yaml' : name ? 'alemon.config.' + name.replace('/', '.') + '.yaml' : 'alemon.config.yaml';
        link.click();
        setTimeout(() => URL.revokeObjectURL(link.href), 1000);
        closePicker();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '配置操作失败');
    } finally {
      setPending(false);
    }
  }

  return (
    <div className='stack'>
      <h2>配置范围</h2>
      <div className='actions'>
        <NativeSelect
          aria-label='配置范围'
          value={name}
          disabled={disabled}
          onChange={e => {
            select(e.currentTarget.value);
            setError('');
          }}
        >
          <option value=''>全部配置</option>
          {state.apps.map(app => (
            <option key={app.name} value={app.name}>
              {app.name}
            </option>
          ))}
        </NativeSelect>
      </div>
      <Sections names={['导出', '导入', '拆分合并']}>
        <div className='actions'>
          <Button disabled={disabled} onClick={() => transfer()}>
            {name ? '导出 YAML' : '导出全部 YAML'}
          </Button>
          <Button
            disabled={disabled || !state.exportablePlugins?.length}
            onClick={() => {
              setError('');
              setChosen(name && state.exportablePlugins.includes(name) ? [name] : []);
              setPicker({ names: state.exportablePlugins });
            }}
          >
            选择插件导出
          </Button>
        </div>
        <div
          className='file-drop'
          onDragOver={e => e.preventDefault()}
          onDrop={e => {
            e.preventDefault();
            if (disabled) return;
            const files = e.dataTransfer?.files;
            if (!files || files.length !== 1 || !/\.ya?ml$/i.test(files[0].name)) {
              setError('请选择一个 YAML 文件');
              return;
            }
            void preview(files[0]);
          }}
        >
          <p>拖入 YAML 文件，预览后选择需要导入的插件</p>
          <Button
            disabled={disabled}
            onClick={() => {
              const input = document.createElement('input');
              input.type = 'file';
              input.accept = '.yaml,.yml';
              input.onchange = () => {
                if (input.files?.[0]) void preview(input.files[0]);
              };
              input.click();
            }}
          >
            导入 YAML
          </Button>
        </div>
        <>
          {name && location && (
            <Task title='文件拆分与合并'>
              <p style={{ overflowWrap: 'anywhere' }}>{files.length ? '当前文件 · ' + files.join('、') : '此插件尚无业务配置，可先导入 YAML。'}</p>
              {files.length > 0 && (
                <div className='actions'>
                  {location.main && (
                    <Button
                      variant='default'
                      disabled={disabled}
                      onClick={() => {
                        setError('');
                        void save('split', { name });
                      }}
                    >
                      拆分到独立文件
                    </Button>
                  )}
                  {location.fragments.length > 0 && (
                    <Button
                      disabled={disabled}
                      onClick={() => {
                        setError('');
                        void save('merge', { name });
                      }}
                    >
                      合并回主文件
                    </Button>
                  )}
                </div>
              )}
              {location.main && <p style={{ overflowWrap: 'anywhere' }}>拆分目标 · alemon.config.{name.replace('/', '.')}.yaml</p>}
              {files.length > 1 && <p>将按当前优先级合并该插件的全部字段，仅保留生效值。</p>}
            </Task>
          )}
          {name && !location && <p>仅标准主文件 alemon.config.yaml 下的插件业务配置支持拆分与合并。</p>}
          {!name && <BatchConfig disabled={disabled} />}
        </>
      </Sections>
      <p>{dirty ? '请先保存或撤销配置修改。' : name ? '仅处理该插件的业务配置。' : '包含主文件和分文件，不含启动参数。'} 导入后部分设置需重启生效。</p>
      {picker && (
        <Dialog title={picker.file ? '选择要导入的插件' : '选择要导出的插件'} close={closePicker}>
          <div className='stack'>
            {picker.file && <p>文件 · {picker.file}</p>}
            <p>
              {picker.file
                ? '仅列出文件中与当前插件匹配的配置。导入所选时，其他插件和框架设置保持不变。'
                : '所选插件的业务配置将保存到一份 YAML 文件，不含框架设置和加载策略。'}
            </p>
            {picker.names.length ? (
              <div className='config-batch'>
                <div className='row'>
                  <b>
                    已选 {chosen.length}/{picker.names.length}
                  </b>
                  <Button disabled={disabled} onClick={() => setChosen(chosen.length === picker.names.length ? [] : picker.names)}>
                    {chosen.length === picker.names.length ? '取消全选' : '全选插件'}
                  </Button>
                </div>
                <div className='config-choices'>
                  {picker.names.map(key => (
                    <label key={key}>
                      <Checkbox
                        disabled={disabled}
                        checked={chosen.includes(key)}
                        onInput={event => setChosen(event.currentTarget.checked ? [...chosen, key] : chosen.filter(item => item !== key))}
                      />
                      <span>{key}</span>
                    </label>
                  ))}
                </div>
              </div>
            ) : (
              <p>未找到可导入的插件业务配置。</p>
            )}
            <div className='actions'>
              <Button variant='default' disabled={disabled || !chosen.length} onClick={() => transfer(chosen)}>
                {picker.file ? '导入所选' : '导出所选'} · {chosen.length}
              </Button>
              {picker.file && !name && (
                <Button disabled={disabled || !!chosen.length} onClick={() => transfer()}>
                  导入整个文件（含框架配置）
                </Button>
              )}
            </div>
            {error && <Alert variant='warning'>{error}</Alert>}
          </div>
        </Dialog>
      )}
      {!picker && error && <Alert variant='warning'>{error}</Alert>}
    </div>
  );
}

function BatchConfig({ disabled }: { disabled: boolean }) {
  const { state } = useConsole();
  const available = state.apps.filter(app => app.location?.main);
  const separated = state.apps.filter(app => app.location?.fragments.length);

  if (!available.length && !separated.length) return <p>暂无可拆分或合并的插件配置</p>;

  return (
    <section className='config-batch' aria-label='插件配置批量管理'>
      {available.length > 0 && (
        <Task title='批量拆分'>
          <BatchSection action='split' apps={available} disabled={disabled} />
        </Task>
      )}
      {separated.length > 0 && (
        <Task title='批量合并'>
          <BatchSection action='merge' apps={separated} disabled={disabled} />
        </Task>
      )}
      <small>跨文件的同名字段只保留当前生效值，加载策略保持不变。</small>
    </section>
  );
}

function BatchSection({ action, apps, disabled }: { action: 'split' | 'merge'; apps: Plugin[]; disabled: boolean }) {
  const { save } = useConsole();
  const [selected, setSelected] = useState<string[]>([]);
  const split = action === 'split';
  const label = split ? '拆分' : '合并';
  const all = selected.length === apps.length;

  return (
    <section aria-label={`批量${label}`}>
      <div className='row'>
        <b>批量{label}</b>
        {apps.length > 0 && (
          <Button disabled={disabled} onClick={() => setSelected(all ? [] : apps.map(app => app.name))}>
            {all ? '取消全选' : `全选可${label}插件`}
          </Button>
        )}
      </div>
      {apps.length ? (
        <>
          <div className='config-choices'>
            {apps.map(({ name, location }) => (
              <label key={name}>
                <Checkbox
                  disabled={disabled}
                  checked={selected.includes(name)}
                  onInput={event => setSelected(event.currentTarget.checked ? [...selected, name] : selected.filter(key => key !== name))}
                />
                <span>
                  {name}
                  {split && !!location?.fragments.length && <small> · 已有分文件</small>}
                </span>
              </label>
            ))}
          </div>
          <div className='actions'>
            <Button variant='default' disabled={disabled || !selected.length} onClick={() => save(action, { names: selected })}>
              {label}所选 · {selected.length}/{apps.length}
            </Button>
            {split ? (
              <small>每个插件写入一个独立 YAML 文件。</small>
            ) : (
              <Button disabled={disabled} onClick={() => save('merge', { all: true })}>
                全部合并回主文件 · {apps.length}
              </Button>
            )}
          </div>
          {!split && <small>合并所选只移回勾选的插件。全部合并会移回上方列表中的所有插件。</small>}
        </>
      ) : (
        <p>{split ? '主文件中没有可拆分的插件配置。' : '暂无已拆分的插件配置。'}</p>
      )}
    </section>
  );
}
