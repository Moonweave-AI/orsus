# TMP420_SPI

Part Number: TMP420_SPI
Base Address: 0x40013000

<!-- page: 4 -->
## Pinout

| Pin | Name | Direction | Description |
|---|---|---|---|
| 1 | VDD | power | Positive supply voltage |
| 2 | GND | ground | Ground reference |
| 3 | SPI_SCK | in | Serial peripheral interface clock |
| 4 | SPI_MOSI | in | Serial data input |
| 5 | SPI_MISO | out | Serial data output |
| 6 | CS_N | in | Active-low chip select |
| 7 | IRQ_N | out | Open-drain interrupt output |
| 8 | NRST | in | Active-low hardware reset |

<!-- page: 7 -->
## Absolute Maximum Ratings

| Parameter | Symbol | Min | Typ | Max | Unit | Conditions |
|---|---|---|---|---|---|---|
| Supply voltage | VDD_ABS | -0.3 | - | 4.0 | V | Referenced to GND |
| Junction temperature | TJ_ABS | -40 | - | 150 | °C | Storage or operating |

## Recommended Operating Conditions

| Parameter | Symbol | Min | Typ | Max | Unit | Conditions |
|---|---|---|---|---|---|---|
| Supply voltage | VDD | 1.8 | 3.3 | 3.6 | V | Normal operation |
| Ambient temperature | TA | -40 | 25 | 125 | °C | Free air |

<!-- page: 9 -->
## SPI Timing Characteristics

| Parameter | Symbol | Min | Typ | Max | Unit | Conditions |
|---|---|---|---|---|---|---|
| SPI data setup time | tSU | 5.0 | - | - | ns | Prior to rising SPI_SCK |
| SPI data hold time | tH | 2.5 | - | - | ns | After rising SPI_SCK |
| Clock-to-MISO propagation delay | tPD | - | 8.0 | 12.0 | ns | CL = 15 pF |

<!-- page: 12 -->
### Register: CTRL (Offset: 0x00, Width: 32, Reset: 0x00000001) — Primary control register

| Bits | Field | Access | Reset | Description |
|---|---|---|---|---|
| 0 | EN | RW | 1 | Enable temperature conversion engine |
| 3:1 | MODE | RW | 0 | Conversion mode selector |
| 11:8 | CLK_DIV | RW | 0 | SPI clock prescaler divider |
| 15 | IRQ_EN | RW | 0 | Enable interrupt assertion on data ready |

<!-- page: 15 -->
### Register: STATUS (Offset: 0x04, Width: 32, Reset: 0x00000000) — Conversion status register

| Bits | Field | Access | Reset | Description |
|---|---|---|---|---|
| 0 | BUSY | RO | 0 | Conversion in progress |
| 1 | DRDY | RO | 0 | New temperature sample ready |
| 3:2 | FAULT | W1C | 0 | Sensor fault flags |
