// A password box the browser doesn't fill in or offer to save: with a saved
// password filled in, anyone at this browser could get past the lock,
// change the account's password or delete it.
export function SecretInput({ value, onChange, label, autoFocus }: { value: string; onChange: (v: string) => void; label: string; autoFocus?: boolean }) {
  return (
    <input
      className="secret-input"
      type="text"
      name="unlock-text"
      autoComplete="off"
      autoCorrect="off"
      autoCapitalize="none"
      spellCheck={false}
      data-1p-ignore
      data-lpignore="true"
      autoFocus={autoFocus}
      aria-label={label}
      placeholder={label}
      value={value}
      onChange={(e) => onChange(e.target.value)}
    />
  );
}
