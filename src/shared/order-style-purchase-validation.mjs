/**
 * Detects leading or trailing whitespace on Order Number, Style Name / No,
 * and Purchase Number inputs so values with accidental spaces before or after
 * are rejected rather than saved.
 */

export function hasLeadingOrTrailingSpace(value) {
  if (typeof value !== 'string' || value.length === 0) return false;
  return /^\s|\s$/.test(value);
}

export function describeSpacePosition(value) {
  const leading = /^\s/.test(value);
  const trailing = /\s$/.test(value);
  if (leading && trailing) return 'space before and after';
  if (leading) return 'space before';
  if (trailing) return 'space after';
  return 'extra space';
}

/**
 * Inspects [{ key, label, value }] entries and returns those that have
 * leading or trailing whitespace.
 */
export function findLeadingTrailingSpaceFields(entries = []) {
  const offending = [];
  for (const entry of entries) {
    if (!entry || typeof entry.value !== 'string') continue;
    if (hasLeadingOrTrailingSpace(entry.value)) {
      offending.push({
        key: entry.key,
        label: entry.label,
        value: entry.value,
        trimmed: entry.value.trim(),
        position: describeSpacePosition(entry.value),
      });
    }
  }
  return offending;
}

export function formatLeadingTrailingSpaceWarning(offending = []) {
  if (!offending || offending.length === 0) return '';
  const lines = offending.map(
    (f) => `• ${f.label}: "${f.value}" (${f.position})`
  );
  return (
    `Space before or after Order / Style / Purchase Number is not allowed and will not be saved.\n\n` +
    `Please remove the extra space in:\n${lines.join('\n')}`
  );
}

export function assertNoLeadingOrTrailingSpaces(entries = []) {
  const offending = findLeadingTrailingSpaceFields(entries);
  if (offending.length > 0) {
    const details = offending.map((f) => `${f.label} ("${f.value}")`).join(', ');
    throw new Error(
      `Leading or trailing space is not allowed in ${details}. Please remove any space before or after the value.`
    );
  }
}
