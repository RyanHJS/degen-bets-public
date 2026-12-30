export async function boardData(kind, date, method = 'GET') {
  const query = date ? '?date=' + encodeURIComponent(date) : '';
  const response = await fetch('/api/' + kind + query, {
    method, cache: 'no-store', credentials: 'omit', signal: AbortSignal.timeout(15000),
  });
  const data = await response.json().catch(() => null);
  if (!response.ok || !data) throw new Error(data?.error ?? 'Refresh service unavailable.');
  return data;
}
