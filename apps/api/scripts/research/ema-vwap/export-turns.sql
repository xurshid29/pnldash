-- The real TURN alerts as TradingView sent them (tier_events, stage 'turn'; the script sends them
-- since v47, 2026-11-25): when the server received each, its price, its readings, and what the
-- dashboard knew of the stock. For turn_live_study.py. Read-only and small; it stops itself after
-- 20 seconds so that it can be run in market hours.
SET statement_timeout = '20s';
COPY (
  select ticker, extract(epoch from at)::bigint as ts,
         (meta->>'price')::float8 as price, (meta->>'fall_pct')::float8 as fall_pct,
         (meta->>'sma_pct')::float8 as sma_pct, (meta->>'turn_n')::int as turn_n,
         (meta->>'since_n')::int as since_n,
         coalesce((meta->>'on_screen')::boolean, false) as on_screen, (meta->>'rv1')::float8 as rv1,
         meta->>'grade' as grade, (meta->>'chg')::float8 as chg, meta->>'tf' as tf
  from tier_events
  where tier = 'alert' and event = 'tv_setup' and meta->>'stage' = 'turn' and at >= '2026-11-25'
  order by at
) TO STDOUT WITH CSV HEADER;
