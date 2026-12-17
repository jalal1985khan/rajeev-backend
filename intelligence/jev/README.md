# Joint expected value research

Replay and shadow reports are paper-only. Live sessions share the ranking calculation and never read reports. No schema change is needed.

## Experimental real bets

V32_JEV_LIVE defaults off and is separate from V32_JEV_SHADOW. Only the value 1 exposes the live option. Restart the backend after changing its environment. Disabling blocks future approvals but cannot cancel existing orders. The synthetic benchmark showed losses.

Updated clients require Auto-click, History-based targeting, Smart 11-streak off and an explicit exchange fee. In Monitor settings select With JEV and save. The account preference autoClickModel defaults to standard (Without JEV). Selecting jev applies to new Auto-click sessions only. Confirm real bets separately at session start. The start-positions endpoint requires positions set to jev, confirmJev true and positionProtocol 1. Android arming remains separate.

Each decision ranks complete Back/Lay quotes against skipping and chooses only a positive estimated joint return. With no attributed results the model uses its prior alone. Auto mode uses ₹100 per leg, fixed mode uses the configured whole-rupee stake of at least ₹100. Up to four legs share one cap including Lay liability. Normal session gates, quote expiry, round claims and receipt review still apply. A partial fill can lose money.

## Replay

From the monitor root with the backend checked out as backend/

    node backend/intelligence/jev/demo.js
    node backend/intelligence/jev/benchmark.js
    node backend/intelligence/jev/demo.js /path/to/private-fixture.json --details
    node --test --test-concurrency=1 tests/jev.test.js tests/postgres-demo.js

The CLI takes a JSON object with numeric fee (percentage, explicitly zero if none), cap (rupees), optional stake (whole rupees, default 100), optional settings and positions for the baseline, and rows. Use a single device's chronological round payloads, at most 10,000. Keep private data outside Git. Example row shape

    {"t":30000,"round":"sample1","n":11,"quote":{"round":"sample1","t":20000,"remaining":10,
      "back":{"8":12,"9":5.95,"10":3.2,"11":2.08},"lay":{"8":13.5,"9":6.5,"10":3.6,"11":2.25}}}

Timestamps are milliseconds. Training uses the first 80% with at least five earlier results. The remaining rounds are evaluated chronologically with up to 1,000 prior rows, excluding gaps and ambiguous IDs. Full-history duplicate screening is a retrospective data quality filter. Only complete markets quoted after the previous result and before the current result with 6–25 seconds remaining are scored. Exclusions appear in the report. No odds are imputed. Replay runs decidePlay at fixed paper stakes with a fresh synthetic bankroll per quote. It compares selection, not session progression or fill rates.

## Calculation

The prior is the project's exact fair-game distribution with a fixed weight of 100 results. Each probability is (count + 100 × prior) / (sample + 100). This smoothing assumption needs calibration. For each of the four mutually exclusive winners, the existing settlement logic nets all legs and charges commission once on positive market profit. Sum each winner's probability times its net return. Select the highest positive estimate across 32 Back-led plans and 14 Lay-only plans, subject to the per-round reserve cap. Prefer lower reserve on ties and skip at zero. The stress result reports the worst loss across all fill subsets. Bit i in worstMask corresponds to leg i in the reported order.

Reports assume complete fills and no latency or slippage. They include exposure, net, ROI on reserved amounts, peak-to-trough drawdown, top-pick accuracy and multiclass Brier score (lower is better). Candidate selection can amplify probability errors. Compare with the unadjusted fair prior. A positive estimate is not evidence of positive realized returns.

## Optional shadow diagnostics

Off by default. Set V32_JEV_SHADOW=1 in a demo backend process to enable. Observe ordinary execution traffic only. Do not submit an execution request just to obtain a report. Authenticated GET /v1/history/jev?deviceId=<uuid> reads the current account's in-memory report. Disable by removing the flag and restarting.

After the decision response finishes, the first eligible observation per market is sampled. Quotes, probabilities, baseline decision, paper legs, conditional outcomes and loss stress are retained. The baseline uses the actual decision sizes. Shadow uses the configured fixed stake or ₹100 per leg in auto mode. Compare the normalized offline replay for equal unit sizes. A skip at the first observation may precede a later live order. This report is not a receipt ledger. Settlement requires a later poll with an unambiguous matching quoted result. Missing results remain pending. A single busy worker drops competing samples. The report exposes dropped count and most recent evaluation error. Up to 64 account/device streams and 100 records per stream are retained per process. Restart clears them. No secrets or account IDs are sent to the scoring worker. Compute latency excludes queueing, network, database and execution.
