import type { Responses } from './operationTypes';
export type Params = Record<string, unknown>;
export type Context<K extends keyof Responses> = {
  data: Responses[K];
  read: <P extends keyof Responses>(params: Params & { page: P }) => Promise<Responses[P] | undefined>;
  write: (params: Params, confirmation?: string) => Promise<boolean>;
};
export function withoutKey<T>(values: Record<string, T>, key: string) {
  return Object.fromEntries(Object.entries(values).filter(([name]) => name !== key));
}
export function Hour({ value, set }: { value: number; set: (n: number) => void }) {
  return (
    <label>
      每日执行时间
      <select value={value} onChange={e => set(+e.currentTarget.value)}>
        <option value={-1}>不自动执行</option>
        {Array.from({ length: 24 }, (_, i) => (
          <option key={i} value={i}>
            {String(i).padStart(2, '0')}:00
          </option>
        ))}
      </select>
    </label>
  );
}
