import { createObservatory } from "./observatory.js";
import { CLUSTER_COLORS } from "./viewport.js";

const DEFAULTS = Object.freeze({
  scenario: "spherical_benchmark",
  k: 6,
  partitions: 8,
  maxIterations: 20,
  tolerance: 1e-5,
  seed: 20261103,
  nSamples: 900,
  dimension: 128,
  trueK: 6,
  imbalance: 0.65,
  concentration: 18,
  trials: 8,
  kMin: 2,
  kMax: 10,
  optimizations: Object.freeze({
    kmeansPlusPlus: true,
    reseedEmpty: true,
    elkanPruning: true,
    combinerAggregation: true,
  }),
});

const PRESET_CONFIGS = {
  default: DEFAULTS,
  skewed: Object.freeze({
    ...DEFAULTS,
    scenario: "spherical_benchmark",
    k: 8,
    trueK: 8,
    nSamples: 1200,
    dimension: 160,
    imbalance: 0.85,
    concentration: 16,
    partitions: 8,
    seed: 20261105,
    optimizations: DEFAULTS.optimizations,
  }),
  real: Object.freeze({
    ...DEFAULTS,
    scenario: "happygit_real",
    k: 6,
    partitions: 4,
    seed: 20261108,
    optimizations: DEFAULTS.optimizations,
  }),
};

function detectPreset(cfg) {
  for (const [name, preset] of Object.entries(PRESET_CONFIGS)) {
    if (name === "real") {
      if (
        cfg.scenario === "happygit_real" &&
        cfg.k === preset.k &&
        cfg.partitions === preset.partitions &&
        cfg.maxIterations === preset.maxIterations &&
        cfg.tolerance === preset.tolerance &&
        cfg.seed === preset.seed &&
        cfg.trials === preset.trials &&
        cfg.kMin === preset.kMin &&
        cfg.kMax === preset.kMax &&
        Object.keys(DEFAULTS.optimizations).every((k) => cfg.optimizations[k] === preset.optimizations[k])
      ) {
        return name;
      }
    } else if (configsEqual(cfg, preset)) {
      return name;
    }
  }
  return null;
}

const PRESET_LABELS = {
  default: "标准六领域基准",
  skewed: "极端长尾压力场景",
  real: "Happy Git 8192 维实测",
};

function cloneConfig(cfg) {
  return {
    ...cfg,
    optimizations: { ...cfg.optimizations },
  };
}

const state = {
  page: "observatory",
  scenario: DEFAULTS.scenario,
  appliedConfig: cloneConfig(DEFAULTS),
  activePreset: "default",
  compareData: null,
  ablationData: null,
  stabilityData: null,
  sweepData: null,
  scenariosMeta: {},
};

const els = {
  observatoryView: document.getElementById("observatoryView"),
  configView: document.getElementById("configView"),
  observatoryHeading: document.getElementById("observatoryHeading"),
  configPageTitle: document.getElementById("configPageTitle"),
  configForm: document.getElementById("configForm"),
  toggleConfigBtn: document.getElementById("toggleConfigBtn"),
  toggleConfigLabel: document.getElementById("toggleConfigLabel"),
  configDirtyDot: document.getElementById("configDirtyDot"),
  openConfigFromStripBtn: document.getElementById("openConfigFromStripBtn"),
  activeConfigChips: document.getElementById("activeConfigChips"),
  stripDraftBadge: document.getElementById("stripDraftBadge"),
  configScenarioBadge: document.getElementById("configScenarioBadge"),
  presetStatusNote: document.getElementById("presetStatusNote"),
  configDirtyStatus: document.getElementById("configDirtyStatus"),
  realScenarioNotice: document.getElementById("realScenarioNotice"),
  benchmarkFieldsBody: document.getElementById("benchmarkFieldsBody"),
  resetDefaultsBtn: document.getElementById("resetDefaultsBtn"),
  discardConfigBtn: document.getElementById("discardConfigBtn"),
  enableAllOptsBtn: document.getElementById("enableAllOptsBtn"),
  disableAllOptsBtn: document.getElementById("disableAllOptsBtn"),
  tolChips: [...document.querySelectorAll(".chip-btn[data-tol]")],
  hintKRange: document.getElementById("hintKRange"),
  errorTolerance: document.getElementById("errorTolerance"),
  errorSeed: document.getElementById("errorSeed"),
  errorKRange: document.getElementById("errorKRange"),
  srAnnouncer: document.getElementById("srAnnouncer"),
  stabilityDesc: document.getElementById("stabilityDesc"),
  stabilityChartTitle: document.getElementById("stabilityChartTitle"),
  sweepDesc: document.getElementById("sweepDesc"),
  scenarioBtns: [...document.querySelectorAll(".seg-btn[data-scenario]")],
  presetBtns: [...document.querySelectorAll(".preset-btn[data-preset]")],
  tabBtns: [...document.querySelectorAll(".tab-btn[data-tab]")],
  tabPanels: [...document.querySelectorAll(".tab-panel")],
  runCompareBtn: document.getElementById("runCompareBtn"),
  runAblationBtn: document.getElementById("runAblationBtn"),
  runStabilityBtn: document.getElementById("runStabilityBtn"),
  runSweepBtn: document.getElementById("runSweepBtn"),
  stage: document.getElementById("observatory"),
  randomSeedBtn: document.getElementById("randomSeedBtn"),
  benchmarkParamsSection: document.getElementById("benchmarkParamsSection"),
  datasetSummary: document.getElementById("datasetSummary"),
  projectionMeta: document.getElementById("projectionMeta"),
  ledgerMeta: document.getElementById("ledgerMeta"),
  statusBanner: document.getElementById("statusBanner"),
  ledgerBody: document.getElementById("ledgerBody"),
  cosineCurveChart: document.getElementById("cosineCurveChart"),
  pruningBarChart: document.getElementById("pruningBarChart"),
  shuffleStrip: document.getElementById("shuffleStrip"),
  ablationChart: document.getElementById("ablationChart"),
  ablationBody: document.getElementById("ablationBody"),
  ablationAriHead: document.getElementById("ablationAriHead"),
  stabilityCosChart: document.getElementById("stabilityCosChart"),
  stabilityBody: document.getElementById("stabilityBody"),
  stabilityWinBadge: document.getElementById("stabilityWinBadge"),
  sweepSilChart: document.getElementById("sweepSilChart"),
  sweepCosChart: document.getElementById("sweepCosChart"),
  baselineClusters: document.getElementById("baselineClusters"),
  optimizedClusters: document.getElementById("optimizedClusters"),
  params: {
    k: document.getElementById("paramK"),
    partitions: document.getElementById("paramPartitions"),
    maxIterations: document.getElementById("paramMaxIter"),
    tolerance: document.getElementById("paramTolerance"),
    seed: document.getElementById("paramSeed"),
    nSamples: document.getElementById("paramSamples"),
    dimension: document.getElementById("paramDim"),
    trueK: document.getElementById("paramTrueK"),
    imbalance: document.getElementById("paramImbalance"),
    concentration: document.getElementById("paramConcentration"),
    trials: document.getElementById("paramTrials"),
    kMin: document.getElementById("paramKMin"),
    kMax: document.getElementById("paramKMax"),
  },
  outputs: {
    k: document.getElementById("paramKVal"),
    partitions: document.getElementById("paramPartitionsVal"),
    maxIterations: document.getElementById("paramMaxIterVal"),
    nSamples: document.getElementById("paramSamplesVal"),
    dimension: document.getElementById("paramDimVal"),
    trueK: document.getElementById("paramTrueKVal"),
    imbalance: document.getElementById("paramImbalanceVal"),
    concentration: document.getElementById("paramConcentrationVal"),
    trials: document.getElementById("paramTrialsVal"),
    kMin: document.getElementById("paramKMinVal"),
    kMax: document.getElementById("paramKMaxVal"),
  },
  opts: {
    kmeansPlusPlus: document.getElementById("optKmeansPP"),
    reseedEmpty: document.getElementById("optReseedEmpty"),
    elkanPruning: document.getElementById("optElkan"),
    combinerAggregation: document.getElementById("optCombiner"),
  },
};

const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
let announceTimer = null;

const observatory = createObservatory(els.stage);
const requests = new Map();

function showError(msg) {
  els.statusBanner.textContent = msg;
  els.statusBanner.classList.remove("hidden");
}

function clearError() {
  els.statusBanner.classList.add("hidden");
  els.statusBanner.textContent = "";
}

function fmtNum(val, digits = 4) {
  if (val === null || val === undefined || Number.isNaN(val)) return "—";
  return Number(val).toFixed(digits);
}

function fmtInt(val) {
  if (val === null || val === undefined) return "—";
  return Number(val).toLocaleString("zh-CN");
}

function fmtBytes(bytes) {
  if (!Number.isFinite(bytes)) return "—";
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${bytes} B`;
}

function fmtSigned(val, digits = 4, suffix = "") {
  if (val === null || val === undefined || Number.isNaN(val)) return "—";
  const sign = val > 0 ? "+" : "";
  return `${sign}${Number(val).toFixed(digits)}${suffix}`;
}

function fmtTol(val) {
  const num = Number(val);
  if (!Number.isFinite(num) || num <= 0) return String(val);
  if (num < 1e-3) return num.toExponential(0).replace("e-0", "e-");
  return String(num);
}

function announce(msg) {
  clearTimeout(announceTimer);
  els.srAnnouncer.textContent = "";
  announceTimer = setTimeout(() => {
    els.srAnnouncer.textContent = msg;
  }, 80);
}

function setFieldError(input, errorEl, message, announceNow = false) {
  const invalid = Boolean(message);
  input.setCustomValidity(message || "");
  input.setAttribute("aria-invalid", invalid ? "true" : "false");
  errorEl.hidden = !invalid;
  if (invalid) errorEl.textContent = message;
  const errorId = input.dataset.error;
  if (errorId) {
    const ids = (input.getAttribute("aria-describedby") || "")
      .split(/\s+/)
      .filter((id) => id && id !== errorId);
    if (invalid) ids.push(errorId);
    if (ids.length) input.setAttribute("aria-describedby", ids.join(" "));
    else input.removeAttribute("aria-describedby");
  }
  if (invalid && announceNow) announce(message);
  return !invalid;
}

function validateTolerance(announceNow = false) {
  const raw = els.params.tolerance.value.trim();
  const num = Number(raw);
  if (!raw || !Number.isFinite(num) || num <= 0 || num > 1) {
    return setFieldError(
      els.params.tolerance,
      els.errorTolerance,
      "请输入大于 0 且不超过 1 的合法数值（例如 1e-5 或 0.0001）。",
      announceNow
    );
  }
  return setFieldError(els.params.tolerance, els.errorTolerance, "", false);
}

function validateSeed(announceNow = false) {
  const raw = els.params.seed.value.trim();
  const num = Number(raw);
  if (!raw || !Number.isSafeInteger(num)) {
    return setFieldError(
      els.params.seed,
      els.errorSeed,
      "请输入有效的整数随机种子（如 20261103）。",
      announceNow
    );
  }
  return setFieldError(els.params.seed, els.errorSeed, "", false);
}

function validateKRange(announceNow = false) {
  const kMin = Number(els.params.kMin.value);
  const kMax = Number(els.params.kMax.value);
  if (kMin > kMax) {
    return setFieldError(
      els.params.kMax,
      els.errorKRange,
      "终止值 kMax 必须大于或等于起始值 kMin。",
      announceNow
    );
  }
  return setFieldError(els.params.kMax, els.errorKRange, "", false);
}

function validateConfigForm({ announceFirst = false, focusFirst = false } = {}) {
  const checks = [
    [els.params.tolerance, validateTolerance(false)],
    [els.params.seed, validateSeed(false)],
    [els.params.kMax, validateKRange(false)],
  ];
  const failed = checks.find(([, ok]) => !ok);
  if (failed) {
    if (focusFirst) failed[0].focus();
    if (announceFirst) {
      const errNode = document.getElementById(failed[0].dataset.error);
      if (errNode) announce(errNode.textContent);
    }
    return false;
  }
  return true;
}

function readDraftConfig() {
  const tolNum = Number(els.params.tolerance.value.trim());
  const seedNum = Number(els.params.seed.value.trim());
  return {
    scenario: state.scenario,
    k: Number(els.params.k.value),
    partitions: Number(els.params.partitions.value),
    maxIterations: Number(els.params.maxIterations.value),
    tolerance: Number.isFinite(tolNum) ? tolNum : NaN,
    seed: Number.isSafeInteger(seedNum) ? seedNum : NaN,
    nSamples: Number(els.params.nSamples.value),
    dimension: Number(els.params.dimension.value),
    trueK: Number(els.params.trueK.value),
    imbalance: Number(els.params.imbalance.value),
    concentration: Number(els.params.concentration.value),
    trials: Number(els.params.trials.value),
    kMin: Number(els.params.kMin.value),
    kMax: Number(els.params.kMax.value),
    optimizations: {
      kmeansPlusPlus: els.opts.kmeansPlusPlus.checked,
      reseedEmpty: els.opts.reseedEmpty.checked,
      elkanPruning: els.opts.elkanPruning.checked,
      combinerAggregation: els.opts.combinerAggregation.checked,
    },
  };
}

function configsEqual(a, b) {
  const keys = [
    "scenario", "k", "partitions", "maxIterations", "tolerance", "seed",
    "nSamples", "dimension", "trueK", "imbalance", "concentration",
    "trials", "kMin", "kMax",
  ];
  for (const key of keys) {
    if (a[key] !== b[key]) return false;
  }
  for (const opt of Object.keys(DEFAULTS.optimizations)) {
    if (a.optimizations[opt] !== b.optimizations[opt]) return false;
  }
  return true;
}

function writeConfigToForm(cfg) {
  setScenarioUi(cfg.scenario);
  els.params.k.value = String(cfg.k);
  els.params.partitions.value = String(cfg.partitions);
  els.params.maxIterations.value = String(cfg.maxIterations);
  els.params.tolerance.value = fmtTol(cfg.tolerance);
  els.params.seed.value = String(cfg.seed);
  els.params.nSamples.value = String(cfg.nSamples);
  els.params.dimension.value = String(cfg.dimension);
  els.params.trueK.value = String(cfg.trueK);
  els.params.imbalance.value = String(cfg.imbalance);
  els.params.concentration.value = String(cfg.concentration);
  els.params.trials.value = String(cfg.trials);
  els.params.kMin.value = String(cfg.kMin);
  els.params.kMax.value = String(cfg.kMax);
  for (const [key, box] of Object.entries(els.opts)) {
    box.checked = Boolean(cfg.optimizations[key]);
  }
  setFieldError(els.params.tolerance, els.errorTolerance, "");
  setFieldError(els.params.seed, els.errorSeed, "");
  setFieldError(els.params.kMax, els.errorKRange, "");
  syncOutputs();
}

function buildPayload(cfg = state.appliedConfig) {
  return {
    scenario: cfg.scenario,
    k: cfg.k,
    seed: cfg.seed,
    maxIterations: cfg.maxIterations,
    tolerance: cfg.tolerance,
    partitions: cfg.partitions,
    nSamples: cfg.nSamples,
    dimension: cfg.dimension,
    trueK: cfg.trueK,
    imbalance: cfg.imbalance,
    concentration: cfg.concentration,
    optimizations: { ...cfg.optimizations },
  };
}

function syncTolChips() {
  const num = Number(els.params.tolerance.value.trim());
  for (const chip of els.tolChips) {
    const active = Number.isFinite(num) && Math.abs(num - Number(chip.dataset.tol)) <= 1e-12;
    chip.classList.toggle("active", active);
    chip.setAttribute("aria-pressed", String(active));
  }
}

function updateDirtyIndicators() {
  const dirty = !configsEqual(readDraftConfig(), state.appliedConfig);
  els.configDirtyDot.hidden = !dirty;
  els.stripDraftBadge.hidden = !dirty;
  els.configDirtyStatus.classList.toggle("is-dirty", dirty);
  els.configDirtyStatus.textContent = dirty
    ? "有未应用的修改"
    : "与观测台一致";
  els.discardConfigBtn.hidden = !dirty;
}

function renderActiveConfigStrip() {
  const cfg = state.appliedConfig;
  const enabledOpts = Object.values(cfg.optimizations).filter(Boolean).length;
  const scenarioShort = cfg.scenario === "happygit_real" ? "Happy Git 真实画像" : "球面流形基准";
  const chips = [
    { text: scenarioShort, accent: true },
    { text: `K = ${cfg.k}` },
    { text: `分区 P = ${cfg.partitions}` },
    { text: `迭代 ≤ ${cfg.maxIterations}` },
    { text: `容差 ${fmtTol(cfg.tolerance)}` },
    { text: `种子 ${cfg.seed}` },
  ];
  if (cfg.scenario === "spherical_benchmark") {
    chips.push(
      { text: `N = ${cfg.nSamples}` },
      { text: `D = ${cfg.dimension}` },
      { text: `真实领域 ${cfg.trueK}` },
      { text: `不均衡 ${cfg.imbalance}` },
      { text: `紧密度 ${cfg.concentration}` }
    );
  }
  chips.push(
    { text: `优化 ${enabledOpts}/4`, accent: enabledOpts === 4 },
    { text: `稳定性 ${cfg.trials} 轮` },
    { text: `K 扫描 ${cfg.kMin}–${cfg.kMax}` }
  );
  els.activeConfigChips.innerHTML = chips
    .map((c) => `<span class="cfg-chip${c.accent ? " accent" : ""}">${c.text}</span>`)
    .join("");

  els.stabilityDesc.textContent =
    `固定当前数据集，在连续 ${cfg.trials} 个随机种子上配对运行基线与优化模型，检验均值、标准差与胜率，消除单次抽样的偶然性。`;
  els.stabilityChartTitle.textContent = `${cfg.trials} 轮连续种子平均余弦逐轮对照`;
  els.runStabilityBtn.textContent = `重新执行 ${cfg.trials} 轮稳定性测试`;
  els.runStabilityBtn.dataset.idleLabel = els.runStabilityBtn.textContent;
  els.sweepDesc.textContent =
    `扫描 K = ${cfg.kMin} 到 ${cfg.kMax} 的轮廓系数与平均余弦走势，辅助选定聚类数；下方并列展示当前 K 下各聚类中心的规模与特征标签。`;
  els.runSweepBtn.textContent = `执行 K = ${cfg.kMin}..${cfg.kMax} 扫描`;
  els.runSweepBtn.dataset.idleLabel = els.runSweepBtn.textContent;
}

function updateDatasetSummaryFromDraft() {
  if (state.scenario === "happygit_real") {
    const meta = state.scenariosMeta.happygit_real;
    const count = meta?.sampleCount || 97;
    const dim = meta?.dimension || 8192;
    els.datasetSummary.textContent =
      `当前已选 Happy Git 双主机 YARN 导出的 ${count} 位真实开发者 ${dim} 维稀疏画像，使用无监督球面指标评测。`;
  } else {
    const n = Number(els.params.nSamples.value);
    const d = Number(els.params.dimension.value);
    const trueK = Number(els.params.trueK.value);
    els.datasetSummary.textContent =
      `当前草稿将生成 ${fmtInt(n)} 条 ${d} 维合成画像（含 ${trueK} 个真实技术领域真值），支持 ARI / NMI 外部评测与无监督轮廓系数联合分析。`;
  }
}

function syncOutputs() {
  for (const [key, out] of Object.entries(els.outputs)) {
    const input = els.params[key];
    out.textContent = input.value;
    const fill = (input.valueAsNumber - Number(input.min)) / (Number(input.max) - Number(input.min));
    input.style.setProperty("--fill", `${100 * fill}%`);
  }
  const kMin = Number(els.params.kMin.value);
  const kMax = Number(els.params.kMax.value);
  const count = Math.max(0, kMax - kMin + 1);
  els.hintKRange.textContent = kMin <= kMax
    ? `当前将扫描 K = ${kMin}..${kMax}（共 ${count} 个候选取值）`
    : `当前区间无效：kMin (${kMin}) > kMax (${kMax})`;
  syncTolChips();
  updateDatasetSummaryFromDraft();
  markPreset(detectPreset(readDraftConfig()));
  updateDirtyIndicators();
}

function markPreset(name) {
  state.activePreset = name;
  for (const btn of els.presetBtns) {
    btn.setAttribute("aria-pressed", String(btn.dataset.preset === name));
  }
  els.presetStatusNote.textContent = name
    ? `当前匹配：${PRESET_LABELS[name]}`
    : "当前匹配：自定义参数组合";
}

function setScenarioUi(scenarioId) {
  state.scenario = scenarioId;
  els.scenarioBtns.forEach((btn) => {
    const active = btn.dataset.scenario === scenarioId;
    btn.classList.toggle("active", active);
    btn.setAttribute("aria-pressed", String(active));
  });
  const isReal = scenarioId === "happygit_real";
  els.configScenarioBadge.textContent = isReal ? "Happy Git 真实画像" : "球面流形基准";
  els.realScenarioNotice.hidden = !isReal;
  els.benchmarkFieldsBody.classList.toggle("is-muted", isReal);
  for (const key of ["nSamples", "dimension", "trueK", "imbalance", "concentration"]) {
    els.params[key].disabled = isReal;
  }
}

function navigateTo(page, { focusHeading = true } = {}) {
  if (state.page === page) return;
  const applyDom = () => {
    state.page = page;
    const isConfig = page === "config";
    if (isConfig) observatory.pause();
    els.observatoryView.hidden = isConfig;
    els.configView.hidden = !isConfig;
    els.toggleConfigBtn.setAttribute("aria-expanded", String(isConfig));
    els.toggleConfigLabel.textContent = isConfig ? "返回观测台" : "参数配置";
    els.runCompareBtn.type = isConfig ? "submit" : "button";
    if (!requests.has(els.runCompareBtn)) {
      const nextLabel = isConfig ? "应用并运行实验" : "运行对比实验";
      els.runCompareBtn.textContent = nextLabel;
      els.runCompareBtn.dataset.idleLabel = nextLabel;
    }
    window.scrollTo({ top: 0, behavior: "instant" });
  };
  const afterNav = () => {
    if (!focusHeading) return;
    const heading = page === "config" ? els.configPageTitle : els.observatoryHeading;
    heading?.focus({ preventScroll: true });
  };

  if (document.startViewTransition && !reducedMotion.matches) {
    const transition = document.startViewTransition(applyDom);
    transition.finished.finally(afterNav);
  } else {
    applyDom();
    afterNav();
  }
}

async function apiPost(url, body, signal) {
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.detail || `请求失败 (${res.status})`);
  }
  return data;
}

async function loadScenarios() {
  try {
    const res = await fetch("/api/scenarios");
    const data = await res.json();
    for (const s of data.scenarios || []) {
      state.scenariosMeta[s.id] = s;
    }
    const realMeta = state.scenariosMeta.happygit_real;
    if (realMeta && !realMeta.available) {
      const buttons = [
        els.scenarioBtns.find((b) => b.dataset.scenario === "happygit_real"),
        els.presetBtns.find((b) => b.dataset.preset === "real"),
      ];
      for (const btn of buttons) {
        btn.disabled = true;
        btn.title = realMeta.description;
      }
    }
  } catch (err) {
    showError(`无法连接后端服务：${err.message}`);
  }
}

async function loadResult(button, url, payload, busyLabel, errorLabel, render) {
  if (button !== els.runCompareBtn && requests.has(els.runCompareBtn)) return;
  requests.get(button)?.abort();
  const controller = new AbortController();
  requests.set(button, controller);
  const region = button === els.runCompareBtn ? els.stage : button.closest(".tab-panel");
  button.dataset.idleLabel ??= button.textContent;
  button.textContent = busyLabel;
  button.disabled = true;
  button.setAttribute("aria-busy", "true");
  region.setAttribute("aria-busy", "true");
  clearError();
  try {
    const data = await apiPost(url, payload, controller.signal);
    if (controller.signal.aborted) return;
    render(data);
    return true;
  } catch (err) {
    if (!controller.signal.aborted) showError(`${errorLabel}：${err.message}`);
  } finally {
    if (requests.get(button) === controller) {
      requests.delete(button);
      button.disabled = false;
      button.textContent = button === els.runCompareBtn
        ? (state.page === "config" ? "应用并运行实验" : "运行对比实验")
        : button.dataset.idleLabel;
      button.removeAttribute("aria-busy");
      region.removeAttribute("aria-busy");
    }
  }
}

async function runCompare() {
  for (const request of requests.values()) request.abort();
  observatory.pause();
  const applied = await loadResult(els.runCompareBtn, "/api/compare", buildPayload(), "计算中", "运行对比实验失败", (data) => {
    state.compareData = data;
    state.ablationData = null;
    state.stabilityData = null;
    state.sweepData = null;
    for (const host of [els.ablationChart, els.ablationBody, els.stabilityCosChart, els.stabilityBody,
      els.stabilityWinBadge, els.sweepSilChart, els.sweepCosChart]) host.replaceChildren();
    updateHeaderMeta();
    observatory.setData(data);
    renderLedger();
    renderConvergenceCharts();
    renderClusterAnatomy();
  });
  if (applied) loadTab(document.querySelector(".tab-btn.active").dataset.tab);
}

function runAblation() {
  return loadResult(els.runAblationBtn, "/api/ablation", buildPayload(), "计算中", "消融实验失败", (data) => {
    state.ablationData = data;
    renderAblation();
  });
}

function runStability() {
  const payload = { ...buildPayload(), trials: state.appliedConfig.trials };
  return loadResult(els.runStabilityBtn, "/api/stability", payload, "评测中", "多轮稳定性评测失败", (data) => {
    state.stabilityData = data;
    renderStability();
  });
}

function runSweep() {
  const { k, ...params } = buildPayload();
  return loadResult(
    els.runSweepBtn,
    "/api/k-sweep",
    { ...params, kMin: state.appliedConfig.kMin, kMax: state.appliedConfig.kMax },
    "扫描中",
    "K 值扫描失败",
    (data) => {
      state.sweepData = data;
      renderSweepCharts();
    }
  );
}

function updateHeaderMeta() {
  const { datasetInfo, projection, params } = state.compareData;
  const ev2 = (projection.explainedVariance2d * 100).toFixed(1);
  const ev3 = (projection.explainedVariance3d * 100).toFixed(1);
  const methodLabel = projection.method || "Centered Spherical PCA";
  els.projectionMeta.textContent =
    `${datasetInfo.name}，${fmtInt(datasetInfo.nSamples)} 样本 × ${fmtInt(datasetInfo.dimension)} 维，${methodLabel} 解释方差 2D ${ev2}% / 3D ${ev3}%`;
  els.ledgerMeta.textContent =
    `K = ${params.k}，Mapper 分区 P = ${params.partitions}，收敛容差 ${fmtTol(params.tolerance)}，种子 ${params.seed}`;
}

/* ==================== Metrics Ledger ==================== */

function deltaBadge(text, sentiment) {
  return `<span class="delta-pill ${sentiment}">${text}</span>`;
}

function renderLedger() {
  const { baseline, optimized, deltas, datasetInfo } = state.compareData;
  const bm = baseline.metrics;
  const om = optimized.metrics;

  const rows = [
    {
      name: "平均簇内余弦相似度",
      base: fmtNum(bm.meanCosine, 4),
      opt: fmtNum(om.meanCosine, 4),
      delta: deltaBadge(
        fmtSigned(deltas.meanCosineDelta, 4),
        deltas.meanCosineDelta > 1e-4 ? "good" : deltas.meanCosineDelta < -1e-4 ? "warn" : "neutral"
      ),
      note: "球面 K-Means 核心目标函数，越高代表簇内方向越紧凑",
    },
    {
      name: "余弦轮廓系数",
      base: fmtNum(bm.cosineSilhouette, 4),
      opt: fmtNum(om.cosineSilhouette, 4),
      delta: deltaBadge(
        fmtSigned(deltas.cosineSilhouetteDelta, 4),
        deltas.cosineSilhouetteDelta > 1e-4 ? "good" : deltas.cosineSilhouetteDelta < -1e-4 ? "warn" : "neutral"
      ),
      note: "同时衡量簇内凝聚度与簇间分离度，无需真实标签",
    },
  ];

  if (datasetInfo.hasGroundTruth) {
    rows.push(
      {
        name: "调整兰德指数 ARI",
        base: fmtNum(bm.ari, 4),
        opt: fmtNum(om.ari, 4),
        delta: deltaBadge(
          fmtSigned(deltas.ariDelta, 4),
          deltas.ariDelta > 1e-4 ? "good" : deltas.ariDelta < -1e-4 ? "warn" : "neutral"
        ),
        note: "与真实技术领域划分的一致性（1.0 为完全恢复）",
      },
      {
        name: "归一化互信息 NMI",
        base: fmtNum(bm.nmi, 4),
        opt: fmtNum(om.nmi, 4),
        delta: deltaBadge(
          fmtSigned(deltas.nmiDelta, 4),
          deltas.nmiDelta > 1e-4 ? "good" : deltas.nmiDelta < -1e-4 ? "warn" : "neutral"
        ),
        note: "聚类结果与真实领域分布的信息重合度",
      }
    );
  }

  rows.push(
    {
      name: "分配阶段点积总次数",
      base: fmtInt(bm.dotProductsComputed),
      opt: `${fmtInt(om.dotProductsComputed)} (剪枝 ${(om.pruningRatio * 100).toFixed(1)}%)`,
      delta: deltaBadge(
        deltas.dotProductSavedPct >= 0
          ? `节省 ${deltas.dotProductSavedPct.toFixed(1)}%`
          : `增加 ${Math.abs(deltas.dotProductSavedPct).toFixed(1)}%`,
        deltas.dotProductSavedPct > 1 ? "good" : "neutral"
      ),
      note: "Elkan 球面弦距离三角不等式跳过冗余点积，结果严格等价",
    },
    {
      name: "MapReduce Shuffle 记录数",
      base: fmtInt(bm.shuffleRecords),
      opt: fmtInt(om.shuffleRecords),
      delta: deltaBadge(
        deltas.shuffleRecordSavedPct > 0
          ? `压缩 ${deltas.shuffleRecordSavedPct.toFixed(1)}%`
          : "0.0%",
        deltas.shuffleRecordSavedPct > 5 ? "good" : "neutral"
      ),
      note: `Combiner 在 Mapper 本地聚合部分和，估算流量 ${fmtBytes(bm.shuffleBytesEst)} 至 ${fmtBytes(om.shuffleBytesEst)}`,
    },
    {
      name: "有效簇 / 空簇与迭代轮次",
      base: `${bm.activeClusters} 有效 / ${bm.emptyClusters} 空簇 (${bm.iterations} 轮)`,
      opt: `${om.activeClusters} 有效 / ${om.emptyClusters} 空簇 (${om.iterations} 轮)`,
      delta: deltaBadge(
        `均衡熵 ${fmtNum(om.balanceEntropy, 3)}`,
        om.emptyClusters === 0 ? "good" : "warn"
      ),
      note: "检测死中心与长尾簇塌陷情况，均衡熵越接近 1 越均匀",
    }
  );

  els.ledgerBody.innerHTML = rows
    .map(
      (r, i) => `
      <tr style="--delay:${i * 24}ms">
        <td><strong>${r.name}</strong></td>
        <td class="num">${r.base}</td>
        <td class="num">${r.opt}</td>
        <td class="num">${r.delta}</td>
        <td>${r.note}</td>
      </tr>`
    )
    .join("");
}

/* ==================== SVG Chart Helpers ==================== */

function renderLineChart(container, seriesList, xLabels, opts = {}) {
  const width = 540;
  const height = 230;
  const pad = { top: 18, right: 18, bottom: 32, left: 48 };
  const innerW = width - pad.left - pad.right;
  const innerH = height - pad.top - pad.bottom;

  const allVals = seriesList.flatMap((s) => s.values.filter((v) => v !== null && v !== undefined));
  let yMin = opts.yMin !== undefined ? opts.yMin : Math.min(...allVals);
  let yMax = opts.yMax !== undefined ? opts.yMax : Math.max(...allVals);
  if (Math.abs(yMax - yMin) < 1e-6) {
    yMin -= 0.05;
    yMax += 0.05;
  } else {
    const margin = (yMax - yMin) * 0.14;
    yMin = Math.max(opts.clampMin ?? -Infinity, yMin - margin);
    yMax = Math.min(opts.clampMax ?? Infinity, yMax + margin);
  }

  const maxLen = Math.max(1, xLabels.length - 1);
  const xAt = (i) => pad.left + (xLabels.length === 1 ? innerW / 2 : (i / maxLen) * innerW);
  const yAt = (v) => pad.top + innerH - ((v - yMin) / (yMax - yMin)) * innerH;

  let grid = "";
  for (let t = 0; t <= 4; t++) {
    const val = yMin + (t / 4) * (yMax - yMin);
    const y = yAt(val);
    grid += `<line x1="${pad.left}" y1="${y}" x2="${width - pad.right}" y2="${y}" stroke="#E3EAF2" stroke-width="1"/>`;
    grid += `<text x="${pad.left - 8}" y="${y + 4}" text-anchor="end" fill="#6C7F95" font-size="11" font-family="IBM Plex Mono, monospace">${val.toFixed(opts.yDigits ?? 2)}</text>`;
  }

  const stepX = xLabels.length > 10 ? 2 : 1;
  let xAxis = "";
  xLabels.forEach((lbl, i) => {
    if (i % stepX === 0 || i === xLabels.length - 1) {
      xAxis += `<text x="${xAt(i)}" y="${height - 10}" text-anchor="middle" fill="#6C7F95" font-size="11" font-family="IBM Plex Mono, monospace">${lbl}</text>`;
    }
  });

  let paths = "";
  for (const s of seriesList) {
    const pts = s.values
      .map((v, i) => (v === null || v === undefined ? null : { x: xAt(i), y: yAt(v), v }))
      .filter(Boolean);
    if (!pts.length) continue;
    const d = pts.map((p, idx) => `${idx === 0 ? "M" : "L"}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ");
    paths += `<path d="${d}" fill="none" stroke="${s.color}" stroke-width="2.2" ${s.dashed ? 'stroke-dasharray="5 3"' : ""}/>`;
    for (const p of pts) {
      paths += `<circle cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="3.2" fill="#FFFFFF" stroke="${s.color}" stroke-width="2"><title>${s.name}: ${p.v.toFixed(4)}</title></circle>`;
    }
  }

  const title = container.closest(".chart-box").querySelector("h3").textContent;
  container.innerHTML = `<svg viewBox="0 0 ${width} ${height}" role="img" aria-label="${title}">${grid}${xAxis}<g class="chart-series">${paths}</g></svg>`;
}

function renderConvergenceCharts() {
  const { baseline, optimized } = state.compareData;
  const maxSteps = Math.max(baseline.history.length, optimized.history.length);
  const labels = Array.from({ length: maxSteps }, (_, i) => `I${i}`);

  renderLineChart(
    els.cosineCurveChart,
    [
      {
        name: "基线",
        color: "#B45309",
        dashed: true,
        values: baseline.history.map((h) => h.meanCosine),
      },
      {
        name: "优化版",
        color: "#0A5FD6",
        values: optimized.history.map((h) => h.meanCosine),
      },
    ],
    labels,
    { yDigits: 3, clampMax: 1.0 }
  );

  // Per-iteration dot product bar chart for Optimized (iters 1..T)
  const iters = optimized.history.slice(1);
  const width = 540;
  const height = 230;
  const pad = { top: 18, right: 18, bottom: 32, left: 54 };
  const innerW = width - pad.left - pad.right;
  const innerH = height - pad.top - pad.bottom;

  if (!iters.length) {
    els.pruningBarChart.innerHTML = `<p class="meta-note">暂无迭代数据</p>`;
  } else {
    const maxDots = Math.max(...iters.map((h) => Math.max(h.naiveDotProducts, h.dotProducts)), 1);
    const slotW = innerW / iters.length;
    const barW = Math.min(28, slotW * 0.62);
    const yAt = (v) => pad.top + innerH - (v / maxDots) * innerH;

    let svg = "";
    for (let t = 0; t <= 4; t++) {
      const val = (t / 4) * maxDots;
      const y = yAt(val);
      svg += `<line x1="${pad.left}" y1="${y}" x2="${width - pad.right}" y2="${y}" stroke="#E3EAF2" stroke-width="1"/>`;
      svg += `<text x="${pad.left - 8}" y="${y + 4}" text-anchor="end" fill="#6C7F95" font-size="10.5" font-family="IBM Plex Mono, monospace">${Math.round(val).toLocaleString("zh-CN")}</text>`;
    }

    iters.forEach((h, idx) => {
      const cx = pad.left + idx * slotW + slotW / 2;
      const x = cx - barW / 2;
      const yNaive = yAt(h.naiveDotProducts);
      const yActual = yAt(h.dotProducts);
      const savedPct = h.naiveDotProducts ? (1 - h.dotProducts / h.naiveDotProducts) * 100 : 0;

      svg += `<g class="chart-column" style="--delay:${Math.min(idx * 30, 210)}ms">`;
      svg += `<rect x="${x.toFixed(1)}" y="${yNaive.toFixed(1)}" width="${barW.toFixed(1)}" height="${(pad.top + innerH - yNaive).toFixed(1)}" fill="#DCE5F0" rx="2"><title>第 ${h.iteration} 轮暴力全量: ${fmtInt(h.naiveDotProducts)}</title></rect>`;
      svg += `<rect x="${x.toFixed(1)}" y="${yActual.toFixed(1)}" width="${barW.toFixed(1)}" height="${(pad.top + innerH - yActual).toFixed(1)}" fill="#0E7C66" rx="2"><title>第 ${h.iteration} 轮 Elkan 实算: ${fmtInt(h.dotProducts)}（剪枝 ${savedPct.toFixed(1)}%）</title></rect>`;
      svg += `</g><text x="${cx.toFixed(1)}" y="${height - 10}" text-anchor="middle" fill="#6C7F95" font-size="11" font-family="IBM Plex Mono, monospace">I${h.iteration}</text>`;
      if (savedPct > 12) {
        svg += `<text x="${cx.toFixed(1)}" y="${Math.max(12, yActual - 4).toFixed(1)}" text-anchor="middle" fill="#0E7C66" font-size="10" font-weight="600" font-family="IBM Plex Mono, monospace">-${Math.round(savedPct)}%</text>`;
      }
    });

    els.pruningBarChart.innerHTML = `<svg viewBox="0 0 ${width} ${height}" role="img" aria-label="逐轮点积计算量">${svg}</svg>`;
  }

  // Shuffle comparison strip
  const bm = baseline.metrics;
  const om = optimized.metrics;
  const deltas = state.compareData.deltas;
  const maxRec = Math.max(bm.shuffleRecords, om.shuffleRecords, 1);
  const maxBytes = Math.max(bm.shuffleBytesEst, om.shuffleBytesEst, 1);

  els.shuffleStrip.innerHTML = `
    <div>
      <div class="bar-compare-title">
        <strong>Shuffle 传输记录总数</strong>
        <span class="mono">相对基线压缩 ${deltas.shuffleRecordSavedPct.toFixed(1)}%</span>
      </div>
      <div class="bar-track"><div class="bar-fill baseline" style="width:${(bm.shuffleRecords / maxRec) * 100}%"></div></div>
      <div class="bar-track"><div class="bar-fill optimized" style="width:${(om.shuffleRecords / maxRec) * 100}%"></div></div>
      <div class="bar-sub mono">
        <span>基线全量：${fmtInt(bm.shuffleRecords)} 条</span>
        <span>Combiner 后：${fmtInt(om.shuffleRecords)} 条（同轮次无 Combiner 压缩 ${(om.shuffleRecordReductionRatio * 100).toFixed(1)}%）</span>
      </div>
    </div>
    <div>
      <div class="bar-compare-title">
        <strong>Shuffle 估算通信流量</strong>
        <span class="mono">相对基线缩减 ${deltas.shuffleSavedPct.toFixed(1)}%</span>
      </div>
      <div class="bar-track"><div class="bar-fill baseline" style="width:${(bm.shuffleBytesEst / maxBytes) * 100}%"></div></div>
      <div class="bar-track"><div class="bar-fill optimized" style="width:${(om.shuffleBytesEst / maxBytes) * 100}%"></div></div>
      <div class="bar-sub mono">
        <span>基线全量：${fmtBytes(bm.shuffleBytesEst)}</span>
        <span>Combiner 后：${fmtBytes(om.shuffleBytesEst)}（同轮次缩减 ${(om.shuffleReductionRatio * 100).toFixed(1)}%）</span>
      </div>
    </div>
  `;
}

function renderAblation() {
  if (!state.ablationData) return;
  const steps = state.ablationData.steps;
  const hasGT = state.compareData?.datasetInfo?.hasGroundTruth ?? true;
  els.ablationAriHead.textContent = hasGT ? "ARI" : "均衡熵";

  renderLineChart(
    els.ablationChart,
    [
      { name: "平均余弦", color: "#0A5FD6", values: steps.map((s) => s.metrics.meanCosine) },
      { name: "余弦轮廓系数", color: "#0E7C66", values: steps.map((s) => s.metrics.cosineSilhouette) },
    ],
    steps.map((_, i) => `S${i + 1}`),
    { yDigits: 2, clampMin: 0, clampMax: 1 }
  );

  els.ablationBody.innerHTML = steps
    .map((s, idx) => {
      const m = s.metrics;
      const thirdCol = hasGT ? fmtNum(m.ari, 4) : fmtNum(m.balanceEntropy, 3);
      return `
        <tr>
          <td><strong>S${idx + 1} ${s.label}</strong></td>
          <td class="num">${fmtNum(m.meanCosine, 4)}</td>
          <td class="num">${fmtNum(m.cosineSilhouette, 4)}</td>
          <td class="num">${thirdCol}</td>
          <td class="num">${m.emptyClusters}</td>
          <td class="num">${(m.pruningRatio * 100).toFixed(1)}%</td>
          <td class="num">${(m.shuffleRecordReductionRatio * 100).toFixed(1)}%</td>
        </tr>`;
    })
    .join("");
}

function renderStability() {
  if (!state.stabilityData) return;
  const { trials, baseline, optimized, winRates, perSeed } = state.stabilityData;
  els.stabilityWinBadge.textContent = `余弦胜 ${winRates.meanCosineWins}/${trials} 轮（平 ${winRates.meanCosineTies}）`;

  renderLineChart(
    els.stabilityCosChart,
    [
      { name: "基线", color: "#B45309", dashed: true, values: perSeed.map((r) => r.baselineMeanCosine) },
      { name: "优化版", color: "#0A5FD6", values: perSeed.map((r) => r.optimizedMeanCosine) },
    ],
    perSeed.map((_, i) => `#${i + 1}`),
    { yDigits: 3, clampMax: 1.0 }
  );

  const fmtStat = (s) => (s ? `${fmtNum(s.mean, 4)} ± ${fmtNum(s.std, 4)}` : "—");
  const rows = [
    {
      label: "平均簇内余弦",
      b: fmtStat(baseline.meanCosine),
      o: fmtStat(optimized.meanCosine),
      win: `${winRates.meanCosineWins} / ${trials}`,
    },
    {
      label: "余弦轮廓系数",
      b: fmtStat(baseline.cosineSilhouette),
      o: fmtStat(optimized.cosineSilhouette),
      win: `${winRates.cosineSilhouetteWins} / ${trials}`,
    },
  ];
  if (baseline.ari) {
    rows.push(
      {
        label: "调整兰德指数 ARI",
        b: fmtStat(baseline.ari),
        o: fmtStat(optimized.ari),
        win: `${winRates.ariWins} / ${trials}`,
      },
      {
        label: "归一化互信息 NMI",
        b: fmtStat(baseline.nmi),
        o: fmtStat(optimized.nmi),
        win: "—",
      }
    );
  }
  rows.push(
    {
      label: "Elkan 平均剪枝率",
      b: `${(baseline.pruningRatio.mean * 100).toFixed(1)}%`,
      o: `${(optimized.pruningRatio.mean * 100).toFixed(1)}%`,
      win: "严格等价加速",
    },
    {
      label: "Shuffle 记录平均压缩",
      b: `${(baseline.shuffleRecordReductionRatio.mean * 100).toFixed(1)}%`,
      o: `${(optimized.shuffleRecordReductionRatio.mean * 100).toFixed(1)}%`,
      win: `空簇累计 ${optimized.emptyClusters.total}`,
    }
  );

  els.stabilityBody.innerHTML = rows
    .map(
      (r) => `
      <tr>
        <td><strong>${r.label}</strong></td>
        <td class="num">${r.b}</td>
        <td class="num">${r.o}</td>
        <td class="num">${r.win}</td>
      </tr>`
    )
    .join("");
}

function renderSweepCharts() {
  if (!state.sweepData) return;
  const { kValues, baseline, optimized } = state.sweepData;
  const labels = kValues.map((k) => `K=${k}`);

  renderLineChart(
    els.sweepSilChart,
    [
      { name: "基线", color: "#B45309", dashed: true, values: baseline.map((r) => r.cosineSilhouette) },
      { name: "优化版", color: "#0A5FD6", values: optimized.map((r) => r.cosineSilhouette) },
    ],
    labels,
    { yDigits: 3, clampMax: 1.0 }
  );

  renderLineChart(
    els.sweepCosChart,
    [
      { name: "基线", color: "#B45309", dashed: true, values: baseline.map((r) => r.meanCosine) },
      { name: "优化版", color: "#0A5FD6", values: optimized.map((r) => r.meanCosine) },
    ],
    labels,
    { yDigits: 3, clampMax: 1.0 }
  );
}

function renderClusterAnatomy() {
  const { baseline, optimized, datasetInfo } = state.compareData;
  const total = Math.max(1, datasetInfo.nSamples);

  const renderList = (container, clusters) => {
    container.innerHTML = clusters
      .map((c) => {
        const pct = (c.members / total) * 100;
        const color = CLUSTER_COLORS[c.clusterId % CLUSTER_COLORS.length];
        const tags = (c.topTags || [])
          .map((t) => `<span class="tag-chip">${t}</span>`)
          .join("");
        return `
          <div class="cluster-row">
            <div class="cluster-row-top">
              <span class="cluster-name">
                <i class="cluster-color" style="background:${color}"></i>
                <span class="mono">${c.label}</span>
              </span>
              <span class="mono">${c.members} 人 (${pct.toFixed(1)}%) | 余弦 ${fmtNum(c.meanCosine, 3)}</span>
            </div>
            <div class="cluster-bar-bg">
              <div class="cluster-bar-fg" style="width:${pct}%; background:${color}"></div>
            </div>
            <div class="tag-row">${tags || '<span class="tag-chip">无有效成员</span>'}</div>
          </div>`;
      })
      .join("");
  };

  renderList(els.baselineClusters, baseline.clusters);
  renderList(els.optimizedClusters, optimized.clusters);
}

/* ==================== Parameters & Diagnostics ==================== */

function applyPreset(name) {
  const preset = PRESET_CONFIGS[name];
  if (!preset) return;
  writeConfigToForm(preset);
  announce(`已载入预设「${PRESET_LABELS[name]}」，点击应用并运行实验生效。`);
}

function commitConfigAndRun() {
  if (!validateConfigForm({ announceFirst: true, focusFirst: true })) return;
  state.appliedConfig = cloneConfig(readDraftConfig());
  renderActiveConfigStrip();
  updateDirtyIndicators();
  navigateTo("observatory");
  runCompare();
}

function discardDraft() {
  writeConfigToForm(state.appliedConfig);
  updateDirtyIndicators();
  announce("已放弃未应用的修改并还原为观测台当前参数。");
}

function loadTab(target) {
  if (!state.compareData || requests.has(els.runCompareBtn)) return;
  if (target === "ablation" && !state.ablationData && !requests.has(els.runAblationBtn)) runAblation();
  if (target === "stability" && !state.stabilityData && !requests.has(els.runStabilityBtn)) runStability();
  if (target === "sweep" && !state.sweepData && !requests.has(els.runSweepBtn)) runSweep();
}

function bindEvents() {
  els.configForm.addEventListener("input", (event) => {
    markPreset(null);
    if (event.target === els.params.kMin && Number(els.params.kMin.value) > Number(els.params.kMax.value)) {
      els.params.kMax.value = els.params.kMin.value;
    } else if (event.target === els.params.kMax && Number(els.params.kMax.value) < Number(els.params.kMin.value)) {
      els.params.kMin.value = els.params.kMax.value;
    }
    if (event.target === els.params.tolerance && els.params.tolerance.getAttribute("aria-invalid") === "true") {
      validateTolerance(false);
    }
    if (event.target === els.params.seed && els.params.seed.getAttribute("aria-invalid") === "true") {
      validateSeed(false);
    }
    if (event.target === els.params.kMin || event.target === els.params.kMax) {
      validateKRange(false);
    }
    syncOutputs();
  });

  els.params.tolerance.addEventListener("blur", () => validateTolerance(true));
  els.params.seed.addEventListener("blur", () => validateSeed(true));

  els.tolChips.forEach((chip) => {
    chip.addEventListener("click", () => {
      markPreset(null);
      els.params.tolerance.value = chip.dataset.tol;
      validateTolerance(false);
      syncOutputs();
    });
  });

  els.enableAllOptsBtn.addEventListener("click", () => {
    Object.values(els.opts).forEach((box) => { box.checked = true; });
    syncOutputs();
  });

  els.disableAllOptsBtn.addEventListener("click", () => {
    Object.values(els.opts).forEach((box) => { box.checked = false; });
    syncOutputs();
  });

  els.configForm.addEventListener("submit", (event) => {
    event.preventDefault();
    commitConfigAndRun();
  });

  els.toggleConfigBtn.addEventListener("click", () => {
    navigateTo(state.page === "config" ? "observatory" : "config");
  });

  els.openConfigFromStripBtn.addEventListener("click", () => {
    navigateTo("config");
  });

  els.discardConfigBtn.addEventListener("click", discardDraft);

  els.resetDefaultsBtn.addEventListener("click", () => {
    markPreset("default");
    writeConfigToForm(DEFAULTS);
    announce("已恢复 17 项默认参数。");
  });

  els.scenarioBtns.forEach((btn) => {
    btn.addEventListener("click", () => {
      const nextScenario = btn.dataset.scenario;
      markPreset(null);
      setScenarioUi(nextScenario);
      if (nextScenario === "happygit_real" && Number(els.params.partitions.value) > 8) {
        els.params.partitions.value = "4";
      }
      syncOutputs();
      if (state.page === "observatory") {
        state.appliedConfig = {
          ...cloneConfig(state.appliedConfig),
          scenario: nextScenario,
          partitions: nextScenario === "happygit_real" && state.appliedConfig.partitions > 8
            ? 4
            : state.appliedConfig.partitions,
        };
        renderActiveConfigStrip();
        updateDirtyIndicators();
        runCompare();
      }
    });
  });

  els.presetBtns.forEach((btn) => {
    btn.addEventListener("click", () => applyPreset(btn.dataset.preset));
  });

  els.randomSeedBtn.addEventListener("click", () => {
    markPreset(null);
    els.params.seed.value = String(Math.floor(10000000 + Math.random() * 89999999));
    validateSeed(false);
    syncOutputs();
  });

  els.runCompareBtn.addEventListener("click", () => {
    if (state.page !== "config") {
      runCompare();
    }
  });
  els.runAblationBtn.addEventListener("click", runAblation);
  els.runStabilityBtn.addEventListener("click", runStability);
  els.runSweepBtn.addEventListener("click", runSweep);
  const tabBar = document.querySelector(".tab-bar");
  const moveUnderline = () => {
    const active = tabBar.querySelector(".active");
    if (!active) return;
    tabBar.style.setProperty("--tab-left", active.offsetLeft + "px");
    tabBar.style.setProperty("--tab-width", active.offsetWidth + "px");
  };
  const tabSizes = new ResizeObserver(moveUnderline);
  els.tabBtns.forEach((btn, index) => {
    tabSizes.observe(btn);
    btn.addEventListener("click", () => {
      const target = btn.dataset.tab;
      els.tabBtns.forEach((b) => {
        const active = b === btn;
        b.classList.toggle("active", active);
        b.setAttribute("aria-selected", String(active));
        b.tabIndex = active ? 0 : -1;
      });
      els.tabPanels.forEach((p) => p.classList.toggle("active", p.id === `tab-${target}`));

      moveUnderline();
      loadTab(target);
    });
    btn.addEventListener("keydown", (event) => {
      const n = els.tabBtns.length;
      const next = { ArrowLeft: (index + n - 1) % n, ArrowRight: (index + 1) % n, Home: 0, End: n - 1 }[event.key];
      if (next === undefined) return;
      event.preventDefault();
      els.tabBtns[next].focus();
      els.tabBtns[next].click();
    });
  });
  const entrances = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      if (entry.isIntersecting) {
        entry.target.classList.add("in-view");
        entrances.unobserve(entry.target);
      }
    }
  });
  document.querySelectorAll(".ledger-section, .shuffle-strip, .chart-box").forEach((el) => entrances.observe(el));
}

async function init() {
  markPreset("default");
  writeConfigToForm(DEFAULTS);
  renderActiveConfigStrip();
  bindEvents();
  await loadScenarios();
  await runCompare();
}

init();
