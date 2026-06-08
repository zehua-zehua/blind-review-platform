import fs from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

const rootDir = path.dirname(fileURLToPath(import.meta.url));
const publicDir = path.join(rootDir, "public");
const dataDir = path.join(rootDir, "data");
const imageDir = path.join(dataDir, "images");
const publicExperimentPath = path.join(dataDir, "experiment.public.json");
const privateExperimentPath = path.join(dataDir, "experiment.private.json");
const reviewsPath = path.join(dataDir, "reviews.json");
const port = Number(process.env.PORT || 5190);
const host = process.env.HOST || "0.0.0.0";
const revealPassword = process.env.REVEAL_PASSWORD || "changeme";
let mutationQueue = Promise.resolve();

const scoreKeys = ["unity", "hierarchy", "semantic", "aesthetic", "interference"];
const defaultCriteria = [
  { key: "unity", label: "配色统一度", weight: 25 },
  { key: "hierarchy", label: "配色层级感", weight: 20 },
  { key: "semantic", label: "场景语义适配度", weight: 20 },
  { key: "aesthetic", label: "专业审美完成度", weight: 20 },
  { key: "interference", label: "配色干扰控制", weight: 15 },
];
const recommendationTags = new Set(["最推荐上线", "适合做案例", "适合作为增强模式", "适合高质量增强模式"]);
const riskTagPatterns = ["风险", "错误", "有误", "混乱", "不足", "不建议", "误导", "影响判断"];

const mimeTypes = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".csv": "text/csv; charset=utf-8",
};

function sendJson(res, status, payload) {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "Content-Type, X-Reveal-Password",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS, HEAD",
  });
  res.end(JSON.stringify(payload));
}

function sendText(res, status, text, contentType = "text/plain; charset=utf-8", headers = {}) {
  res.writeHead(status, { "Content-Type": contentType, ...headers });
  res.end(text);
}

function parsePathname(url = "/") {
  try {
    return new URL(url, "http://localhost").pathname;
  } catch {
    return "/";
  }
}

function isRevealAuthorized(req) {
  return String(req.headers["x-reveal-password"] || "") === revealPassword;
}

async function readJson(req) {
  let body = "";
  for await (const chunk of req) {
    body += chunk;
    if (Buffer.byteLength(body, "utf8") > 1024 * 1024) {
      const error = new Error("请求体过大");
      error.status = 413;
      throw error;
    }
  }
  return body ? JSON.parse(body) : {};
}

async function readJsonFile(filePath, fallback) {
  try {
    return JSON.parse(await fs.readFile(filePath, "utf8"));
  } catch {
    return fallback;
  }
}

async function writeJsonAtomic(filePath, payload) {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const tempPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  await fs.writeFile(tempPath, JSON.stringify(payload, null, 2), "utf8");
  await fs.rename(tempPath, filePath);
}

function queueMutation(action) {
  const next = mutationQueue.then(action, action);
  mutationQueue = next.catch(() => {});
  return next;
}

async function getPrivateExperiment() {
  const data = await readJsonFile(privateExperimentPath, null);
  if (!data) {
    const error = new Error("实验数据未导入，请先运行 npm run import");
    error.status = 503;
    throw error;
  }
  return data;
}

async function getPublicExperiment() {
  const data = await readJsonFile(publicExperimentPath, null);
  if (!data) {
    const privateData = await getPrivateExperiment();
    return privateData;
  }
  return data;
}

async function getReviews() {
  const data = await readJsonFile(reviewsPath, { version: 1, reviews: [] });
  return Array.isArray(data.reviews) ? data.reviews : [];
}

function scoreValue(scores, key) {
  const value = Number(scores?.[key]);
  return Number.isFinite(value) ? Math.max(1, Math.min(5, value)) : 3;
}

function reviewTotal(review) {
  return computeTotalScore(review?.scores || {});
}

function isRecommendation(review) {
  return (review.tags || []).some((tag) => recommendationTags.has(tag));
}

function isRiskTag(tag) {
  return riskTagPatterns.some((pattern) => String(tag).includes(pattern));
}

function isRiskReview(review) {
  return (review.tags || []).some(isRiskTag);
}

function normalizeReview(input) {
  const reviewerName = String(input.reviewerName || "").trim().slice(0, 40);
  const reviewerId = String(input.reviewerId || reviewerName || "").trim().slice(0, 80);
  const caseId = String(input.caseId || "").trim();
  const optionId = String(input.optionId || "").trim();
  if (!reviewerName || !reviewerId || !caseId || !optionId) {
    const error = new Error("缺少评审人姓名、用例或方案");
    error.status = 400;
    throw error;
  }

  const scores = {};
  for (const key of scoreKeys) {
    scores[key] = scoreValue(input.scores, key);
  }

  const tags = Array.isArray(input.tags)
    ? input.tags.map((tag) => String(tag).trim()).filter(Boolean).slice(0, 20)
    : [];

  return {
    id: `${reviewerId}::${caseId}::${optionId}`,
    reviewerId,
    reviewerName,
    caseId,
    optionId,
    scores,
    totalScore: computeTotalScore(scores),
    tags,
    comment: String(input.comment || "").trim().slice(0, 1000),
    updatedAt: new Date().toISOString(),
  };
}

function computeTotalScore(scores) {
  const weights = Object.fromEntries(defaultCriteria.map((item) => [item.key, item.weight]));
  const total = scoreKeys.reduce((sum, key) => {
    return sum + (scoreValue(scores, key) / 5) * weights[key];
  }, 0);
  return Math.round(total * 10) / 10;
}

function average(values) {
  const valid = values.filter((value) => Number.isFinite(value));
  if (!valid.length) return null;
  return Math.round((valid.reduce((sum, value) => sum + value, 0) / valid.length) * 10) / 10;
}

function standardDeviation(values) {
  const valid = values.filter((value) => Number.isFinite(value));
  if (valid.length < 2) return null;
  const mean = valid.reduce((sum, value) => sum + value, 0) / valid.length;
  const variance = valid.reduce((sum, value) => sum + ((value - mean) ** 2), 0) / valid.length;
  return Math.round(Math.sqrt(variance) * 10) / 10;
}

function percent(value) {
  if (!Number.isFinite(value)) return null;
  return Math.round(value * 1000) / 10;
}

function tagCounts(reviews) {
  const counts = new Map();
  for (const review of reviews) {
    for (const tag of review.tags || []) {
      counts.set(tag, (counts.get(tag) || 0) + 1);
    }
  }
  return [...counts.entries()]
    .map(([tag, count]) => ({
      tag,
      count,
      rate: reviews.length ? percent(count / reviews.length) : null,
      risk: isRiskTag(tag),
    }))
    .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag, "zh-Hans-CN"));
}

function criteriaFor(experiment) {
  const incoming = Array.isArray(experiment.criteria) ? experiment.criteria : [];
  const byKey = new Map(defaultCriteria.map((item) => [item.key, item]));
  return incoming
    .filter((item) => scoreKeys.includes(item.key))
    .map((item) => ({ ...byKey.get(item.key), ...item }));
}

function averageScores(reviews, criteria) {
  return Object.fromEntries(criteria.map((item) => [item.key, average(reviews.map((review) => scoreValue(review.scores, item.key)))]));
}

function percentScores(avgScores) {
  return Object.fromEntries(Object.entries(avgScores).map(([key, value]) => [key, value == null ? null : Math.round(value * 20 * 10) / 10]));
}

function stabilityLabel(stdDev) {
  if (stdDev == null) return "待评";
  if (stdDev <= 7) return "稳定";
  if (stdDev <= 13) return "有波动";
  return "分歧较大";
}

function safeMetric(value, suffix = "", fallback = "待评") {
  return value === null || value === undefined || Number.isNaN(value) ? fallback : `${value}${suffix}`;
}

function csvEscape(value) {
  const text = value == null ? "" : String(value);
  return /[",\n\r]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

function toCsv(rows) {
  return `\uFEFF${rows.map((row) => row.map(csvEscape).join(",")).join("\n")}\n`;
}

function createSummary(experiment, reviews) {
  const criteria = criteriaFor(experiment);
  const optionMap = new Map();
  const caseMap = new Map();
  for (const testCase of experiment.cases || []) {
    caseMap.set(testCase.id, testCase);
    for (const option of testCase.options || []) {
      optionMap.set(option.id, { ...option, caseId: testCase.id, caseNo: testCase.caseNo, prompt: testCase.prompt });
    }
  }

  const reviewsByOption = new Map();
  for (const review of reviews) {
    if (!optionMap.has(review.optionId)) continue;
    const list = reviewsByOption.get(review.optionId) || [];
    list.push(review);
    reviewsByOption.set(review.optionId, list);
  }

  const optionStats = [...optionMap.values()].map((option) => {
    const optionReviews = reviewsByOption.get(option.id) || [];
    const totals = optionReviews.map(reviewTotal);
    const avgScores = averageScores(optionReviews, criteria);
    return {
      optionId: option.id,
      blindLabel: option.blindLabel,
      scheme: option.scheme,
      schemeName: option.schemeName,
      schemeTitle: option.schemeTitle,
      caseId: option.caseId,
      caseNo: option.caseNo,
      prompt: option.prompt,
      reviewCount: optionReviews.length,
      avgTotal: average(totals),
      avgScores,
      avgScorePercents: percentScores(avgScores),
      stdDevTotal: standardDeviation(totals),
      stability: stabilityLabel(standardDeviation(totals)),
      recommendationRate: optionReviews.length ? percent(optionReviews.filter(isRecommendation).length / optionReviews.length) : null,
      riskRate: optionReviews.length ? percent(optionReviews.filter(isRiskReview).length / optionReviews.length) : null,
      lowScoreCount: totals.filter((value) => value < 60).length,
      tagCounts: tagCounts(optionReviews),
      elapsedSeconds: option.elapsedSeconds,
    };
  });

  const schemeStats = Object.keys(experiment.schemes || {}).map((scheme) => {
    const rows = optionStats.filter((item) => item.scheme === scheme);
    const schemeReviews = reviews.filter((review) => {
      const option = optionMap.get(review.optionId);
      return option?.scheme === scheme;
    });
    const totals = schemeReviews.map(reviewTotal);
    const avgScores = averageScores(schemeReviews, criteria);
    const lowestOption = rows
      .filter((row) => row.avgTotal != null)
      .sort((a, b) => a.avgTotal - b.avgTotal)[0] || null;
    const scenarioFailures = rows
      .filter((row) => row.avgTotal != null && row.avgTotal < 60)
      .sort((a, b) => a.avgTotal - b.avgTotal)
      .slice(0, 3);
    const stdDevTotal = standardDeviation(totals);
    return {
      scheme,
      ...experiment.schemes[scheme],
      reviewCount: schemeReviews.length,
      avgTotal: average(totals),
      avgScores,
      avgScorePercents: percentScores(avgScores),
      stdDevTotal,
      stability: stabilityLabel(stdDevTotal),
      reviewerDisagreement: average(rows.map((row) => row.stdDevTotal)),
      recommendationRate: schemeReviews.length ? percent(schemeReviews.filter(isRecommendation).length / schemeReviews.length) : null,
      riskRate: schemeReviews.length ? percent(schemeReviews.filter(isRiskReview).length / schemeReviews.length) : null,
      lowScoreCount: totals.filter((value) => value < 60).length,
      lowestOption,
      scenarioFailures,
      tagCounts: tagCounts(schemeReviews),
      avgElapsedSeconds: average(rows.map((row) => row.elapsedSeconds)),
    };
  });

  const perCaseWinners = [...caseMap.values()].map((testCase) => {
    const rows = optionStats
      .filter((item) => item.caseId === testCase.id && item.reviewCount > 0)
      .sort((a, b) => (b.avgTotal || 0) - (a.avgTotal || 0));
    return {
      caseId: testCase.id,
      caseNo: testCase.caseNo,
      prompt: testCase.prompt,
      winner: rows[0] || null,
    };
  });

  for (const stat of schemeStats) {
    stat.caseWinCount = perCaseWinners.filter((item) => item.winner?.scheme === stat.scheme).length;
  }

  const schemeById = Object.fromEntries(schemeStats.map((item) => [item.scheme, item]));
  const comparison = (left, right) => {
    const a = schemeById[left];
    const b = schemeById[right];
    const qualityDelta = a?.avgTotal != null && b?.avgTotal != null ? Math.round((a.avgTotal - b.avgTotal) * 10) / 10 : null;
    const timeDelta = a?.avgElapsedSeconds != null && b?.avgElapsedSeconds != null ? Math.round((a.avgElapsedSeconds - b.avgElapsedSeconds) * 10) / 10 : null;
    const stabilityDelta = a?.stdDevTotal != null && b?.stdDevTotal != null ? Math.round((a.stdDevTotal - b.stdDevTotal) * 10) / 10 : null;
    const recommendationDelta = a?.recommendationRate != null && b?.recommendationRate != null ? Math.round((a.recommendationRate - b.recommendationRate) * 10) / 10 : null;
    const riskDelta = a?.riskRate != null && b?.riskRate != null ? Math.round((a.riskRate - b.riskRate) * 10) / 10 : null;
    const dimensionDeltas = Object.fromEntries(criteria.map((item) => [
      item.key,
      a?.avgScores?.[item.key] != null && b?.avgScores?.[item.key] != null
        ? Math.round((a.avgScores[item.key] - b.avgScores[item.key]) * 10) / 10
        : null,
    ]));
    return { leftScheme: left, rightScheme: right, qualityDelta, timeDelta, stabilityDelta, recommendationDelta, riskDelta, dimensionDeltas, left: a, right: b };
  };

  const overallTagCounts = tagCounts(reviews);
  const conclusions = buildConclusions(schemeById, overallTagCounts);

  return {
    generatedAt: new Date().toISOString(),
    criteria,
    reviewerCount: new Set(reviews.map((review) => review.reviewerId)).size,
    reviewCount: reviews.length,
    overallTagCounts,
    optionStats,
    schemeStats,
    perCaseWinners,
    comparisons: {
      avsB: comparison("A", "B"),
      cvsD: comparison("C", "D"),
    },
    conclusions,
  };
}

function buildConclusions(schemeById, overallTagCounts = []) {
  const score = (scheme) => schemeById[scheme]?.avgTotal;
  const unity = (scheme) => schemeById[scheme]?.avgScores?.unity;
  const hierarchy = (scheme) => schemeById[scheme]?.avgScores?.hierarchy;
  const semantic = (scheme) => schemeById[scheme]?.avgScores?.semantic;
  const elapsed = (scheme) => schemeById[scheme]?.avgElapsedSeconds;
  const rec = (scheme) => schemeById[scheme]?.recommendationRate;
  const risk = (scheme) => schemeById[scheme]?.riskRate;
  const std = (scheme) => schemeById[scheme]?.stdDevTotal;
  const ready = ["A", "B", "C", "D", "E"].every((scheme) => score(scheme) != null);

  if (!ready) {
    return [
      ["A 是否替代 B", "待评审", "需要完成盲评后比较综合分、稳定性、风险率与耗时"],
      ["C 是否优于 D", "待评审", "需要完成盲评后比较五维配色表现、稳定性与问题标签"],
      ["E 是否默认开放", "待评审", "需要完成盲评后观察推荐采用率、风险率和分歧程度"],
      ["一期推荐路线", "待评审", "建议会议结束后基于模板路线、用户色卡路线和自由模式分别决策"],
    ];
  }

  const aVsBScoreGap = score("A") - score("B");
  const aVsBTimeGain = elapsed("B") - elapsed("A");
  const cVsDScoreGap = score("C") - score("D");
  const cVsDColorGap = average([unity("C") - unity("D"), hierarchy("C") - hierarchy("D"), semantic("C") - semantic("D")].filter(Number.isFinite));
  const aCanReplaceB = aVsBScoreGap >= -3 && aVsBTimeGain > 0 && (std("A") == null || std("B") == null || std("A") <= std("B") + 3) && (risk("A") == null || risk("B") == null || risk("A") <= risk("B") + 8);
  const cPreferred = cVsDScoreGap >= 2 || (cVsDScoreGap >= 0 && (cVsDColorGap || 0) >= 0);
  const eUsable = score("E") >= 75 && rec("E") >= 40 && risk("E") <= 20 && (std("E") == null || std("E") <= 13);
  const eLimited = !eUsable && score("E") >= 68 && risk("E") <= 30;
  const templateChoice = aCanReplaceB ? "A" : "B";
  const paletteChoice = cPreferred ? "C" : "D";
  const stableScheme = Object.values(schemeById)
    .filter((item) => item.avgTotal != null && item.stdDevTotal != null)
    .sort((a, b) => a.stdDevTotal - b.stdDevTotal || b.avgTotal - a.avgTotal)[0];
  const riskTags = overallTagCounts.filter((item) => item.risk).slice(0, 3);
  const riskEvidence = riskTags.length
    ? riskTags.map((item) => `${item.tag} ${item.count}次`).join("；")
    : "暂无高频风险标签";

  return [
    [
      "A 是否替代 B",
      aCanReplaceB ? "是 / 条件替代" : aVsBScoreGap < -5 ? "否 / 保留 B" : "条件保留",
      `A 总分 ${score("A")}，B 总分 ${score("B")}；A 耗时比 B ${aVsBTimeGain > 0 ? "少" : "多"} ${Math.abs(Math.round(aVsBTimeGain || 0))} 秒；稳定性 A ${safeMetric(std("A"))} / B ${safeMetric(std("B"))}，风险率 A ${safeMetric(risk("A"), "%")} / B ${safeMetric(risk("B"), "%")}。`,
    ],
    [
      "C 是否优于 D",
      cPreferred ? "是" : "否 / 差异不显著",
      `C 总分 ${score("C")}，D 总分 ${score("D")}；C/D 五维配色均差 ${safeMetric(cVsDColorGap)}；C 统一度 ${safeMetric(unity("C"))}、层级感 ${safeMetric(hierarchy("C"))}、语义适配 ${safeMetric(semantic("C"))}。`,
    ],
    [
      "E 是否默认开放",
      eUsable ? "是 / 可限制开放" : eLimited ? "限制开放" : "否 / 建议作为探索模式",
      `E 总分 ${score("E")}，推荐采用率 ${safeMetric(rec("E"), "%")}，风险率 ${safeMetric(risk("E"), "%")}，稳定性 ${safeMetric(std("E"))}。`,
    ],
    [
      "一期推荐路线",
      `${templateChoice} + ${paletteChoice} 为主`,
      `模板配色路线优先 ${templateChoice}，用户色卡路线优先 ${paletteChoice}；E ${eUsable ? "可作为受控自由模式" : "先限制在探索/实验入口"}。`,
    ],
    [
      "最稳方案",
      stableScheme ? stableScheme.scheme : "待评审",
      stableScheme ? `${stableScheme.scheme} 标准差 ${stableScheme.stdDevTotal}，综合分 ${stableScheme.avgTotal}，胜出用例 ${stableScheme.caseWinCount} 个。` : "暂无足够评分判断稳定性。",
    ],
    [
      "主要风险标签",
      riskTags.length ? "需复盘" : "暂无集中风险",
      riskEvidence,
    ],
    [
      "后续复测重点",
      Object.values(schemeById).some((item) => item.lowScoreCount > 0 || item.stdDevTotal > 13) ? "低分/高分歧用例" : "补充样本即可",
      Object.values(schemeById)
        .filter((item) => item.lowScoreCount > 0 || item.stdDevTotal > 13)
        .map((item) => `${item.scheme} 低分 ${item.lowScoreCount} 条，标准差 ${safeMetric(item.stdDevTotal)}`)
        .join("；") || "当前未发现明显低分或高分歧方案。",
    ],
  ];
}

async function sendStatic(req, res, pathname) {
  const requested = pathname === "/" ? "/index.html" : pathname;
  const normalized = path.normalize(decodeURIComponent(requested)).replace(/^(\.\.[/\\])+/, "");
  const filePath = path.join(publicDir, normalized);
  const safePath = filePath.startsWith(publicDir) ? filePath : path.join(publicDir, "index.html");
  try {
    const file = await fs.readFile(safePath);
    const ext = path.extname(safePath);
    const cacheControl = ext === ".html" || ext === ".js" || ext === ".css"
      ? "no-cache"
      : "public, max-age=3600";
    res.writeHead(200, {
      "Content-Type": mimeTypes[ext] || "application/octet-stream",
      "Cache-Control": cacheControl,
    });
    res.end(req.method === "HEAD" ? undefined : file);
  } catch {
    sendText(res, 404, "Not found");
  }
}

async function sendImage(req, res, pathname) {
  const fileName = path.basename(pathname);
  const filePath = path.join(imageDir, fileName);
  try {
    const file = await fs.readFile(filePath);
    const ext = path.extname(filePath);
    res.writeHead(200, {
      "Content-Type": mimeTypes[ext] || "application/octet-stream",
      "Cache-Control": "public, max-age=31536000, immutable",
    });
    res.end(req.method === "HEAD" ? undefined : file);
  } catch {
    sendJson(res, 404, { error: "Image not found" });
  }
}

async function handleApi(req, res, pathname) {
  if ((req.method === "GET" || req.method === "HEAD") && pathname === "/health") {
    const experiment = await readJsonFile(publicExperimentPath, { cases: [] });
    const reviews = await getReviews();
    sendJson(res, 200, {
      ok: true,
      app: "blind-review-platform",
      cases: experiment.cases?.length || 0,
      options: (experiment.cases || []).reduce((sum, item) => sum + (item.options?.length || 0), 0),
      reviews: reviews.length,
    });
    return true;
  }

  if (req.method === "GET" && pathname === "/api/experiment") {
    sendJson(res, 200, await getPublicExperiment());
    return true;
  }

  if (req.method === "GET" && pathname === "/api/experiment/reveal") {
    if (!isRevealAuthorized(req)) {
      sendJson(res, 401, { error: "揭盲密码不正确" });
      return true;
    }
    sendJson(res, 200, await getPrivateExperiment());
    return true;
  }

  if (req.method === "GET" && pathname === "/api/reviews") {
    sendJson(res, 200, { reviews: await getReviews() });
    return true;
  }

  if (req.method === "POST" && pathname === "/api/reviews") {
    const input = await readJson(req);
    const review = normalizeReview(input);
    await queueMutation(async () => {
      const reviews = await getReviews();
      const next = [review, ...reviews.filter((item) => item.id !== review.id)];
      await writeJsonAtomic(reviewsPath, { version: 1, reviews: next });
    });
    sendJson(res, 200, { ok: true, review });
    return true;
  }

  if (req.method === "GET" && pathname === "/api/summary") {
    const experiment = await getPrivateExperiment();
    const reviews = await getReviews();
    sendJson(res, 200, createSummary(experiment, reviews));
    return true;
  }

  if (req.method === "GET" && pathname === "/api/export/reviews.csv") {
    if (!isRevealAuthorized(req)) {
      sendJson(res, 401, { error: "导出需要揭盲密码" });
      return true;
    }
    const experiment = await getPrivateExperiment();
    const reviews = await getReviews();
    const optionMap = new Map();
    for (const testCase of experiment.cases || []) {
      for (const option of testCase.options || []) optionMap.set(option.id, { ...option, testCase });
    }
    const rows = [["评审者", "用例", "Prompt", "盲评方案", "真实方案", "总分", "配色统一度", "配色层级感", "场景语义适配", "专业审美", "干扰控制", "快捷标签", "评论", "更新时间"]];
    for (const review of reviews) {
      const option = optionMap.get(review.optionId);
      rows.push([
        review.reviewerName,
        option?.testCase?.title || review.caseId,
        option?.testCase?.prompt || "",
        option?.blindLabel || review.optionId,
        option?.schemeName || "",
        reviewTotal(review),
        scoreValue(review.scores, "unity"),
        scoreValue(review.scores, "hierarchy"),
        scoreValue(review.scores, "semantic"),
        scoreValue(review.scores, "aesthetic"),
        scoreValue(review.scores, "interference"),
        (review.tags || []).join("；"),
        review.comment,
        review.updatedAt,
      ]);
    }
    sendText(res, 200, toCsv(rows), mimeTypes[".csv"], {
      "Content-Disposition": `attachment; filename="blind-review-details-${new Date().toISOString().slice(0, 10)}.csv"`,
    });
    return true;
  }

  if (req.method === "GET" && pathname === "/api/export/conclusions.csv") {
    if (!isRevealAuthorized(req)) {
      sendJson(res, 401, { error: "导出需要揭盲密码" });
      return true;
    }
    const summary = createSummary(await getPrivateExperiment(), await getReviews());
    const rows = [["类型", "项目", "结论", "证据"]];
    for (const row of summary.conclusions) rows.push(["决策结论", ...row]);
    for (const scheme of summary.schemeStats) {
      rows.push([
        "方案评分汇总",
        `方案 ${scheme.scheme}`,
        `综合分 ${safeMetric(scheme.avgTotal)} / ${scheme.stability}`,
        `统一 ${safeMetric(scheme.avgScores?.unity)}，层级 ${safeMetric(scheme.avgScores?.hierarchy)}，语义 ${safeMetric(scheme.avgScores?.semantic)}，审美 ${safeMetric(scheme.avgScores?.aesthetic)}，干扰 ${safeMetric(scheme.avgScores?.interference)}；推荐采用率 ${safeMetric(scheme.recommendationRate, "%")}，风险率 ${safeMetric(scheme.riskRate, "%")}，平均耗时 ${safeMetric(scheme.avgElapsedSeconds, "秒")}，高频标签 ${(scheme.tagCounts || []).slice(0, 3).map((item) => `${item.tag} ${item.count}次`).join("；") || "暂无"}`,
      ]);
    }
    for (const tag of (summary.overallTagCounts || []).slice(0, 10)) {
      rows.push(["高频问题标签", tag.tag, `${tag.count}次`, `占全部记录 ${safeMetric(tag.rate, "%")}`]);
    }
    sendText(res, 200, toCsv(rows), mimeTypes[".csv"], {
      "Content-Disposition": `attachment; filename="blind-review-conclusions-${new Date().toISOString().slice(0, 10)}.csv"`,
    });
    return true;
  }

  return false;
}

const server = http.createServer(async (req, res) => {
  try {
    if (req.method === "OPTIONS") {
      sendJson(res, 204, {});
      return;
    }

    const pathname = parsePathname(req.url);
    if (pathname.startsWith("/data/images/")) {
      await sendImage(req, res, pathname);
      return;
    }

    if (pathname === "/health" || pathname.startsWith("/api/")) {
      const handled = await handleApi(req, res, pathname);
      if (!handled) sendJson(res, 404, { error: "Not found" });
      return;
    }

    await sendStatic(req, res, pathname);
  } catch (error) {
    const status = error.status || 500;
    sendJson(res, status, { error: error.message || "Server error" });
  }
});

server.listen(port, host, () => {
  console.log(`BlindReview platform listening at http://${host}:${port}`);
});
