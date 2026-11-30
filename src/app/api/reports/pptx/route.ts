import { NextRequest, NextResponse } from "next/server";
import zlib from "zlib";
import PptxGenJS from "pptxgenjs";
import { getFullDatabase, getSupabase } from "@/lib/supabase-db";
import { Application } from "@/types/ats";

export const dynamic = "force-dynamic";

type PeriodKey = "all" | "today" | "week" | "month" | "quarter" | "year" | "custom";

const STAGE_RANK: Record<string, number> = {
  otklik: 1,
  call_screen: 2,
  rahbar_suhbati: 3,
  test_kuni: 4,
  amaliy_topshiriq: 4,
  offer: 5,
  hujjat_lms: 6,
  ishga_qabul: 7,
};

function getPeriodBounds(
  period: PeriodKey,
  customFrom?: string,
  customTo?: string
): { start: number; end: number; label: string } {
  const now = new Date();
  const end = now.getTime() + 86400000;
  const fmt = (d: Date) =>
    `${String(d.getDate()).padStart(2, "0")}.${String(d.getMonth() + 1).padStart(2, "0")}.${d.getFullYear()}`;

  if (period === "today") {
    const s = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    return { start: s.getTime(), end: s.getTime() + 86400000, label: `Bugun (${fmt(s)})` };
  }
  if (period === "week") {
    const s = new Date(now.getTime() - 7 * 86400000);
    return { start: s.getTime(), end, label: `Oxirgi 7 kun (${fmt(s)} – ${fmt(now)})` };
  }
  if (period === "month") {
    const s = new Date(now.getFullYear(), now.getMonth(), 1);
    return { start: s.getTime(), end, label: `Joriy oy (${fmt(s)} – ${fmt(now)})` };
  }
  if (period === "quarter") {
    const qStartMonth = Math.floor(now.getMonth() / 3) * 3;
    const s = new Date(now.getFullYear(), qStartMonth, 1);
    return { start: s.getTime(), end, label: `Joriy chorak (${fmt(s)} – ${fmt(now)})` };
  }
  if (period === "year") {
    const s = new Date(now.getFullYear(), 0, 1);
    return { start: s.getTime(), end, label: `Joriy yil (${now.getFullYear()})` };
  }
  if (period === "custom" && (customFrom || customTo)) {
    const s = customFrom ? new Date(customFrom) : new Date(0);
    const e = customTo ? new Date(customTo) : now;
    const label = `${customFrom ? fmt(s) : "..."} – ${customTo ? fmt(e) : fmt(now)}`;
    return {
      start: customFrom ? s.getTime() : 0,
      end: customTo ? e.getTime() + 86400000 : Infinity,
      label,
    };
  }
  return { start: 0, end: Infinity, label: `Barcha davr (${fmt(now)} holatiga)` };
}

// Smooth in-memory Aura Crimson gradient PNG (zero disk I/O)
let cachedBgDataUri: string | null = null;
function getCrimsonBgDataUri(): string {
  if (cachedBgDataUri) return cachedBgDataUri;
  const w = 640;
  const h = 360;
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) {
    const rowStart = y * (w * 3 + 1);
    raw[rowStart] = 0;
    const ny = y / (h - 1);
    for (let x = 0; x < w; x++) {
      const nx = x / (w - 1);
      const diag = nx * 0.55 + ny * 0.45;
      const r = 98 + (208 - 98) * diag;
      const g = 6 + (22 - 6) * diag;
      const b = 22 + (54 - 22) * diag;

      const d1 = Math.hypot((nx - 0.84) * 1.4, (ny - 0.14) * 1.4);
      const glow1 = Math.max(0, 1 - d1) ** 2 * 48;
      const d2 = Math.hypot((nx - 0.22) * 1.3, (ny - 0.88) * 1.3);
      const glow2 = Math.max(0, 1 - d2) ** 2 * 34;
      const dv = Math.hypot(nx - 0.5, ny - 0.5);
      const vig = Math.max(0, dv - 0.35) * 44;

      const idx = rowStart + 1 + x * 3;
      raw[idx] = Math.max(0, Math.min(255, Math.round(r + glow1 + glow2 - vig)));
      raw[idx + 1] = Math.max(0, Math.min(255, Math.round(g + glow1 * 0.25 + glow2 * 0.2 - vig * 0.2)));
      raw[idx + 2] = Math.max(0, Math.min(255, Math.round(b + glow1 * 0.42 + glow2 * 0.35 - vig * 0.3)));
    }
  }

  const crc32 = (buf: Buffer) => {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i++) {
      c ^= buf[i];
      for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
    }
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length, 0);
    const t = Buffer.from(type, "ascii");
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(Buffer.concat([t, data])), 0);
    return Buffer.concat([len, t, data, crc]);
  };

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;

  const idat = zlib.deflateSync(raw, { level: 6 });
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const png = Buffer.concat([sig, chunk("IHDR", ihdr), chunk("IDAT", idat), chunk("IEND", Buffer.alloc(0))]);
  cachedBgDataUri = `image/png;base64,${png.toString("base64")}`;
  return cachedBgDataUri;
}

function parseAge(birthDate?: string): number | null {
  if (!birthDate) return null;
  const s = birthDate.trim();
  let year: number | null = null;
  const mIso = s.match(/^(\d{4})[-./](\d{1,2})[-./](\d{1,2})/);
  const mDmy = s.match(/^(\d{1,2})[-./](\d{1,2})[-./](\d{4})/);
  if (mIso) year = Number(mIso[1]);
  else if (mDmy) year = Number(mDmy[3]);
  else {
    const y4 = s.match(/(19\d{2}|20\d{2})/);
    if (y4) year = Number(y4[1]);
  }
  if (!year || year < 1950 || year > 2015) return null;
  const age = new Date().getFullYear() - year;
  return age >= 14 && age <= 75 ? age : null;
}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json().catch(() => ({}));
    const period: PeriodKey = body.period || "month";
    const customFrom: string | undefined = body.customFrom;
    const customTo: string | undefined = body.customTo;
    const selectedBranch: string = body.branch || "all";
    const selectedRecruiterId: string = body.recruiterId || "all";

    const bounds = getPeriodBounds(period, customFrom, customTo);
    const db = await getFullDatabase();
    const sb = getSupabase();

    // Bot funnel filtered by date range
    let botQuery = sb.from("ats_bot_funnel").select("status, created_at");
    if (bounds.start > 0) {
      botQuery = botQuery.gte("created_at", new Date(bounds.start).toISOString());
    }
    if (Number.isFinite(bounds.end)) {
      botQuery = botQuery.lte("created_at", new Date(bounds.end).toISOString());
    }
    const { data: botRows } = await botQuery;
    const botList = botRows || [];
    const botStarted = botList.length;
    const botCompleted = botList.filter((r) => r.status === "completed").length;
    const botDropped = Math.max(0, botStarted - botCompleted);
    const botConvPct = botStarted > 0 ? Math.round((botCompleted / botStarted) * 100) : 0;

    // Applications filtered by date range + branch + recruiter
    const vacMap = new Map(db.vacancies.map((v) => [v.id, v]));
    const candMap = new Map(db.candidates.map((c) => [c.id, c]));

    const filteredApps = db.applications.filter((a) => {
      const ts = new Date(a.appliedAt).getTime();
      if (ts < bounds.start || ts > bounds.end) return false;
      if (selectedRecruiterId !== "all" && a.assignedRecruiterId !== selectedRecruiterId) return false;
      if (selectedBranch !== "all") {
        const vac = vacMap.get(a.vacancyId);
        if (!vac || vac.branch !== selectedBranch) return false;
      }
      return true;
    });

    const hasReached = (a: Application, minRank: number) =>
      a.status === "hired" || (STAGE_RANK[a.currentStage] || 1) >= minRank;

    const totalApps = filteredApps.length;
    const hiredApps = filteredApps.filter((a) => a.status === "hired");
    const activeApps = filteredApps.filter((a) => a.status === "active" || a.status === "offered");
    const rejectedApps = filteredApps.filter((a) => a.status === "rejected");
    const avgMatch =
      totalApps > 0
        ? (filteredApps.reduce((s, a) => s + (a.matchScore || 0), 0) / totalApps).toFixed(1)
        : "0.0";

    // Backlog by current stage (active)
    const waitingOtklik = filteredApps.filter((a) => a.status === "active" && a.currentStage === "otklik").length;
    const waitingCall = filteredApps.filter((a) => a.status === "active" && a.currentStage === "call_screen").length;
    const waitingInterview = filteredApps.filter((a) => a.status === "active" && a.currentStage === "rahbar_suhbati").length;
    const waitingTest = filteredApps.filter((a) => a.status === "active" && a.currentStage === "test_kuni").length;
    const waitingKdp = filteredApps.filter(
      (a) => (a.status === "active" || a.status === "offered") && (a.currentStage === "hujjat_lms" || a.currentStage === "offer")
    ).length;

    // Cumulative funnel
    const reachedCall = filteredApps.filter((a) => hasReached(a, 2)).length;
    const reachedInterview = filteredApps.filter((a) => hasReached(a, 3)).length;
    const reachedTest = filteredApps.filter((a) => hasReached(a, 4)).length;
    const reachedOfferOrKdp = filteredApps.filter((a) => hasReached(a, 5) || a.status === "offered").length;

    // Avg Time to Hire
    const hireDaysArr = hiredApps
      .filter((a) => a.appliedAt && a.lmsTransferredAt)
      .map((a) => Math.max(0.5, (new Date(a.lmsTransferredAt!).getTime() - new Date(a.appliedAt).getTime()) / 86400000));
    const avgTimeToHire =
      hireDaysArr.length > 0
        ? `${(hireDaysArr.reduce((s, d) => s + d, 0) / hireDaysArr.length).toFixed(1)} kun`
        : "—";

    // Test-day CSAT average
    const allowedAppIds = new Set(filteredApps.map((a) => a.id));
    const ratings: number[] = [];
    for (const fl of db.onboardingFlows || []) {
      if (period !== "all" && !allowedAppIds.has(fl.applicationId)) continue;
      for (const ans of fl.surveyAnswers || []) {
        const m = String(ans.answer || "").match(/^([1-5])\s*ball/i);
        if (m) ratings.push(Number(m[1]));
      }
    }
    const csatAvg =
      ratings.length > 0 ? `${(ratings.reduce((s, n) => s + n, 0) / ratings.length).toFixed(1)} / 5.0` : "—";

    // Staffing per branch
    const staffingByBranchMap = new Map<string, { branch: string; plan: number; band: number; deficit: number }>();
    for (const row of db.erpStaffing) {
      if (selectedBranch !== "all" && row.branch !== selectedBranch) continue;
      const prev = staffingByBranchMap.get(row.branch) || { branch: row.branch, plan: 0, band: 0, deficit: 0 };
      prev.plan += row.planCount || 0;
      prev.band += row.factCount || 0;
      prev.deficit += Math.max(0, (row.planCount || 0) - (row.factCount || 0));
      staffingByBranchMap.set(row.branch, prev);
    }
    const branchStaffing = Array.from(staffingByBranchMap.values()).sort((a, b) => b.deficit - a.deficit);
    const totalPlan = branchStaffing.reduce((s, b) => s + b.plan, 0);
    const totalBand = branchStaffing.reduce((s, b) => s + b.band, 0);
    const totalDeficit = branchStaffing.reduce((s, b) => s + b.deficit, 0);
    const staffFillPct = totalPlan > 0 ? ((totalBand / totalPlan) * 100).toFixed(1) : "0.0";

    // Sources, Demographics, Regions, Rejections
    const sourceMap = new Map<string, number>();
    const regionMap = new Map<string, number>();
    const rejectMap = new Map<string, number>();
    let maleCnt = 0;
    let femaleCnt = 0;
    const ageBuckets = { "18–22": 0, "23–27": 0, "28–35": 0, "36+": 0 };

    const seenCandIds = new Set<string>();
    for (const app of filteredApps) {
      const c = candMap.get(app.candidateId);
      if (app.status === "rejected" && app.rejectionReason) {
        const r = app.rejectionReason.trim().slice(0, 42);
        rejectMap.set(r, (rejectMap.get(r) || 0) + 1);
      }
      if (!c) continue;
      const src = c.source || "Telegram bot";
      sourceMap.set(src, (sourceMap.get(src) || 0) + 1);

      if (seenCandIds.has(c.id)) continue;
      seenCandIds.add(c.id);

      const reg = (c.questionnaireData?.region || c.city || "Noma'lum").trim();
      regionMap.set(reg, (regionMap.get(reg) || 0) + 1);

      const g = (c.gender || c.questionnaireData?.gender || "").toLowerCase();
      if (g.includes("erkak") || g.includes("муж")) maleCnt++;
      else if (g.includes("ayol") || g.includes("жен")) femaleCnt++;

      const age = parseAge(c.birthDate || c.questionnaireData?.birthDate);
      if (age !== null) {
        if (age <= 22) ageBuckets["18–22"]++;
        else if (age <= 27) ageBuckets["23–27"]++;
        else if (age <= 35) ageBuckets["28–35"]++;
        else ageBuckets["36+"]++;
      }
    }

    const topSources = Array.from(sourceMap.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5);
    const topRegions = Array.from(regionMap.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5);
    const topRejects = Array.from(rejectMap.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 3);

    const scopeLabel = selectedBranch === "all" ? "Barcha filiallar" : selectedBranch;

    // =========================================================================
    // BUILD 4-SLIDE EXECUTIVE AURA CRIMSON PPTX
    // =========================================================================
    const pptx = new PptxGenJS();
    pptx.layout = "LAYOUT_WIDE"; // 13.333 x 7.5
    pptx.author = "AURA Rekruting ATS";
    pptx.title = `AURA Rekruting Hisoboti — ${bounds.label}`;

    const FONT = "Segoe UI";
    const bgData = getCrimsonBgDataUri();
    const C = {
      white: "FFFFFF",
      offWhite: "F8FAFC",
      slate900: "0F172A",
      slate700: "334155",
      slate600: "475569",
      slate500: "64748B",
      slate200: "E2E8F0",
      slate100: "F1F5F9",
      crimson: "C8102E",
      crimsonSoft: "FFE4E8",
      pinkText: "FFD6DC",
      emerald: "059669",
      emeraldBg: "ECFDF5",
      rose: "E11D48",
      roseBg: "FFF1F2",
      amber: "D97706",
      amberBg: "FFFBEB",
      violet: "7C3AED",
      violetBg: "F5F3FF",
      blue: "2563EB",
      blueBg: "EFF6FF",
      teal: "0F766E",
    };

    const addHeader = (slide: PptxGenJS.Slide, pageNum: string, title: string, subtitle: string) => {
      slide.background = { data: bgData };
      // Brand Icon
      slide.addShape(pptx.ShapeType.roundRect, {
        x: 0.45,
        y: 0.3,
        w: 0.42,
        h: 0.42,
        fill: { color: C.white },
        rectRadius: 0.12,
      });
      slide.addText("A", {
        x: 0.45,
        y: 0.3,
        w: 0.42,
        h: 0.42,
        fontFace: FONT,
        fontSize: 17,
        bold: true,
        color: C.crimson,
        align: "center",
        valign: "middle",
        margin: 0,
      });
      slide.addText("AURA Rekruting ATS  •  Oylik Rahbariyat Hisoboti", {
        x: 0.96,
        y: 0.3,
        w: 5.5,
        h: 0.24,
        fontFace: FONT,
        fontSize: 13,
        bold: true,
        color: C.white,
        margin: 0,
      });
      slide.addText(`${bounds.label}  •  ${scopeLabel}`, {
        x: 0.96,
        y: 0.54,
        w: 6.2,
        h: 0.2,
        fontFace: FONT,
        fontSize: 9.5,
        color: C.pinkText,
        margin: 0,
      });
      // Right slide pill
      slide.addShape(pptx.ShapeType.roundRect, {
        x: 10.1,
        y: 0.32,
        w: 2.78,
        h: 0.38,
        fill: { color: C.white, transparency: 82 },
        line: { color: C.white, transparency: 65, width: 1 },
        rectRadius: 0.19,
      });
      slide.addText(pageNum, {
        x: 10.1,
        y: 0.32,
        w: 2.78,
        h: 0.38,
        fontFace: FONT,
        fontSize: 10,
        bold: true,
        color: C.white,
        align: "center",
        valign: "middle",
        margin: 0,
      });
      // Title & subtitle
      slide.addText(title, {
        x: 0.45,
        y: 0.88,
        w: 12.4,
        h: 0.48,
        fontFace: FONT,
        fontSize: 26,
        bold: true,
        color: C.white,
        margin: 0,
      });
      slide.addText(subtitle, {
        x: 0.45,
        y: 1.38,
        w: 12.4,
        h: 0.28,
        fontFace: FONT,
        fontSize: 11.5,
        color: C.pinkText,
        margin: 0,
      });
    };

    // =========================================================================
    // SLIDE 1: EXECUTIVE KPI SNAPSHOT + END-TO-END FLOW INFOGRAPHIC
    // =========================================================================
    {
      const s1 = pptx.addSlide();
      addHeader(
        s1,
        "UMUMIY XULOSA  •  1 / 4",
        "Oylik Rekruting Ko'rsatkichlari (KPI Snapshot)",
        "Shtat to'ldirilishi, Telegram bot samaradorligi va nomzodlar oqimi bo'yicha asosiy natijalar"
      );

      const kpis = [
        {
          label: "SHTAT TO'LDIRILISHI",
          value: `${staffFillPct}%`,
          sub: `${totalBand} / ${totalPlan} shtat band`,
          pill: `${totalDeficit} ta bo'sh o'rin`,
          pillBg: totalDeficit > 10 ? C.roseBg : C.emeraldBg,
          pillClr: totalDeficit > 10 ? C.rose : C.emerald,
          accent: C.crimson,
        },
        {
          label: "TELEGRAM BOT KONVERSIYASI",
          value: `${botConvPct}%`,
          sub: `${botCompleted} / ${botStarted} ta to'liq anketa`,
          pill: `${botDropped} ta yarim yo'lda`,
          pillBg: C.amberBg,
          pillClr: C.amber,
          accent: C.amber,
        },
        {
          label: "JAMI ARIZALAR (ATS)",
          value: `${totalApps}`,
          sub: `O'rtacha moslik: ${avgMatch}%`,
          pill: `Faol jarayonda: ${activeApps.length} ta`,
          pillBg: C.blueBg,
          pillClr: C.blue,
          accent: C.blue,
        },
        {
          label: "ISHGA QABUL & YAKUNIY",
          value: `${hiredApps.length}`,
          sub: `Sinovda: ${waitingTest}  •  KDP: ${waitingKdp}`,
          pill: `Rad etildi: ${rejectedApps.length} ta`,
          pillBg: C.emeraldBg,
          pillClr: C.emerald,
          accent: C.emerald,
        },
      ];

      kpis.forEach((k, i) => {
        const kx = 0.45 + i * 3.16;
        s1.addShape(pptx.ShapeType.roundRect, {
          x: kx,
          y: 1.86,
          w: 2.96,
          h: 2.15,
          fill: { color: C.white },
          rectRadius: 0.16,
          shadow: { type: "outer", color: "2B0209", blur: 14, offset: 5, angle: 90, opacity: 0.3 },
        });
        s1.addShape(pptx.ShapeType.roundRect, {
          x: kx + 0.18,
          y: 2.02,
          w: 2.6,
          h: 0.08,
          fill: { color: k.accent },
          rectRadius: 0.04,
        });
        s1.addText(k.label, {
          x: kx + 0.18,
          y: 2.18,
          w: 2.6,
          h: 0.24,
          fontFace: FONT,
          fontSize: 8.8,
          bold: true,
          color: C.slate500,
          margin: 0,
        });
        s1.addText(k.value, {
          x: kx + 0.18,
          y: 2.45,
          w: 2.6,
          h: 0.65,
          fontFace: FONT,
          fontSize: 34,
          bold: true,
          color: C.slate900,
          margin: 0,
        });
        s1.addText(k.sub, {
          x: kx + 0.18,
          y: 3.12,
          w: 2.6,
          h: 0.28,
          fontFace: FONT,
          fontSize: 10,
          color: C.slate600,
          margin: 0,
        });
        s1.addShape(pptx.ShapeType.roundRect, {
          x: kx + 0.18,
          y: 3.48,
          w: 2.6,
          h: 0.34,
          fill: { color: k.pillBg },
          rectRadius: 0.14,
        });
        s1.addText(k.pill, {
          x: kx + 0.18,
          y: 3.48,
          w: 2.6,
          h: 0.34,
          fontFace: FONT,
          fontSize: 9.2,
          bold: true,
          color: k.pillClr,
          align: "center",
          valign: "middle",
          margin: 0,
        });
      });

      // Bottom App-Screen Flow Infographic
      s1.addShape(pptx.ShapeType.roundRect, {
        x: 0.45,
        y: 4.24,
        w: 12.43,
        h: 2.86,
        fill: { color: C.white },
        rectRadius: 0.18,
        shadow: { type: "outer", color: "2B0209", blur: 16, offset: 6, angle: 90, opacity: 0.32 },
      });
      s1.addText("REKRUTING OQIMI XARITASI (BOT → ATS → QABUL)", {
        x: 0.7,
        y: 4.42,
        w: 8.0,
        h: 0.28,
        fontFace: FONT,
        fontSize: 10.5,
        bold: true,
        color: C.slate500,
        margin: 0,
      });
      s1.addText(`O'rtacha yollash tezligi: ${avgTimeToHire}   •   Sinov kuni CSAT: ${csatAvg}`, {
        x: 7.4,
        y: 4.42,
        w: 5.2,
        h: 0.28,
        fontFace: FONT,
        fontSize: 9.8,
        bold: true,
        color: C.crimson,
        align: "right",
        margin: 0,
      });

      const flowNodes = [
        { label: "Bot /start", val: botStarted, color: "6366F1" },
        { label: "Anketa tayyor", val: botCompleted, color: "3B82F6" },
        { label: "ATS Arizalar", val: totalApps, color: "EF4444" },
        { label: "Qo'ng'iroq", val: reachedCall, color: "F59E0B" },
        { label: "Rahbar suhbati", val: reachedInterview, color: "10B981" },
        { label: "Sinov kuni", val: reachedTest, color: "8B5CF6" },
        { label: "Ishga qabul", val: hiredApps.length, color: "16A34A" },
      ];

      flowNodes.forEach((fn, idx) => {
        const fx = 0.72 + idx * 1.72;
        const pctBase = idx === 0 ? 100 : botStarted > 0 ? Math.round((fn.val / Math.max(botStarted, totalApps, 1)) * 100) : 0;
        s1.addShape(pptx.ShapeType.roundRect, {
          x: fx,
          y: 4.88,
          w: 1.54,
          h: 1.92,
          fill: { color: C.offWhite },
          line: { color: C.slate200, width: 1 },
          rectRadius: 0.14,
        });
        s1.addShape(pptx.ShapeType.roundRect, {
          x: fx + 0.14,
          y: 5.02,
          w: 1.26,
          h: 0.08,
          fill: { color: fn.color },
          rectRadius: 0.04,
        });
        s1.addText(String(fn.val), {
          x: fx + 0.1,
          y: 5.2,
          w: 1.34,
          h: 0.54,
          fontFace: FONT,
          fontSize: 24,
          bold: true,
          color: fn.color,
          align: "center",
          valign: "middle",
          margin: 0,
        });
        s1.addText(fn.label, {
          x: fx + 0.08,
          y: 5.76,
          w: 1.38,
          h: 0.42,
          fontFace: FONT,
          fontSize: 9.5,
          bold: true,
          color: C.slate900,
          align: "center",
          valign: "middle",
          margin: 0,
        });
        s1.addShape(pptx.ShapeType.roundRect, {
          x: fx + 0.25,
          y: 6.3,
          w: 1.04,
          h: 0.3,
          fill: { color: C.slate100 },
          rectRadius: 0.12,
        });
        s1.addText(`${pctBase}%`, {
          x: fx + 0.25,
          y: 6.3,
          w: 1.04,
          h: 0.3,
          fontFace: FONT,
          fontSize: 8.8,
          bold: true,
          color: C.slate700,
          align: "center",
          valign: "middle",
          margin: 0,
        });
        if (idx < flowNodes.length - 1) {
          s1.addText("›", {
            x: fx + 1.53,
            y: 5.55,
            w: 0.2,
            h: 0.4,
            fontFace: FONT,
            fontSize: 18,
            bold: true,
            color: C.slate500,
            align: "center",
            valign: "middle",
            margin: 0,
          });
        }
      });
    }

    // =========================================================================
    // SLIDE 2: SHTAT VA FILIALLAR KESIMI (NATIVE BAR CHART + PRIORITY CARDS)
    // =========================================================================
    {
      const s2 = pptx.addSlide();
      addHeader(
        s2,
        "SHTAT & FILIALLAR  •  2 / 4",
        "Shtat to'ldirilishi va Filiallar Kesimi",
        `Umumiy shtat: ${totalBand} / ${totalPlan} (${staffFillPct}%)  •  Jami ochiq bo'sh o'rinlar: ${totalDeficit} ta`
      );

      // Left Card: Native PowerPoint Clustered Bar Chart
      s2.addShape(pptx.ShapeType.roundRect, {
        x: 0.45,
        y: 1.86,
        w: 7.45,
        h: 5.24,
        fill: { color: C.white },
        rectRadius: 0.18,
        shadow: { type: "outer", color: "2B0209", blur: 16, offset: 6, angle: 90, opacity: 0.32 },
      });
      s2.addText("FILIALLAR BO'YICHA SHTAT (PLAN) VA BAND (FAKT) TAQQOSLASH", {
        x: 0.7,
        y: 2.04,
        w: 7.0,
        h: 0.28,
        fontFace: FONT,
        fontSize: 10.5,
        bold: true,
        color: C.slate500,
        margin: 0,
      });

      const chartBranches = branchStaffing.length > 0
        ? branchStaffing
        : [{ branch: "Ma'lumot yo'q", plan: 0, band: 0, deficit: 0 }];

      s2.addChart(
        pptx.ChartType.bar,
        [
          {
            name: "Shtat (Plan)",
            labels: chartBranches.map((b) => b.branch),
            values: chartBranches.map((b) => b.plan),
          },
          {
            name: "Band (Fakt)",
            labels: chartBranches.map((b) => b.branch),
            values: chartBranches.map((b) => b.band),
          },
        ],
        {
          x: 0.65,
          y: 2.38,
          w: 7.05,
          h: 4.5,
          barDir: "col",
          barGrouping: "clustered",
          chartColors: ["CBD5E1", "C8102E"],
          showLegend: true,
          legendPos: "t",
          showValue: true,
          dataLabelFontSize: 9,
          dataLabelColor: "0F172A",
          catAxisLabelFontSize: 9.5,
          catAxisLabelColor: "334155",
          valAxisLabelFontSize: 9,
          valAxisLabelColor: "64748B",
          valGridLine: { color: "E2E8F0", style: "dash" },
        }
      );

      // Right Card: Branch Priority Cards
      s2.addShape(pptx.ShapeType.roundRect, {
        x: 8.12,
        y: 1.86,
        w: 4.76,
        h: 5.24,
        fill: { color: C.white },
        rectRadius: 0.18,
        shadow: { type: "outer", color: "2B0209", blur: 16, offset: 6, angle: 90, opacity: 0.32 },
      });
      s2.addText("PRIORITET REYTINGI (BO'SH O'RINLAR)", {
        x: 8.34,
        y: 2.04,
        w: 4.3,
        h: 0.28,
        fontFace: FONT,
        fontSize: 10.5,
        bold: true,
        color: C.slate500,
        margin: 0,
      });

      chartBranches.slice(0, 6).forEach((b, idx) => {
        const by = 2.44 + idx * 0.74;
        const pct = b.plan > 0 ? Math.min(100, Math.round((b.band / b.plan) * 100)) : 100;
        const isCrit = b.deficit >= 10;
        const isWarn = b.deficit > 0 && b.deficit < 10;
        const badgeBg = isCrit ? C.roseBg : isWarn ? C.amberBg : C.emeraldBg;
        const badgeClr = isCrit ? C.rose : isWarn ? C.amber : C.emerald;
        const barClr = isCrit ? C.rose : isWarn ? C.amber : C.emerald;

        s2.addShape(pptx.ShapeType.roundRect, {
          x: 8.34,
          y: by,
          w: 4.32,
          h: 0.64,
          fill: { color: C.offWhite },
          line: { color: C.slate200, width: 0.8 },
          rectRadius: 0.1,
        });
        s2.addText(b.branch, {
          x: 8.48,
          y: by + 0.06,
          w: 2.35,
          h: 0.24,
          fontFace: FONT,
          fontSize: 10.5,
          bold: true,
          color: C.slate900,
          margin: 0,
        });
        s2.addText(`${b.band} / ${b.plan} (${pct}%)`, {
          x: 8.48,
          y: by + 0.3,
          w: 1.5,
          h: 0.2,
          fontFace: FONT,
          fontSize: 8.5,
          color: C.slate500,
          margin: 0,
        });
        // Mini progress track
        s2.addShape(pptx.ShapeType.roundRect, {
          x: 9.85,
          y: by + 0.36,
          w: 1.45,
          h: 0.1,
          fill: { color: C.slate200 },
          rectRadius: 0.05,
        });
        if (pct > 0) {
          s2.addShape(pptx.ShapeType.roundRect, {
            x: 9.85,
            y: by + 0.36,
            w: Math.max(0.12, (1.45 * pct) / 100),
            h: 0.1,
            fill: { color: barClr },
            rectRadius: 0.05,
          });
        }
        // Deficit pill
        s2.addShape(pptx.ShapeType.roundRect, {
          x: 11.42,
          y: by + 0.15,
          w: 1.12,
          h: 0.34,
          fill: { color: badgeBg },
          rectRadius: 0.14,
        });
        s2.addText(b.deficit > 0 ? `-${b.deficit} bo'sh` : "✓ 100%", {
          x: 11.42,
          y: by + 0.15,
          w: 1.12,
          h: 0.34,
          fontFace: FONT,
          fontSize: 9,
          bold: true,
          color: badgeClr,
          align: "center",
          valign: "middle",
          margin: 0,
        });
      });
    }

    // =========================================================================
    // SLIDE 3: REKRUTING VORONKASI & «TOR JOYLAR» (BOTTLENECK INFOGRAPHIC)
    // =========================================================================
    {
      const s3 = pptx.addSlide();
      addHeader(
        s3,
        "VORONKA & TOR JOYLAR  •  3 / 4",
        "Rekruting Voronkasi va Asosiy Tor Joylar",
        "Har bir bosqichdagi nomzodlar soni, konversiya foizi va tezlikni sekinlashtirayotgan nuqtalar"
      );

      // Left Card: Proportional 7-Stage Funnel Bars
      s3.addShape(pptx.ShapeType.roundRect, {
        x: 0.45,
        y: 1.86,
        w: 7.55,
        h: 5.24,
        fill: { color: C.white },
        rectRadius: 0.18,
        shadow: { type: "outer", color: "2B0209", blur: 16, offset: 6, angle: 90, opacity: 0.32 },
      });
      s3.addText("BOSQICHMA-BOSQICH VORONKA INFOGRAFIKASI", {
        x: 0.7,
        y: 2.04,
        w: 7.0,
        h: 0.28,
        fontFace: FONT,
        fontSize: 10.5,
        bold: true,
        color: C.slate500,
        margin: 0,
      });

      const funnelRows = [
        { label: "1. Botga kirganlar (/start)", val: botStarted, color: "6366F1" },
        { label: "2. To'liq anketa yakunlagan", val: botCompleted, color: "3B82F6" },
        { label: "3. ATS Qiziqish (Jami ariza)", val: totalApps, color: "EF4444" },
        { label: "4. Telefon suhbatiga o'tgan", val: reachedCall, color: "F59E0B" },
        { label: "5. Rahbar suhbatiga o'tgan", val: reachedInterview, color: "10B981" },
        { label: "6. 1 kunlik sinov kuniga o'tgan", val: reachedTest, color: "8B5CF6" },
        { label: "7. Ish taklifi / KDP / Qabul", val: Math.max(reachedOfferOrKdp, hiredApps.length), color: "16A34A" },
      ];
      const maxFunnel = Math.max(...funnelRows.map((r) => r.val), 1);

      funnelRows.forEach((fr, idx) => {
        const fy = 2.46 + idx * 0.63;
        const pct = Math.round((fr.val / maxFunnel) * 100);
        const barW = Math.max(0.28, (4.3 * fr.val) / maxFunnel);

        s3.addText(fr.label, {
          x: 0.7,
          y: fy + 0.08,
          w: 2.38,
          h: 0.34,
          fontFace: FONT,
          fontSize: 9.5,
          bold: true,
          color: C.slate700,
          valign: "middle",
          margin: 0,
        });
        // Track
        s3.addShape(pptx.ShapeType.roundRect, {
          x: 3.12,
          y: fy + 0.1,
          w: 4.3,
          h: 0.3,
          fill: { color: C.slate100 },
          rectRadius: 0.12,
        });
        // Fill bar
        s3.addShape(pptx.ShapeType.roundRect, {
          x: 3.12,
          y: fy + 0.1,
          w: barW,
          h: 0.3,
          fill: { color: fr.color },
          rectRadius: 0.12,
        });
        // Value + pct on right
        s3.addText(`${fr.val}  (${pct}%)`, {
          x: 6.55,
          y: fy + 0.08,
          w: 1.25,
          h: 0.34,
          fontFace: FONT,
          fontSize: 9.5,
          bold: true,
          color: C.slate900,
          align: "right",
          valign: "middle",
          margin: 0,
        });
      });

      // Right Top Card: Bottleneck Alerts
      s3.addShape(pptx.ShapeType.roundRect, {
        x: 8.22,
        y: 1.86,
        w: 4.66,
        h: 3.05,
        fill: { color: C.white },
        rectRadius: 0.18,
        shadow: { type: "outer", color: "2B0209", blur: 16, offset: 6, angle: 90, opacity: 0.32 },
      });
      s3.addText("⚠️ ASOSIY TOR JOYLAR (KUTISH NAVBATI)", {
        x: 8.44,
        y: 2.04,
        w: 4.2,
        h: 0.28,
        fontFace: FONT,
        fontSize: 10,
        bold: true,
        color: C.rose,
        margin: 0,
      });

      const bottlenecks = [
        {
          title: "Qiziqish (Otklik) navbati",
          count: waitingOtklik,
          note: "Rekruter birlamchi qo'ng'irog'ini kutmoqda",
          bg: C.roseBg,
          clr: C.rose,
        },
        {
          title: "Rahbar bilan suhbat",
          count: waitingInterview,
          note: "Do'kon menejeri jonli suhbat va bahosini kutmoqda",
          bg: C.amberBg,
          clr: C.amber,
        },
        {
          title: "1 kunlik sinov & KDP",
          count: waitingTest + waitingKdp,
          note: `Sinovda: ${waitingTest} ta  •  Hujjat/KDP: ${waitingKdp} ta`,
          bg: C.violetBg,
          clr: C.violet,
        },
      ];

      bottlenecks.forEach((bn, i) => {
        const by = 2.42 + i * 0.78;
        s3.addShape(pptx.ShapeType.roundRect, {
          x: 8.44,
          y: by,
          w: 4.22,
          h: 0.68,
          fill: { color: bn.bg },
          rectRadius: 0.12,
        });
        s3.addText(bn.title, {
          x: 8.58,
          y: by + 0.08,
          w: 2.9,
          h: 0.24,
          fontFace: FONT,
          fontSize: 10.2,
          bold: true,
          color: C.slate900,
          margin: 0,
        });
        s3.addText(bn.note, {
          x: 8.58,
          y: by + 0.34,
          w: 3.1,
          h: 0.24,
          fontFace: FONT,
          fontSize: 8.5,
          color: C.slate600,
          margin: 0,
        });
        s3.addText(`${bn.count}`, {
          x: 11.72,
          y: by + 0.12,
          w: 0.82,
          h: 0.44,
          fontFace: FONT,
          fontSize: 20,
          bold: true,
          color: bn.clr,
          align: "right",
          valign: "middle",
          margin: 0,
        });
      });

      // Right Bottom Card: Quality & Speed Metrics
      s3.addShape(pptx.ShapeType.roundRect, {
        x: 8.22,
        y: 5.1,
        w: 4.66,
        h: 2.0,
        fill: { color: C.slate900 },
        rectRadius: 0.18,
        shadow: { type: "outer", color: "000000", blur: 14, offset: 5, angle: 90, opacity: 0.35 },
      });
      s3.addText("SIFAT VA TEZLIK KO'RSATKICHLARI", {
        x: 8.44,
        y: 5.26,
        w: 4.2,
        h: 0.24,
        fontFace: FONT,
        fontSize: 9.5,
        bold: true,
        color: "FDE68A",
        margin: 0,
      });

      const miniStats = [
        { k: "O'rtacha moslik", v: `${avgMatch}%` },
        { k: "Yollash tezligi", v: avgTimeToHire },
        { k: "Sinov kuni CSAT", v: csatAvg },
        { k: "Telefon navbati", v: `${waitingCall} ta` },
      ];
      miniStats.forEach((ms, i) => {
        const col = i % 2;
        const row = Math.floor(i / 2);
        const mx = 8.44 + col * 2.15;
        const my = 5.6 + row * 0.68;
        s3.addText(ms.k, {
          x: mx,
          y: my,
          w: 2.0,
          h: 0.22,
          fontFace: FONT,
          fontSize: 8.8,
          color: C.pinkText,
          margin: 0,
        });
        s3.addText(ms.v, {
          x: mx,
          y: my + 0.22,
          w: 2.0,
          h: 0.34,
          fontFace: FONT,
          fontSize: 16,
          bold: true,
          color: C.white,
          margin: 0,
        });
      });
    }

    // =========================================================================
    // SLIDE 4: MANBALAR (DOUGHNUT), DEMOGRAFIYA, GEOGRAFIYA & RAD ETISH
    // =========================================================================
    {
      const s4 = pptx.addSlide();
      addHeader(
        s4,
        "MANBALAR & DEMOGRAFIYA  •  4 / 4",
        "Nomzod Manbalari, Demografiya va Geografiya",
        "Nomzodlar qayerdan kelmoqda, yosh/jins portreti, TOP-5 hududlar va rad etish sabablari"
      );

      // TOP-LEFT: Native Doughnut Chart (Sources)
      s4.addShape(pptx.ShapeType.roundRect, {
        x: 0.45,
        y: 1.84,
        w: 6.05,
        h: 2.55,
        fill: { color: C.white },
        rectRadius: 0.16,
        shadow: { type: "outer", color: "2B0209", blur: 14, offset: 5, angle: 90, opacity: 0.3 },
      });
      s4.addText("NOMZOD MANBALARI ULUSHI", {
        x: 0.66,
        y: 1.98,
        w: 5.5,
        h: 0.24,
        fontFace: FONT,
        fontSize: 10,
        bold: true,
        color: C.slate500,
        margin: 0,
      });
      const srcData = topSources.length > 0 ? topSources : [["Telegram bot", 1]];
      s4.addChart(
        pptx.ChartType.doughnut,
        [
          {
            name: "Manbalar",
            labels: srcData.map((x) => x[0]),
            values: srcData.map((x) => x[1]),
          },
        ],
        {
          x: 0.62,
          y: 2.22,
          w: 5.7,
          h: 2.05,
          holeSize: 55,
          chartColors: ["C8102E", "2563EB", "059669", "D97706", "7C3AED"],
          showLegend: true,
          legendPos: "r",
          legendFontSize: 9,
          showPercent: true,
          dataLabelFontSize: 8.5,
          dataLabelColor: "FFFFFF",
        }
      );

      // TOP-RIGHT: Gender Split + Age Group Bars
      s4.addShape(pptx.ShapeType.roundRect, {
        x: 6.72,
        y: 1.84,
        w: 6.16,
        h: 2.55,
        fill: { color: C.white },
        rectRadius: 0.16,
        shadow: { type: "outer", color: "2B0209", blur: 14, offset: 5, angle: 90, opacity: 0.3 },
      });
      s4.addText("DEMOGRAFIYA: JINS VA YOSH TAQSIMOTI", {
        x: 6.94,
        y: 1.98,
        w: 5.7,
        h: 0.24,
        fontFace: FONT,
        fontSize: 10,
        bold: true,
        color: C.slate500,
        margin: 0,
      });

      const genderTotal = Math.max(maleCnt + femaleCnt, 1);
      const malePct = Math.round((maleCnt / genderTotal) * 100);
      const femalePct = 100 - malePct;

      s4.addText(`Erkaklar: ${maleCnt} (${malePct}%)`, {
        x: 6.94,
        y: 2.28,
        w: 2.8,
        h: 0.24,
        fontFace: FONT,
        fontSize: 9.5,
        bold: true,
        color: C.blue,
        margin: 0,
      });
      s4.addText(`Ayollar: ${femaleCnt} (${femalePct}%)`, {
        x: 9.8,
        y: 2.28,
        w: 2.84,
        h: 0.24,
        fontFace: FONT,
        fontSize: 9.5,
        bold: true,
        color: C.rose,
        align: "right",
        margin: 0,
      });
      const splitW = 5.7;
      const maleW = Math.max(0.25, (splitW * malePct) / 100);
      s4.addShape(pptx.ShapeType.roundRect, {
        x: 6.94,
        y: 2.54,
        w: splitW,
        h: 0.24,
        fill: { color: C.rose },
        rectRadius: 0.1,
      });
      s4.addShape(pptx.ShapeType.roundRect, {
        x: 6.94,
        y: 2.54,
        w: maleW,
        h: 0.24,
        fill: { color: C.blue },
        rectRadius: 0.1,
      });

      // Age buckets mini cards
      const ageEntries = Object.entries(ageBuckets);
      ageEntries.forEach(([lbl, cnt], i) => {
        const ax = 6.94 + i * 1.45;
        s4.addShape(pptx.ShapeType.roundRect, {
          x: ax,
          y: 2.98,
          w: 1.32,
          h: 1.2,
          fill: { color: C.offWhite },
          line: { color: C.slate200, width: 0.8 },
          rectRadius: 0.12,
        });
        s4.addText(String(cnt), {
          x: ax,
          y: 3.12,
          w: 1.32,
          h: 0.5,
          fontFace: FONT,
          fontSize: 22,
          bold: true,
          color: C.crimson,
          align: "center",
          valign: "middle",
          margin: 0,
        });
        s4.addText(`${lbl} yosh`, {
          x: ax,
          y: 3.7,
          w: 1.32,
          h: 0.3,
          fontFace: FONT,
          fontSize: 9.2,
          bold: true,
          color: C.slate600,
          align: "center",
          valign: "middle",
          margin: 0,
        });
      });

      // BOTTOM-LEFT: TOP-5 Regions
      s4.addShape(pptx.ShapeType.roundRect, {
        x: 0.45,
        y: 4.58,
        w: 6.05,
        h: 2.52,
        fill: { color: C.white },
        rectRadius: 0.16,
        shadow: { type: "outer", color: "2B0209", blur: 14, offset: 5, angle: 90, opacity: 0.3 },
      });
      s4.addText("TOP-5 HUDUDLAR (GEOGRAFIYA)", {
        x: 0.66,
        y: 4.72,
        w: 5.5,
        h: 0.24,
        fontFace: FONT,
        fontSize: 10,
        bold: true,
        color: C.slate500,
        margin: 0,
      });
      const maxReg = Math.max(...topRegions.map((r) => r[1]), 1);
      topRegions.forEach(([reg, cnt], idx) => {
        const ry = 5.04 + idx * 0.39;
        const bw = Math.max(0.2, (2.6 * cnt) / maxReg);
        s4.addText(reg.slice(0, 22), {
          x: 0.66,
          y: ry,
          w: 2.05,
          h: 0.28,
          fontFace: FONT,
          fontSize: 9.2,
          bold: true,
          color: C.slate700,
          valign: "middle",
          margin: 0,
        });
        s4.addShape(pptx.ShapeType.roundRect, {
          x: 2.75,
          y: ry + 0.05,
          w: 2.6,
          h: 0.18,
          fill: { color: C.slate100 },
          rectRadius: 0.08,
        });
        s4.addShape(pptx.ShapeType.roundRect, {
          x: 2.75,
          y: ry + 0.05,
          w: bw,
          h: 0.18,
          fill: { color: C.crimson },
          rectRadius: 0.08,
        });
        s4.addText(`${cnt} ta`, {
          x: 5.45,
          y: ry,
          w: 0.85,
          h: 0.28,
          fontFace: FONT,
          fontSize: 9.2,
          bold: true,
          color: C.slate900,
          align: "right",
          valign: "middle",
          margin: 0,
        });
      });

      // BOTTOM-RIGHT: TOP-3 Rejection Reasons
      s4.addShape(pptx.ShapeType.roundRect, {
        x: 6.72,
        y: 4.58,
        w: 6.16,
        h: 2.52,
        fill: { color: C.white },
        rectRadius: 0.16,
        shadow: { type: "outer", color: "2B0209", blur: 14, offset: 5, angle: 90, opacity: 0.3 },
      });
      s4.addText("TOP-3 RAD ETISH SABABLARI", {
        x: 6.94,
        y: 4.72,
        w: 5.7,
        h: 0.24,
        fontFace: FONT,
        fontSize: 10,
        bold: true,
        color: C.slate500,
        margin: 0,
      });

      if (topRejects.length === 0) {
        s4.addText("Tanlangan davrda rad etish sabablari qayd etilmagan.", {
          x: 6.94,
          y: 5.3,
          w: 5.7,
          h: 0.6,
          fontFace: FONT,
          fontSize: 11,
          italic: true,
          color: C.slate500,
          align: "center",
          valign: "middle",
          margin: 0,
        });
      } else {
        const rejTotal = Math.max(rejectedApps.length, 1);
        topRejects.forEach(([reason, cnt], i) => {
          const ry = 5.06 + i * 0.64;
          const rPct = Math.round((cnt / rejTotal) * 100);
          s4.addShape(pptx.ShapeType.roundRect, {
            x: 6.94,
            y: ry,
            w: 5.72,
            h: 0.54,
            fill: { color: C.roseBg },
            rectRadius: 0.1,
          });
          s4.addText(`${i + 1}. ${reason}`, {
            x: 7.1,
            y: ry + 0.08,
            w: 4.4,
            h: 0.38,
            fontFace: FONT,
            fontSize: 9.8,
            bold: true,
            color: C.slate900,
            valign: "middle",
            margin: 0,
          });
          s4.addText(`${cnt} ta (${rPct}%)`, {
            x: 11.55,
            y: ry + 0.08,
            w: 1.0,
            h: 0.38,
            fontFace: FONT,
            fontSize: 9.8,
            bold: true,
            color: C.rose,
            align: "right",
            valign: "middle",
            margin: 0,
          });
        });
      }
    }

    const buffer = (await pptx.write({ outputType: "nodebuffer" })) as Buffer;
    const safeDate = new Date().toISOString().slice(0, 10);
    return new NextResponse(new Uint8Array(buffer), {
      status: 200,
      headers: {
        "Content-Type":
          "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        "Content-Disposition": `attachment; filename="AURA_Rekruting_Hisobot_${period}_${safeDate}.pptx"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (err) {
    console.error("PPTX report generation error:", err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "PPTX yaratishda xatolik" },
      { status: 500 }
    );
  }
}
