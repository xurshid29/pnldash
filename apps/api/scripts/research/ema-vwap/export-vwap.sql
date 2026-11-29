-- The stored session VWAP of every Momentum row (screener_results.vwap: Δvolume × price since the
-- ticker's first sight of the day), for the dates of the rows export. signal_hours_study.py
-- joins it to the rows by (ticker, ts) to run the PULLBACK on the same bars as the POP.
-- Read-only; a sequential scan of screener_results. Run outside 07:00–11:00 ET. Edit the range first.
COPY (
  select sr.ticker, extract(epoch from c.polled_at)::bigint as ts, sr.vwap
  from screener_results sr join screener_cycles c on c.id = sr.cycle_id
  where c.polled_at >= timestamp '2026-08-14' and c.polled_at < timestamp '2026-11-28'
    and sr.vwap is not null and sr.price > 0
) TO STDOUT WITH CSV HEADER;
