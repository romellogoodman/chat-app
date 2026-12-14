// The quiet states every widget shares: while it builds, when it can't be shown, and a tool this
// app doesn't know.
export function WidgetSkeleton({ label }: { label: string }) {
  return (
    <div role="status" aria-label={label} className="my-3 grid gap-3">
      <div className="flex gap-5 border-b pb-2.5">
        {[56, 72, 48, 64].map((w, i) => (
          <span key={i} className="h-3.5 animate-pulse rounded bg-muted" style={{ width: w }} />
        ))}
      </div>
      <div className="h-28 animate-pulse rounded-xl bg-well shadow-[inset_0_0_0_1px_var(--well-line)]" />
      <span className="h-3 w-2/3 animate-pulse rounded bg-muted" />
    </div>
  );
}

export function WidgetError({ text }: { text: string }) {
  return <p className="my-2 text-sm text-muted-foreground">{text}</p>;
}

export function RawWidget({ name, value }: { name: string; value: unknown }) {
  return (
    <details className="my-2 text-sm text-muted-foreground">
      <summary className="cursor-pointer select-none">{name}</summary>
      <pre className="mt-2 overflow-x-auto rounded-xl bg-well p-3 text-xs shadow-[inset_0_0_0_1px_var(--well-line)]">{JSON.stringify(value, null, 2)}</pre>
    </details>
  );
}
