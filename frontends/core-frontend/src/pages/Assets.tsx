import { imagesIn } from '../../../../packages/alemonjs/src/application/runtime/console/bubbles';
import { useMemo, useState, useRef } from 'preact/hooks';
import { Card } from '@/components/ui/card';
import { NativeSelect } from '@/components/ui/native-select';
import { FilterBar, SearchInput } from '@/components/ui/input-group';
import { Empty } from '@/components/ui/empty';
import { Pagination } from '@/components/ui/pagination';
import type { State, ReplyBlock, Operation } from '@/api/console';
import { Gallery, Upload, useConsole } from './shared';

function references(state: State) {
  const result = new Map<string, Set<string>>();
  function add(id: string, name: string) {
    if (!id) return;
    if (!result.has(id)) result.set(id, new Set());
    result.get(id)!.add(name);
  }
  function scan(name: string, blocks: ReplyBlock[] = []) {
    for (const block of blocks.flatMap(imagesIn)) {
      if (block.type === 'image') add(block.image, name);
      if (block.type === 'canvas') for (const layer of block.canvas.layers) if (layer.type === 'image') add(layer.asset, name);
    }
  }
  for (const rule of state.rules) {
    add(rule.image, '指令 · ' + rule.trigger);
    scan('指令 · ' + rule.trigger, rule.blocks);
  }
  for (const rule of state.responses) scan('事件 · ' + (state.eventNames[rule.event] || rule.event) + ' (' + rule.event + ')', rule.blocks);
  for (const task of state.workflows) {
    const op = (step: Operation) => {
      if (step.kind === 'send') scan('工作流 · ' + task.name + ' (' + task.id + ')', step.blocks);
    };
    for (const step of task.steps) {
      if (step.kind !== 'if') op(step);
      else {
        step.yes.forEach(op);
        step.no.forEach(op);
        step.branches?.forEach(branch => branch.then.forEach(op));
      }
    }
  }
  return result;
}

export default function Assets() {
  const { state } = useConsole();
  const heading = useRef<HTMLHeadingElement>(null);
  const refs = useMemo(() => references(state), [state]);
  const [query, search] = useState(''),
    [filter, select] = useState(''),
    [page, go] = useState(0);
  const term = query.trim().toLowerCase();
  const ids = state.assets.filter(
    id => (!filter || refs.has(id) === (filter === 'used')) && [id, ...(refs.get(id) ?? [])].join(' ').toLowerCase().includes(term)
  );
  const pages = Math.ceil(ids.length / 24),
    current = Math.max(0, Math.min(page, pages - 1));
  return (
    <Card>
      <div className='row'>
        <h2 ref={heading} tabIndex={-1}>
          图片素材 · {ids.length}
          {ids.length !== state.assets.length ? ' / ' + state.assets.length : ''}
        </h2>
        <Upload />
      </div>
      <p>PNG、JPEG、GIF、WebP，每张最多 5 MB。引用统计覆盖已保存的指令、事件响应与工作流。</p>
      {!!state.assets.length && (
        <FilterBar
          active={!!filter}
          reset={() => {
            search('');
            select('');
            go(0);
          }}
        >
          <SearchInput
            placeholder='搜索文件名或引用名称'
            value={query}
            onValueChange={value => {
              search(value);
              go(0);
            }}
          />
          <NativeSelect
            aria-label='按素材引用筛选'
            value={filter}
            onChange={e => {
              select(e.currentTarget.value);
              go(0);
            }}
          >
            <option value=''>全部素材</option>
            <option value='used'>已引用</option>
            <option value='unused'>未发现静态引用</option>
          </NativeSelect>
        </FilterBar>
      )}
      {ids.length ? (
        <Gallery previewIds={ids} ids={ids.slice(current * 24, current * 24 + 24)} references={refs} />
      ) : (
        <Empty>{state.assets.length ? '暂无匹配的素材' : '暂无素材，上传图片后可在这里预览。'}</Empty>
      )}
      <Pagination pages={pages} page={current} onChange={go} start={heading} />
    </Card>
  );
}
