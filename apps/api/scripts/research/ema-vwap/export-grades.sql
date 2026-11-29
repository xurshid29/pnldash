-- The Momentum grade of every Momentum row since it has been stored (2026-10-01): the letter the
-- dashboard showed and the 2-minute score it was cut from. For pop_grade_study.py, which joins it
-- to the rows export by (ticker, ts).
-- Read-only; a sequential scan of screener_results. Run outside 07:00–11:00 ET. Edit the range first.
COPY (
  select sr.ticker, extract(epoch from c.polled_at)::bigint as ts, sr.grade, sr.grade_score
  from screener_results sr join screener_cycles c on c.id = sr.cycle_id
  where c.polled_at >= timestamp '2026-10-01' and c.polled_at < timestamp '2026-11-28'
    and sr.grade is not null
) TO STDOUT WITH CSV HEADER;
