// Finviz + TradingView quick-link pair. Lives in common/ because the
// Momentum, Swing, and Continuation tables all render the same two icons in
// their leftmost column. Accepts an optional explicit finvizUrl (the
// enriched payload supplies one with the auth params already wired); falls
// back to the public quote URL for tickers we don't have a row for (e.g.
// a Continuation entry whose ticker dropped off the live screens).

import { Space } from 'antd';
import { tvChartUrl } from '../../api/tvSymbols';
import { useSelectionOptional } from '../../context/SelectionContext';

interface Props {
  ticker: string;
  finvizUrl?: string;
}

export function TickerLinks({ ticker, finvizUrl }: Props) {
  const fv = finvizUrl ?? `https://elite.finviz.com/quote?t=${encodeURIComponent(ticker)}&ty=c&p=h&b=1`;
  const tv = tvChartUrl(ticker);
  // A click on either icon also selects the ticker on the page (2026-12-11, the operator: "clicking
  // to any ticker related thing makes it tradable"): the link opens as before, the row's own click
  // (which may do more than select: a 📐 card opens and closes) still does not see it.
  const selection = useSelectionOptional();
  return (
    <Space size={4} onClick={(e) => { e.stopPropagation(); selection?.setSelected(ticker); }}>
      <a href={fv} target="_blank" rel="noreferrer" className="screener-link-btn">
        <img src="/finviz-icon.png" alt="Finviz" />
      </a>
      <a href={tv} target="_blank" rel="noreferrer" className="screener-link-btn">
        <img src="/tradingview-icon.png" alt="TradingView" />
      </a>
    </Space>
  );
}
