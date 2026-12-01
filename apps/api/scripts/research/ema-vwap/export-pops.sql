-- The real POP alerts as TradingView sent them (tier_events, stage 'pop'; the script sends them
-- since v48, 2026-11-26): when the server received each, its price, whether the script marked it
-- weak (gray), its readings, and what the dashboard knew of the stock. For pop_live_study.py.
-- Read-only and small.
COPY (
  select ticker, extract(epoch from at)::bigint as ts,
         coalesce((meta->>'weak')::boolean, false) as weak,
         (meta->>'price')::float8 as price, (meta->>'vol_x')::float8 as vol_x, (meta->>'ran_pct')::float8 as ran_pct,
         (meta->>'pop_n')::int as pop_n, (meta->>'tv_rv1')::float8 as tv_rv1, (meta->>'tv_rv5')::float8 as tv_rv5,
         coalesce((meta->>'on_screen')::boolean, false) as on_screen, (meta->>'rv1')::float8 as rv1,
         meta->>'grade' as grade, (meta->>'chg')::float8 as chg, meta->>'tf' as tf,
         -- v51's band width and v54's POP candle body (null on older alerts): section 4m reads them
         (meta->>'bb_w')::float8 as bb_w, (meta->>'body_pct')::float8 as body_pct
  from tier_events
  where tier = 'alert' and event = 'tv_setup' and meta->>'stage' = 'pop'
  order by at
) TO STDOUT WITH CSV HEADER;
