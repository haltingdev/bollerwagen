/** Small checkbox with a label (half days, approve at once) */
export function Check({ label, checked, onChange }: { label: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="mt-1 flex items-center gap-1.5 text-xs text-slate-600">
      <input type="checkbox" className="accent-brand-700" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      {label}
    </label>
  );
}
