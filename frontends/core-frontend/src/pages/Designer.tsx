import { ButtonGroup } from '@/components/ui/button-group';
import { ToggleGroup } from '@/components/ui/toggle-group';
import { useConfirm } from '@/components/ui/alert-dialog';
import { useDraft } from './drafts';
import { DialogSurface } from '@/components/ui/dialog';
import { Checkbox } from '@/components/ui/checkbox';
import { NativeSelect } from '@/components/ui/native-select';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import type { JSX } from 'preact';
import { useRef, useState, useLayoutEffect } from 'preact/hooks';
import type { ReplyCanvas, CanvasLayer } from '@/api/console';
import { VariableText, CanvasPreview, SampleFields, type Samples } from './CanvasPreview';
import { Gallery, Upload } from './shared';

type Bounds = Pick<CanvasLayer, 'x' | 'y' | 'width' | 'height'>;
const text = (
  x: number,
  y: number,
  width: number,
  height: number,
  value: string,
  size: number,
  color: string,
  bold = false
): Extract<CanvasLayer, { type: 'text' }> => ({
  type: 'text',
  x,
  y,
  width,
  height,
  text: value,
  size,
  color,
  bold,
  align: 'left'
});
const box = (x: number, y: number, width: number, height: number, color: string, radius: number): CanvasLayer => ({
  type: 'box',
  x,
  y,
  width,
  height,
  color,
  radius
});
export function template(help: boolean, workflow = false, values: Samples = {}): ReplyCanvas {
  if (!workflow && (values['target.id'] || values.trigger)) {
    const canvas = template(false);
    for (const layer of canvas.layers)
      if (layer.type === 'text') {
        layer.text = layer.text
          .replace('欢迎回来', '消息通知')
          .replace('你好，{{user.name}}', '{{platform}}')
          .replace('用户编号   {{user.id}}', values.trigger ? '目标编号   {{targetId}}' : '目标编号   {{target.id}}')
          .replace('{{time.date}}', '{{bot.id}}');
      }
    return canvas;
  }
  const keys = Object.keys(values)
    .filter(k => k.startsWith('result.'))
    .slice(0, 3);
  if (workflow && keys.length) {
    const dark = '#143e38',
      lime = '#dbff8a';
    const h = 370 + keys.length * 146;
    const layers: CanvasLayer[] = [
      box(20, 20, 760, h - 40, dark, 36),
      box(646, 64, 82, 82, lime, 41),
      box(675, 86, 57, 57, dark, 30),
      text(66, 66, 550, 36, 'A L E M O N J S    /    R E P O R T', 20, lime, true),
      text(64, 116, 554, 78, '数据报告', 52, '#ffffff', true),
      text(68, 210, 670, 42, '{{time.date}}   ·   {{time}}', 24, '#bedbd0')
    ];
    for (const [i, key] of keys.entries()) {
      const y = 282 + i * 146;
      layers.push(box(54, y, 692, 128, i === 0 ? lime : '#f1f7f4', 24), text(88, y + 45, 240, 46, key.slice(7), 28, '#386457', true), {
        ...text(336, y + 30, 368, 74, '{{' + key + '}}', 46, dark, true),
        align: 'right'
      });
    }
    layers.push(text(68, h - 70, 654, 35, '{{platform}}    /    {{targetId}}', 20, '#bedbd0'));
    return { width: 800, height: h, background: '#e8f1eb', layers };
  }
  const ink = '#173c35',
    lime = '#deff86';
  return {
    width: 800,
    height: 930,
    background: '#f1f4ed',
    layers: [
      box(28, 28, 744, 268, ink, 32),
      box(624, 64, 103, 103, lime, 52),
      box(659, 100, 68, 68, ink, 35),
      text(70, 68, 515, 36, 'A L E M O N J S    /    ' + (help ? 'G U I D E' : 'C A R D'), 21, lime, true),
      text(68, 124, 545, 82, workflow ? '任务结果' : help ? '指令手册' : '欢迎回来', 58, '#ffffff', true),
      text(70, 223, 641, 45, workflow ? '{{time.date}}    /    {{time}}' : '你好，{{user.name}}', 27, '#dfede8'),
      box(28, 320, 744, 502, '#ffffff', 32),
      box(70, 369, 12, 31, '#77b898', 6),
      text(100, 366, 610, 52, workflow ? '处理结果' : help ? '可用指令' : '消息详情', 31, ink, true),
      text(70, 444, 660, 343, workflow ? '{{result}}' : help ? '{{help.commands}}' : '用户编号   {{user.id}}\n运行平台   {{platform}}', 28, '#3b554f'),
      text(52, 862, 690, 40, workflow ? '{{platform}}    /    {{targetId}}' : '{{time.date}}     /     {{platform}}', 22, '#58746b')
    ]
  };
}
const labels = { text: '文字', box: '色块', image: '图片' };
const clamp = (n: number, max: number, min = 0) => Math.max(min, Math.min(max, Math.round(n)));
function fit(layer: CanvasLayer, canvas: ReplyCanvas) {
  const width = clamp(layer.width, canvas.width, 1),
    height = clamp(layer.height, canvas.height, 1);
  return { ...layer, width, height, x: clamp(layer.x, canvas.width - width), y: clamp(layer.y, canvas.height - height) };
}
function Numeric({ title, value, onChange, min = 0, max = 2000 }: { title: string; value: number; onChange: (v: number) => void; min?: number; max?: number }) {
  const [draft, set] = useState<string | null>(null);
  return (
    <label>
      {title}
      <Input
        type='number'
        value={draft ?? value}
        min={min}
        max={max}
        onInput={e => {
          set(e.currentTarget.value);
          if (e.currentTarget.value !== '' && Number(e.currentTarget.value) >= min) onChange(clamp(Number(e.currentTarget.value), max, min));
        }}
        onBlur={() => set(null)}
      />
    </label>
  );
}
export function Designer({
  workflow = false,
  initial,
  values,
  sample,
  apply,
  cancel
}: {
  workflow?: boolean;
  initial: ReplyCanvas;
  values: Samples;
  sample: (v: Samples) => void;
  apply: (c: ReplyCanvas) => void;
  cancel: () => void;
}) {
  const [panel, showPanel] = useState('properties');
  const ask = useConfirm();
  const [canvas, set] = useState(initial);
  const [selected, choose] = useState(Math.max(0, initial.layers.length - 2));
  const [history, remember] = useState<ReplyCanvas[]>([]);
  const [future, redo] = useState<ReplyCanvas[]>([]);
  const [adding, pick] = useState(false);
  const layerList = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const list = layerList.current;
    const row = list?.querySelector<HTMLElement>('[aria-pressed=true]');
    if (!list || !row || !list.clientHeight) return;
    const scroll = list.scrollHeight > list.clientHeight ? list : list.parentElement!;
    const bounds = scroll.getBoundingClientRect();
    const item = row.getBoundingClientRect();
    if (item.top < bounds.top) scroll.scrollTop += item.top - bounds.top;
    else if (item.bottom > bounds.bottom) scroll.scrollTop += item.bottom - bounds.bottom;
  }, [selected, panel, canvas.layers.length]);
  const surface = useRef<HTMLDivElement>(null);
  const drag = useRef<{ index: number; x: number; y: number; start: CanvasLayer; resize: boolean; original: ReplyCanvas } | null>(null);
  const { width, height, layers } = canvas;
  const layer = layers[selected];
  const commit = (c: ReplyCanvas) => {
    remember([...history.slice(-39), canvas]);
    redo([]);
    set(c);
  };
  const patch = (change: Partial<CanvasLayer>) =>
    commit({ ...canvas, layers: layers.map((l, i) => (i === selected ? fit({ ...l, ...change } as CanvasLayer, canvas) : l)) });
  const resize = (change: Partial<ReplyCanvas>) => {
    const next = { ...canvas, ...change };
    commit({ ...next, layers: layers.map(l => fit(l, next)) });
  };
  function add(layer: CanvasLayer) {
    const updated = [...layers, fit(layer, canvas)];
    commit({ ...canvas, layers: updated });
    choose(updated.length - 1);
    showPanel('properties');
    pick(false);
  }
  function move(step: number) {
    const next = [...layers];
    next.splice(selected, 1);
    next.splice(selected + step, 0, layer);
    commit({ ...canvas, layers: next });
    choose(selected + step);
  }
  function nudge(e: JSX.TargetedKeyboardEvent<HTMLButtonElement>, index: number) {
    if (e.altKey || e.ctrlKey || e.metaKey || drag.current) return;
    const step = e.shiftKey ? 10 : 1;
    const dx = e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0;
    const dy = e.key === 'ArrowUp' ? -step : e.key === 'ArrowDown' ? step : 0;
    if (!dx && !dy) return;
    e.preventDefault();
    choose(index);
    const current = layers[index];
    const moved = fit({ ...current, x: current.x + dx, y: current.y + dy }, canvas);
    if (current.x !== moved.x || current.y !== moved.y) commit({ ...canvas, layers: layers.map((l, i) => (i === index ? moved : l)) });
  }
  function down(e: JSX.TargetedPointerEvent<HTMLButtonElement>, index: number) {
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    choose(index);
    drag.current = { index, x: e.clientX, y: e.clientY, start: layers[index], resize: e.target !== e.currentTarget, original: canvas };
  }
  function pointer(e: PointerEvent) {
    const action = drag.current;
    if (!action) return;
    const { index, start, resize } = action;
    const rect = surface.current!.getBoundingClientRect();
    const dx = ((e.clientX - action.x) * width) / rect.width,
      dy = ((e.clientY - action.y) * height) / rect.height;
    const bounds: Bounds = resize
      ? { ...start, width: clamp(start.width + dx, width - start.x, 1), height: clamp(start.height + dy, height - start.y, 1) }
      : { ...start, x: start.x + dx, y: start.y + dy };
    const next = layers.slice();
    next[index] = fit({ ...start, ...bounds }, canvas);
    set({ ...canvas, layers: next });
  }
  function release() {
    const action = drag.current;
    if (action && action.original !== canvas) {
      remember([...history.slice(-39), action.original]);
      redo([]);
    }
    drag.current = null;
  }
  const dismiss = useDraft(canvas !== initial)(cancel);
  const start = { x: 25, y: 35, width: width - 50, height: Math.round(height / 3) };
  return (
    <DialogSurface className='studio' aria-label='图片设计器' close={dismiss}>
      <header className='row'>
        <div>
          <h2>图片设计器</h2>
          <small>
            {width} × {height} px　·　{layers.length} 层
          </small>
        </div>
        <div className='actions'>
          <ButtonGroup label='编辑历史'>
            <Button
              disabled={!history.length}
              onClick={() => {
                redo([...future, canvas]);
                set(history[history.length - 1]);
                remember(history.slice(0, -1));
                choose(-1);
              }}
            >
              撤销
            </Button>
            <Button
              disabled={!future.length}
              onClick={() => {
                remember([...history, canvas]);
                set(future[future.length - 1]);
                redo(future.slice(0, -1));
                choose(-1);
              }}
            >
              重做
            </Button>
          </ButtonGroup>
          <Button onClick={dismiss}>取消</Button>
          <Button variant='default' onClick={() => apply(canvas)}>
            应用到回复
          </Button>
        </div>
      </header>
      <div className='studio-panels'>
        <ToggleGroup
          label='设计面板'
          items={[
            { value: 'properties', label: '属性' },
            { value: 'layers', label: '图层 · ' + layers.length }
          ]}
          value={panel}
          onValueChange={showPanel}
        />
      </div>
      <div className='workspace' data-panel={panel}>
        <aside className='tools'>
          <b>添加图层</b>
          <div className='actions'>
            <Button disabled={layers.length >= 40} onClick={() => add(text(25, 35, width - 50, 80, '双击编辑文字', 30, '#192925'))}>
              ＋ 文字
            </Button>
            <Button disabled={layers.length >= 40} onClick={() => add({ type: 'box', ...start, color: '#c6eddc', radius: 16 })}>
              ＋ 色块
            </Button>
            <Button disabled={layers.length >= 40 || layers.filter(l => l.type === 'image').length >= 6} onClick={() => pick(!adding)}>
              ＋ 图片
            </Button>
          </div>
          {adding && (
            <div className='picker'>
              <Upload choose={asset => add({ ...start, type: 'image', asset, radius: 0, fit: 'contain' })} />
              <Gallery choose={asset => add({ ...start, type: 'image', asset, radius: 0, fit: 'contain' })} />
            </div>
          )}
          <div className='row'>
            <b>图层</b>
            <small>上方优先显示</small>
          </div>
          <div className='layers' ref={layerList}>
            {layers
              .map((l, i) => (
                <Button
                  key={i}
                  aria-pressed={selected === i}
                  variant={selected === i ? 'selected' : 'outline'}
                  onClick={() => {
                    choose(i);
                    showPanel('properties');
                  }}
                >
                  <small>{i + 1}</small>
                  <span>{l.type === 'text' ? l.text || '空文字' : l.type === 'image' && l.asset === '@avatar' ? '成员头像' : labels[l.type]}</span>
                </Button>
              ))
              .reverse()}
          </div>
          <Button
            disabled={!layers.length}
            variant='destructive'
            onClick={async () => {
              if (
                !(await ask({
                  title: '清空画布',
                  description: '移除全部 ' + layers.length + ' 个图层？可通过撤销恢复。',
                  action: '清空图层',
                  destructive: true
                }))
              )
                return;
              commit({ ...canvas, layers: [] });
              choose(-1);
            }}
          >
            清空图层
          </Button>
        </aside>
        <section className='stage'>
          <div
            ref={surface}
            className='surface'
            style={
              {
                aspectRatio: width + '/' + height,
                background: canvas.background,
                '--ratio': width / height,
                '--canvas-width': width + 'px'
              } as JSX.CSSProperties
            }
          >
            <CanvasPreview canvas={canvas} values={values} download />
            {layers.map((l, i) => (
              <button
                key={i}
                className={'hit ' + (i === selected ? 'chosen' : '')}
                aria-label={labels[l.type] + '图层 ' + (i + 1)}
                type='button'
                title='方向键微调，按住 Shift 每次移动 10 像素'
                aria-pressed={selected === i}
                onClick={() => {
                  choose(i);
                  showPanel('properties');
                }}
                onKeyDown={e => nudge(e, i)}
                onPointerDown={e => down(e, i)}
                onPointerMove={pointer}
                onPointerUp={release}
                onPointerCancel={release}
                onDblClick={() => document.querySelector<HTMLTextAreaElement>('.inspector textarea')?.focus()}
                style={{
                  left: (l.x / width) * 100 + '%',
                  top: (l.y / height) * 100 + '%',
                  width: (l.width / width) * 100 + '%',
                  height: (l.height / height) * 100 + '%'
                }}
              >
                {i === selected && <i />}
              </button>
            ))}
          </div>
          <small>拖动定位 · 右下角缩放 · 应用后还需保存</small>
        </section>
        <aside className='inspector'>
          <div className='row'>
            <b>画布</b>
            <input aria-label='背景颜色' type='color' value={canvas.background} onInput={e => commit({ ...canvas, background: e.currentTarget.value })} />
          </div>
          <div className='numeric'>
            <Numeric title='画布宽' min={200} max={1600} value={width} onChange={width => resize({ width })} />
            <Numeric title='画布高' min={160} value={height} onChange={height => resize({ height })} />
          </div>
          <div className='actions'>
            {[true, false].map(h => (
              <Button
                key={String(h)}
                onClick={() => {
                  const next = template(h, workflow && h, values);
                  commit(next);
                  choose(next.layers.length - 2);
                }}
              >
                {h ? (workflow ? '结果模板' : '帮助模板') : workflow ? '通知模板' : '欢迎模板'}
              </Button>
            ))}
          </div>
          {layer && (
            <section key={selected}>
              <div className='row'>
                <b>
                  {labels[layer.type]} · {selected + 1}
                </b>
                {layer.type !== 'image' && (
                  <input aria-label='图层颜色' type='color' value={layer.color} onInput={e => patch({ color: e.currentTarget.value })} />
                )}
              </div>
              {layer.type === 'text' ? (
                <>
                  <VariableText values={values} sample={sample} label='图层文字' text={layer.text} update={text => patch({ text })} />
                  <div className='numeric'>
                    <Numeric title='字号' min={10} max={160} value={layer.size} onChange={size => patch({ size })} />
                    <label>
                      对齐
                      <NativeSelect value={layer.align} onChange={e => patch({ align: e.currentTarget.value as 'left' | 'center' | 'right' })}>
                        <option value='left'>居左</option>
                        <option value='center'>居中</option>
                        <option value='right'>居右</option>
                      </NativeSelect>
                    </label>
                  </div>
                  <div className='numeric'>
                    <label>
                      字体
                      <NativeSelect value={layer.font ?? 'sans'} onChange={e => patch({ font: e.currentTarget.value as 'sans' | 'serif' | 'mono' })}>
                        <option value='sans'>无衬线</option>
                        <option value='serif'>衬线</option>
                        <option value='mono'>等宽</option>
                      </NativeSelect>
                    </label>
                    <label style={{ alignSelf: 'end', paddingBottom: 6 }}>
                      <Checkbox checked={layer.bold} onInput={e => patch({ bold: e.currentTarget.checked })} /> 粗体
                    </label>
                  </div>
                </>
              ) : (
                <>
                  <Button
                    onClick={() => {
                      const background = { ...layer, x: 0, y: 0, width, height, radius: 0, ...(layer.type === 'image' ? { fit: 'cover' as const } : {}) };
                      commit({ ...canvas, layers: [background, ...layers.filter((_, i) => i !== selected)] });
                      choose(0);
                    }}
                  >
                    铺满并设为背景
                  </Button>
                  <Numeric title='圆角' value={layer.radius} max={1000} onChange={radius => patch({ radius })} />
                  {layer.type === 'image' && (
                    <label>
                      适配
                      <NativeSelect value={layer.fit} onChange={e => patch({ fit: e.currentTarget.value as 'cover' | 'contain' })}>
                        <option value='contain'>完整显示</option>
                        <option value='cover'>铺满裁剪</option>
                      </NativeSelect>
                    </label>
                  )}
                </>
              )}
              <div className='numeric'>
                {(['x', 'y', 'width', 'height'] as const).map((k, i) => (
                  <Numeric
                    key={k}
                    title={['X', 'Y', '宽度', '高度'][i]}
                    min={i >= 2 ? 1 : 0}
                    max={i % 2 ? height : width}
                    value={layer[k]}
                    onChange={v => patch({ [k]: v })}
                  />
                ))}
              </div>
              <div className='actions'>
                <ButtonGroup label='图层顺序'>
                  <Button disabled={selected >= layers.length - 1} onClick={() => move(1)}>
                    上移
                  </Button>
                  <Button disabled={!selected} onClick={() => move(-1)}>
                    下移
                  </Button>
                </ButtonGroup>
                <Button
                  disabled={layers.length >= 40 || (layer.type === 'image' && layers.filter(l => l.type === 'image').length >= 6)}
                  onClick={() => add({ ...layer, x: layer.x + 15, y: layer.y + 15 })}
                >
                  复制
                </Button>
                <Button
                  variant='destructive'
                  onClick={() => {
                    commit({ ...canvas, layers: layers.filter((_, i) => i !== selected) });
                    choose(selected - 1);
                  }}
                >
                  删除
                </Button>
              </div>
            </section>
          )}
          {layer?.type !== 'text' && <SampleFields values={values} sample={sample} />}
        </aside>
      </div>
    </DialogSurface>
  );
}
