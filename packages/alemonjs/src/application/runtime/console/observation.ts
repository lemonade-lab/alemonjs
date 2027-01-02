type Sample = {
  elapsed: number;
  calls: number;
  failed: number;
  streak: number;
  started: number;
  revision: string;
  previous?: string;
  safe: boolean;
  baseline?: number;
  state: string;
};
const observations = new Map<string, Sample>();
const recent = new Map<string, boolean[]>();

export function startObservation(name: string, revision: string, previous: string | undefined, safe: boolean, now = Date.now()) {
  const prior = recent.get(name) ?? [];

  observations.set(name, {
    elapsed: 0,
    started: now,
    revision,
    previous,
    safe,
    calls: 0,
    failed: 0,
    streak: 0,
    state: '观察中',
    baseline: prior.length >= 20 ? prior.filter(Boolean).length / prior.length : undefined
  });
  recent.delete(name);
}
export function observeHandler(name: string, error: boolean, ms = 0) {
  const history = recent.get(name) ?? [];

  history.push(error);
  if (history.length > 100) { history.shift(); }
  recent.set(name, history);
  const row = observations.get(name);

  if (!row || !['观察中', '样本不足'].includes(row.state)) { return; }
  row.elapsed += ms;
  row.calls++;
  if (error) { row.failed++; }
  row.streak = error ? row.streak + 1 : 0;
  if (row.streak >= 5 || (row.calls >= 20 && row.failed / row.calls >= (row.baseline ?? 0) + 0.25)) { row.state = '异常'; }
}
export function observationPanel() {
  return [...observations].map(([name, v]) => ({ name, ...v, avg: Math.round(v.elapsed / Math.max(v.calls, 1)) }));
}
export async function reviewObservations(protect: (name: string, row: Sample) => Promise<string>, now = Date.now()) {
  for (const [name, row] of observations) {
    if (row.state === '异常') {
      row.state = '处理中';
      try {
        row.state = await protect(name, row);
      } catch {
        row.state = '保护失败，需人工检查';
      }
    } else if (['观察中', '样本不足'].includes(row.state) && now - row.started >= 300000) { row.state = row.calls >= 20 ? '通过' : '样本不足'; }
  }
}
