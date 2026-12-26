export function hasNoStore(value: string | null): boolean {
  if (value === null) return false;
  let start = 0;
  let quoted = false;
  let found = false;
  for (let i = 0; i < value.length; i++) {
    const ch = value[i];
    if (quoted && ch === "\\") i++;
    else if (ch === '"') quoted = !quoted;
    else if (!quoted && ch === ",") {
      found ||= value.slice(start, i).trim().toLowerCase() === "no-store";
      start = i + 1;
    }
  }
  return (
    !quoted && (found || value.slice(start).trim().toLowerCase() === "no-store")
  );
}
