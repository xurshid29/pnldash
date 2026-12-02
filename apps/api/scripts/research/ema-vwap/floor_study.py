"""The price floor (auto.minPrice, $0.50) for both 3-minute channels, before and after an estimate of IB's commission.

The operator, 2026-12-02: "and, what about floor $0.5?" The POPs as pop_waiting_study.py runs them (15 waiting) and
the BKs as bk_close_study.py builds them (green POP, close > basis, the POP's exit, five a range), with the floor at
several prices; then every trade by its price with no floor.

Commission, an estimate (IBKR Pro Fixed, assumed): $0.005 a share, at least $1.00 an order, at most 1% of the order's
value; the buy and one sell, or two sells when the quarter take-profit filled. $400 a trade: at $0.20 that is 2,000
shares, $4.00 an order at the 1% cap; at $2.00, 200 shares, $1.00 an order.

Usage: python3 -I -B floor_study.py <the helper's candles folder>
"""
import os
import statistics
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'vwap-setup'))
import bk_close_study as bk  # noqa: E402
import pop_tf_study as pt  # noqa: E402
import pop_waiting_study as pw  # noqa: E402
from bk_tf_study import load  # noqa: E402

FLOORS = (0.0, 0.1, 0.2, 0.3, 0.5, 0.75, 1.0)


def order_fee(qty, px):
    return min(max(1.0, 0.005 * qty), 0.01 * qty * px)


def net(t):
    """The trade's result after the commission estimate, % of what it cost."""
    E = t['E'] if 'E' in t else t['fill'][1]
    qty = max(1, int(400 / E))
    sells = 2 if t['how'] in ('stop at the entry', 'trailing stop') or t.get('quarter') else 1
    exit_px = E * (1 + t['pct'] / 100)
    fees = order_fee(qty, E) + (order_fee(qty // 4, E * 1.1) + order_fee(qty - qty // 4, exit_px) if sells == 2 else order_fee(qty, exit_px))
    return t['pct'] - 100 * fees / (qty * E)


def main():
    folder = sys.argv[1]
    data, closes = load(folder), bk.regular_closes(folder)
    days = sorted({d for _, d in data})
    base = dict(len=15, up=10.0, tol=0.0, wait=20)

    def row(label, trs):
        if not trs:
            return f'  {label:<26}{0:>4}'
        g = [t['pct'] for t in trs]
        n = sorted((net(t) for t in trs), reverse=True)
        return (f'  {label:<26}{len(g):>4} {100 * sum(x > 0 for x in g) / len(g):>4.0f}% {sum(4 * x for x in g):>+6.0f}$ '
                f'{100 * sum(x > 0 for x in n) / len(n):>8.0f}% {sum(4 * x for x in n):>+6.0f}$ {sum(4 * x for x in n[2:]):>+8.0f}$')

    def run(floor):
        pt.MIN_PRICE, bk.MIN_PRICE = floor, floor
        pops = pw.run(pw.pops(data, 3, base), 15)[0]
        for t in pops:
            t['E'] = t['fill'][1]
        bks = bk.trades(bk.candidates(data, closes, 3, base, True), 'close', 'pop', several=True)
        return pops, bks

    print(f'{len(data)} stock-days, {days[0]} → {days[-1]}; 3m; $400 a trade')
    head = f"  {'':<26}{'n':>4} {'win':>5} {'gross':>7} {'win net':>9} {'net':>7} {'net, no best 2':>15}"
    results = {}
    for name, idx in (('POP', 0), ('BK', 1), ('both', None)):
        print(f'\n{name}: the floor')
        print(head)
        for f in FLOORS:
            if f not in results:
                results[f] = run(f)
            p, b = results[f]
            trs = p if idx == 0 else b if idx == 1 else p + b
            print(row(f'${f:.2f}' + ('  (as set)' if f == 0.5 else ''), trs))
    p, b = results[0.0]
    print('\nevery trade by its price, no floor')
    print(head)
    for lo, hi in ((0, 0.2), (0.2, 0.5), (0.5, 1), (1, 2), (2, 5), (5, 1e9)):
        for name, trs in (('POP', p), ('BK', b)):
            sub = [t for t in trs if lo <= t['E'] < hi]
            print(row(f"{name} ${lo:g}–{hi if hi < 1e9 else '…'}", sub))


if __name__ == '__main__':
    main()
