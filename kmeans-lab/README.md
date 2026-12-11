# Happy Git 球面 K-Means 优化实验台 (`kmeans-lab`)

面向大数据机器学习课程实验的独立优化与可视化平台，基于 Happy Git 原有 Hadoop MapReduce 球面 K-Means（`spherical-kmeans-mr-1`）设计，在同一界面内完成算法对比、迭代回放、消融实验与 K 值扫描。

## 快速启动

从仓库根目录或任意目录运行：

```powershell
python "e:\happy git\kmeans-lab\run.py" --host 127.0.0.1 --port 8765
```

浏览器访问：<http://127.0.0.1:8765>

运行全部后端单元测试：

```powershell
python -m unittest discover -s "e:\happy git\kmeans-lab\tests" -v
```

## 内置双情景

1. **球面流形基准（`spherical_benchmark`，默认）**：在正象限单位球面上生成可调样本数、维度、真实领域数、簇不均衡度与聚集紧密度的合成开发者画像，具备真实标签，可同时评估平均余弦、余弦轮廓系数、ARI、NMI、点积剪枝率与 Shuffle 压缩率。
2. **Happy Git 真实画像（`happygit_real`）**：直接读取双主机 YARN 导出的 97 条非空 8192 维真实开发者稀疏画像与冻结词表，在真实高维稀疏数据上验证同样四项优化。

## 四项核心优化（相对 `spherical-kmeans-mr-1`）

1. **贪心球面 K-Means++ 初始化**：替代确定性哈希抽样，按球面弦距离平方 $D^2(x)=2(1-\max_c x\cdot c)$ 采样多候选并选择全局目标增益最大者，自动规避孤立离群点并覆盖长尾小簇。
2. **空簇最远离群点重播种**：替代静态 `retain_previous_vector`，当出现成员归零的死中心时，自动将与当前归属中心最远的样本重分配以消除空簇。
3. **球面 Elkan 三角不等式剪枝**：利用单位球面弦距离 $d(x,\mu)=\sqrt{2(1-x\cdot\mu)}$ 满足度量三角不等式的性质维护上下界，在保证每轮分配结果与暴力全量严格等价的前提下大幅跳过无效点积。
4. **MapReduce Combiner 局部聚合**：按分区在 Mapper 端先聚合簇部分和与局部计数再发往 Reducer，显著压缩跨节点 Shuffle 记录数与通信流量。

## 目录结构

- `run.py`：一键启动入口（同时托管 API 与静态前端）
- `backend/datasets.py`：双情景数据加载与球面流形生成器
- `backend/algorithms.py`：基线与四项优化球面 K-Means 引擎（含 Elkan 剪枝与 Combiner 模拟）
- `backend/metrics.py`：球面目标、轮廓系数、ARI/NMI、均衡熵、多轮稳定性统计与居中球面 PCA 2D/3D 投影
- `backend/app.py`：FastAPI 接口（`/api/health`、`/api/scenarios`、`/api/compare`、`/api/ablation`、`/api/stability`、`/api/k-sweep`）与前端托管
- `frontend/`：并排 3D 球面 / 2D 平面观测台、迭代回放、指标对照表与四类诊断面板
- `tests/test_kmeans_lab.py`：23 项单元测试（含 Elkan 逐轮严格等价性与多轮稳定性验证）
