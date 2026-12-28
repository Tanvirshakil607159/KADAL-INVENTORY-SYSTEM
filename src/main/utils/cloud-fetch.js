/**
 * Read every row of a Supabase query, page by page.
 * Supabase returns at most 1000 rows per request, so a plain `await query` silently loses the rest.
 * `id` is added as the last sort key: without a unique order, rows can repeat or go missing between pages.
 * Pass `limit` to stop once enough rows are read, or `orderById: false` for a table without an id column.
 */
async function fetchAllRows(queryBuilder, options = {}) {
  const pageSize = (typeof options === 'number' ? options : options.pageSize) || 1000;
  const limit = Number(options.limit) || Infinity;
  const query = options.orderById === false ? queryBuilder : queryBuilder.order('id', { ascending: false });
  const rows = [];
  for (let from = 0; rows.length < limit; from += pageSize) {
    const to = Math.min(from + pageSize, limit) - 1;
    const { data, error } = await query.range(from, to);
    if (error) throw error;
    if (!data || data.length === 0) break;
    for (const row of data) rows.push(row);
    if (data.length < to - from + 1) break;
  }
  return rows;
}

/**
 * Fetch all rows of a Supabase query in parallel using page 0's exact count.
 * Falls back to sequential paging if count is unavailable.
 */
async function fetchAllParallel(queryFactory, pageSize = 1000) {
  const first = await queryFactory(true).range(0, pageSize - 1);
  if (first.error) throw first.error;
  const rows = first.data || [];
  if (rows.length < pageSize) return rows;
  const total = first.count;
  if (typeof total === 'number' && total > pageSize) {
    const tasks = [];
    for (let from = pageSize; from < total; from += pageSize) {
      const to = Math.min(from + pageSize, total) - 1;
      tasks.push(queryFactory(false).range(from, to));
    }
    const rest = await Promise.all(tasks);
    for (const r of rest) {
      if (r.error) throw r.error;
      if (r.data) rows.push(...r.data);
    }
    return rows;
  }
  for (let from = pageSize; ; from += pageSize) {
    const { data, error } = await queryFactory(false).range(from, from + pageSize - 1);
    if (error) throw error;
    if (!data || data.length === 0) break;
    rows.push(...data);
    if (data.length < pageSize) break;
  }
  return rows;
}

/** PostgREST `.or()` splits on commas and brackets; quoting the value keeps user text in one piece. */
function orValue(text) {
  return `"${String(text).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

/** Escape LIKE wildcards so "100% Cotton" only matches itself. */
function escapeLike(text) {
  return String(text).replace(/[\\%_]/g, c => `\\${c}`);
}

module.exports = { fetchAllRows, fetchAllParallel, orValue, escapeLike };
