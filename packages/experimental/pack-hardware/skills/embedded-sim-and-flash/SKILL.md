---
name: embedded-sim-and-flash
description: Build and test embedded firmware and RTL on virtual targets (QEMU, Renode, Verilator, Icarus Verilog, ngspice, Xyce) routinely, and escalate any physical device flashing over USB, serial, or JTAG through hardware-flash per-Session approval. Use when compiling, simulating, or deploying firmware to microcontrollers or FPGAs.
---

# Virtual simulation and gated physical flashing

1. Default to virtual targets for all iterative development and verification:
   - Firmware: `west build` + QEMU (`qemu-system-arm`, `qemu-system-riscv32`) or Renode (`renode`)
   - RTL and synthesis: Verilator, Icarus Verilog (`iverilog`/`vvp`), Yosys
   - Analog circuits: ngspice, Xyce
   - PCB checks: `kicad-cli`
   All virtual commands are classified as routine (`write-domain`) and require no hardware-flash approval.
2. Before requesting a physical flash, verify the firmware image builds cleanly and passes virtual simulation tests, and confirm the target board, probe interface (SWD/JTAG/USB/DFU/serial), and image checksum.
3. Physical programming commands (`openocd`, `esptool`, `dfu-util`, `stm32flash`, `west flash`, `pio run -t upload`, `nrfjprog`, `pyocd`, `st-flash`, `avrdude`, `probe-rs flash`, `hardware_flash`) are classified as `hardware-flash` and require explicit per-Session human approval through `ctx.autonomy`.
4. Never chain a physical flash command onto a routine virtual build command without separating the flash step for clear human review.
