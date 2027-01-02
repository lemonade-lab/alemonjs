import quickselect from 'quickselect';

// A batch usually consumes at most 16 entries. Keep the rest available:
// leases, concurrent replacements and inventory checks can skip any prefix.
export function candidateOrder<T>(items: T[], compare: (a: T, b: T) => number) {
  const prefix = 32;
  const direct = (i: number) => items[i];

  if (items.length < 256) {
    items.sort(compare);

    return direct;
  }
  let i = 1;

  while (i < items.length && compare(items[i - 1], items[i]) <= 0) { i++; }
  if (i === items.length) { return direct; }

  // Selection is not stable. Break every tie by original Map iteration order.
  const positions = items.map((_, index) => index);
  const rank = (a: number, b: number) => compare(items[a], items[b]) || a - b;

  quickselect(positions, prefix - 1, 0, positions.length - 1, rank);
  const first = positions.slice(0, prefix).sort(rank);
  let rest: number[] | undefined;

  return (index: number) => {
    if (index < prefix) { return items[first[index]]; }
    rest ??= positions.slice(prefix).sort(rank);

    return items[rest[index - prefix]];
  };
}

type Handle = { id: string; reference: string };

// Most waves need just one to three lookups. Avoid a full index unless
// many stale candidates are skipped in the same synchronous wave.
export function inventoryLookup(items: Handle[]) {
  let probes = 0;
  let positions: Map<string, number> | undefined;

  return (resource: Handle) => {
    if (++probes === 17 && items.length >= 256) {
      positions = new Map();
      for (const [index, item] of items.entries()) {
        // Non-reconciling adapters may return duplicate IDs. Keep exact pair semantics.
        positions.set(item.id, positions.has(item.id) ? -1 : index);
      }
    }
    if (positions) {
      const index = positions.get(resource.id);

      if (index === undefined) { return false; }
      if (index >= 0) { return items[index].reference === resource.reference; }
    }

    return items.some(item => item.id === resource.id && item.reference === resource.reference);
  };
}
