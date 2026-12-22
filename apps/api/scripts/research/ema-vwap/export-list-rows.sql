-- Every row of the Momentum list with what t2_full_list_study.py reads: the price, the day's volume and
-- change as Finviz had them, the float, our session VWAP and the grade, every ~20 s.
-- Read-only. screener_results is only ever appended to, so its last blocks are the last days: the range of
-- blocks (ctid) below reads those alone (5 weeks: ~10 s, 40 MB gzipped) and not all 8.6 GB.
-- To find a date's block, ask a few of them:
--   select c.polled_at from screener_results sr join screener_cycles c on c.id = sr.cycle_id
--   where sr.ctid >= '(740000,0)'::tid and sr.ctid < '(740003,0)'::tid limit 1;      (740000 = just before 2026-11-27)
-- and take a block a little before it; the dates cut the rest. Edit both first.
SET default_transaction_read_only = on;
SET max_parallel_workers_per_gather = 0;
COPY (
  select sr.ticker, extract(epoch from c.polled_at)::bigint as ts, sr.price::float8 as price, sr.volume,
         sr.change_pct::float4 as chg, sr.float_m::float4 as float_m, sr.vwap::float8 as vwap, sr.grade
  from screener_results sr join screener_cycles c on c.id = sr.cycle_id
  where sr.ctid >= '(740000,0)'::tid
    and c.polled_at >= timestamptz '2026-11-27 00:00+00' and c.polled_at < timestamptz '2026-12-22 06:00+00'
    and sr.price > 0
) TO STDOUT WITH CSV HEADER;
