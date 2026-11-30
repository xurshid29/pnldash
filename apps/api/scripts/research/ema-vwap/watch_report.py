"""Today's Watch-only decisions from the helper's log, each replayed on Yahoo's 1m candles under the operator's rule
(buy stop +7% for 5 candles, a quarter at +10%, stop −10% and to the entry at +10%, the rest trailing 20%).
Reads only decision lines of the log; prints no secrets. Usage: report.py <log.jsonl>"""
import collections, datetime, json, sys, time, urllib.request, zoneinfo

TZ = zoneinfo.ZoneInfo('Asia/Tashkent')
ET = zoneinfo.ZoneInfo('America/New_York')
OFF, VALID, TP, PORTION, SL, LOCK, TRAIL, SLIP = 7.0, 5, 10.0, 0.25, 10.0, 10.0, 20.0, 1.0
RANGES = ((240, 300, '04:00–05:00'), (420, 570, '07:00–09:30'), (570, 960, '09:30–16:00'))

rows = [json.loads(l) for l in open(sys.argv[1]) if l.strip()]
start = [r for r in rows if r.get('type') == 'start'][-1]
after = [x for x in rows if x['t'] >= start['t']]
D = [x for x in after if x.get('type') == 'auto_decision']
errs = [x for x in after if x.get('type') in ('auto_feed_error', 'error', 'tws_down', 'stop')]
iso = lambda s: datetime.datetime.fromisoformat(s.replace('Z', '+00:00'))
hm = lambda ts: datetime.datetime.fromtimestamp(ts, TZ).strftime('%H:%M')

CACHE = {}


def candles(tk):
    if tk not in CACHE:
        url = f'https://query1.finance.yahoo.com/v8/finance/chart/{tk.replace(".", "-")}?interval=1m&range=1d&includePrePost=true'
        out = []
        for attempt in range(3):
            try:
                res = json.load(urllib.request.urlopen(urllib.request.Request(url, headers={'User-Agent': 'Mozilla/5.0'}), timeout=20))['chart']['result'][0]
                q = res['indicators']['quote'][0]
                out = [(t, o, h, l, c) for t, o, h, l, c in zip(res.get('timestamp') or [], q['open'], q['high'], q['low'], q['close']) if None not in (o, h, l, c)]
                break
            except Exception:
                time.sleep(1.5)
        CACHE[tk] = out
        time.sleep(0.35)
    return CACHE[tk]


def replay(cs, i, alert):
    """→ None (no candle), ('no fill', high %, now %) or ('trade', dict)."""
    aft = cs[i + 1:]
    if not aft:
        return None
    hi_all = (max(c[2] for c in aft) / alert - 1) * 100
    now = (aft[-1][4] / alert - 1) * 100
    E = alert * (1 + OFF / 100)
    j = next((k for k, c in enumerate(aft[:VALID]) if c[2] >= E), None)
    if j is None:
        return ('no fill', hi_all, now)
    px = max(E, aft[j][1])
    if px > E * 1.01:
        return ('no fill', hi_all, now)            # opened over the buy's limit (1% above the trigger)
    stop, hi, size, banked, q_at = px * (1 - SL / 100), px, 1.0, 0.0, None

    def moved(h, t):
        nonlocal stop, hi, size, banked, q_at
        if size == 1.0 and h >= px * (1 + TP / 100):
            banked, size, q_at = PORTION * TP, 1.0 - PORTION, t
        hi = max(hi, h)
        g = (hi / px - 1) * 100
        if g >= LOCK:
            stop = max(stop, px)
        if g >= TP:
            stop = max(stop, hi * (1 - TRAIL / 100))

    kind = lambda: 'stop' if stop < px * 0.9999 else ('stop at entry' if stop <= px * 1.0001 else 'trailing stop')
    out = None
    begin = j + 1
    if aft[j][1] >= px * 0.99999:
        begin = j
    else:
        moved(aft[j][2], aft[j][0])
        if aft[j][4] <= stop:
            out = (aft[j][0], stop, kind())
    if out is None:
        for k in range(begin, len(aft)):
            t, o, h, l, c = aft[k]
            if l <= stop:
                out = (t, min(stop, o), kind())
                break
            moved(h, t)
    if out is None:
        pct = banked + size * (aft[-1][4] / px - 1) * 100
        return ('trade', dict(at=aft[j][0], px=px, q_at=q_at, out_at=None, out_px=aft[-1][4], how='still open', pct=pct, hi=(hi / px - 1) * 100))
    pct = banked + size * (out[1] * (1 - SLIP / 100) / px - 1) * 100
    return ('trade', dict(at=aft[j][0], px=px, q_at=q_at, out_at=out[0], out_px=out[1], how=out[2], pct=pct, hi=(hi / px - 1) * 100))


WHY = {'under_min_price': 'under $0.50', 'small_pop': 'pop under 12%', 'low_rvol': 'low list RVol', 'outside_hours': 'outside ranges',
       'ticker_done': 'ticker traded', 'ticker_open': 'ticker waiting', 'no_slot': 'no place', 'late': 'late', 'wide_band': 'wide band',
       'day_full': 'range full', 'window_closing': 'range ending'}
print(f"helper running since {iso(start['t']).astimezone(TZ):%H:%M} | errors/stops: {len(errs)} | alerts heard: {sum(1 for x in after if x.get('type') == 'auto_alert')} | "
      f"yellow POPs decided: {len(D)} | now {datetime.datetime.now(TZ):%H:%M} your time")
print('by decision:', dict(collections.Counter(('would buy' if x.get('action') == 'would_place' else WHY.get(x.get('reason'), str(x.get('reason')))) for x in D)))

recs = []
for x in D:
    at = iso(x['alert_at'])
    et = at.astimezone(ET)
    tmin = et.hour * 60 + et.minute
    rng = next((name for lo, hi, name in RANGES if lo <= tmin - 1 < hi or lo <= tmin < hi), 'outside')
    cs = candles(x['ticker'])
    closed = int(at.timestamp()) // 60 * 60 - 60
    i = next((k for k, c in enumerate(cs) if c[0] == closed), None)
    if i is None:
        i = next((k for k, c in enumerate(cs) if abs(c[0] - closed) <= 60), None)
    res = replay(cs, i, x['price']) if i is not None else None
    recs.append(dict(x=x, at=at, rng=rng, res=res, dec='would buy' if x.get('action') == 'would_place' else WHY.get(x.get('reason'), str(x.get('reason')))))

print(f"\n{'POP':<6}{'ticker':<7}{'price':>8} {'pop%':>5} {'RVol 1m':>8} {'band':>5} | {'decision':<15} | on the candles (your rule)")
for r in recs:
    x = r['x']
    head = (f"{r['at'].astimezone(TZ):%H:%M} {x['ticker']:<7}{x['price']:>8} {x.get('ran_pct') or 0:>5.1f} {x.get('rvol1') or 0:>7,.0f}% "
            f"{x.get('bb_w') if x.get('bb_w') is not None else float('nan'):>5.1f} | {r['dec']:<15} |")
    res = r['res']
    if res is None:
        print(head, 'no candles on Yahoo')
    elif res[0] == 'no fill':
        print(head, f"+7% not reached in 5 min (high {res[1]:+.1f}%, now {res[2]:+.1f}%)")
    else:
        t = res[1]
        q = f"quarter {hm(t['q_at'])}" if t['q_at'] else 'no quarter'
        end = f"out {hm(t['out_at'])} {t['how']}" if t['out_at'] else 'still open'
        print(head, f"bought {hm(t['at'])} at {t['px']:.4g}, {q}, {end}, high {t['hi']:+.0f}% → {t['pct']:+.1f}%")


def group(label, pick):
    g = [r for r in recs if pick(r)]
    tr = [r['res'][1] for r in g if r['res'] and r['res'][0] == 'trade']
    seen, uniq = set(), []
    for r in g:
        if r['res'] and r['res'][0] == 'trade' and r['x']['ticker'] not in seen:
            seen.add(r['x']['ticker'])
            uniq.append(r['res'][1])
    if not g:
        return
    line = f"  {label:<34} POPs {len(g):>3} | filled {len(uniq):>2}"
    if uniq:
        pcts = [t['pct'] for t in uniq]
        line += f" | in profit {sum(p > 0 for p in pcts)} of {len(pcts)} | avg {sum(pcts) / len(pcts):+.1f}% | sum on $400 a trade ${sum(400 * p / 100 for p in pcts):+.0f}"
    print(line)


print('\nBy decision (the first fill of a ticker counts once; before commission):')
for dec in ('would buy', 'under $0.50', 'pop under 12%', 'low list RVol', 'ticker waiting', 'ticker traded', 'no place', 'range full', 'outside ranges'):
    group(dec, lambda r, dec=dec: r['dec'] == dec)
print('By range, the would-buys:')
for _, _, name in RANGES:
    group(name, lambda r, name=name: r['dec'] == 'would buy' and r['rng'] == name)
print("By the script's RVol 1m, every yellow POP:")
for lo, hi, name in ((2500, 1e12, '2,500% and over'), (1000, 2500, '1,000% to 2,500%'), (350, 1000, '350% to 1,000%'), (0, 350, 'under 350%')):
    group(name, lambda r, lo=lo, hi=hi: lo <= (r['x'].get('rvol1') or 0) < hi)
print('By the band before the pop, every yellow POP:')
for lo, hi, name in ((0, 6.8, 'narrow (under 6.8%)'), (6.8, 9.6001, 'middle'), (9.6001, 1e9, 'wide (over 9.6%)')):
    group(name, lambda r, lo=lo, hi=hi: r['x'].get('bb_w') is not None and lo <= r['x']['bb_w'] < hi)
