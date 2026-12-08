-- The real TAP alerts as TradingView sent them (tier_events, stage 'tap'; the script sends them
-- since v57, 2026-12-04): when the server received each, the TAP candle's close, whether the script
-- marked it weak (gray), the line it touched and its readings. For tap_cross_study.py (--taps).
-- Read-only and small.
SET statement_timeout = '20s';
COPY (
  select ticker, extract(epoch from at)::bigint as ts,
         coalesce((meta->>'weak')::boolean, false) as weak,
         (meta->>'price')::float8 as price, meta->>'line' as line,
         (meta->>'bb_mid')::float8 as bb_mid, (meta->>'bb_mid_pct')::float8 as bb_mid_pct,
         (meta->>'drop_pct')::float8 as drop_pct, (meta->>'gain_pct')::float8 as gain_pct, (meta->>'usd_k')::float8 as usd_k,
         (meta->>'tap_n')::int as tap_n, (meta->>'since_n')::int as since_n,
         coalesce((meta->>'on_screen')::boolean, false) as on_screen, meta->>'grade' as grade, (meta->>'chg')::float8 as chg, meta->>'tf' as tf
  from tier_events
  where tier = 'alert' and event = 'tv_setup' and meta->>'stage' = 'tap' and at >= '2026-12-04'
  order by at
) TO STDOUT WITH CSV HEADER;
