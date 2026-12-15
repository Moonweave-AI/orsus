# 独立数学实现验证

[English](README.md) | 中文

`verify_math_oracles.py` 用独立的高精度实现交叉检查 `@moonweaveai/orsus-experimental-memory-math`。验证代码直接依据 `Agent_Memory_Complete_System_2026-12-09.md`、Rust `fsrs` 5.2.0 的 `model.rs` 和 `inference.rs`，以及固定版本的 `open-spaced-repetition/srs-benchmark` 中的 `models/fsrs_v7.py` 编写。

## 固定版本的上游参考

- **FSRS-6**：Rust 包 `fsrs` `5.2.0`，归档 SHA-256 为 `cab5f80c16d1d07e492a6828478ecb9f379f142ba6f19fa3b7955edd180ddc2e`。
- **FSRS-7**：`open-spaced-repetition/srs-benchmark` 的 `models/fsrs_v7.py`，提交 `b4b02549fdf21afcbeb5f4098f6c3623c46ca5d2`，文件 SHA-256 为 `b23580c530c169b11b4e41431cfa5de4374f3376fab20d5b556f60e37782032e`。

- **RRF** 对各参与列表分别计算一项倒数排名并求和。[Cormack、Clarke 和 Büttcher](https://cormack.uwaterloo.ca/cormack/cormacksigir09-rrf.pdf)
- **个性化 PageRank** 归一化每个节点的出边权重，并将种子分布用于没有出边的节点。[Gleich，第 3.1 节](https://arxiv.org/pdf/1407.5107)

## 浮点容差

| 公式类别 | 容差 | 依据 |
|---|---:|---|
| 闭式代数公式（IEEE-754 f64 对比 50 位 Decimal） | `1e-12` | 直接比较 f64 超越和算术运算与 50 位 Decimal 结果 |
| FSRS-6 和 FSRS-7 的多步递推 | `1e-11` | 连续使用指数和幂，稳定性最多约 30 天，误差随之放大 |
| 授权子图 PPR 迭代（`toleranceL1 = 1e-13`）对比 50 位高斯消元 `(1-α)(I-αP^T)^(-1)v_q` | `1e-10` | 幂迭代停止时的残差界 |
| BOCPD 对数空间后验（Lanczos `logGamma` 对比 `math.lgamma`） | `1e-10` | 20 步的 Lanczos 近似与对数求和指数归一化 |
| FSRS-7 二分求根的保留率残差 `\|R(Δ*) - ρ\|` | `1e-9` | 默认 `toleranceRetention = 1e-10` |
| FSRS-7 二分求解间隔 `\|Δ*_TS - Δ*_Decimal\|` | `1e-6` | 默认 `toleranceDays = 1e-7` |
| 规范中保留六位小数的数值示例（第 6.3、8.7 和 24.4 节） | `1e-6` | 规范表格的舍入精度 |
| Orsus Memory v2 公式（WritePolicy 显著性、MemR3 证据缺口覆盖和 `Stop_k`、按去重键的多层 RRF、按时间排序的状态更替） | `1e-12`（离散判断、状态和错误码必须一致） | 与独立 50 位 Decimal 运算及第 24.3 章的双时态记录交叉验证 |

[PageRank 单元测试](../../packages/experimental/memory-math/tests/retrieval.spec.ts)使用可表示的最小和最大正有限权重及单位权重，将双节点图的结果与解析平稳分布比较。求解器在求和前缩放各节点的出边权重，并重新归一化处于输入容差内的种子向量。

## 用法

```sh
python3 memory-system/oracles/verify_math_oracles.py
```

机器可读结果写入 `memory-system/oracles/oracle_report.json`。存在任何差异时，进程返回非零退出码。
