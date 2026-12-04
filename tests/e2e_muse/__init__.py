"""4-Tier Opaque-Box Meta Muse Alignment E2E Test Suite for xiaotao-chat.

Packages:
- harness: PreviewServer, DelayedSSEServer, synthetic media fixtures, ROI pixel-diff,
  design craft auditors, and clean UI interaction helpers.
- tier1_features: 25 core feature verification tests (M1_01 - M1_25).
- tier2_boundaries: 25 boundary, craft, resilience & safety tests (M2_01 - M2_25).
- tier3_combinations: 8 multi-feature interaction combination tests (M3_01 - M3_08).
- tier4_scenarios: 6 full end-to-end user journey tests (M4_01 - M4_06).
- run_muse_e2e: CLI orchestrator supporting parallel spawn workers and JSON reporting.
"""
