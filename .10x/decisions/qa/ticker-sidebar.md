# QA — ticker-sidebar
`npm test`: 161 pass, 3 skipped, 0 fail. New: compact width ≤110px, hover title = name, name visually hidden (1px), "All" visible, × hidden; × removal test widens the sidebar (stored 280px) and checks names return.
Screenshots: 1910px history (no blank strip, ticker rail), 390px mobile unchanged. Not checked: dark theme, real data, trusts without tickers.
Sort: test asserts sidebar order matches the shown ticker/name order.
