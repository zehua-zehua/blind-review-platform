const state = {
  page: "overview",
  experiment: null,
  revealedExperiment: null,
  reviews: [],
  summary: null,
  reviewer: null,
  activeCaseId: "case-01",
  revealMode: false,
  revealUnlocked: false,
  revealPassword: null,
  revealPrompt: false,
  revealError: "",
  pendingDownload: null,
  lightbox: null,
  drafts: {},
};

const pageMeta = {
  overview: ["实验总览", "实验目的、五种方案、10 个测试用例和总体耗时对比"],
  compare: ["看图评审", "横向看图、放大浏览、五维评分和评审留言"],
  dashboard: ["结论看板", "实时汇总投票结果，导出会议结论"],
};

const navItems = [
  ["overview", "总", "实验总览"],
  ["compare", "图", "看图评审"],
  ["dashboard", "板", "结论看板"],
];

const scoreKeys = ["unity", "hierarchy", "semantic", "aesthetic", "interference"];
const recommendationTags = new Set(["最推荐上线", "适合做案例", "适合作为增强模式", "适合高质量增强模式"]);

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function clampText(value, length = 80) {
  const text = String(value || "");
  return text.length > length ? `${text.slice(0, length)}...` : text;
}

function uid() {
  return `reviewer-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

async function api(path, options) {
  const response = await fetch(path, options);
  if (!response.ok) {
    const payload = await response.json().catch(() => ({}));
    throw new Error(payload.error || `请求失败：${response.status}`);
  }
  return response.json();
}

async function loadData() {
  const [experiment, reviews, summary] = await Promise.all([
    api("/api/experiment"),
    api("/api/reviews"),
    api("/api/summary"),
  ]);
  state.experiment = experiment;
  state.reviews = reviews.reviews || [];
  state.summary = summary;
  state.activeCaseId = state.experiment.cases?.[0]?.id || "case-01";
}

async function loadRevealIfNeeded(password) {
  if (!state.revealedExperiment) {
    state.revealedExperiment = await api("/api/experiment/reveal", {
      headers: { "X-Reveal-Password": password },
    });
  }
}

async function refreshLiveData() {
  const [reviews, summary] = await Promise.all([api("/api/reviews"), api("/api/summary")]);
  state.reviews = reviews.reviews || [];
  state.summary = summary;
}

function currentExperiment() {
  return state.revealMode && state.revealedExperiment ? state.revealedExperiment : state.experiment;
}

function getCase(caseId = state.activeCaseId) {
  return currentExperiment()?.cases?.find((item) => item.id === caseId) || currentExperiment()?.cases?.[0];
}

function getPublicCase(caseId = state.activeCaseId) {
  return state.experiment?.cases?.find((item) => item.id === caseId) || state.experiment?.cases?.[0];
}

function lightboxCase() {
  return getCase(state.lightbox?.caseId || state.activeCaseId);
}

function lightboxOption() {
  const testCase = lightboxCase();
  return testCase?.options?.find((option) => option.id === state.lightbox?.optionId) || null;
}

function reviewFor(optionId, caseId = state.activeCaseId) {
  if (!state.reviewer || state.reviewer.guest) return null;
  return state.reviews.find((review) => (
    review.reviewerId === state.reviewer.id &&
    review.caseId === caseId &&
    review.optionId === optionId
  )) || null;
}

function optionAverage(optionId) {
  return state.summary?.optionStats?.find((item) => item.optionId === optionId)?.avgTotal ?? null;
}

function reviewKey(caseId, optionId) {
  return `${caseId}::${optionId}`;
}

function defaultScores() {
  return Object.fromEntries(scoreKeys.map((key) => [key, 3]));
}

function fmt(value, fallback = "待评") {
  if (value === null || value === undefined || Number.isNaN(value)) return fallback;
  return String(value);
}

function percent(value) {
  return value === null || value === undefined ? "待评" : `${value}%`;
}

function swatches(colors = []) {
  if (!colors.length) return `<span class="muted">未指定 HEX 色卡</span>`;
  return colors.map((color) => `<span class="swatch" title="${escapeHtml(color)}" style="background:${escapeHtml(color)}"></span>`).join("");
}

function totalFromScores(scores = {}) {
  const weights = { unity: 25, hierarchy: 20, semantic: 20, aesthetic: 20, interference: 15 };
  const total = Object.entries(weights).reduce((sum, [key, weight]) => {
    const value = Number(scores[key]);
    const bounded = Number.isFinite(value) ? Math.max(1, Math.min(5, value)) : 3;
    return sum + (bounded / 5) * weight;
  }, 0);
  return Math.round(total * 10) / 10;
}

function reviewFormState(optionId, caseId) {
  const key = reviewKey(caseId, optionId);
  const review = reviewFor(optionId, caseId);
  const draft = state.drafts[key];
  const scores = { ...defaultScores(), ...(review?.scores || {}), ...(draft?.scores || {}) };
  const tags = draft?.tags || review?.tags || [];
  const comment = draft?.comment ?? review?.comment ?? "";
  return {
    review,
    draft,
    scores,
    tags,
    comment,
    total: draft ? totalFromScores(scores) : review ? review.totalScore : totalFromScores(scores),
  };
}

function formKey(form) {
  return reviewKey(form.dataset.caseId, form.dataset.optionId);
}

function formPayload(form) {
  const scores = {};
  form.querySelectorAll("[data-score]").forEach((input) => {
    scores[input.dataset.score] = Number(input.value);
  });
  return {
    caseId: form.dataset.caseId,
    optionId: form.dataset.optionId,
    scores,
    tags: [...form.querySelectorAll(".tag-button.active")].map((button) => button.dataset.tag),
    comment: form.querySelector("[data-comment]")?.value || "",
  };
}

function updateDraftFromForm(form) {
  const payload = formPayload(form);
  state.drafts[formKey(form)] = {
    scores: payload.scores,
    tags: payload.tags,
    comment: payload.comment,
  };
  updateScorePills(payload.caseId, payload.optionId, totalFromScores(payload.scores), true);
}

function pairedForms(caseId, optionId) {
  return [...document.querySelectorAll(`[data-case-id="${CSS.escape(caseId)}"][data-option-id="${CSS.escape(optionId)}"]`)]
    .filter((el) => el.matches("[data-review-form], [data-lightbox-form]"));
}

function syncPairedForms(sourceForm) {
  const payload = formPayload(sourceForm);
  for (const form of pairedForms(payload.caseId, payload.optionId)) {
    if (form === sourceForm) continue;
    form.querySelectorAll("[data-score]").forEach((input) => {
      const value = payload.scores[input.dataset.score];
      if (value !== undefined) input.value = value;
      const output = input.closest(".score-row")?.querySelector(`[data-score-value="${input.dataset.score}"]`);
      if (output) output.textContent = input.value;
    });
    form.querySelectorAll(".tag-button").forEach((button) => {
      button.classList.toggle("active", payload.tags.includes(button.dataset.tag));
    });
    const comment = form.querySelector("[data-comment]");
    if (comment) comment.value = payload.comment;
  }
}

function updateScorePills(caseId, optionId, total, isDraft = false) {
  document.querySelectorAll(`[data-score-pill][data-case-id="${CSS.escape(caseId)}"][data-option-id="${CSS.escape(optionId)}"]`).forEach((pill) => {
    pill.textContent = `${isDraft ? "预览" : "我的"} ${total}`;
  });
}

function hydrateReviewer() {
  try {
    const raw = localStorage.getItem("blindreview.reviewer");
    state.reviewer = raw ? JSON.parse(raw) : null;
  } catch {
    state.reviewer = null;
  }
  state.revealUnlocked = false;
  state.revealPassword = null;
}

function saveReviewer(name) {
  const existing = state.reviewer;
  state.reviewer = { id: existing?.guest ? uid() : existing?.id || uid(), name: name.trim().slice(0, 40), guest: false };
  localStorage.setItem("blindreview.reviewer", JSON.stringify(state.reviewer));
}

function saveGuestReviewer() {
  state.reviewer = { id: "guest", name: "仅浏览", guest: true };
  localStorage.setItem("blindreview.reviewer", JSON.stringify(state.reviewer));
}

function render() {
  const [title, subtitle] = pageMeta[state.page] || pageMeta.overview;
  document.getElementById("app").innerHTML = `
    <div class="app-shell">
      <aside class="sidebar">
        <div class="brand">
          <div class="brand-mark">盲</div>
          <div>
            <div class="brand-title">AI图像盲测评审</div>
            <div class="brand-subtitle">盲评工作台</div>
          </div>
        </div>
        <nav class="nav">
          ${navItems.map(([key, icon, label]) => `
            <button class="nav-button ${state.page === key ? "active" : ""}" data-page="${key}" type="button">
              <span class="nav-icon">${icon}</span><span>${label}</span>
            </button>
          `).join("")}
        </nav>
        <div class="side-panel">
          <strong>评审原则</strong><br />
          先看图和表达质量，再看技术路线。默认隐藏 A-E 映射，会议复盘阶段再揭盲。
        </div>
        <div class="reviewer-chip">
          <div class="muted">${state.reviewer?.guest ? "当前模式" : "当前评审者"}</div>
          <div class="reviewer-name">${escapeHtml(state.reviewer?.name || "未填写")}</div>
          <button class="ghost-button" data-action="change-reviewer" type="button">${state.reviewer?.guest ? "填写姓名参与评审" : "更换姓名"}</button>
        </div>
      </aside>
      <main class="main">
        <header class="topbar">
          <div>
            <div class="page-title">${title}</div>
            <div class="page-subtitle">${subtitle}</div>
          </div>
          <div class="top-actions">
            <span class="status-dot">localhost:5190</span>
            <button class="ghost-button" data-action="export-reviews" type="button">导出评分</button>
            <button class="button" data-action="export-conclusions" type="button">导出结论</button>
          </div>
        </header>
        <div class="content">${renderPage()}</div>
      </main>
    </div>
    ${state.reviewer ? "" : renderReviewerModal()}
    ${state.revealPrompt ? renderRevealPasswordModal() : ""}
    ${state.lightbox ? renderLightbox() : ""}
  `;
}

function renderPage() {
  if (!state.experiment) return `<div class="section"><div class="section-body empty">正在加载实验数据...</div></div>`;
  if (state.page === "compare") return renderComparePage();
  if (state.page === "dashboard") return state.revealUnlocked ? renderDashboardPage() : renderRevealLockedPage();
  return renderOverviewPage();
}

function renderOverviewPage() {
  const totalOptions = state.experiment.cases.reduce((sum, item) => sum + item.options.length, 0);
  const reviewerCount = state.summary?.reviewerCount || 0;
  const reviewCount = state.summary?.reviewCount || 0;
  return `
    <section class="section">
      <div class="section-body">
        <div class="metrics-grid">
          <div class="metric"><div class="metric-label">测试用例</div><div class="metric-value">${state.experiment.cases.length}</div><div class="metric-foot">覆盖多种 AI 绘图场景</div></div>
          <div class="metric"><div class="metric-label">待评图片</div><div class="metric-value">${totalOptions}</div><div class="metric-foot">10 个用例 × 5 种方案</div></div>
          <div class="metric"><div class="metric-label">参评人数</div><div class="metric-value">${reviewerCount}</div><div class="metric-foot">按评审身份去重统计</div></div>
          <div class="metric"><div class="metric-label">已提交评分</div><div class="metric-value">${reviewCount}</div><div class="metric-foot">每人每图保留最新一次</div></div>
        </div>
      </div>
    </section>

    <section class="section">
      <div class="section-header">
        <div><div class="section-title">实验目的</div><div class="section-note">${escapeHtml(state.experiment.purpose)}</div></div>
      </div>
      <div class="section-body">
        <div class="table-wrap">
          <table>
            <thead><tr><th>方案</th><th>用户场景</th><th>技术复杂度</th><th>核心验证点</th><th>策略</th></tr></thead>
            <tbody>
              ${Object.entries(state.experiment.schemes).map(([key, item]) => `
                <tr>
                  <td><strong>${key}</strong> ${escapeHtml(item.title)}</td>
                  <td>${escapeHtml(item.scenario)}</td>
                  <td>${escapeHtml(item.complexity)}</td>
                  <td>${escapeHtml(item.validation)}</td>
                  <td>${escapeHtml(item.strategy)}</td>
                </tr>
              `).join("")}
            </tbody>
          </table>
        </div>
      </div>
    </section>

    <section class="section">
      <div class="section-header">
        <div><div class="section-title">总体耗时对比</div><div class="section-note">单位：秒，来自生成结果表</div></div>
      </div>
      <div class="section-body">${renderElapsedBars()}</div>
    </section>

    <section class="section">
      <div class="section-header">
        <div><div class="section-title">10 个测试用例</div><div class="section-note">点击进入对比页后可逐个查看和评分</div></div>
        <button class="button" data-page="compare" type="button">开始评审</button>
      </div>
      <div class="section-body">
        <div class="case-list">
          ${state.experiment.cases.map((item) => `
            <div class="case-row">
              <div class="case-title">${escapeHtml(item.title)} · ${escapeHtml(item.template || "未标注模板")}</div>
              <div class="case-prompt">${escapeHtml(item.prompt)}</div>
            </div>
          `).join("")}
        </div>
      </div>
    </section>
  `;
}

function renderElapsedBars() {
  const rows = state.summary?.schemeStats || [];
  const maxValue = Math.max(1, ...rows.map((item) => item.avgElapsedSeconds || 0));
  return `
    <div class="bar-list">
      ${rows.map((item) => `
        <div class="bar-row">
          <strong>${item.scheme}</strong>
          <div class="bar-track"><div class="bar-fill" style="width:${Math.max(3, ((item.avgElapsedSeconds || 0) / maxValue) * 100)}%"></div></div>
          <span class="muted">${fmt(item.avgElapsedSeconds, "-")}s</span>
        </div>
      `).join("")}
    </div>
  `;
}

function renderCaseControls(note = "选择要查看的测试用例") {
  return `
    <div class="control-row">
      <div class="field case-selector">
        <label>${note}</label>
        <select data-action="case-select">
          ${state.experiment.cases.map((item) => `
            <option value="${item.id}" ${item.id === state.activeCaseId ? "selected" : ""}>
              用例 ${item.caseNo}：${escapeHtml(clampText(item.prompt, 42))}
            </option>
          `).join("")}
        </select>
      </div>
      <button class="toggle ${state.revealMode ? "active" : ""}" data-action="toggle-reveal" type="button">
        ${state.revealMode ? "已揭盲：显示 A-E" : "盲评模式：隐藏 A-E"}
      </button>
    </div>
  `;
}

function renderRevealLockedPage() {
  return `
    <section class="section">
      <div class="section-body">
        <div class="empty">
          <div class="section-title">结论看板需要揭盲密码</div>
          <div class="section-note" style="margin:8px 0 14px">输入密码后才能查看 A-E 真实方案、方案均分和决策结论。</div>
          <button class="button" data-action="unlock-reveal" type="button">输入揭盲密码</button>
        </div>
      </div>
    </section>
  `;
}

function renderPromptPanel(testCase) {
  return `
    <section class="section">
      <div class="section-body prompt-panel">
        ${renderCaseControls()}
        <div class="prompt-text">${escapeHtml(testCase.prompt)}</div>
        <div class="palette-row">
          <strong>目标色卡</strong>
          ${swatches(testCase.targetPalette)}
          <span class="muted">模板：${escapeHtml(testCase.template || "未标注")}</span>
        </div>
      </div>
    </section>
  `;
}

function renderComparePage() {
  const testCase = getCase();
  return `
    ${renderPromptPanel(testCase)}
    <section class="section">
      <div class="section-header">
        <div><div class="section-title">${escapeHtml(testCase.title)} 看图评审</div><div class="section-note">点击图片可全屏浏览；图片下方可直接评分和留言；保存后结论看板会更新</div></div>
      </div>
      <div class="section-body">
        <div class="image-grid">
          ${testCase.options.map((option) => renderImageCard(option, testCase.id)).join("")}
        </div>
      </div>
    </section>
  `;
}

function renderImageCard(option, caseId, compact = false) {
  const formState = reviewFormState(option.id, caseId);
  const revealTitle = state.revealMode && option.schemeName
    ? `${option.schemeName} · ${option.schemeTitle}`
    : "策略信息已隐藏";
  const revealStrategy = state.revealMode && option.strategy ? option.strategy : "盲评阶段不显示 A-E 与策略类型";
  const paletteText = state.revealMode ? option.paletteLabel : "盲评阶段隐藏";
  return `
    <article class="image-card">
      <div class="image-card-header">
        <div class="option-label">${escapeHtml(option.blindLabel)}${state.revealMode && option.scheme ? ` / ${option.scheme}` : ""}</div>
        <span class="score-pill" data-score-pill data-case-id="${escapeHtml(caseId)}" data-option-id="${escapeHtml(option.id)}">${formState.draft ? `预览 ${formState.total}` : formState.review ? `我的 ${formState.total}` : `预设 ${formState.total}`}</span>
      </div>
      <button class="image-frame" data-action="open-lightbox" data-case-id="${escapeHtml(caseId)}" data-option-id="${escapeHtml(option.id)}" type="button" title="点击放大全屏浏览">
        <img src="${escapeHtml(option.imageUrl)}" alt="${escapeHtml(option.blindLabel)}" loading="lazy" />
      </button>
      <div class="meta-list">
        <div><strong>生成耗时</strong> ${fmt(option.elapsedSeconds, "-")} 秒</div>
        <div><strong>使用色卡</strong> ${escapeHtml(paletteText)} ${state.revealMode ? swatches(option.palette) : ""}</div>
        <div><strong>方案类型</strong> ${escapeHtml(revealTitle)}</div>
        <div><strong>策略说明</strong> ${escapeHtml(revealStrategy)}</div>
      </div>
      ${renderReviewForm(option, caseId, formState, compact)}
    </article>
  `;
}

function renderReviewForm(option, caseId, formState, compact) {
  const readOnly = state.reviewer?.guest;
  return `
    <div class="review-form ${readOnly ? "readonly" : ""}" data-review-form="${escapeHtml(option.id)}" data-case-id="${escapeHtml(caseId)}" data-option-id="${escapeHtml(option.id)}">
      ${readOnly ? `<div class="readonly-note">仅浏览模式下无法打分评审。填写评审人姓名后可参与评分。</div>` : ""}
      ${renderReviewFormBody(formState, readOnly)}
      <button class="${readOnly ? "ghost-button" : "button"}" data-action="${readOnly ? "change-reviewer" : "save-review"}" data-case-id="${escapeHtml(caseId)}" data-option-id="${escapeHtml(option.id)}" type="button">${readOnly ? "填写姓名后评分" : formState.review ? "更新评分" : "保存评分"}</button>
    </div>
  `;
}

function renderReviewFormBody(formState, readOnly) {
  const criteria = state.experiment.criteria;
  const tags = state.experiment.quickTags || [];
  const scores = formState.scores || defaultScores();
  const selectedTags = new Set(formState.tags || []);
  return `
    ${criteria.map((item) => `
      <div class="score-row">
        <label title="${escapeHtml(item.description)}">${escapeHtml(item.label.replace("度", ""))}</label>
        <input type="range" min="1" max="5" step="1" value="${scores[item.key] ?? 3}" data-score="${item.key}" ${readOnly ? "disabled" : ""} />
        <strong data-score-value="${item.key}">${scores[item.key] ?? 3}</strong>
      </div>
    `).join("")}
    <div class="tag-row">
      ${tags.map((tag) => `
        <button class="tag-button ${selectedTags.has(tag) ? "active" : ""} ${tag.includes("风险") || tag.includes("不建议") || tag.includes("偏离") || tag.includes("抢眼") || tag.includes("不足") || tag.includes("影响") || tag.includes("不稳定") ? "risk" : ""}" data-tag="${escapeHtml(tag)}" type="button" ${readOnly ? "disabled" : ""}>${escapeHtml(tag)}</button>
      `).join("")}
    </div>
    <textarea class="comment-input" placeholder="留下判断依据、风险或优化建议" data-comment ${readOnly ? "disabled" : ""}>${escapeHtml(formState.comment || "")}</textarea>
  `;
}

function renderDashboardPage() {
  const summary = state.summary;
  return `
    <section class="section">
      <div class="section-body">
        <div class="metrics-grid">
          <div class="metric"><div class="metric-label">参评人数</div><div class="metric-value">${summary?.reviewerCount || 0}</div><div class="metric-foot">按评审身份去重</div></div>
          <div class="metric"><div class="metric-label">评分记录</div><div class="metric-value">${summary?.reviewCount || 0}</div><div class="metric-foot">每人每图最新记录</div></div>
          <div class="metric"><div class="metric-label">最高均分方案</div><div class="metric-value">${bestScheme()?.scheme || "待评"}</div><div class="metric-foot">${bestScheme()?.avgTotal ? `${bestScheme().avgTotal} 分` : "等待评分"}</div></div>
          <div class="metric"><div class="metric-label">推荐采用率最高</div><div class="metric-value">${bestRecommend()?.scheme || "待评"}</div><div class="metric-foot">${bestRecommend()?.recommendationRate != null ? `${bestRecommend().recommendationRate}%` : "等待标签"}</div></div>
        </div>
      </div>
    </section>

    <div class="dashboard-grid">
      <section class="section">
        <div class="section-header">
          <div><div class="section-title">各方案平均分</div><div class="section-note">揭盲汇总，来自全部评审提交</div></div>
        </div>
        <div class="section-body">${renderScoreBars()}</div>
      </section>
      <section class="section">
        <div class="section-header">
          <div><div class="section-title">关键决策</div><div class="section-note">用于会议结论导出</div></div>
        </div>
        <div class="section-body">
          <div class="bar-list">
            ${(summary?.conclusions || []).map((row) => `
              <div class="decision">
                <div class="decision-title">${escapeHtml(row[0])}</div>
                <div class="decision-result">${escapeHtml(row[1])}</div>
                <div class="decision-evidence">${escapeHtml(row[2])}</div>
              </div>
            `).join("")}
          </div>
        </div>
      </section>
    </div>

    <section class="section">
      <div class="section-header">
        <div><div class="section-title">对比问题</div><div class="section-note">A vs B、C vs D、E 默认自由模式</div></div>
      </div>
      <div class="section-body">
        <div class="compare-grid">
          ${renderComparisonCard("A vs B 质量差异", summary?.comparisons?.avsB)}
          ${renderComparisonCard("C vs D 质量差异", summary?.comparisons?.cvsD)}
          ${renderFreeModeCard()}
        </div>
      </div>
    </section>

    <section class="section">
      <div class="section-header">
        <div><div class="section-title">稳定性与问题标签</div><div class="section-note">查看分歧、低分样本和高频问题，辅助会议复盘</div></div>
      </div>
      <div class="section-body">${renderStabilityInsights()}</div>
    </section>

    <section class="section">
      <div class="section-header">
        <div><div class="section-title">每个用例的最高分方案</div><div class="section-note">盲评标签与真实方案同时显示，方便复盘</div></div>
      </div>
      <div class="section-body">
        <div class="table-wrap">
          <table>
            <thead><tr><th>用例</th><th>Prompt</th><th>最高方案</th><th>真实方案</th><th>均分</th><th>推荐采用率</th><th>风险率</th></tr></thead>
            <tbody>
              ${(summary?.perCaseWinners || []).map((item) => `
                <tr>
                  <td>用例 ${item.caseNo}</td>
                  <td>${escapeHtml(item.prompt)}</td>
                  <td>${escapeHtml(item.winner?.blindLabel || "待评")}</td>
                  <td>${escapeHtml(item.winner?.schemeName || "待评")}</td>
                  <td>${fmt(item.winner?.avgTotal)}</td>
                  <td>${percent(item.winner?.recommendationRate)}</td>
                  <td>${percent(item.winner?.riskRate)}</td>
                </tr>
              `).join("")}
            </tbody>
          </table>
        </div>
      </div>
    </section>
  `;
}

function bestScheme() {
  return [...(state.summary?.schemeStats || [])]
    .filter((item) => item.avgTotal != null)
    .sort((a, b) => b.avgTotal - a.avgTotal)[0];
}

function bestRecommend() {
  return [...(state.summary?.schemeStats || [])]
    .filter((item) => item.recommendationRate != null)
    .sort((a, b) => b.recommendationRate - a.recommendationRate)[0];
}

function renderScoreBars() {
  const rows = state.summary?.schemeStats || [];
  const criteria = state.summary?.criteria || state.experiment.criteria || [];
  return `
    <div class="bar-list">
      ${rows.map((item) => `
        <div class="bar-row">
          <strong>${item.scheme}</strong>
          <div class="bar-track"><div class="bar-fill" style="width:${Math.max(3, item.avgTotal || 0)}%"></div></div>
          <span class="muted">${fmt(item.avgTotal)}分</span>
        </div>
      `).join("")}
    </div>
    <div class="table-wrap" style="margin-top:16px">
      <table>
        <thead>
          <tr>
            <th>方案</th>
            <th>综合分</th>
            ${criteria.map((item) => `<th>${escapeHtml(item.label)}</th>`).join("")}
            <th>稳定性</th>
            <th>推荐采用率</th>
            <th>风险率</th>
            <th>平均耗时</th>
            <th>记录数</th>
          </tr>
        </thead>
        <tbody>
          ${rows.map((item) => `
            <tr>
              <td><strong>${item.scheme}</strong> ${escapeHtml(item.title)}</td>
              <td>${fmt(item.avgTotal)}分</td>
              ${criteria.map((criterion) => `<td>${fmt(item.avgScores?.[criterion.key])}</td>`).join("")}
              <td>${escapeHtml(item.stability || "待评")} ${item.stdDevTotal == null ? "" : `<span class="muted">σ ${item.stdDevTotal}</span>`}</td>
              <td>${percent(item.recommendationRate)}</td>
              <td>${percent(item.riskRate)}</td>
              <td>${fmt(item.avgElapsedSeconds, "-")}秒</td>
              <td>${item.reviewCount}</td>
            </tr>
          `).join("")}
        </tbody>
      </table>
    </div>
  `;
}

function renderComparisonCard(title, comparison) {
  const quality = comparison?.qualityDelta;
  const time = comparison?.timeDelta;
  const stability = comparison?.stabilityDelta;
  const rec = comparison?.recommendationDelta;
  const risk = comparison?.riskDelta;
  return `
    <div class="decision">
      <div class="decision-title">${escapeHtml(title)}</div>
      <div class="decision-result">${quality == null ? "待评" : `${quality > 0 ? "+" : ""}${quality} 分`}</div>
      <div class="decision-evidence">
        耗时差异：${time == null ? "待评" : `${time > 0 ? "+" : ""}${time} 秒`}；
        稳定性差异：${stability == null ? "待评" : `${stability > 0 ? "+" : ""}${stability}`}；
        推荐采用率差异：${rec == null ? "待评" : `${rec > 0 ? "+" : ""}${rec}%`}；
        风险率差异：${risk == null ? "待评" : `${risk > 0 ? "+" : ""}${risk}%`}。
      </div>
    </div>
  `;
}

function renderFreeModeCard() {
  const e = state.summary?.schemeStats?.find((item) => item.scheme === "E");
  return `
    <div class="decision">
      <div class="decision-title">方案 E 是否默认开放</div>
      <div class="decision-result">${e?.avgTotal == null ? "待评" : e.avgTotal >= 75 && e.recommendationRate >= 40 && e.riskRate <= 20 ? "可限制开放" : e.avgTotal >= 68 && e.riskRate <= 30 ? "限制开放" : "建议作为探索模式"}</div>
      <div class="decision-evidence">总分 ${fmt(e?.avgTotal)}，推荐采用率 ${percent(e?.recommendationRate)}，风险率 ${percent(e?.riskRate)}，稳定性 ${escapeHtml(e?.stability || "待评")}。</div>
    </div>
  `;
}

function renderStabilityInsights() {
  const rows = state.summary?.schemeStats || [];
  return `
    <div class="scheme-grid">
      ${rows.map((item) => `
        <div class="decision">
          <div class="decision-title">方案 ${escapeHtml(item.scheme)} · ${escapeHtml(item.stability || "待评")}</div>
          <div class="decision-result">${fmt(item.avgTotal)}分</div>
          <div class="decision-evidence">
            分歧标准差 ${fmt(item.stdDevTotal)}；低分记录 ${item.lowScoreCount || 0} 条；胜出用例 ${item.caseWinCount || 0} 个。<br />
            高频标签：${item.tagCounts?.length ? item.tagCounts.slice(0, 4).map((tag) => `${escapeHtml(tag.tag)} ${tag.count}`).join("；") : "暂无"}<br />
            最低样本：${item.lowestOption ? `用例 ${item.lowestOption.caseNo} ${item.lowestOption.blindLabel}，${item.lowestOption.avgTotal}分` : "待评"}
          </div>
        </div>
      `).join("")}
    </div>
  `;
}

function renderReviewerModal() {
  return `
    <div class="modal-backdrop">
      <div class="modal">
        <div class="modal-header">
          <div class="modal-title">评审人姓名</div>
          <div class="section-note">填写姓名可参与评分；也可以仅浏览平台内容。</div>
        </div>
        <div class="modal-body">
          <input type="text" data-reviewer-input maxlength="40" />
          <button class="button" data-action="save-reviewer" type="button">进入评审</button>
          <button class="ghost-button" data-action="guest-reviewer" type="button">仅浏览</button>
        </div>
      </div>
    </div>
  `;
}

function renderRevealPasswordModal() {
  return `
    <div class="modal-backdrop">
      <div class="modal">
        <div class="modal-header">
          <div class="modal-title">输入揭盲密码</div>
          <div class="section-note">验证后才能查看 A-E 真实方案、方案均分和会议结论。</div>
        </div>
        <div class="modal-body">
          <input type="password" data-reveal-input autocomplete="current-password" />
          ${state.revealError ? `<div class="readonly-note">${escapeHtml(state.revealError)}</div>` : ""}
          <button class="button" data-action="submit-reveal-password" type="button">查看结论看板</button>
          <button class="ghost-button" data-action="cancel-reveal-password" type="button">取消</button>
        </div>
      </div>
    </div>
  `;
}

function renderLightbox() {
  const testCase = lightboxCase();
  const option = lightboxOption();
  if (!testCase || !option) return "";
  const currentIndex = testCase.options.findIndex((item) => item.id === option.id);
  const title = `${testCase.title} · ${option.blindLabel}${state.revealMode && option.scheme ? ` / ${option.scheme}` : ""}`;
  const formState = reviewFormState(option.id, testCase.id);
  const readOnly = state.reviewer?.guest;
  return `
    <div class="lightbox" data-action="close-lightbox">
      <div class="lightbox-top" data-lightbox-stop>
        <div>
          <div class="lightbox-title">${escapeHtml(title)}</div>
          <div class="lightbox-subtitle">${escapeHtml(testCase.prompt)}</div>
        </div>
        <button class="lightbox-close" data-action="close-lightbox" type="button" aria-label="关闭全屏预览">关闭</button>
      </div>
      <div class="lightbox-body" data-lightbox-stop>
        <div class="lightbox-image-area">
          <button class="lightbox-nav lightbox-prev" data-action="lightbox-prev" type="button" aria-label="上一张">&#8249;</button>
          <img class="lightbox-image" src="${escapeHtml(option.imageUrl)}" alt="${escapeHtml(title)}" />
          <button class="lightbox-nav lightbox-next" data-action="lightbox-next" type="button" aria-label="下一张">&#8250;</button>
        </div>
        <div class="lightbox-scoring-panel">
          <div class="lb-panel-header">
            <div class="lb-panel-title">${escapeHtml(option.blindLabel)}</div>
            <span class="score-pill" data-score-pill data-case-id="${escapeHtml(testCase.id)}" data-option-id="${escapeHtml(option.id)}">${formState.draft ? `预览 ${formState.total}` : formState.review ? `我的 ${formState.total}` : `预设 ${formState.total}`}</span>
          </div>
          <div class="lb-panel-meta">
            <span>生成耗时 ${fmt(option.elapsedSeconds, "-")} 秒</span>
            <span>· ${currentIndex + 1} / ${testCase.options.length}</span>
          </div>
          ${readOnly ? `<div class="lb-readonly-note">仅浏览模式 — 填写姓名可评分</div>` : ""}
          <div class="lb-panel-form" data-lightbox-form="${escapeHtml(option.id)}" data-case-id="${escapeHtml(testCase.id)}" data-option-id="${escapeHtml(option.id)}">
            ${renderReviewFormBody(formState, readOnly)}
          </div>
          <button class="button lb-save-btn" data-action="save-review" data-case-id="${escapeHtml(testCase.id)}" data-option-id="${escapeHtml(option.id)}" type="button" ${readOnly ? "disabled" : ""}>${formState.review ? "更新评分" : "保存评分"}</button>
        </div>
      </div>
    </div>
  `;
}

function moveLightbox(direction) {
  const testCase = lightboxCase();
  if (!testCase?.options?.length) return;
  const index = testCase.options.findIndex((option) => option.id === state.lightbox?.optionId);
  const nextIndex = (index + direction + testCase.options.length) % testCase.options.length;
  state.lightbox = { caseId: testCase.id, optionId: testCase.options[nextIndex].id };
  render();
}

function showToast(message) {
  const old = document.querySelector(".toast");
  if (old) old.remove();
  const toast = document.createElement("div");
  toast.className = "toast";
  toast.textContent = message;
  document.body.appendChild(toast);
  setTimeout(() => toast.remove(), 2200);
}

async function unlockReveal() {
  if (state.revealUnlocked && state.revealedExperiment && state.revealPassword) {
    return true;
  }

  state.revealPrompt = true;
  state.revealError = "";
  render();
  setTimeout(() => document.querySelector("[data-reveal-input]")?.focus(), 0);
  return false;
}

async function submitRevealPassword() {
  const password = document.querySelector("[data-reveal-input]")?.value?.trim();
  if (!password) {
    state.revealError = "请输入揭盲密码";
    render();
    setTimeout(() => document.querySelector("[data-reveal-input]")?.focus(), 0);
    return false;
  }
  try {
    await loadRevealIfNeeded(password);
    state.revealUnlocked = true;
    state.revealPassword = password;
    state.revealPrompt = false;
    state.revealError = "";
    const pendingDownload = state.pendingDownload;
    state.pendingDownload = null;
    showToast("揭盲已开启");
    render();
    if (pendingDownload) {
      await downloadProtectedCsv(pendingDownload.url, pendingDownload.fileName);
    }
    return true;
  } catch (error) {
    state.revealError = error.message || "揭盲失败";
    render();
    setTimeout(() => document.querySelector("[data-reveal-input]")?.focus(), 0);
    return false;
  }
}

async function downloadProtectedCsv(url, fileName) {
  const unlocked = await unlockReveal();
  if (!unlocked) {
    state.pendingDownload = { url, fileName };
    return;
  }
  const response = await fetch(url, { headers: { "X-Reveal-Password": state.revealPassword } });
  if (!response.ok) {
    const payload = await response.json().catch(() => ({}));
    showToast(payload.error || "导出失败");
    return;
  }
  const blob = await response.blob();
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(link.href);
}

async function saveCurrentReview(optionId, trigger) {
  if (!state.reviewer || state.reviewer.guest) {
    showToast("请先填写评审人姓名");
    return;
  }
  const triggerCaseId = trigger?.dataset?.caseId || trigger?.closest("[data-case-id]")?.dataset.caseId || state.activeCaseId;
  const form = trigger?.closest("[data-review-form], [data-lightbox-form]")
    || document.querySelector(`[data-lightbox-form="${CSS.escape(optionId)}"][data-case-id="${CSS.escape(triggerCaseId)}"]`)
    || document.querySelector(`[data-review-form="${CSS.escape(optionId)}"][data-case-id="${CSS.escape(triggerCaseId)}"]`);
  if (!form) return;
  updateDraftFromForm(form);
  const payload = formPayload(form);
  await api("/api/reviews", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      reviewerName: state.reviewer.name,
      reviewerId: state.reviewer.id,
      caseId: payload.caseId,
      optionId,
      scores: payload.scores,
      tags: payload.tags,
      comment: payload.comment,
    }),
  });
  delete state.drafts[formKey(form)];
  await refreshLiveData();
  render();
  showToast("评分已保存");
}

function setPage(page) {
  const normalizedPage = page === "score" ? "compare" : page;
  state.page = pageMeta[normalizedPage] ? normalizedPage : "overview";
  location.hash = state.page;
  render();
}

function wireEvents() {
  document.addEventListener("click", async (event) => {
    const pageButton = event.target.closest("[data-page]");
    if (pageButton) {
      setPage(pageButton.dataset.page);
      return;
    }

    const action = event.target.closest("[data-action]")?.dataset.action;
    if (!action) return;

    if (action === "toggle-reveal") {
      if (state.revealMode) {
        state.revealMode = false;
        render();
        return;
      }
      const unlocked = await unlockReveal();
      if (!unlocked) return;
      state.revealMode = true;
      render();
      return;
    }

    if (action === "open-lightbox") {
      const target = event.target.closest("[data-option-id]");
      state.lightbox = { caseId: target.dataset.caseId, optionId: target.dataset.optionId };
      render();
      return;
    }

    if (action === "close-lightbox") {
      if (event.target.closest("[data-lightbox-stop]") && !event.target.closest(".lightbox-close")) return;
      state.lightbox = null;
      render();
      return;
    }

    if (action === "lightbox-prev") {
      event.stopPropagation();
      moveLightbox(-1);
      return;
    }

    if (action === "lightbox-next") {
      event.stopPropagation();
      moveLightbox(1);
      return;
    }

    if (action === "unlock-reveal") {
      await unlockReveal();
      return;
    }

    if (action === "submit-reveal-password") {
      await submitRevealPassword();
      return;
    }

    if (action === "cancel-reveal-password") {
      state.revealPrompt = false;
      state.revealError = "";
      render();
      return;
    }

    if (action === "export-reviews") {
      await downloadProtectedCsv("/api/export/reviews.csv", `blind-review-details-${new Date().toISOString().slice(0, 10)}.csv`);
      return;
    }

    if (action === "export-conclusions") {
      await downloadProtectedCsv("/api/export/conclusions.csv", `blind-review-conclusions-${new Date().toISOString().slice(0, 10)}.csv`);
      return;
    }

    if (action === "save-review") {
      await saveCurrentReview(event.target.closest("[data-option-id]").dataset.optionId, event.target);
      return;
    }

    if (action === "save-reviewer") {
      const input = document.querySelector("[data-reviewer-input]");
      const name = input?.value?.trim();
      if (!name) {
        showToast("请输入评审人姓名");
        return;
      }
      saveReviewer(name);
      render();
      return;
    }

    if (action === "guest-reviewer") {
      saveGuestReviewer();
      render();
      return;
    }

    if (action === "change-reviewer") {
      state.reviewer = null;
      localStorage.removeItem("blindreview.reviewer");
      render();
      return;
    }
  });

  document.addEventListener("input", (event) => {
    if (event.target.matches("[data-score]")) {
      const output = event.target.closest(".score-row")?.querySelector(`[data-score-value="${event.target.dataset.score}"]`);
      if (output) output.textContent = event.target.value;
      const form = event.target.closest("[data-review-form], [data-lightbox-form]");
      if (form) {
        updateDraftFromForm(form);
        syncPairedForms(form);
      }
    }
    if (event.target.matches("[data-comment]")) {
      const form = event.target.closest("[data-review-form], [data-lightbox-form]");
      if (form) {
        updateDraftFromForm(form);
        syncPairedForms(form);
      }
    }
  });

  document.addEventListener("click", (event) => {
    const tag = event.target.closest(".tag-button");
    if (tag) {
      tag.classList.toggle("active");
      const form = tag.closest("[data-review-form], [data-lightbox-form]");
      if (form) {
        updateDraftFromForm(form);
        syncPairedForms(form);
      }
    }
  });

  document.addEventListener("change", (event) => {
    if (event.target.matches("[data-action='case-select']")) {
      state.activeCaseId = event.target.value;
      render();
    }
  });

  window.addEventListener("hashchange", () => {
    const hashPage = location.hash.slice(1);
    state.page = hashPage === "score" ? "compare" : pageMeta[hashPage] ? hashPage : "overview";
    if (hashPage === "score") location.hash = "compare";
    render();
  });

  window.addEventListener("keydown", (event) => {
    if (state.revealPrompt && event.key === "Enter") {
      event.preventDefault();
      submitRevealPassword();
      return;
    }
    if (!state.lightbox) return;
    if (event.key === "Escape") {
      state.lightbox = null;
      render();
    }
    if (event.key === "ArrowLeft") moveLightbox(-1);
    if (event.key === "ArrowRight") moveLightbox(1);
  });
}

async function init() {
  hydrateReviewer();
  const hashPage = location.hash.slice(1);
  state.page = hashPage === "score" ? "compare" : pageMeta[hashPage] ? hashPage : "overview";
  if (hashPage === "score") location.hash = "compare";
  wireEvents();
  try {
    await loadData();
  } catch (error) {
    document.getElementById("app").innerHTML = `
      <div class="content">
        <section class="section"><div class="section-body empty">${escapeHtml(error.message)}</div></section>
      </div>
    `;
    return;
  }
  render();
}

init();
