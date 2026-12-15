ATB backtest tools (Node 18+)
Put this folder next to your CTB repo copy, then:
  ATB_DIR=/path/to/cyrpto-trading-bangla-main/atb node cli.js --exchange BINANCE --days 14 --symbols 20
Outputs atb-backtest-trades.csv and atb-backtest-result.json.
Tests (synthetic data): ATB_DIR is hard-coded in test.js; edit the path, then: node test.js && node test2.js
