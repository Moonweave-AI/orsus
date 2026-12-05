---
name: waveform-triage
description: Inspect VCD, SPICE raw, and FST simulation waveforms to list hierarchical signals, locate transitions around timestamps or assertion failures, measure setup/hold margins, propagation delays, and frequencies, and export WaveDrom diagrams for render. Use when debugging RTL, HDL testbenches, or analog circuit simulations.
---

# Waveform triage

1. Open the simulation trace (`waveform_open`) from the VCD, SPICE `.raw`, or FST file produced by Verilator, Icarus Verilog, ngspice, or Xyce.
2. List signals (`waveform_list_signals`) with a scope filter to confirm exact hierarchical signal paths and bit widths before querying timings.
3. When an assertion or monitor tripped, run `waveform_find_transitions` with `assertionSignal` and `windowPs` to inspect every transition immediately preceding and following the failure.
4. For synchronous interfaces, run `waveform_measure_setup_hold` with the active `clockEdge`, `requiredSetupPs`, and `requiredHoldPs`. Report every check with negative setup or hold margin alongside its exact clock timestamp and data transition timestamp.
5. Use `waveform_measure_delay` for combinational or clock-to-Q propagation delays and `waveform_measure_frequency` for clock/PLL frequency verification.
6. Export the fault window with `waveform_export_wavedrom` and pass the JSON to `render` (`kind: wavedrom`) so visual timing evidence accompanies the root-cause report.
