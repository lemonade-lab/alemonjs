import { Task } from './shared';
import './administration.scss';
import { useState } from 'preact/hooks';
import { SearchInput } from '@/components/ui/input-group';
import { DataTable } from '@/components/ui/data-table';
import { Badge } from '@/components/ui/badge';
import { Empty } from '@/components/ui/empty';
export type PluginMetrics = { name: string; count: number; avg: number; errors: number };
export default function PluginTable({ plugins }: { plugins: PluginMetrics[] }) {
  const [query, search] = useState('');
  return (
    <>
      {' '}
      <div className='row'>
        <h3>插件处理器</h3>
        {(!!plugins.length || query) && <SearchInput placeholder='搜索处理器插件' value={query} onValueChange={search} />}
      </div>
      {!plugins.length ? (
        <Empty>本分钟暂无处理器调用</Empty>
      ) : (
        <DataTable
          columnDialog={Task}
          label='插件处理器'
          rows={plugins.filter(x => x.name.toLowerCase().includes(query.trim().toLowerCase()))}
          filterKey={query}
          columns={[
            { label: '插件', value: x => x.name },
            { label: '调用', value: x => x.count },
            { label: '平均耗时', value: x => x.avg, render: x => x.avg + ' ms' },
            { label: '异常', value: x => x.errors, render: x => (x.errors ? <Badge variant='destructive'>{x.errors}</Badge> : 0) }
          ]}
        />
      )}
    </>
  );
}
