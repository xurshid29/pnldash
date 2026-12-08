"""The first alert after each hour mark of the pre-market: one trade an hour, on whatever stock alerts first.

The operator, 2026-12-08: "for pre-market session what if we get only very first any color BRK or POP (which one comes
first) with 1min tf, for the first minutes of 14:00, 15:00, 16:00, 17:00, 18:00, one trade with one ticker?"

Their clock is Asia/Tashkent; New York is ten hours behind in December, so the marks are 04:00, 05:00, 06:00, 07:00 and
08:00 New York (09:00 is shown beside them and is in no total). A SLOT is one mark on one New York day with a window of
W minutes after it (5, 10 and 15: "the first minutes"). The slot's signal is the first POP or BRK alert that came at or
after the mark and before the window's end, across all stocks, gray ones too ("any color"); one trade a slot, one trade
a stock a day, so five trades a day at most.

Three sets of alerts, kept apart:

  R1  the REAL 1-minute POP alerts the server received on 11-30 and 12-01 (10 slots). The truest test of "1min tf"
      there is; POP only (the BRK did not exist yet).
  R3  the REAL 3-minute alerts of 12-02, 12-03, 12-04 and 12-07 (20 slots): POPs on all four days, BRKs on 12-07 only.
      The idea on the alert as it runs today.
  S1  a REPLICA on 1-minute candles, all six days: the script's own POP (pinesim.simulate_pop, basis 15, pop 10%, the
      volume test) and BRK (pinesim.simulate_brk, the band 20 / 2 with an EMA basis, the session VWAP) run on the
      helper's saved TWS one-minute candles, fed the minutes that traded between 04:00 and 20:00 only (TradingView's
      chart has no candle for a minute without a trade: pop_htf_study.chart). LOOK-AHEAD: a candle file exists only
      for a stock that had a real POP alert that day, so a replica signal on a stock whose first real alert came later
      is a buy of a stock known to pop later. Each replica signal is marked "clean" (the stock already had a real alert
      of any colour by then: for a BRK by the end of the minute it fired in; for a POP also the real alert of this very
      candle, within 90 s on a 1-minute day and within 4 minutes on a 3-minute day, whose candle closes up to two
      minutes after the signal's minute) or "look-ahead", and the two are totalled apart; a strict mark (an alert the
      helper saves candles for, by the signal's own minute) is totalled too. The replica has no delivery order:
      signals of the same instant are taken by the ticker's alphabet (its coin toss table plays them all). Calibrated
      against R1 on 11-30 and 12-01, and its BRK against 12-07's real 3-minute BRKs.

The real alerts are data/pop_brk_live_1208.csv (ticker, ts = the second the server got it, stage, weak, price, ran_pct,
pop_high, brk_top, push_pct, gain_pct, tf). An alert comes a few seconds after its candle's close (a BRK inside its
candle); for a stock with no trade in the next minute TradingView sends it 61 seconds after the close, so a 1-minute
alert's candle is found by its price (the minute before the alert's, else the one before that).

For each set and window:
  the signal   any colour (as asked) or strong only; POP only, BRK only or whichever first (where both exist); with no
               price rule (as asked) or with the plan's floor (the first alert priced $0.50 or more).
  no candles   the first alert's stock may have no candle file: the slot is skipped, or (labelled) the next alert in
               the window that has candles is taken.
  a repeat     the first alert's stock was already traded that day: the slot is skipped, or the next other stock in the
               window is taken. A buy that never fills leaves the stock free, as in the plan.
  the buy      (a) the plan's: for a POP a buy stop 1% over the POP candle's high (the alert's `high` where it has one,
               else that candle's high off the candles), limit 1% over the stop, 15 minutes; for a BRK, which fires as
               its level trades, the next one-minute open. (b) the next one-minute open after the alert, both kinds.
  the exit     as set today: all at +20%, the stop -10%, kept past +20% while that price stands over the Bollinger
               upper band of the 2-minute candles (the stop then +10%, sold at a 2-minute close under the band); and
               plain: all at +20%, the stop -10%. 1% slippage on a stop and on the band's sale (pop_real_scan.play).
  the money    $300 a trade, net of live_start_study.py's commission estimate; and the average % a trade.
  the count    normal, and hard (the low of the buy's own minute counts against the stop). A buy at an open has the
               whole minute after it, so it is always on the hard count.

What the data cannot show: a real alert's stock has candles only if the helper saved them (on 11-30 only for stocks
with a yellow POP that day, so a gray first alert there is playable only when its stock went on to a yellow one; a
BRK's stock only if it had a POP that day; the list says which, and section 2 repeats the totals without them); the
order of alerts that came in the same second is TradingView's delivery order, a coin toss (section 2's last table plays
every one of them); a buy at an open of a minute without a trade is priced at the last trade, not at the ask; TWS's
candles are split-adjusted after the fact, so a stock that reverse-split since is on another price scale than its
alert (the alert's prices are brought to the candles' scale; the floor reads the alert's own price).

Sections: 1 the slots one by one (the real alerts); 2 their totals by window and reading, the next open's minute, the
coin toss; 3 the replica: its calibration, totals (all, clean / look-ahead, clean only, strict), slots and coin toss;
4 the plan as the helper runs it (pop_real_scan.py's "as set", five a day) and the idea beside it, day by day.

Usage: python3 -I -B first_of_hour_study.py <the helper's logs folder> [--alerts data/pop_brk_live_1208.csv] [--to 2026-12-07]
       (about 1,100 wide lines: read it with `| less -S`)
"""
import argparse
import collections
import csv
import datetime
import glob
import json
import os
import statistics
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
sys.path.insert(0, os.path.join(HERE, '..', 'vwap-setup'))
import bk_close_study as bk  # noqa: E402
import pop_htf_study as phs  # noqa: E402
import pop_real_scan as prs  # noqa: E402
from bk_tf_study import load, aggregate, minute_of, ET  # noqa: E402
from pinesim import simulate_pop, simulate_brk, with_session_vwap  # noqa: E402

TASHKENT = datetime.timezone(datetime.timedelta(hours=5))
MARKS, EXTRA, WINDOWS = (4, 5, 6, 7, 8), (9,), (5, 10, 15)
AS_SET = dict(tp=20.0, sl=10.0, keep=True, floor=10.0, tf=2, mode='band')      # the helper today: auto.runBandMinutes 2
PLAIN = dict(AS_SET, keep=False)
EXITS = (('as set', AS_SET), ('plain', PLAIN))
FLOOR = 0.5                                                                     # auto.minPrice
THREE_FROM = datetime.date(2026, 12, 2)                                         # the alert is a 3-minute one from here
GRAY_FROM = datetime.date(2026, 12, 1)                                          # the helper has a gray POP's candles from here (12-01's were saved on 12-02: 129 of its
                                                                                # 141 gray-only stocks have a file, none of 11-30's 121)
MIN, SEC = datetime.timedelta(minutes=1), datetime.timedelta(seconds=1)
TIE = 5                                                                         # seconds: alerts this close after the first came "together"
ENDS = {'stop': 'the stop', 'target': 'all at +20%', 'kept': 'kept past +20%', 'open': "open at the file's end"}
HANDLING = (('the slot skipped', 'skip', 'skip'), ('no candles: the next with candles', 'next', 'skip'),
            ('a repeat: the next other stock', 'skip', 'next'), ('both substitutions', 'next', 'next'))


# ---------------------------------------------------------------------------------------------------------------------
# the real alerts

def real_alerts(path, last):
    out = []
    for n, r in enumerate(csv.DictReader(open(path))):
        at = datetime.datetime.fromtimestamp(int(r['ts']), ET)
        if at.date() > last:
            continue
        num = lambda k: float(r[k]) if r.get(k) not in (None, '') else None
        out.append(dict(tk=r['ticker'], at=at, day=at.date(), kind=r['stage'], weak=r['weak'] == 't', price=num('price') or 0.0, ran=num('ran_pct'),
                        csv_high=num('pop_high'), top=num('brk_top'), tf=int(r['tf']), n=n, src='real', one=None, scale=1.0, note='', file=None))
    out.sort(key=lambda a: (a['at'], a['n']))
    return out


def pop_candle(a, one, k0):
    """The alert's own candle off the one-minute candles → dict(end, high, close, exact) or None. A 3-minute alert's is
    the candle that closed last before it came; a 1-minute alert's is the minute before the alert's, or (61 seconds
    late) the one before that: the one whose close is the alert's price."""
    tf = a['tf']
    end = prs.start_of(a['at'].replace(second=0, microsecond=0), tf)
    first = None
    for e in (end, end - MIN) if tf == 1 else (end,):
        traded = [r for r in one[max(0, k0 - 12):k0 + 1] if e - datetime.timedelta(minutes=tf) <= r['t'] < e and r['v'] > 0]
        if not traded:
            continue
        got = dict(end=e, high=max(r['h'] for r in traded), close=traded[-1]['c'], exact=abs(traded[-1]['c'] / a['price'] - 1) <= 0.01 if a['price'] > 0 else False)
        if got['exact']:
            return got
        first = first or got
    return first


def prepare(a, own, data, cache):
    """Give a real alert its candles and what the buy needs (`one`, `rows`, `bands`, `sent`, `k0`, `high`, `scale`).
    `scale`: TWS's candles are split-adjusted after the fact, so where the alert's price and the candle's differ by a
    split's factor the alert's prices are brought to the candles' scale (and the commission back to the alert's)."""
    key = (a['tk'], a['day'])
    if key not in cache:
        rows = own.get(key) or data.get(key)
        cache[key] = None if not rows else dict(rows=rows, one=[r for r in rows if r['t'].date() == a['day']], bands={}, file='own' if key in own else 'other')
    c = cache[key]
    if c is None:
        a['note'] = 'no candle file'
        return
    one, sent = c['one'], a['at'].replace(second=0, microsecond=0)
    k0 = next((k for k, r in enumerate(one) if r['t'] >= sent), None)
    if k0 is None or one[k0]['t'] - sent > 2 * MIN:
        a['file'], a['note'] = c['file'], 'the file has no candle at the alert'
        return
    scale, note = 1.0, ''
    if a['kind'] == 'pop':
        found = pop_candle(a, one, k0)
        if found is not None and a['price'] > 0 and not 0.55 < found['close'] / a['price'] < 1.8:
            scale, note = found['close'] / a['price'], f"candles split-adjusted x{found['close'] / a['price']:.3g}"
        if a['csv_high'] is not None:
            high = a['csv_high'] * scale
        elif found is not None:
            high = max(found['high'], a['price'] * scale)
        else:
            high, note = a['price'] * scale, "its candle has no trade in TWS's file: the alert's price stands for the high"
        a['high'] = high
    else:
        r = one[k0]
        if r['t'] == sent and r['v'] > 0 and a['price'] > 0 and not r['l'] * 0.55 < a['price'] < r['h'] * 1.8:
            scale, note = r['c'] / a['price'], f"candles split-adjusted x{r['c'] / a['price']:.3g}"
    a.update(one=one, rows=c['rows'], bands=c['bands'], file=c['file'], sent=sent, k0=k0, scale=scale, note=note)


# ---------------------------------------------------------------------------------------------------------------------
# the replica

def prior_close(closes, tk, day, one):
    """The regular close of the trading day before, from the files, else from the cached daily candles (read only: no
    request is made); None when there is none or it is not on the candles' scale."""
    pc = bk.prev_close(closes, tk, day)
    if pc is None:
        path = os.path.join(HERE, 'data', 'daily', f'{tk}.json')
        if os.path.exists(path):
            before = {k: v for k, v in json.load(open(path)).items() if datetime.date.fromisoformat(k) < day}
            if before:
                pc = before[max(before)][2]
    first = one[0]['o'] if one else None
    if pc is None or not first or not 0.2 <= first / pc <= 5:
        return None
    return pc


def replica(own, closes, days, minutes=1):
    """The script's POPs and BRKs on `minutes`-minute candles of the minutes that traded → the signals of the days, in
    the alert's shape. A POP's alert comes at its candle's close, a BRK's inside its candle (taken as half a minute in)."""
    out, span = [], datetime.timedelta(minutes=minutes)
    for (tk, day), rows in sorted(own.items()):
        if day not in days:
            continue
        one = [r for r in rows if r['t'].date() == day]
        bars = aggregate(phs.chart(rows), minutes)
        if not one or not bars:
            continue
        at_minute = {r['t']: k for k, r in enumerate(one)}
        shared = dict(tk=tk, day=day, rows=rows, one=one, bands={}, scale=1.0, src='replica', file='own', note='', tf=minutes)

        def add(kind, weak, price, at, sent, **more):
            k0 = at_minute.get(sent)
            if k0 is None:
                k0 = next((k for k, r in enumerate(one) if r['t'] >= sent), None)
            sig = dict(shared, kind=kind, weak=weak, price=price, at=at, sent=sent, k0=k0, **more)
            if k0 is None or one[k0]['t'] - sent > 2 * MIN:
                sig.update(one=None, note='the file has no candle at the alert')
            out.append(sig)
        for a in simulate_pop(bars, p=phs.POP, back_at='touch', high=True):
            if a['kind'] == 'pop' and a['t'].date() == day:
                add('pop', a['weak'], a['close'], a['t'] + span + 3 * SEC, a['t'] + span, high=a['pop_high'], ran=a['ran_pct'], candle=a['t'])
        pc = prior_close(closes, tk, day, one)
        for x in simulate_brk(with_session_vwap(bars), None, lambda d, day=day, pc=pc: pc if d == day else None):
            if x['t'].date() == day:
                add('brk', x['weak'], x['top'], x['t'] + 30 * SEC, x['t'], top=x['top'], candle=x['t'])
    out.sort(key=lambda s: (s['at'], s['tk']))
    return out


# ---------------------------------------------------------------------------------------------------------------------
# a slot's trade

def enter(a, entry):
    """→ (the one-minute candle's index, the price, bought at an open) or None.
    'plan': a POP by the plan's buy stop, a BRK at the next one-minute open. 'open': both at the next one-minute open
    after the alert. 'own': a POP that came in a minute's first ten seconds at that minute's own open (seconds BEFORE the
    alert: the generous bound of 'open')."""
    one = a['one']
    if entry == 'plan' and a['kind'] == 'pop':
        f = prs.buy(a, **prs.BASE_BUY)
        return None if f is None else (f[0], f[1], False)
    k = None
    if entry == 'own' and a['kind'] == 'pop' and a['at'].second <= 10 and one[a['k0']]['t'] == a['sent']:
        k = a['k0']
    if k is None:
        k = next((k for k in range(a['k0'], min(a['k0'] + 3, len(one))) if one[k]['t'] > a['at']), None)
    if k is None or not one[k]['o'] > 0:
        return None
    return k, one[k]['o'], True


MEMO = {}


def settle(a, fill, exit_kw, pess):
    j, E, at_open = fill
    key = (id(a['one']), j, E, exit_kw['keep'], pess or at_open)
    if key not in MEMO:
        prs.PESS = pess or at_open
        pct, how = prs.play(a, j, E, **exit_kw)
        prs.PESS = False
        MEMO[key] = (pct, how, prs.net_of(E / a['scale'], pct, how))
    pct, how, net = MEMO[key]
    return dict(pct=pct, how=how, net=net)


def pick_from(alerts, day, hour, window, kinds, strong, floor, want=None):
    lo = datetime.datetime(day.year, day.month, day.day, hour, 0, tzinfo=ET)
    hi = lo + datetime.timedelta(minutes=window)
    return [a for a in alerts.get((day, hour), ()) if lo <= a['at'] < hi and a['kind'] in kinds and (not strong or not a['weak'])
            and a['price'] >= floor and (want is None or want(a))]


def run(alerts, days, window, kinds, strong, floor, entry, no_candles, repeat, want=None):
    """Slot by slot through each day → [dict(day, hour, cands, pick, sub, why, fill)]. The pick and the fill do not
    depend on the exit, so the exits are settled from the same run."""
    out = []
    for day in days:
        used = set()
        for hour in MARKS + EXTRA:
            cands = pick_from(alerts, day, hour, window, kinds, strong, floor, want)
            rec = dict(day=day, hour=hour, cands=cands, pick=None, sub=False, why='no alert' if not cands else 'nothing left in the window', fill=None)
            for i, a in enumerate(cands):
                if a['tk'] in used:
                    if repeat == 'skip':
                        rec['why'] = 'a repeat'
                        break
                    continue
                if a['one'] is None:
                    if no_candles == 'skip':
                        rec['why'] = 'no candles'
                        break
                    continue
                rec.update(pick=a, sub=i > 0, why=None)
                break
            if rec['pick'] is not None:
                rec['fill'] = enter(rec['pick'], entry)
                if rec['fill'] is None:
                    rec['why'] = 'no fill'
                else:
                    used.add(rec['pick']['tk'])
            out.append(rec)
    return out


def results(recs, exit_kw, pess, extra=False, only=None):
    """The trades of a run under one exit → [dict(rec, pct, how, net)], the marks of the totals (or the extra mark)."""
    out = []
    for r in recs:
        if r['fill'] is None or (r['hour'] in EXTRA) != extra or (only is not None and not only(r)):
            continue
        out.append(dict(settle(r['pick'], r['fill'], exit_kw, pess), rec=r))
    return out


def summary(trs):
    nets = sorted((t['net'] for t in trs), reverse=True)
    return dict(n=len(trs), win=100 * sum(x > 0 for x in nets) / len(nets) if nets else 0.0, avg=statistics.fmean(t['pct'] for t in trs) if trs else 0.0,
                net=sum(nets), rest=sum(nets[2:]))


def cell(trs):
    s = summary(trs)
    return f"{s['n']:>3} {s['win']:>3.0f}% {s['avg']:>+6.1f}% {s['net']:>+6.0f}$ {s['rest']:>+6.0f}$" if s['n'] else f"{0:>3} {'':>4} {'':>7} {'':>7} {'':>7}"


CELL_HEAD = f"{'n':>3} {'win':>4} {'avg':>7} {'net':>7} {'-best2':>7}"
COLS = (('(a) plan buy, as set', 'plan', AS_SET, False), ('(a), plain exit', 'plan', PLAIN, False), ('(a), as set, HARD count', 'plan', AS_SET, True),
        ('(b) next open, as set', 'open', AS_SET, False), ('(b), plain exit', 'open', PLAIN, False))


def clock(t, fmt='%H:%M'):
    return t.astimezone(TASHKENT).strftime(fmt)


def after(a, hour):
    s = int((a['at'] - datetime.datetime(a['day'].year, a['day'].month, a['day'].day, hour, 0, tzinfo=ET)).total_seconds())
    return f"{s // 60}:{s % 60:02d}" if a['src'] == 'real' else f"{s // 60} min"


def name(a):
    return f"{a['tk']} {a['kind'].upper()} {'gray' if a['weak'] else 'strong'} {a['price']:.4g}"


# ---------------------------------------------------------------------------------------------------------------------

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('logs', help="the helper's logs folder (its journal and candles/)")
    ap.add_argument('--alerts', default=os.path.join(HERE, 'data', 'pop_brk_live_1208.csv'))
    ap.add_argument('--to', default='2026-12-07', help='the last New York day (12-08 is not whole)')
    args = ap.parse_args()
    last = datetime.date.fromisoformat(args.to)
    folder = os.path.join(args.logs, 'candles')
    data = load(folder)
    own = {k: v for k, v in phs.stock_days(folder, data, False).items() if k[1] <= last}
    days = sorted({d for _, d in own})
    r1_days, r3_days = [d for d in days if d < THREE_FROM], [d for d in days if d >= THREE_FROM]
    real = real_alerts(args.alerts, last)
    cache = {}
    in_marks = lambda a: a['at'].hour in MARKS + EXTRA and a['at'].minute < max(WINDOWS)
    for a in real:
        if in_marks(a):
            prepare(a, own, data, cache)
    by_key = collections.defaultdict(list)                       # (ticker, day) → its real alerts, in order
    for a in real:
        by_key[(a['tk'], a['day'])].append(a)
    saves = lambda a: a['kind'] == 'pop' and (not a['weak'] or a['day'] >= GRAY_FROM)       # an alert the helper saves candles for
    for a in real:                                               # why the stock has candles: an alert by then, a later one, or a later day's file
        first = next((x['at'] for x in by_key[(a['tk'], a['day'])] if saves(x)), None)
        a['known'] = a['file'] == 'own' and first is not None and first <= a['at']
        a['why_file'] = ('' if a['known'] else "the next day's file" if a['file'] == 'other' else
                         f"saved for its {'yellow ' if a['day'] < GRAY_FROM else ''}POP at {clock(first)}" if first is not None else 'saved for an alert not in the list')
    real_slots = _group([a for a in real if in_marks(a)])
    per_day = collections.Counter((a['day'], a['kind'], a['weak']) for a in real)
    print(f"{len(days)} New York days: {', '.join(f'{d:%m-%d}' for d in days)}; the marks 04:00-08:00 New York = 14:00-18:00 Asia/Tashkent (09:00 = 19:00 shown, in no total); "
          f"{len(own)} stock-days with a candle file of their own; $300 a trade, net of commissions; printed times Asia/Tashkent, dates New York")
    print("the real alerts (yellow or purple / gray): " + '; '.join(
        f"{d:%m-%d} POP {per_day[(d, 'pop', False)]}/{per_day[(d, 'pop', True)]}" + (f" BRK {per_day[(d, 'brk', False)]}/{per_day[(d, 'brk', True)]}" if per_day[(d, 'brk', False)] + per_day[(d, 'brk', True)] else '')
        + f" on a {1 if d < THREE_FROM else 3}-minute alert" for d in days))

    sets = (('R1', 'the REAL 1-minute POP alerts', r1_days, (('POP', ('pop',)),)),
            ('R3', 'the REAL 3-minute alerts (POP; BRK on 12-07 only)', r3_days, (('POP or BRK, whichever first', ('pop', 'brk')), ('POP only', ('pop',)))))

    # ---- 1. the slots, one by one
    print("\n" + "=" * 150)
    print("1. THE SLOTS ONE BY ONE: the real alerts, any colour, whichever comes first, a 15-minute window (an alert more than 5 or 10 minutes after the mark is outside those windows)")
    print("   'as set' = all at +20%, stop -10%, kept past +20% over the 2-minute band; 'plain' = all at +20%, stop -10%; (hard) = the result on the hard count where it differs")
    for code, title, set_days, kinds_of in sets:
        kinds = kinds_of[0][1]
        runs = {(entry, nc, rp): run(real_slots, set_days, 15, kinds, False, 0.0, entry, nc, rp) for entry in ('plan', 'open') for nc, rp in (('skip', 'skip'), ('next', 'next'))}
        print(f"\n{code}: {title}")
        for i in range(len(runs[('plan', 'skip', 'skip')])):
            strict = {e: runs[(e, 'skip', 'skip')][i] for e in ('plan', 'open')}
            subs = {e: runs[(e, 'next', 'next')][i] for e in ('plan', 'open')}
            rec = strict['plan']
            day, hour, cands = rec['day'], rec['hour'], rec['cands']
            head = f"  {day:%m-%d %a} {hour + 10}:00 ({hour:02d}:00 NY){'  [not in the totals]' if hour in EXTRA else ''}"
            if not cands:
                print(f"{head}  no alert in the 15 minutes")
                continue
            first = cands[0]
            count = lambda w: sum(1 for a in cands if (a['at'] - cands[0]['at'].replace(minute=0, second=0)).total_seconds() < w * 60)
            ties = sum(1 for a in cands if (a['at'] - first['at']).total_seconds() <= TIE)
            candles = 'no' if first['one'] is None else 'yes' + (f" ({first['why_file']})" if not first['known'] else '')
            print(f"{head}  first: {name(first)}, {after(first, hour)} after the mark | alerts in 5/10/15 min: {count(5)}/{count(10)}/{count(15)}"
                  + (f", {ties} within {TIE} s of the first" if ties > 1 else '') + f" | candles: {candles}" + (f" [{first['note']}]" if first['note'] else ''))
            shown = [('', strict)]
            if any(subs[e]['pick'] is not strict[e]['pick'] for e in strict):
                shown.append(('with substitutes: ', subs))
            for label, pair in shown:
                for e, what in (('plan', '(a) the plan\'s buy'), ('open', '(b) the next open ')):
                    r = pair[e]
                    if label == '' and r['pick'] is None:
                        print(f"        {what}: not played: {r['why']}" + (f" ({first['tk']} was traded earlier that day)" if r['why'] == 'a repeat' else ''))
                        continue
                    if label and r['pick'] is strict[e]['pick']:
                        continue
                    if r['pick'] is None:
                        print(f"        {label}{what}: no other alert to take ({r['why']})")
                        continue
                    a = r['pick']
                    who = f"{name(a)}, {after(a, hour)} after the mark" + ('' if a['known'] else f" ({a['why_file']})") + ': ' if label else ''
                    if r['fill'] is None:
                        print(f"        {label}{who}{what}: no fill" + (f" (a buy stop at {a['high'] * 1.01 / a['scale']:.4g}, 15 minutes)" if e == 'plan' and a['kind'] == 'pop' else ''))
                        continue
                    j, E, _ = r['fill']
                    parts = []
                    for ename, ekw in EXITS:
                        t, h = settle(a, r['fill'], ekw, False), settle(a, r['fill'], ekw, True)
                        parts.append(f"{ename} {t['pct']:>+6.1f}% {t['net']:>+7.2f}$ {ENDS[t['how']]}" + (f" (hard {h['pct']:+.1f}% {h['net']:+.2f}$ {ENDS[h['how']]})" if abs(h['pct'] - t['pct']) > 0.05 else ''))
                    print(f"        {label}{who}{what}: bought {clock(a['one'][j]['t'])} at {E / a['scale']:.4g} | " + ' | '.join(parts))

    # ---- the compact lists of the other signals
    def compact(title, slots, set_days, kinds, strong, floor, window=15):
        ra, rb = (run(slots, set_days, window, kinds, strong, floor, e, 'skip', 'skip') for e in ('plan', 'open'))
        print(f"\n  {title} (the slot skipped when its first alert has no candles or is a repeat; exit as set)")
        for x, y in zip(ra, rb):
            head = f"    {x['day']:%m-%d} {x['hour'] + 10}:00{'*' if x['hour'] in EXTRA else ' '}"
            if not x['cands']:
                print(f"{head} no alert")
                continue
            first, cols = x['cands'][0], []
            for label, r in (('(a)', x), ('(b)', y)):
                if r['fill'] is None:
                    cols.append(f"{label} {r['why']}")
                else:
                    t = settle(r['pick'], r['fill'], AS_SET, False)
                    cols.append(f"{label} {clock(r['pick']['one'][r['fill'][0]]['t'])} at {r['fill'][1] / r['pick']['scale']:.4g}: {t['pct']:+.1f}% {t['net']:+.2f}$ {ENDS[t['how']]}")
            print(f"{head} {name(first):<28} {after(first, x['hour']):>6} | " + ' | '.join(cols))
    print("\n   the same slots under the other readings of the signal (* = 19:00, in no total)")
    compact('R1, STRONG only: the first yellow POP', real_slots, r1_days, ('pop',), True, 0.0)
    compact('R1, any colour, the first alert priced $0.50 or more', real_slots, r1_days, ('pop',), False, FLOOR)
    compact('R3, STRONG only: the first yellow POP or purple BRK', real_slots, r3_days, ('pop', 'brk'), True, 0.0)
    compact('R3, any colour, the first alert priced $0.50 or more', real_slots, r3_days, ('pop', 'brk'), False, FLOOR)
    brk_days = [d for d in r3_days if per_day[(d, 'brk', False)] + per_day[(d, 'brk', True)]]
    compact(f"R3 on {', '.join(f'{d:%m-%d}' for d in brk_days)}, the first POP only, any colour", real_slots, brk_days, ('pop',), False, 0.0)
    compact(f"R3 on {', '.join(f'{d:%m-%d}' for d in brk_days)}, the first BRK only, any colour", real_slots, brk_days, ('brk',), False, 0.0)

    # ---- 2. the totals
    def table(code, slots, set_days, kinds_of, handling=HANDLING, floors=(0.0, FLOOR), windows=WINDOWS, split=None, colours=(False, True), by_day=True):
        """One block a window: a row a reading of the signal; the cells: trades, in profit, the average %, net $, net
        without the two best trades."""
        detail = []
        for window in windows:
            print(f"\n  {code}, the window {window} minutes ({len(set_days) * len(MARKS)} slots)")
            print(f"    {'the signal':<48}{'the handling':<36}{'signals':>8}{'candles':>8}{'played':>7}   " + '   '.join(f"{c[0]:<28}" for c in COLS))
            print(f"    {'':<48}{'':<36}{'':>8}{'':>8}{'':>7}   " + '   '.join(CELL_HEAD for _ in COLS))
            for kname, kinds in kinds_of:
                for strong in colours:
                    for floor in floors:
                        for hname, nc, rp in handling:
                            if floor and (nc, rp) not in (('skip', 'skip'), ('next', 'next')) and len(handling) > 2:
                                continue
                            runs = {e: run(slots, set_days, window, kinds, strong, floor, e, nc, rp, split) for e in ('plan', 'open')}
                            main_recs = [r for r in runs['plan'] if r['hour'] in MARKS]
                            label = f"{kname}, {'strong' if strong else 'any colour'}" + (', $0.50+' if floor else '')
                            print(f"    {label:<48}{hname:<36}{sum(1 for r in main_recs if r['cands']):>8}{sum(1 for r in main_recs if r['cands'] and r['cands'][0]['one'] is not None):>8}"
                                  f"{sum(1 for r in main_recs if r['pick'] is not None):>7}   " + '   '.join(cell(results(runs[e], ekw, pess)) for _, e, ekw, pess in COLS))
                            if (nc, rp) in (('skip', 'skip'), ('next', 'next')) and not floor:
                                detail.append((window, label, hname, runs))
        if not by_day:
            return
        print(f"\n  {code}, by day and by the slot's hour (Tashkent): net $ (trades), exit as set; 19:00 beside the totals")
        for window, label, hname, runs in detail:
            for e, ename in (('plan', '(a)'), ('open', '(b)')):
                trs, extra = results(runs[e], AS_SET, False), results(runs[e], AS_SET, False, extra=True)
                if not trs and not extra:
                    continue
                days_ = ' '.join(f"{d:%m-%d} {sum(t['net'] for t in trs if t['rec']['day'] == d):>+5.0f}({sum(1 for t in trs if t['rec']['day'] == d)})" for d in set_days)
                by_hour = ' '.join(f"{h + 10}h {sum(t['net'] for t in trs if t['rec']['hour'] == h):>+5.0f}({sum(1 for t in trs if t['rec']['hour'] == h)})" for h in MARKS)
                print(f"    {window:>2} min  {label:<48}{hname:<20}{ename}  {days_}  |  {by_hour}  |  19h {sum(t['net'] for t in extra):>+5.0f}({len(extra)})")

    print("\n" + "=" * 150)
    print("2. THE TOTALS, the real alerts. A cell: trades, in profit after commissions, the average % a trade, net $ at $300 a trade, net without the two best trades.")
    print("   signals = slots with an alert of that reading in the window; candles = slots whose first such alert has candles; played = slots with a stock to buy under (a).")
    for code, title, set_days, kinds_of in sets:
        print(f"\n{code}: {title}, {', '.join(f'{d:%m-%d}' for d in set_days)}")
        table(code, real_slots, set_days, kinds_of)
        # the slots whose candles do not hang on a later alert
        print(f"\n  {code}, only the alerts whose candles were known by then (a stock saved for a later alert, or found in the next day's file, counts as no candles):")
        known_slots = {k: [dict(a, one=a['one'] if a['known'] else None) for a in v] for k, v in real_slots.items()}
        table(code + ' (known by then)', known_slots, set_days, kinds_of[:1], handling=HANDLING[:1] + HANDLING[3:], floors=(0.0,), colours=(False,), by_day=False)
    if brk_days:
        print(f"\nR3 on the BRK's day{'s' if len(brk_days) > 1 else ''} alone ({', '.join(f'{d:%m-%d}' for d in brk_days)}): POP only, BRK only, whichever first")
        table('R3, ' + ', '.join(f'{d:%m-%d}' for d in brk_days), real_slots, brk_days, (('whichever first', ('pop', 'brk')), ('POP only', ('pop',)), ('BRK only', ('brk',))),
              handling=HANDLING[:1] + HANDLING[3:], floors=(0.0,))

    # the buy's minute, and the coin toss
    print("\n  THE NEXT OPEN'S MINUTE: (b) buys at the first one-minute open after the alert; 'own minute' buys a POP that came in a minute's first 10 s at that minute's own open "
          "(seconds before the alert: the generous bound). Any colour, the slot skipped, exit as set:")
    for code, title, set_days, kinds_of in sets:
        for window in WINDOWS:
            print(f"    {code} {window:>2} min   (b) {cell(results(run(real_slots, set_days, window, kinds_of[0][1], False, 0.0, 'open', 'skip', 'skip'), AS_SET, False))}"
                  f"   | own minute {cell(results(run(real_slots, set_days, window, kinds_of[0][1], False, 0.0, 'own', 'skip', 'skip'), AS_SET, False))}")
    def coin(code, slots, set_days, kinds, together, each):
        """The alerts that came together with a slot's first one, each played alone: what the slot would have paid had
        another of them been delivered first."""
        first_sum, mean_sum = collections.Counter(), collections.Counter()
        for day in set_days:
            for hour in MARKS:
                cands = pick_from(slots, day, hour, 15, kinds, False, 0.0)
                tied = [a for a in cands if together(a, cands[0])]
                if len(tied) < 2:
                    continue
                line = []
                for e in ('plan', 'open'):
                    outs = []
                    for a in tied:
                        f = enter(a, e) if a['one'] is not None else None
                        outs.append((a, 'no candles' if a['one'] is None else 'no fill' if f is None else settle(a, f, AS_SET, False)['net']))
                    nets = [0.0 if isinstance(x, str) else x for _, x in outs]
                    first_sum[e] += nets[0]
                    mean_sum[e] += statistics.fmean(nets)
                    played = [x for _, x in outs if not isinstance(x, str)]
                    if each and e == 'plan':
                        line.append(', '.join(f"{a['tk']} {x if isinstance(x, str) else f'{x:+.0f}$'}" for a, x in outs) + f"  → (a) first {nets[0]:+.0f}$, the mean of the {len(tied)} {statistics.fmean(nets):+.0f}$")
                    elif not each:
                        line.append(f"({'a' if e == 'plan' else 'b'}) first {tied[0]['tk']} {nets[0]:+.0f}$, the mean {statistics.fmean(nets):+.0f}$, {len(played)} filled"
                                    + (f" ({min(played):+.0f}$ to {max(played):+.0f}$)" if played else ''))
                print(f"    {code} {day:%m-%d} {hour + 10}:00  " + (f"{len(tied)} at once: " if not each else '') + ' | '.join(line))
        print(f"    {code}: over the slots with a tie, (a) the first {first_sum['plan']:+.0f}$, the mean over the ties {mean_sum['plan']:+.0f}$; "
              f"(b) the first {first_sum['open']:+.0f}$, the mean {mean_sum['open']:+.0f}$ (no candles and no fill count as 0)")

    print(f"\n  THE COIN TOSS: the alerts that came within {TIE} s of a slot's first one, each played alone (exit as set; 15-minute window, any colour). 'first' = as received.")
    for code, title, set_days, kinds_of in sets:
        coin(code, real_slots, set_days, kinds_of[0][1], lambda a, first: (a['at'] - first['at']).total_seconds() <= TIE, True)

    # ---- 3. the replica
    print("\n" + "=" * 150)
    print("3. S1: THE REPLICA ON 1-MINUTE CANDLES, all six days (the script's POP and BRK on the traded minutes of the helper's TWS candles)")
    closes = bk.regular_closes(folder)
    sims = replica(own, closes, set(days))
    for s in sims:
        # a POP's own real alert comes up to 61 s after its candle's close; on a 3-minute day that candle closes up to
        # two minutes after the signal's minute (two minutes of hindsight, counted clean; not by the strict rule).
        # A BRK fires inside its minute and has no real 1-minute alert of its own: by that minute's end
        mine = by_key.get((s['tk'], s['day']), ())
        if s['kind'] == 'brk':
            by = by_strict = s['sent'] + MIN
        else:
            by, by_strict = s['at'] + (90 if s['day'] < THREE_FROM else 240) * SEC, s['at'] + 90 * SEC
        s['clean'] = any(x['at'] <= by for x in mine)
        s['strict'] = any(saves(x) and x['at'] <= by_strict for x in mine)
        s['known'], s['why_file'] = True, ''
    sim_slots = _group([s for s in sims if in_marks(s)])
    pre = [s for s in sims if 240 <= minute_of(s['at']) < 570]
    n = collections.Counter((s['kind'], s['weak'], s['clean']) for s in pre)
    print(f"  04:00-09:30 New York, six days: {sum(v for k, v in n.items() if k[0] == 'pop')} POPs ({sum(v for k, v in n.items() if k[0] == 'pop' and not k[1])} yellow), "
          f"{sum(v for k, v in n.items() if k[0] == 'brk')} BRKs ({sum(v for k, v in n.items() if k[0] == 'brk' and not k[1])} purple); "
          f"clean (the stock already had a real alert: for a BRK by its minute's end, for a POP also this very candle's own alert, within 90 s on a 1-minute day, 4 minutes on a 3-minute day) "
          f"{sum(v for k, v in n.items() if k[2])}, look-ahead {sum(v for k, v in n.items() if not k[2])}")
    in_win = [s for s in sims if in_marks(s) and s['at'].hour in MARKS]
    no_pc = sum(1 for (tk, d), rows in own.items() if prior_close(closes, tk, d, [r for r in rows if r['t'].date() == d]) is None)
    print(f"  {no_pc} of the {len(own)} stock-days have no prior close on the candles' scale: their BRKs are all gray (the day's gain cannot be read)")
    print(f"  in the 15 minutes after the five marks: {len(in_win)} signals, {sum(s['clean'] for s in in_win)} clean, {sum(not s['clean'] for s in in_win)} look-ahead; "
          f"by the strict rule (an alert the helper saves candles for, a yellow POP on 11-30 and any POP from 12-01, at or before the signal's own minute: 90 s) {sum(s['strict'] for s in in_win)} clean")

    # calibration against R1
    print(f"\n  CALIBRATION against R1 ({', '.join(f'{d:%m-%d}' for d in r1_days)}): the replica's 1-minute POPs against the real 1-minute POP alerts")
    for d in r1_days:
        mine = [s for s in pre if s['day'] == d and s['kind'] == 'pop']
        theirs = [a for a in real if a['day'] == d and a['kind'] == 'pop' and 240 <= minute_of(a['at']) < 570]
        seen = [a for a in theirs if (a['tk'], d) in own]
        near = lambda a, pool: [s for s in pool if s['tk'] == a['tk'] and abs((s['at'] - a['at']).total_seconds()) <= 125]
        hit = [(a, near(a, mine)) for a in seen]
        found = [(a, m) for a, m in hit if m]
        colour = sum(1 for a, m in found if any(s['weak'] == a['weak'] for s in m))
        back = sum(1 for s in mine if near(s, theirs))
        print(f"    {d:%m-%d} 04:00-09:30: {len(theirs)} real POP alerts ({sum(not a['weak'] for a in theirs)} yellow), {len(seen)} on a stock with a file of that day; the replica has {len(found)} of those "
              f"at the same time (within 2 minutes), {colour} in the same colour; yellow ones: {sum(1 for a, m in found if not a['weak'])} of {sum(1 for a in seen if not a['weak'])}. "
              f"The replica sends {len(mine)} POPs ({sum(not s['weak'] for s in mine)} yellow): {back} with a real alert beside them, {len(mine) - back} with none")
    same = close = total = among = 0
    print("    slot by slot, the 15-minute window, any colour (the real first / the real first among stocks with a file / the replica's first):")
    for d in r1_days:
        for hour in MARKS + EXTRA:
            theirs = pick_from(real_slots, d, hour, 15, ('pop',), False, 0.0)
            seen = [a for a in theirs if (a['tk'], d) in own]
            mine = pick_from(sim_slots, d, hour, 15, ('pop',), False, 0.0)
            show = lambda xs: f"{xs[0]['tk']} {'gray' if xs[0]['weak'] else 'strong'} +{after(xs[0], hour)}" if xs else 'none'
            verdict = ''
            if hour in MARKS:
                total += 1
                if theirs and mine and theirs[0]['tk'] == mine[0]['tk']:
                    same += 1
                    gap = abs((theirs[0]['at'] - mine[0]['at']).total_seconds())
                    close += gap <= 125
                    verdict = f"the same stock, {gap / 60:.0f} min apart"
                elif seen and mine and seen[0]['tk'] == mine[0]['tk']:
                    verdict = 'the same as the real first with a file'
                else:
                    at_once = [s['tk'] for s in mine if s['at'] == mine[0]['at']] if mine else []
                    among += bool(theirs) and theirs[0]['tk'] in at_once
                    verdict = 'another stock' + (f": the real first is one of the replica's {len(at_once)} at once" if theirs and theirs[0]['tk'] in at_once else '')
            print(f"      {d:%m-%d} {hour + 10}:00{'*' if hour in EXTRA else ' '} real {show(theirs):<24} | with a file {show(seen):<24} | replica {show(mine):<24} {verdict}")
    print(f"    the replica's first 1-minute POP is the real first one's stock in {same} of {total} slots ({close} within 2 minutes); in {among} more the real first is among the replica's "
          f"POPs of the same instant (the replica has no delivery order: there it takes the first by the ticker's alphabet)")

    # the BRK replica against the one day of real BRKs (3-minute candles, the real alert's own)
    if brk_days:
        sims3 = [s for s in replica({k: v for k, v in own.items() if k[1] in brk_days}, closes, set(brk_days), 3) if s['kind'] == 'brk' and 240 <= minute_of(s['at']) < 570]
        theirs = [a for a in real if a['day'] in brk_days and a['kind'] == 'brk' and 240 <= minute_of(a['at']) < 570]
        seen = [a for a in theirs if (a['tk'], a['day']) in own]
        candle = lambda x: (x['tk'], prs.start_of(x['at'], 3))
        mine_at, seen_at = collections.defaultdict(list), {candle(a) for a in theirs}
        for s in sims3:
            mine_at[candle(s)].append(s)
        got = [a for a in seen if candle(a) in mine_at]
        print(f"\n    the BRK replica against the real BRKs of {', '.join(f'{d:%m-%d}' for d in brk_days)} (3-minute candles, 04:00-09:30): {len(theirs)} real ({sum(not a['weak'] for a in theirs)} purple), "
              f"{len(seen)} on a stock with a file; the replica has {len(got)} of those in the same candle ({sum(1 for a in got if any(s['weak'] == a['weak'] for s in mine_at[candle(a)]))} in the same colour) "
              f"and sends {len(sims3)} ({sum(not s['weak'] for s in sims3)} purple), {sum(1 for s in sims3 if candle(s) not in seen_at)} with no real one in their candle")

    s1_kinds = (('POP or BRK, whichever first', ('pop', 'brk')), ('POP only', ('pop',)), ('BRK only', ('brk',)))
    print("\n  S1 TOTALS, every signal (clean and look-ahead together: the look-ahead ones are buys of stocks known to alert later)")
    table('S1 all', sim_slots, days, s1_kinds, handling=HANDLING[:1] + HANDLING[2:3])
    print("\n  S1 TOTALS BY WHAT THE SLOT'S TRADE WAS: the slots of the run above (any stock may be first), their trades split by the bought signal's mark")
    for window in WINDOWS:
        print(f"    the window {window} minutes; a cell: {CELL_HEAD.strip()}")
        print(f"    {'the signal':<48}{'':<12}" + '   '.join(f"{c[0]:<28}" for c in COLS))
        for kname, kinds in s1_kinds:
            for strong in (False, True):
                for floor in (0.0, FLOOR):
                    runs = {e: run(sim_slots, days, window, kinds, strong, floor, e, 'skip', 'skip') for e in ('plan', 'open')}
                    label = f"{kname}, {'strong' if strong else 'any colour'}" + (', $0.50+' if floor else '')
                    for mark, test in (('clean', lambda r: r['pick']['clean']), ('look-ahead', lambda r: not r['pick']['clean'])):
                        print(f"    {label:<48}{mark:<12}" + '   '.join(cell(results(runs[e], ekw, pess, only=test)) for _, e, ekw, pess in COLS))
    print("\n  S1 TOTALS, CLEAN SIGNALS ONLY: the first signal of the slot among the stocks that already had a real alert (what could have been traded with no hindsight;")
    print("  such a stock is not at its first alert of the day, except where the real alert is this very candle's)")
    table('S1 clean', sim_slots, days, s1_kinds, handling=HANDLING[:1] + HANDLING[2:3], split=lambda a: a['clean'])
    print("\n  S1, CLEAN BY THE STRICT RULE only (the stock's candles were already being saved: a yellow POP by then on 11-30, any POP from 12-01; no two minutes of hindsight on a 3-minute day):")
    table('S1 strict', sim_slots, days, s1_kinds, handling=HANDLING[:1], floors=(0.0,), split=lambda a: a['strict'])

    print("\n  S1, the slots one by one: any colour, whichever first, the 15-minute window, the slot skipped on a repeat (C = clean, L = look-ahead; * = 19:00, in no total)")
    ra, rb = (run(sim_slots, days, 15, ('pop', 'brk'), False, 0.0, e, 'skip', 'skip') for e in ('plan', 'open'))
    for x, y in zip(ra, rb):
        head = f"    {x['day']:%m-%d} {x['hour'] + 10}:00{'*' if x['hour'] in EXTRA else ' '}"
        if not x['cands']:
            print(f"{head} no signal")
            continue
        first, cols = x['cands'][0], []
        ties = sum(1 for a in x['cands'] if a['at'] == first['at'])
        for label, r in (('(a)', x), ('(b)', y)):
            if r['fill'] is None:
                cols.append(f"{label} {r['why']}")
            else:
                t = settle(r['pick'], r['fill'], AS_SET, False)
                cols.append(f"{label} {clock(r['pick']['one'][r['fill'][0]]['t'])} at {r['fill'][1]:.4g}: {t['pct']:+.1f}% {t['net']:+.2f}$ {ENDS[t['how']]}")
        print(f"{head} {'C' if first['clean'] else 'L'} {name(first):<28} {after(first, x['hour']):>6}{f' ({ties} at once)' if ties > 1 else '':<13} | " + ' | '.join(cols))

    print("\n  S1, THE COIN TOSS: the replica's signals of the same instant as a slot's first one, each played alone (exit as set; any colour, whichever first, 15 minutes)")
    coin('S1', sim_slots, days, ('pop', 'brk'), lambda a, first: a['at'] == first['at'], False)

    # ---- 4. the plan, for comparison
    print("\n" + "=" * 150)
    print("4. FOR COMPARISON, the plan as the helper runs it (pop_real_scan.py: the real yellow POPs of its journal that pass today's rules, the first five fills a day, 04:00-16:00)")
    alerts, seen = [], set()
    for f in sorted(glob.glob(os.path.join(args.logs, '*.jsonl'))):
        for line in open(f):
            try:
                e = json.loads(line)
            except ValueError:
                continue
            if e.get('type') != 'auto_decision' or e.get('stage', 'pop') == 'back' or not e.get('alert_at') or e.get('alert_id') in seen:
                continue
            seen.add(e.get('alert_id'))
            sent = prs.when(e['alert_at'])
            if sent.date() not in days:
                continue
            alerts.append(dict(tk=e['ticker'], sent=sent.replace(second=0, microsecond=0), day=sent.date(), price=e.get('price') or 0, ran=e.get('ran_pct'), on_list=bool(e.get('on_list')),
                               list_rv=e.get('list_rvol1'), high=e.get('pop_high'), reason=e.get('reason'), spread=e.get('spread_pct')))
    usable = []
    for a in alerts:
        rows = data.get((a['tk'], a['day']))
        if not rows:
            continue
        one = [r for r in rows if r['t'].date() == a['day']]
        if a['high'] is None:                                        # before script v56: the candle's high off the candles
            width = 3 if a['day'] >= THREE_FROM else 1
            a['high'] = max((r['h'] for r in one if a['sent'] - datetime.timedelta(minutes=width) <= r['t'] < a['sent']), default=None)
        k0 = next((k for k, r in enumerate(one) if r['t'] >= a['sent']), None)
        if a['high'] is None or k0 is None:
            continue
        a.update(rows=rows, one=one, k0=k0, bands={})
        usable.append(a)
    base = [a for a in usable if prs.by_todays_rules(a)]
    print(f"  {len(alerts)} yellow POPs heard on the six days, {len(usable)} with candles, {len(base)} pass today's rules")
    print(f"  {'':<70}{'n':>3} {'win':>4} {'net':>7} {'-best2':>7}   " + ' '.join(f'{d:%m-%d}' for d in days) + f"   | {r3_days[0]:%m-%d} to {r3_days[-1]:%m-%d}   | filled before 09:30 NY")
    for label, ekw in (("the band on 3-minute candles (pop_real_scan's 'as set')", dict(AS_SET, tf=3)), ('the band on 2-minute candles (the helper today)', AS_SET), ('plain: all at +20%, stop -10%', PLAIN)):
        for pess in (False, True):
            prs.PESS = pess
            trs = prs.trades(base, prs.BASE_BUY, ekw, 5)
            prs.PESS = False
            nets = sorted((t['net'] for t in trs), reverse=True)
            early = [t for t in trs if minute_of(t['a']['one'][t['j']]['t']) < 570]
            print(f"  {label + (', HARD count' if pess else ''):<70}{len(trs):>3} {100 * sum(x > 0 for x in nets) / len(nets):>3.0f}% {sum(nets):>+6.0f}$ {sum(nets[2:]):>+6.0f}$   "
                  + ' '.join(f"{sum(t['net'] for t in trs if t['a']['day'] == d):>+5.0f}" for d in days)
                  + f"   | {sum(t['net'] for t in trs if t['a']['day'] >= THREE_FROM):>+6.0f}$ ({sum(1 for t in trs if t['a']['day'] >= THREE_FROM)})   | {sum(t['net'] for t in early):>+6.0f}$ ({len(early)})")
    print("\n  beside it, the first alert of the hour on the same days: the REAL alerts (R1's two days and R3's four in one row), the slot skipped on no candles or a repeat, exit as set")
    for window in WINDOWS:
        for strong in (False, True):
            for label, entry, ekw, pess in COLS[:1] + COLS[2:4]:
                trs = [t for set_days, kinds in ((r1_days, ('pop',)), (r3_days, ('pop', 'brk')))
                       for t in results(run(real_slots, set_days, window, kinds, strong, 0.0, entry, 'skip', 'skip'), ekw, pess)]
                nets = sorted((t['net'] for t in trs), reverse=True)
                name_ = f"{window} min, {'strong' if strong else 'any colour'}, {label}"
                print(f"  {name_:<70}{len(trs):>3} {100 * sum(x > 0 for x in nets) / len(nets) if nets else 0:>3.0f}% {sum(nets):>+6.0f}$ {sum(nets[2:]):>+6.0f}$   "
                      + ' '.join(f"{sum(t['net'] for t in trs if t['rec']['day'] == d):>+5.0f}" for d in days)
                      + f"   | {sum(t['net'] for t in trs if t['rec']['day'] >= THREE_FROM):>+6.0f}$ ({sum(1 for t in trs if t['rec']['day'] >= THREE_FROM)})")


def _group(alerts):
    out = collections.defaultdict(list)
    for a in alerts:
        out[(a['day'], a['at'].hour)].append(a)
    return out


if __name__ == '__main__':
    main()
