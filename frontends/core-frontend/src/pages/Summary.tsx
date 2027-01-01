export function Summary({ values }: { values: Record<string, string | number> }) {
  return (
    <dl className='client-summary'>
      {Object.entries(values).map(([label, value]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}
