import { createClient } from "@supabase/supabase-js";
import {
  Application,
  AtsDatabase,
  AuditLog,
  Candidate,
  CandidateSource,
  DocumentType,
  ErpStaffingRow,
  IntegrationEvent,
  Language,
  MassHiringProject,
  MessageTemplate,
  TrackType,
  User,
  Vacancy,
} from "@/types/ats";
import { TRACK_CONFIGS } from "@/lib/stages";
import { sendTelegramMessage } from "@/lib/telegram";
import { notifyBranchManagerOnInterview } from "@/lib/manager-bot";

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL!;
const supabaseKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!;

export function getSupabase() {
  return createClient(supabaseUrl, supabaseKey);
}

export function normalizePhone(raw: string): string {
  const digits = raw.replace(/\D/g, "");
  if (digits.startsWith("998") && digits.length === 12) return `+${digits}`;
  if (digits.length === 9) return `+998${digits}`;
  return raw.startsWith("+") ? raw : `+${digits}`;
}

export function calculateExactAge(birthDate?: string | null): number | null {
  if (!birthDate) return null;
  const s = birthDate.trim();
  const now = new Date();
  let year: number | null = null;
  let month: number | null = null;
  let day: number | null = null;

  const mIso = s.match(/^(\d{4})[-./](\d{1,2})[-./](\d{1,2})/);
  const mDmy = s.match(/^(\d{1,2})[-./](\d{1,2})[-./](\d{4})/);
  if (mIso) {
    year = Number(mIso[1]);
    month = Number(mIso[2]);
    day = Number(mIso[3]);
  } else if (mDmy) {
    day = Number(mDmy[1]);
    month = Number(mDmy[2]);
    year = Number(mDmy[3]);
  } else {
    const y4 = s.match(/(19\d{2}|20\d{2})/);
    if (y4) year = Number(y4[1]);
  }

  if (!year || year < 1945 || year > now.getFullYear()) return null;
  let age = now.getFullYear() - year;
  if (month && day) {
    const curMonth = now.getMonth() + 1;
    const curDay = now.getDate();
    if (curMonth < month || (curMonth === month && curDay < day)) {
      age -= 1;
    }
  }
  return age >= 0 && age <= 85 ? age : null;
}

export function uid(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

export async function authenticateUser(
  login: string,
  password: string
): Promise<User | null> {
  const sb = getSupabase();
  const { data, error } = await sb
    .from("ats_users")
    .select("*")
    .eq("login", login.trim())
    .eq("password_hash", password)
    .maybeSingle();

  if (error || !data) return null;

  return {
    id: data.id,
    login: data.login,
    fullName: data.full_name,
    role: data.role,
    allowedTracks: data.allowed_tracks || [],
    assignedBranches: data.assigned_branches || [],
    position: data.position,
    createdAt: data.created_at,
  };
}

export async function authenticateByEmail(email: string): Promise<User | null> {
  const sb = getSupabase();
  const normalized = email.trim().toLowerCase();
  const { data, error } = await sb
    .from("ats_users")
    .select("*")
    .or(`email.ilike.${normalized},login.ilike.${normalized}`)
    .maybeSingle();

  if (error || !data) return null;

  return {
    id: data.id,
    login: data.login,
    fullName: data.full_name,
    role: data.role,
    allowedTracks: data.allowed_tracks || [],
    assignedBranches: data.assigned_branches || [],
    position: data.position,
    createdAt: data.created_at,
  };
}

export async function getUserById(userId: string): Promise<User | null> {
  const sb = getSupabase();
  const { data } = await sb
    .from("ats_users")
    .select("*")
    .eq("id", userId)
    .maybeSingle();
  if (!data) return null;
  return {
    id: data.id,
    login: data.login,
    fullName: data.full_name,
    role: data.role,
    allowedTracks: data.allowed_tracks || [],
    assignedBranches: data.assigned_branches || [],
    position: data.position,
    createdAt: data.created_at,
  };
}

export async function getFullDatabase(): Promise<AtsDatabase> {
  const sb = getSupabase();

  const [
    usersRes,
    massRes,
    vacRes,
    candRes,
    appRes,
    evalRes,
    docRes,
    logRes,
    tplRes,
    profRes,
    erpRes,
    evtRes,
    notifRes,
    setRes,
    botFunnelRes,
    onboardingRes,
  ] = await Promise.all([
    sb.from("ats_users").select("id, login, password_hash, email, full_name, role, allowed_tracks, assigned_branches, position, created_at").order("created_at", { ascending: true }),
    sb.from("ats_mass_projects").select("*").order("created_at", { ascending: false }),
    sb.from("ats_vacancies").select("*").order("approved_at", { ascending: false }),
    sb.from("ats_candidates").select("*").order("created_at", { ascending: false }),
    sb.from("ats_applications").select("*").order("applied_at", { ascending: false }),
    sb.from("ats_evaluations").select("*").order("created_at", { ascending: false }),
    sb.from("ats_documents").select("*").order("uploaded_at", { ascending: false }),
    sb.from("ats_audit_logs").select("*").order("created_at", { ascending: false }).limit(200),
    sb.from("ats_message_templates").select("*").order("track", { ascending: true }),
    sb.from("ats_position_profiles").select("*").order("track", { ascending: true }),
    sb.from("ats_erp_staffing").select("*").order("branch", { ascending: true }),
    sb.from("ats_integration_events").select("*").order("created_at", { ascending: false }).limit(100),
    sb.from("ats_notifications").select("*").order("created_at", { ascending: false }).limit(50),
    sb.from("ats_settings").select("*").eq("id", "default").maybeSingle(),
    sb.from("ats_bot_funnel").select("*").order("updated_at", { ascending: false }).limit(500),
    sb.from("ats_onboarding_flows").select("id, application_id, candidate_id, step, test_date, shift, survey_answers, updated_at").order("updated_at", { ascending: false }).limit(300),
  ]);

  return {
    users: (usersRes.data || []).map((u) => ({
      id: u.id,
      login: u.login,
      password: u.password_hash,
      email: u.email,
      fullName: u.full_name,
      role: u.role,
      allowedTracks: u.allowed_tracks || [],
      assignedBranches: u.assigned_branches || [],
      position: u.position,
      createdAt: u.created_at,
    })),
    massProjects: (massRes.data || []).map((m) => ({
      id: m.id,
      storeName: m.store_name,
      address: m.address,
      openingDate: m.opening_date,
      createdBy: m.created_by,
      status: m.status,
      quotas: m.quotas || [],
      createdAt: m.created_at,
    })),
    vacancies: (vacRes.data || []).map((v) => ({
      id: v.id,
      track: v.track,
      region: v.region || "Toshkent shahri",
      city: v.city || "Toshkent",
      branch: v.branch,
      position: v.position,
      shift: v.shift,
      salaryBand: v.salary_band,
      headcount: v.headcount,
      filledCount: v.filled_count,
      approvedAt: v.approved_at,
      slaDays: v.sla_days,
      erpRequestId: v.erp_request_id,
      massProjectId: v.mass_project_id,
      responsibleRecruiterId: v.responsible_recruiter_id,
      hiringManagerName: v.hiring_manager_name,
      status: v.status,
    })),
    candidates: (candRes.data || []).map((c) => ({
      id: c.id,
      phone: c.phone,
      fullName: c.full_name,
      birthDate: c.birth_date,
      gender: c.gender,
      city: c.city,
      address: c.address,
      region: c.region,
      experienceYears: c.experience_years,
      education: c.education,
      lastWorkplace: c.last_workplace,
      expectedSalary: c.expected_salary,
      source: c.source,
      isInternal: c.is_internal,
      internalCategory: c.internal_category,
      telegramChatId: c.telegram_chat_id,
      telegramUsername: c.telegram_username,
      avatarUrl: c.avatar_url,
      tags: c.tags || [],
      questionnaireData: c.questionnaire_data || {},
      createdAt: c.created_at,
    })),
    applications: (appRes.data || []).map((a) => ({
      id: a.id,
      candidateId: a.candidate_id,
      vacancyId: a.vacancy_id,
      track: a.track,
      currentStage: a.current_stage,
      stageEnteredAt: a.stage_entered_at,
      appliedAt: a.applied_at,
      status: a.status,
      matchScore: a.match_score,
      rejectionReason: a.rejection_reason,
      offerSentAt: a.offer_sent_at,
      hireStartDate: a.hire_start_date,
      lmsTransferredAt: a.lms_transferred_at,
      assignedRecruiterId: a.assigned_recruiter_id,
      isDuplicateWarning: a.is_duplicate_warning,
    })),
    evaluations: (evalRes.data || []).map((e) => ({
      id: e.id,
      applicationId: e.application_id,
      evaluatorId: e.evaluator_id,
      evaluatorName: e.evaluator_name,
      evaluatorRole: e.evaluator_role,
      stage: e.stage,
      scores: e.scores || [],
      averageScore: Number(e.average_score),
      comment: e.comment,
      decision: e.decision,
      createdAt: e.created_at,
    })),
    documents: (docRes.data || []).map((d) => ({
      id: d.id,
      applicationId: d.application_id,
      docType: d.doc_type,
      fileName: d.file_name,
      fileUrl: d.file_url,
      verified: d.verified,
      uploadedAt: d.uploaded_at,
    })),
    auditLogs: (logRes.data || []).map((l) => ({
      id: l.id,
      entityType: l.entity_type,
      entityId: l.entity_id,
      actorId: l.actor_id,
      actorName: l.actor_name,
      action: l.action,
      oldValue: l.old_value,
      newValue: l.new_value,
      createdAt: l.created_at,
    })),
    messageTemplates: (tplRes.data || []).map((t) => ({
      id: t.id,
      track: t.track,
      stage: t.stage,
      enabled: t.enabled,
      templateUz: t.template_uz,
      templateRu: t.template_ru,
      updatedAt: t.updated_at,
    })),
    positionProfiles: (profRes.data || []).map((p) => ({
      id: p.id,
      track: p.track,
      positionName: p.position_name,
      expectationUz: p.expectation_uz || "",
      expectationRu: p.expectation_ru || "",
      criteria: p.criteria || [],
      updatedAt: p.updated_at,
    })),
    erpStaffing: (erpRes.data || []).map((s) => ({
      id: s.id,
      sheetTab: s.sheet_tab || "Aura-1",
      region: s.region || "Toshkent shahri",
      city: s.city || "Toshkent",
      branch: s.branch,
      position: s.position,
      track: s.track,
      planCount: s.plan_count,
      factCount: s.fact_count,
      shift: s.shift,
      salaryBand: s.salary_band,
      updatedAt: s.updated_at,
    })),
    integrationEvents: (evtRes.data || []).map((ev) => ({
      id: ev.id,
      direction: ev.direction,
      system: ev.system,
      eventType: ev.event_type,
      payloadSummary: ev.payload_summary,
      status: ev.status,
      createdAt: ev.created_at,
    })),
    notifications: (notifRes.data || []).map((n) => ({
      id: n.id,
      title: n.title,
      message: n.message,
      type: n.type,
      read: n.read,
      relatedApplicationId: n.related_application_id,
      createdAt: n.created_at,
    })),
    botFunnel: (botFunnelRes.data || []).map((b) => ({
      chatId: b.chat_id,
      username: b.username || undefined,
      firstName: b.first_name || undefined,
      lastStep: b.last_step,
      furthestStep: b.furthest_step,
      furthestRank: b.furthest_rank,
      status: b.status,
      remindedAt: b.reminded_at || undefined,
      createdAt: b.created_at,
      updatedAt: b.updated_at,
    })),
    onboardingFlows: (onboardingRes.data || []).map((f) => ({
      id: f.id,
      applicationId: f.application_id,
      candidateId: f.candidate_id,
      step: f.step,
      testDate: f.test_date || undefined,
      shift: f.shift || undefined,
      surveyAnswers: Array.isArray(f.survey_answers) ? f.survey_answers : [],
      updatedAt: f.updated_at,
    })),
    settings: setRes.data?.data || {
      internalCandidateMinCategory: "2-toifa",
      internalCandidateMinTenureMonths: 6,
      internalSelectionDays: 5,
      storeEmployeeSlaDays: 10,
      storeManagerSlaDays: 30,
      officeEmployeeSlaDays: 30,
      offerTimerStoreDays: 2,
      offerTimerOfficeDays: 3,
    },
  };
}

const BOT_FUNNEL_RANK: Record<string, number> = {
  start: 1,
  vacancies_menu: 2,
  region: 3,
  branch: 4,
  position: 5,
  shift: 6,
  personal: 7,
  phone: 8,
  details: 9,
  photo: 10,
  source: 11,
  consent: 12,
  completed: 13,
};

export async function trackBotFunnelStep(params: {
  chatId: string | number;
  username?: string;
  firstName?: string;
  step: string;
  status?: "in_progress" | "completed" | "cancelled";
}) {
  try {
    const sb = getSupabase();
    const cid = String(params.chatId);
    const rank = BOT_FUNNEL_RANK[params.step] || 1;
    const { data: existing } = await sb
      .from("ats_bot_funnel")
      .select("furthest_rank, furthest_step, status")
      .eq("chat_id", cid)
      .maybeSingle();

    const nextFurthestRank =
      existing && existing.furthest_rank > rank ? existing.furthest_rank : rank;
    const nextFurthestStep =
      existing && existing.furthest_rank > rank ? existing.furthest_step : params.step;
    const nextStatus =
      params.status ||
      (params.step === "completed"
        ? "completed"
        : existing?.status === "completed"
        ? "completed"
        : "in_progress");

    await sb.from("ats_bot_funnel").upsert(
      {
        chat_id: cid,
        username: params.username || null,
        first_name: params.firstName || null,
        last_step: params.step,
        furthest_step: nextFurthestStep,
        furthest_rank: nextFurthestRank,
        status: nextStatus,
        reminded_at: params.step === "start" || params.step === "completed" ? null : undefined,
        updated_at: new Date().toISOString(),
      },
      { onConflict: "chat_id" }
    );
  } catch {
    // bot ishlashiga xalaqit bermaslik uchun jim o'tadi
  }
}

async function logAudit(entry: Omit<AuditLog, "id" | "createdAt">) {
  const sb = getSupabase();
  await sb.from("ats_audit_logs").insert({
    id: uid("log"),
    entity_type: entry.entityType,
    entity_id: entry.entityId,
    actor_id: entry.actorId,
    actor_name: entry.actorName,
    action: entry.action,
    old_value: entry.oldValue || null,
    new_value: entry.newValue || null,
  });
}

async function logIntegration(entry: Omit<IntegrationEvent, "id" | "createdAt">) {
  const sb = getSupabase();
  await sb.from("ats_integration_events").insert({
    id: uid("evt"),
    direction: entry.direction,
    system: entry.system,
    event_type: entry.eventType,
    payload_summary: entry.payloadSummary,
    status: entry.status,
  });
}

async function sendStageTemplateToCandidate(params: {
  track: TrackType;
  stage: string;
  candidate: Candidate;
  vacancy: Vacancy;
  lang?: Language;
  customText?: string;
}) {
  const sb = getSupabase();
  let text = params.customText?.trim() || "";

  if (!text) {
    const { data: tpl } = await sb
      .from("ats_message_templates")
      .select("*")
      .eq("track", params.track)
      .eq("stage", params.stage)
      .eq("enabled", true)
      .maybeSingle();

    if (!tpl) return;

    const shiftVal =
      params.candidate.questionnaireData?.shift ||
      params.vacancy.shift ||
      "To'liq kun (5/2)";
    const botLang =
      (params.candidate.questionnaireData?.botLang as Language) || "uz";
    const rawText = botLang === "ru" ? tpl.template_ru : tpl.template_uz;
    text = rawText
      .replaceAll("{ism}", params.candidate.fullName)
      .replaceAll("{lavozim}", params.vacancy.position)
      .replaceAll("{filial}", params.vacancy.branch)
      .replaceAll("{maosh}", params.vacancy.salaryBand)
      .replaceAll("{smena}", shiftVal);
  }

  if (params.candidate.telegramChatId) {
    const res = await sendTelegramMessage(params.candidate.telegramChatId, text);
    await logIntegration({
      direction: "outbound",
      system: "TelegramBot",
      eventType: `AUTO_STAGE_${params.stage.toUpperCase()}`,
      payloadSummary: `${params.candidate.fullName}: ${res.ok ? "Yuborildi" : res.error}`,
      status: res.ok ? "success" : "failed",
    });
  } else {
    await logIntegration({
      direction: "outbound",
      system: "TelegramBot",
      eventType: `AUTO_STAGE_${params.stage.toUpperCase()}`,
      payloadSummary: `${params.candidate.fullName}: Shablon tayyor (Chat ID yo'q)`,
      status: "pending",
    });
  }
}

export async function createApplicationFromLead(input: {
  phone: string;
  fullName: string;
  vacancyId: string;
  source: CandidateSource;
  birthDate?: string;
  gender?: string;
  city?: string;
  address?: string;
  experienceYears?: string;
  education?: string;
  lastWorkplace?: string;
  telegramChatId?: string;
  telegramUsername?: string;
  avatarUrl?: string;
  questionnaireData?: Record<string, string>;
}): Promise<{ isDuplicate: boolean; applicationId: string }> {
  const sb = getSupabase();
  const phone = normalizePhone(input.phone);

  const { data: vac } = await sb
    .from("ats_vacancies")
    .select("*")
    .eq("id", input.vacancyId)
    .maybeSingle();

  if (!vac) throw new Error("Faol vakansiya topilmadi.");

  const { data: existingCand } = await sb
    .from("ats_candidates")
    .select("*")
    .eq("phone", phone)
    .maybeSingle();

  let candidateId = existingCand?.id as string | undefined;
  let isDuplicate = false;

  if (!candidateId) {
    candidateId = uid("cand");
    await sb.from("ats_candidates").insert({
      id: candidateId,
      phone,
      full_name: input.fullName,
      birth_date: input.birthDate || null,
      gender: input.gender || null,
      city: input.city || vac.city || null,
      address: input.address || null,
      experience_years: input.experienceYears || null,
      education: input.education || null,
      last_workplace: input.lastWorkplace || null,
      source: input.source,
      is_internal: input.source === "Ichki nomzod",
      telegram_chat_id: input.telegramChatId || null,
      telegram_username: input.telegramUsername || null,
      avatar_url: input.avatarUrl || null,
      tags: [input.source],
      questionnaire_data: input.questionnaireData || {},
    });
  } else {
    const { count } = await sb
      .from("ats_applications")
      .select("id", { count: "exact", head: true })
      .eq("candidate_id", candidateId);
    isDuplicate = (count || 0) > 0;
    await sb
      .from("ats_candidates")
      .update({
        telegram_chat_id: input.telegramChatId || existingCand.telegram_chat_id,
        telegram_username: input.telegramUsername || existingCand.telegram_username,
        avatar_url: input.avatarUrl || existingCand.avatar_url,
        questionnaire_data: input.questionnaireData || existingCand.questionnaire_data || {},
      })
      .eq("id", candidateId);
  }

  const track = vac.track as TrackType;
  const rawFirstStage = TRACK_CONFIGS[track].stages[0].id;
  const firstStage =
    rawFirstStage === "ichki_nomzod" && input.source !== "Ichki nomzod"
      ? "otklik"
      : rawFirstStage;
  const exactAge = calculateExactAge(input.birthDate || input.questionnaireData?.birthDate);
  const isUnderage = exactAge !== null && exactAge < 18;
  const appId = uid("app");

  await sb.from("ats_applications").insert({
    id: appId,
    candidate_id: candidateId,
    vacancy_id: vac.id,
    track,
    current_stage: firstStage,
    status: isUnderage ? "reserved" : "active",
    rejection_reason: isUnderage
      ? `Yosh chegarasi: ${exactAge} yosh (minimum 18 yosh)`
      : null,
    match_score: isDuplicate ? 65 : 80,
    assigned_recruiter_id: vac.responsible_recruiter_id,
    is_duplicate_warning: isDuplicate,
  });

  await logAudit({
    entityType: "application",
    entityId: appId,
    actorId: "system",
    actorName: input.source,
    action: isUnderage
      ? `18 yoshdan kichik (${exactAge} yosh) — avtomatik Zaxiraga olindi`
      : isDuplicate
      ? "Yangi ariza tushdi (QAYTA MUROJAAT)"
      : "Yangi ariza qabul qilindi",
    newValue: isUnderage ? "reserved" : firstStage,
  });

  if (isDuplicate) {
    await sb.from("ats_notifications").insert({
      id: uid("notif"),
      title: "Qayta murojaat aniqlandi",
      message: `${input.fullName} (${phone}) avval ham murojaat qilgan.`,
      type: "info",
      related_application_id: appId,
    });
  }

  return { isDuplicate, applicationId: appId };
}

export async function moveApplicationStage(params: {
  applicationId: string;
  targetStage: string;
  actorId: string;
  actorName: string;
  lang?: Language;
  customMessage?: string;
  interviewDate?: string;
  interviewNote?: string;
}): Promise<{ ok: boolean; error?: string }> {
  const sb = getSupabase();
  const { data: app } = await sb
    .from("ats_applications")
    .select("*")
    .eq("id", params.applicationId)
    .maybeSingle();

  if (!app) return { ok: false, error: "Ariza topilmadi." };

  const track = app.track as TrackType;
  const cfg = TRACK_CONFIGS[track];
  const currentIdx = cfg.stages.findIndex((s) => s.id === app.current_stage);
  const targetIdx = cfg.stages.findIndex((s) => s.id === params.targetStage);
  const currentStageDef = cfg.stages[currentIdx];

  if (targetIdx === -1) return { ok: false, error: "Noto'g'ri bosqich." };

  if (["test_kuni", "offer", "hujjat_lms", "ishga_qabul"].includes(app.current_stage)) {
    return {
      ok: false,
      error:
        params.lang === "ru"
          ? "Кандидат на автопилоте бота! Ручное изменение этапа запрещено."
          : "Nomzod bot avtopilotida! Bosqichni qo'lda o'zgartirish mumkin emas.",
    };
  }

  if (targetIdx !== currentIdx + 1) {
    return {
      ok: false,
      error:
        params.lang === "ru"
          ? "Можно перевести только на следующий этап по порядку!"
          : "Faqat navbatdagi keyingi bosqichga o'tkazish mumkin (sakrash yoki orqaga qaytarish mumkin emas)!",
    };
  }

  if (targetIdx > currentIdx && currentStageDef?.requiresEvaluation) {
    const { count } = await sb
      .from("ats_evaluations")
      .select("id", { count: "exact", head: true })
      .eq("application_id", app.id)
      .eq("stage", app.current_stage);
    if (!count || count === 0) {
      return {
        ok: false,
        error:
          params.lang === "ru"
            ? "Перед переходом заполните оценку кандидата!"
            : "Keyingi bosqichga o'tkazishdan oldin Baholash oynasini to'ldiring!",
      };
    }
  }

  const updateData: Record<string, unknown> = {
    current_stage: params.targetStage,
    stage_entered_at: new Date().toISOString(),
  };
  if (params.targetStage === "offer") {
    updateData.status = "offered";
    updateData.offer_sent_at = new Date().toISOString();
  }

  await sb.from("ats_applications").update(updateData).eq("id", app.id);

  // Rahbar bilan suhbat sanasi va izohini nomzod ma'lumotlariga saqlash (menejer botiga yuborilishidan OLDIN)
  if (
    params.targetStage === "rahbar_suhbati" &&
    (params.interviewDate?.trim() || params.interviewNote?.trim()) &&
    app.candidate_id
  ) {
    const { data: cRow } = await sb
      .from("ats_candidates")
      .select("questionnaire_data")
      .eq("id", app.candidate_id)
      .maybeSingle();
    const prevQd = (cRow?.questionnaire_data as Record<string, string>) || {};
    await sb
      .from("ats_candidates")
      .update({
        questionnaire_data: {
          ...prevQd,
          ...(params.interviewDate?.trim() ? { interviewDate: params.interviewDate.trim() } : {}),
          ...(params.interviewNote?.trim() ? { interviewNote: params.interviewNote.trim() } : {}),
        },
      })
      .eq("id", app.candidate_id);
  }

  await logAudit({
    entityType: "application",
    entityId: app.id,
    actorId: params.actorId,
    actorName: params.actorName,
    action:
      params.targetStage === "rahbar_suhbati" && (params.interviewDate?.trim() || params.interviewNote?.trim())
        ? `Bosqich o'zgartirildi (${[
            params.interviewDate?.trim() ? `Suhbat: ${params.interviewDate.trim()}` : "",
            params.interviewNote?.trim() ? `Izoh: ${params.interviewNote.trim()}` : "",
          ]
            .filter(Boolean)
            .join(" | ")})`
        : "Bosqich o'zgartirildi",
    oldValue: app.current_stage,
    newValue: params.targetStage,
  });

  // Avtomatik Telegram shablon xabarini yuborish
  const { data: cand } = await sb
    .from("ats_candidates")
    .select("*")
    .eq("id", app.candidate_id)
    .maybeSingle();
  const { data: vac } = await sb
    .from("ats_vacancies")
    .select("*")
    .eq("id", app.vacancy_id)
    .maybeSingle();

  if (cand && vac) {
    if (params.targetStage === "test_kuni" && cand.telegram_chat_id) {
      const tashkentNow = new Date(Date.now() + 5 * 3600 * 1000);
      const d1 = new Date(tashkentNow.getTime() + 86400000);
      const d2 = new Date(tashkentNow.getTime() + 2 * 86400000);
      const iso1 = d1.toISOString().slice(0, 10);
      const iso2 = d2.toISOString().slice(0, 10);
      const fmt = (iso: string) => {
        const [y, m, d] = iso.split("-");
        return `${d}.${m}.${y}`;
      };
      const shiftVal =
        (cand.questionnaire_data && cand.questionnaire_data.shift) ||
        vac.shift ||
        "To'liq kun (5/2)";

      await sb.from("ats_onboarding_flows").upsert(
        {
          id: `onb-${app.id}`,
          application_id: app.id,
          candidate_id: cand.id,
          chat_id: cand.telegram_chat_id,
          step: "awaiting_test_date",
          shift: shiftVal,
          survey_index: 0,
          survey_answers: [],
          updated_at: new Date().toISOString(),
        },
        { onConflict: "application_id" }
      );

      const locationPhrase = track === "ofis_xodimi" ? "ofisda" : "do'kon hududida";
      const inviteText =
        params.customMessage?.trim() ||
        `🎉 <b>Tabriklaymiz, ${cand.full_name}!</b>\n\n` +
          `Siz <b>${vac.branch}</b> filialidagi <b>${vac.position}</b> lavozimi bo'yicha <b>1 kunlik sinov kuniga</b> taklif qilindingiz!\n` +
          `🕒 Smena: <b>${shiftVal}</b>\n\n` +
          `⏰ <b>Muhim eslatma:</b> Sinov kuni biriktirilgan smenangizdan (<b>${shiftVal}</b>) <b>15 daqiqa oldin</b> ${locationPhrase} bo'lishingiz shart!\n\n` +
          `📅 Iltimos, sinov kuniga chiqish uchun o'zingizga qulay sanani tanlang:`;

      const tgRes = await sendTelegramMessage(cand.telegram_chat_id, inviteText, {
        inline_keyboard: [
          [{ text: `📅 ${fmt(iso1)} (Ertaga)`, callback_data: `onboard:testdate:${iso1}` }],
          [{ text: `📅 ${fmt(iso2)} (Indinga)`, callback_data: `onboard:testdate:${iso2}` }],
        ],
      });

      await logIntegration({
        direction: "outbound",
        system: "TelegramBot",
        eventType: "AUTO_STAGE_TEST_KUNI_INVITE",
        payloadSummary: `${cand.full_name}: ${tgRes.ok ? "Sinov kuni taklifi yuborildi" : tgRes.error}`,
        status: tgRes.ok ? "success" : "failed",
      });
    } else {
      await sendStageTemplateToCandidate({
        track,
        stage: params.targetStage,
        candidate: {
          id: cand.id,
          phone: cand.phone,
          fullName: cand.full_name,
          source: cand.source,
          isInternal: cand.is_internal,
          telegramChatId: cand.telegram_chat_id,
          tags: cand.tags || [],
          questionnaireData: cand.questionnaire_data || {},
          createdAt: cand.created_at,
        },
        vacancy: {
          id: vac.id,
          track: vac.track,
          city: vac.city || "Toshkent",
          branch: vac.branch,
          position: vac.position,
          shift: vac.shift,
          salaryBand: vac.salary_band,
          headcount: vac.headcount,
          filledCount: vac.filled_count,
          approvedAt: vac.approved_at,
          slaDays: vac.sla_days,
          responsibleRecruiterId: vac.responsible_recruiter_id,
          hiringManagerName: vac.hiring_manager_name,
          status: vac.status,
        },
        lang: params.lang,
        customText: params.customMessage,
      });

      if (params.targetStage === "rahbar_suhbati" && vac.branch) {
        await notifyBranchManagerOnInterview(vac.branch, app.id);
      }
    }
  }

  return { ok: true };
}

export async function addEvaluation(params: {
  applicationId: string;
  evaluatorId: string;
  evaluatorName: string;
  evaluatorRole: string;
  stage: string;
  scores: { criterion: string; score: number }[];
  comment: string;
  decision: "pass" | "fail" | "offer" | "reject";
  toifa?: string;
}): Promise<void> {
  const sb = getSupabase();
  const avg = params.scores.length
    ? Number(
        (
          params.scores.reduce((s, x) => s + x.score, 0) / params.scores.length
        ).toFixed(1)
      )
    : 0;

  await sb.from("ats_evaluations").insert({
    id: uid("eval"),
    application_id: params.applicationId,
    evaluator_id: params.evaluatorId,
    evaluator_name: params.evaluatorName,
    evaluator_role: params.evaluatorRole,
    stage: params.stage,
    scores: params.scores,
    average_score: avg,
    comment: params.comment,
    decision: params.decision,
  });

  if (avg > 0) {
    await sb
      .from("ats_applications")
      .update({ match_score: Math.min(100, Math.round(avg * 20)) })
      .eq("id", params.applicationId);
  }

  if (params.toifa) {
    const { data: appRow } = await sb
      .from("ats_applications")
      .select("candidate_id")
      .eq("id", params.applicationId)
      .maybeSingle();
    if (appRow?.candidate_id) {
      const { data: cRow } = await sb
        .from("ats_candidates")
        .select("questionnaire_data")
        .eq("id", appRow.candidate_id)
        .maybeSingle();
      const qData = (cRow?.questionnaire_data as Record<string, string>) || {};
      await sb
        .from("ats_candidates")
        .update({ questionnaire_data: { ...qData, toifa: params.toifa } })
        .eq("id", appRow.candidate_id);
    }
  }

  await logAudit({
    entityType: "application",
    entityId: params.applicationId,
    actorId: params.evaluatorId,
    actorName: params.evaluatorName,
    action: `Baholash kiritildi (${avg}/5)`,
    newValue: params.comment,
  });
}

export async function rejectApplication(params: {
  applicationId: string;
  reason: string;
  actorId: string;
  actorName: string;
  lang?: Language;
}): Promise<void> {
  const sb = getSupabase();
  const { data: app } = await sb
    .from("ats_applications")
    .select("*")
    .eq("id", params.applicationId)
    .maybeSingle();
  if (!app) return;

  await sb
    .from("ats_applications")
    .update({ status: "rejected", rejection_reason: params.reason })
    .eq("id", params.applicationId);

  await logAudit({
    entityType: "application",
    entityId: params.applicationId,
    actorId: params.actorId,
    actorName: params.actorName,
    action: `Rad etildi: ${params.reason}`,
    oldValue: app.status,
    newValue: "rejected",
  });

  const { data: cand } = await sb
    .from("ats_candidates")
    .select("*")
    .eq("id", app.candidate_id)
    .maybeSingle();
  const { data: vac } = await sb
    .from("ats_vacancies")
    .select("*")
    .eq("id", app.vacancy_id)
    .maybeSingle();

  if (cand && vac) {
    await sendStageTemplateToCandidate({
      track: app.track as TrackType,
      stage: "rejected",
      candidate: {
        id: cand.id,
        phone: cand.phone,
        fullName: cand.full_name,
        source: cand.source,
        isInternal: cand.is_internal,
        telegramChatId: cand.telegram_chat_id,
        tags: cand.tags || [],
        createdAt: cand.created_at,
      },
      vacancy: {
        id: vac.id,
        track: vac.track,
        city: vac.city || "Toshkent",
        branch: vac.branch,
        position: vac.position,
        salaryBand: vac.salary_band,
        headcount: vac.headcount,
        filledCount: vac.filled_count,
        approvedAt: vac.approved_at,
        slaDays: vac.sla_days,
        responsibleRecruiterId: vac.responsible_recruiter_id,
        hiringManagerName: vac.hiring_manager_name,
        status: vac.status,
      },
      lang: params.lang,
    });
  }
}

export async function addDocument(params: {
  applicationId: string;
  docType: DocumentType;
  fileName: string;
  fileUrl: string;
  actorName: string;
}) {
  const sb = getSupabase();
  await sb.from("ats_documents").insert({
    id: uid("doc"),
    application_id: params.applicationId,
    doc_type: params.docType,
    file_name: params.fileName,
    file_url: params.fileUrl,
    verified: true,
  });

  await logAudit({
    entityType: "application",
    entityId: params.applicationId,
    actorId: "system",
    actorName: params.actorName,
    action: `Hujjat yuklandi: ${params.fileName}`,
  });
}

export async function transferToLms(params: {
  applicationId: string;
  hireStartDate: string;
  actorId: string;
  actorName: string;
}): Promise<{ ok: boolean; error?: string }> {
  const sb = getSupabase();
  const { count } = await sb
    .from("ats_documents")
    .select("id", { count: "exact", head: true })
    .eq("application_id", params.applicationId)
    .eq("doc_type", "pasport_id")
    .eq("verified", true);

  if (!count || count === 0) {
    return {
      ok: false,
      error: "Pasport yoki ID karta rasmi yuklanmaguncha o'qitishga topshirib bo'lmaydi!",
    };
  }

  const { data: app } = await sb
    .from("ats_applications")
    .select("*")
    .eq("id", params.applicationId)
    .maybeSingle();
  if (!app) return { ok: false, error: "Ariza topilmadi." };

  await sb
    .from("ats_applications")
    .update({
      hire_start_date: params.hireStartDate,
      lms_transferred_at: new Date().toISOString(),
      status: "hired",
      current_stage: "ishga_qabul",
    })
    .eq("id", app.id);

  const { data: vac } = await sb
    .from("ats_vacancies")
    .select("*")
    .eq("id", app.vacancy_id)
    .maybeSingle();

  if (vac) {
    const nextFilled = Math.min(vac.headcount, (vac.filled_count || 0) + 1);
    await sb
      .from("ats_vacancies")
      .update({
        filled_count: nextFilled,
        status: nextFilled >= vac.headcount ? "closed" : "open",
      })
      .eq("id", vac.id);

    if (nextFilled >= vac.headcount) {
      await notifyApplicantsVacancyClosed(vac.id, app.id);
    }
  }

  const { data: cand } = await sb
    .from("ats_candidates")
    .select("*")
    .eq("id", app.candidate_id)
    .maybeSingle();

  const workType: "office" | "store_warehouse" =
    vac?.track === "ofis_xodimi" ? "office" : "store_warehouse";
  const qd = (cand?.questionnaire_data || {}) as Record<string, string>;
  const { syncHiredEmployeeToLms, HIRED_EMPLOYEE_KEYBOARD, buildAttendanceInstruction } =
    await import("@/lib/lms-integration");

  const lmsRes = await syncHiredEmployeeToLms({
    applicationId: app.id,
    candidateId: app.candidate_id,
    fullName: cand?.full_name || "Yangi xodim",
    phone: cand?.phone || "",
    telegramChatId: String(cand?.telegram_chat_id || ""),
    department: workType === "office" ? vac?.branch || "Ofis" : "Savdo bo'limi",
    position: vac?.position || "Sotuvchi-konsultant",
    category: qd.toifa || "0",
    branch: vac?.branch || "",
    hireStartDate: params.hireStartDate,
    workType,
    erpLogin: qd.erp_login || "",
    erpPassword: qd.erp_password || "",
  });

  if (cand?.telegram_chat_id && lmsRes.ok) {
    await sendTelegramMessage(
      String(cand.telegram_chat_id),
      `🎉 <b>Ishga qabul qilindingiz, ${cand.full_name}!</b>\n\n` +
        `📚 <b>LMS O'quv platformasi:</b>\n` +
        `🔗 ${lmsRes.lmsUrl}\n` +
        `👤 Login: <code>${lmsRes.login}</code>\n` +
        `🔑 Parol: <code>${lmsRes.password}</code>\n\n` +
        buildAttendanceInstruction(workType) +
        `\n\n👇 Pastdagi <b>📚 LMS</b> va <b>💼 ERP</b> tugmalaridan istalgan vaqtda foydalanishingiz mumkin.`,
      HIRED_EMPLOYEE_KEYBOARD
    );
  }

  await logAudit({
    entityType: "application",
    entityId: app.id,
    actorId: params.actorId,
    actorName: params.actorName,
    action: `LMS ga topshirildi (Ishga chiqish: ${params.hireStartDate}, Login: ${lmsRes.login || "—"})`,
    newValue: "hired",
  });

  await logIntegration({
    direction: "outbound",
    system: "LMS",
    eventType: "LMS_ONBOARDING_HANDOFF",
    payloadSummary: lmsRes.ok
      ? `${cand?.full_name || app.id}: LMS login=${lmsRes.login} yaratildi`
      : `Ariza ${app.id}: LMS xatosi (${lmsRes.error || "noma'lum"})`,
    status: lmsRes.ok ? "success" : "failed",
  });

  return { ok: true };
}

export async function notifyReservedCandidatesGrouped(
  openedList: { city: string; position: string; branch: string }[]
) {
  if (openedList.length === 0) return;
  const sb = getSupabase();

  // 1. Ishga qabul qilingan (hired), qora ro'yxat (blacklist) yoki hozir suhbat/sinov/hujjat bosqichida turganlarni chiqarib tashlaymiz
  const { data: excludedApps } = await sb
    .from("ats_applications")
    .select("candidate_id, status, current_stage")
    .or(
      "status.in.(hired,blacklist,offered),and(status.eq.active,current_stage.in.(call_screen,rahbar_suhbati,test_kuni,offer,hujjat_lms))"
    );
  const excludedCandIds = new Set(
    (excludedApps || []).map((a) => String(a.candidate_id))
  );

  // 2. 24 soatlik anti-spam cooldown (bir foydalanuvchiga kuniga ko'pi bilan 1 marta e'lon boradi)
  const { data: setRow } = await sb
    .from("ats_settings")
    .select("data")
    .eq("id", "default")
    .maybeSingle();
  const settingsData = (setRow?.data || {}) as Record<string, unknown>;
  const notifiedMap: Record<string, number> = {
    ...((settingsData.reserveNotifiedAt || {}) as Record<string, number>),
  };
  const nowMs = Date.now();
  const ONE_DAY_MS = 24 * 3600 * 1000;

  const byCity = new Map<string, { position: string; branch: string }[]>();
  for (const item of openedList) {
    const key = item.city.trim().toLowerCase();
    const arr = byCity.get(key) || [];
    arr.push({ position: item.position, branch: item.branch });
    byCity.set(key, arr);
  }

  let updatedCooldowns = false;
  const sentChatIds = new Set<string>();

  for (const [cityKey, items] of byCity.entries()) {
    const { data: cands } = await sb
      .from("ats_candidates")
      .select("id, full_name, telegram_chat_id")
      .ilike("city", cityKey)
      .not("telegram_chat_id", "is", null);

    if (!cands || cands.length === 0) continue;

    const listText = items
      .map((x) => `• <b>${x.position}</b> (${x.branch})`)
      .join("\n");

    for (const cand of cands) {
      if (excludedCandIds.has(String(cand.id))) continue;
      const chatId = String(cand.telegram_chat_id || "").trim();
      if (!chatId || sentChatIds.has(chatId)) continue;
      const lastSent = Number(notifiedMap[chatId] || 0);
      if (lastSent > 0 && nowMs - lastSent < ONE_DAY_MS) continue;

      sentChatIds.add(chatId);
      const res = await sendTelegramMessage(
        chatId,
        `🎉 <b>Yangi bo'sh ish o'rinlari ochildi!</b>\n\n` +
          `${listText}\n\n` +
          `Ariza topshirish uchun /start tugmasini bosing.`
      );
      if (res.ok) {
        notifiedMap[chatId] = nowMs;
        updatedCooldowns = true;
      }
    }
  }

  if (updatedCooldowns) {
    await sb
      .from("ats_settings")
      .upsert(
        { id: "default", data: { ...settingsData, reserveNotifiedAt: notifiedMap } },
        { onConflict: "id" }
      );
  }
}

export async function acceptVacancy(params: {
  vacancyId: string;
  recruiterId: string;
  recruiterName: string;
}) {
  const sb = getSupabase();
  await sb
    .from("ats_vacancies")
    .update({
      status: "accepted",
      responsible_recruiter_id: params.recruiterId,
    })
    .eq("id", params.vacancyId);

  await logAudit({
    entityType: "vacancy",
    entityId: params.vacancyId,
    actorId: params.recruiterId,
    actorName: params.recruiterName,
    action: `Vakansiya qabul qilindi (${params.recruiterName})`,
    oldValue: "open",
    newValue: "accepted",
  });
}

export async function createReserveCandidate(input: {
  phone: string;
  fullName: string;
  region?: string;
  city: string;
  branch?: string;
  position?: string;
  shift?: string;
  birthDate?: string;
  gender?: string;
  address?: string;
  experienceYears?: string;
  education?: string;
  lastWorkplace?: string;
  telegramChatId?: string;
  telegramUsername?: string;
  avatarUrl?: string;
  questionnaireData?: Record<string, string>;
}) {
  const sb = getSupabase();
  const phone = normalizePhone(input.phone);
  const { data: existing } = await sb
    .from("ats_candidates")
    .select("id")
    .eq("phone", phone)
    .maybeSingle();

  let candidateId = existing?.id as string | undefined;

  if (candidateId) {
    await sb
      .from("ats_candidates")
      .update({
        city: input.city,
        address: input.address || input.city,
        birth_date: input.birthDate || null,
        gender: input.gender || null,
        education: input.education || null,
        last_workplace: input.lastWorkplace || null,
        experience_years: input.experienceYears || null,
        telegram_chat_id: input.telegramChatId || null,
        telegram_username: input.telegramUsername || null,
        avatar_url: input.avatarUrl || null,
        tags: [input.city],
        questionnaire_data: input.questionnaireData || {},
      })
      .eq("id", candidateId);
  } else {
    candidateId = uid("cand");
    await sb.from("ats_candidates").insert({
      id: candidateId,
      phone,
      full_name: input.fullName,
      city: input.city,
      address: input.address || input.city,
      birth_date: input.birthDate || null,
      gender: input.gender || null,
      education: input.education || null,
      last_workplace: input.lastWorkplace || null,
      experience_years: input.experienceYears || null,
      source: "Telegram bot",
      is_internal: false,
      telegram_chat_id: input.telegramChatId || null,
      telegram_username: input.telegramUsername || null,
      avatar_url: input.avatarUrl || null,
      tags: [input.city],
      questionnaire_data: input.questionnaireData || {},
    });
  }

  // Qiziqish bildirganlar (otklik) ustuniga tushadi — har bir filial + lavozim uchun alohida zaxira vakansiyasi
  const slugify = (s?: string) =>
    (s || "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 24) || "umumiy";

  const branchName = (input.branch || input.city || "Filial").trim();
  const posName = (input.position || "Umumiy ariza").trim();
  const branchLower = branchName.toLowerCase();
  const posLower = posName.toLowerCase();

  let inferredTrack: TrackType = "dokon_xodimi";
  if (
    branchLower.includes("bosh ofis") ||
    posLower.includes("ofis") ||
    posLower.includes("hr") ||
    posLower.includes("buxgalter") ||
    posLower.includes("marketing") ||
    posLower.includes("call") ||
    posLower.includes("it ") ||
    posLower === "it mutaxassisi" ||
    posLower.includes("analitik")
  ) {
    inferredTrack = "ofis_xodimi";
  } else if (posLower.includes("rahbar") || posLower.includes("direktor")) {
    inferredTrack = "dokon_rahbari";
  }

  // Avval shu filial + lavozimda HAQIQIY ochiq vakansiya bor-yo'qligini tekshiramiz
  const { data: realOpenVacs } = await sb
    .from("ats_vacancies")
    .select("id, track, branch, position, responsible_recruiter_id")
    .in("status", ["open", "accepted"])
    .not("id", "like", "vac-res-%")
    .not("id", "like", "vac-city-%");

  const matchedRealVac = (realOpenVacs || []).find(
    (v) =>
      String(v.branch || "").trim().toLowerCase() === branchLower &&
      String(v.position || "").trim().toLowerCase() === posLower
  );

  let targetVacId = matchedRealVac?.id as string | undefined;
  let targetTrack: TrackType = (matchedRealVac?.track as TrackType) || inferredTrack;
  const targetRecruiterId = matchedRealVac?.responsible_recruiter_id || "u-admin";

  if (!targetVacId) {
    targetVacId = `vac-res-${slugify(input.city)}-${slugify(branchName)}-${slugify(posName)}`;
    const { data: existingVac } = await sb
      .from("ats_vacancies")
      .select("id")
      .eq("id", targetVacId)
      .maybeSingle();

    if (!existingVac) {
      await sb.from("ats_vacancies").insert({
        id: targetVacId,
        track: inferredTrack,
        region: input.region || input.city,
        city: input.city,
        branch: branchName,
        position: posName,
        shift: input.shift || "Kelishiladi",
        salary_band: "Shtat bo'yicha",
        headcount: 0,
        filled_count: 0,
        sla_days: 30,
        responsible_recruiter_id: "u-admin",
        hiring_manager_name: "Zaxira (Bot)",
        status: "paused",
      });
    }
  }

  const exactAge = calculateExactAge(input.birthDate || input.questionnaireData?.birthDate);
  const isUnderage = exactAge !== null && exactAge < 18;
  const appId = uid("app");
  await sb.from("ats_applications").insert({
    id: appId,
    candidate_id: candidateId,
    vacancy_id: targetVacId,
    track: targetTrack,
    current_stage: "otklik",
    status: isUnderage ? "reserved" : "active",
    rejection_reason: isUnderage
      ? `Yosh chegarasi: ${exactAge} yosh (minimum 18 yosh)`
      : null,
    match_score: 75,
    assigned_recruiter_id: targetRecruiterId,
    is_duplicate_warning: Boolean(existing),
  });

  await logAudit({
    entityType: "application",
    entityId: appId,
    actorId: "system",
    actorName: "Telegram Bot",
    action: isUnderage
      ? `18 yoshdan kichik (${exactAge} yosh) — avtomatik Zaxiraga olindi (${input.city})`
      : `Yangi ariza qabul qilindi (${input.city})`,
    newValue: "otklik",
  });

  await sb.from("ats_notifications").insert({
    id: uid("notif"),
    title: `Yangi nomzod (${input.city})`,
    message: `${input.fullName} (${phone}) — Qiziqish bildirganlar ustuniga tushdi.`,
    type: "info",
    related_application_id: appId,
  });
}

export async function createVacancy(params: {
  id?: string;
  track: TrackType;
  region?: string;
  city?: string;
  branch: string;
  position: string;
  shift?: string;
  salaryBand: string;
  headcount: number;
  hiringManagerName: string;
  responsibleRecruiterId: string;
  erpRequestId?: string;
  massProjectId?: string;
  actorName: string;
}) {
  const sb = getSupabase();
  const id = params.id || uid("vac");
  const city = params.city || "Toshkent";
  await sb.from("ats_vacancies").upsert(
    {
      id,
      track: params.track,
      region: params.region || "Toshkent shahri",
      city,
      branch: params.branch,
      position: params.position,
      shift: params.shift || "To'liq kun",
      salary_band: params.salaryBand,
      headcount: params.headcount,
      filled_count: 0,
      sla_days: TRACK_CONFIGS[params.track].slaDays,
      erp_request_id: params.erpRequestId || null,
      mass_project_id: params.massProjectId || null,
      responsible_recruiter_id: params.responsibleRecruiterId,
      hiring_manager_name: params.hiringManagerName,
      status: "open",
    },
    { onConflict: "id" }
  );

  await logAudit({
    entityType: "vacancy",
    entityId: id,
    actorId: "system",
    actorName: params.actorName,
    action: `Yangi vakansiya ochildi: ${params.position} (${city}, ${params.branch})`,
  });
}

export async function createMassProject(params: {
  storeName: string;
  address: string;
  openingDate: string;
  createdBy: string;
  quotas: { position: string; requiredCount: number; shift?: string }[];
}) {
  const sb = getSupabase();
  const projectId = uid("mp");
  await sb.from("ats_mass_projects").insert({
    id: projectId,
    store_name: params.storeName,
    address: params.address,
    opening_date: params.openingDate,
    created_by: params.createdBy,
    status: "recruiting",
    quotas: params.quotas.map((q) => ({ ...q, hiredCount: 0 })),
  });

  for (const q of params.quotas) {
    await createVacancy({
      track: "ommaviy_yollash",
      branch: params.storeName,
      position: q.position,
      shift: q.shift || "2/2 smena",
      salaryBand: "Shtat bo'yicha",
      headcount: q.requiredCount,
      hiringManagerName: params.createdBy,
      responsibleRecruiterId: "u-admin",
      massProjectId: projectId,
      actorName: params.createdBy,
    });
  }
}

export async function saveMessageTemplate(params: {
  track: TrackType;
  stage: string;
  enabled: boolean;
  templateUz: string;
  templateRu: string;
}) {
  const sb = getSupabase();
  await sb.from("ats_message_templates").upsert(
    {
      id: `tpl-${params.track}-${params.stage}`,
      track: params.track,
      stage: params.stage,
      enabled: params.enabled,
      template_uz: params.templateUz,
      template_ru: params.templateRu,
      updated_at: new Date().toISOString(),
    },
    { onConflict: "track,stage" }
  );
}

export async function createRecruiterUser(params: {
  login: string;
  password: string;
  email?: string;
  fullName: string;
  position: string;
  role: "admin" | "recruiter";
  allowedTracks: TrackType[];
  assignedBranches?: string[];
}) {
  const sb = getSupabase();
  const { error } = await sb.from("ats_users").insert({
    id: uid("u"),
    login: params.login.trim(),
    password_hash: params.password,
    email: params.email?.trim() || null,
    full_name: params.fullName,
    position: params.position,
    role: params.role,
    allowed_tracks: params.allowedTracks,
    assigned_branches: params.assignedBranches || [],
  });
  if (error) throw new Error(error.message);
}

export async function updateRecruiterUser(params: {
  id: string;
  login: string;
  password?: string;
  email?: string;
  fullName: string;
  position: string;
  role: "admin" | "recruiter";
  allowedTracks: TrackType[];
  assignedBranches?: string[];
}) {
  const sb = getSupabase();
  const payload: Record<string, unknown> = {
    login: params.login.trim(),
    email: params.email?.trim() || null,
    full_name: params.fullName,
    position: params.position,
    role: params.role,
    allowed_tracks: params.allowedTracks,
    assigned_branches: params.assignedBranches || [],
  };
  if (params.password && params.password.trim()) {
    payload.password_hash = params.password.trim();
  }
  const { error } = await sb.from("ats_users").update(payload).eq("id", params.id);
  if (error) throw new Error(error.message);
}

export async function setApplicationStatus(params: {
  applicationId: string;
  status: "active" | "reserved" | "blacklist" | "rejected";
  reason?: string;
  actorId: string;
  actorName: string;
}) {
  const sb = getSupabase();
  const { data: app } = await sb
    .from("ats_applications")
    .select("status")
    .eq("id", params.applicationId)
    .maybeSingle();

  await sb
    .from("ats_applications")
    .update({
      status: params.status,
      rejection_reason: params.reason || null,
    })
    .eq("id", params.applicationId);

  const label =
    params.status === "blacklist"
      ? "Qora ro'yxatga kiritildi"
      : params.status === "reserved"
      ? "Zaxiraga (Rezerv) olindi"
      : params.status;

  await logAudit({
    entityType: "application",
    entityId: params.applicationId,
    actorId: params.actorId,
    actorName: params.actorName,
    action: params.reason ? `${label}: ${params.reason}` : label,
    oldValue: app?.status || "",
    newValue: params.status,
  });
}

export async function notifyApplicantsVacancyClosed(
  vacancyId: string,
  excludeApplicationId?: string
) {
  const sb = getSupabase();
  const { data: vac } = await sb
    .from("ats_vacancies")
    .select("*")
    .eq("id", vacancyId)
    .maybeSingle();
  if (!vac) return;

  const { data: apps } = await sb
    .from("ats_applications")
    .select("*")
    .eq("vacancy_id", vacancyId)
    .in("status", ["active", "offered"]);

  for (const a of apps || []) {
    if (excludeApplicationId && a.id === excludeApplicationId) continue;
    const { data: cand } = await sb
      .from("ats_candidates")
      .select("full_name, telegram_chat_id")
      .eq("id", a.candidate_id)
      .maybeSingle();

    if (cand?.telegram_chat_id) {
      await sendTelegramMessage(
        cand.telegram_chat_id,
        `Hurmatli <b>${cand.full_name}</b>!\n\n` +
          `<b>${vac.branch}</b> filialidagi <b>${vac.position}</b> lavozimi uchun tanlov yakunlandi va ushbu vakansiya yopildi. Qiziqish bildirganingiz uchun katta rahmat!\n\n` +
          `Bizda boshqa filiallar va yangi imkoniyatlar bo'lishi mumkin. Kelgusida siz bilan bog'lanishimiz uchun anketangiz zaxirada saqlanishiga rozimisiz?`,
        {
          inline_keyboard: [
            [{ text: "✅ Ha, roziman (Saqlansin)", callback_data: `vacancy_closed:keep:${a.id}` }],
            [{ text: "❌ Yo'q, kerak emas", callback_data: `vacancy_closed:drop:${a.id}` }],
          ],
        }
      );
    }
  }
}

export async function closeVacancy(params: {
  vacancyId: string;
  actorId: string;
  actorName: string;
}) {
  const sb = getSupabase();
  const { data: vac } = await sb
    .from("ats_vacancies")
    .select("*")
    .eq("id", params.vacancyId)
    .maybeSingle();
  if (!vac) throw new Error("Vakansiya topilmadi");

  await sb
    .from("ats_vacancies")
    .update({
      status: "closed",
      filled_count: vac.headcount,
    })
    .eq("id", vac.id);

  await logAudit({
    entityType: "vacancy",
    entityId: vac.id,
    actorId: params.actorId,
    actorName: params.actorName,
    action: `Vakansiya yopildi (${vac.branch} — ${vac.position})`,
    newValue: "closed",
  });

  await notifyApplicantsVacancyClosed(vac.id);
}

export async function changeApplicationVacancy(params: {
  applicationId: string;
  newVacancyId?: string;
  newBranch?: string;
  newPosition?: string;
  newShift?: string;
  actorId: string;
  actorName: string;
}) {
  const sb = getSupabase();
  const { data: app } = await sb
    .from("ats_applications")
    .select("vacancy_id, candidate_id, current_stage, track")
    .eq("id", params.applicationId)
    .maybeSingle();

  if (!app) throw new Error("Ariza topilmadi");
  if (["test_kuni", "offer", "hujjat_lms", "ishga_qabul"].includes(app.current_stage)) {
    throw new Error("Nomzod bot avtopilotiga o'tgan — filial va smenani o'zgartirib bo'lmaydi!");
  }

  let newVac: Record<string, unknown> | null = null;

  if (params.newBranch && params.newPosition) {
    const targetBranch = params.newBranch.trim();
    const targetPosition = params.newPosition.trim();

    const { data: branchVacs } = await sb
      .from("ats_vacancies")
      .select("*")
      .ilike("branch", targetBranch);

    const exactOpen = (branchVacs || []).find(
      (v) =>
        v.position.trim().toLowerCase() === targetPosition.toLowerCase() &&
        (v.status === "open" || v.status === "accepted")
    );
    const exactAny = (branchVacs || []).find(
      (v) => v.position.trim().toLowerCase() === targetPosition.toLowerCase()
    );

    if (exactOpen) {
      newVac = exactOpen;
    } else if (exactAny) {
      newVac = exactAny;
    } else {
      const refVac = (branchVacs || [])[0];
      const posLower = targetPosition.toLowerCase();
      const inferredTrack: TrackType =
        posLower.includes("menejer") ||
        posLower.includes("supervayzer") ||
        posLower.includes("rahbar") ||
        posLower.includes("direktor")
          ? "dokon_rahbari"
          : targetBranch.toLowerCase().includes("ofis")
          ? "ofis_xodimi"
          : (app.track as TrackType) || "dokon_xodimi";

      const newId = `vac-tr-${`${targetBranch}-${targetPosition}`
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-|-$/g, "")}`;

      const payload = {
        id: newId,
        track: inferredTrack,
        region: (refVac?.region as string) || "Toshkent shahri",
        city: (refVac?.city as string) || "Toshkent",
        branch: targetBranch,
        position: targetPosition,
        shift: params.newShift || (refVac?.shift as string) || "2/2 smena",
        salary_band: (refVac?.salary_band as string) || "Shtat bo'yicha",
        headcount: 1,
        filled_count: 0,
        sla_days: TRACK_CONFIGS[inferredTrack]?.slaDays || 5,
        responsible_recruiter_id: params.actorId || "u-admin",
        hiring_manager_name: params.actorName || "Rekruter",
        status: "open",
      };
      await sb.from("ats_vacancies").upsert(payload, { onConflict: "id" });
      newVac = payload;
    }
  } else if (params.newVacancyId) {
    const { data: found } = await sb
      .from("ats_vacancies")
      .select("*")
      .eq("id", params.newVacancyId)
      .maybeSingle();
    newVac = found;
  }

  if (!newVac) throw new Error("Yangi vakansiya topilmadi");

  const { data: oldVac } = app?.vacancy_id
    ? await sb.from("ats_vacancies").select("position, branch").eq("id", app.vacancy_id).maybeSingle()
    : { data: null };

  await sb
    .from("ats_applications")
    .update({
      vacancy_id: String(newVac.id),
      track: String(newVac.track),
    })
    .eq("id", params.applicationId);

  if (app.candidate_id) {
    const { data: cand } = await sb
      .from("ats_candidates")
      .select("questionnaire_data")
      .eq("id", app.candidate_id)
      .maybeSingle();
    const qData = (cand?.questionnaire_data as Record<string, string>) || {};
    await sb
      .from("ats_candidates")
      .update({
        questionnaire_data: {
          ...qData,
          ...(params.newShift ? { shift: params.newShift } : {}),
          branch: String(newVac.branch || qData.branch || ""),
          position: String(newVac.position || qData.position || ""),
        },
      })
      .eq("id", app.candidate_id);
  }

  await logAudit({
    entityType: "application",
    entityId: params.applicationId,
    actorId: params.actorId,
    actorName: params.actorName,
    action: `Lavozim/Filial/Smena o'zgartirildi: ${oldVac?.position || "?"} (${oldVac?.branch || ""}) → ${String(newVac.position)} (${String(newVac.branch)})${params.newShift ? `, Smena: ${params.newShift}` : ""}`,
  });
}

export async function sendMissedCallMessage(params: {
  applicationId: string;
  actorId: string;
  actorName: string;
  lang?: Language;
}): Promise<{ ok: boolean; error?: string }> {
  const sb = getSupabase();
  const { data: app } = await sb
    .from("ats_applications")
    .select("*")
    .eq("id", params.applicationId)
    .maybeSingle();
  if (!app) return { ok: false, error: "Ariza topilmadi" };

  const { data: cand } = await sb
    .from("ats_candidates")
    .select("*")
    .eq("id", app.candidate_id)
    .maybeSingle();
  const { data: vac } = await sb
    .from("ats_vacancies")
    .select("*")
    .eq("id", app.vacancy_id)
    .maybeSingle();

  if (!cand?.telegram_chat_id) {
    return { ok: false, error: "Nomzodning Telegram Chat ID si mavjud emas" };
  }

  const { data: tpl } = await sb
    .from("ats_message_templates")
    .select("*")
    .eq("track", app.track)
    .eq("stage", "missed_call")
    .maybeSingle();

  if (tpl && tpl.enabled === false) {
    return { ok: false, error: "Telefonni ko'tarmadi shabloni sozlamalarda o'chirilgan" };
  }

  const botLang =
    ((cand.questionnaire_data as Record<string, string> | null)?.botLang as Language) || "uz";
  const rawText =
    botLang === "ru"
      ? tpl?.template_ru ||
        "Здравствуйте, {ism}! Мы звонили вам по поводу вакансии {lavozim} в филиале {filial}, но не смогли дозвониться. Напишите нам в этот бот в удобное время."
      : tpl?.template_uz ||
        "Assalomu alaykum, {ism}! Biz sizga {filial} filialidagi {lavozim} lavozimi bo'yicha qo'ng'iroq qildik, ammo bog'lana olmadik. Qulay vaqtda shu botga yozing yoki qayta qo'ng'irog'imizni kuting.";

  const shiftVal =
    (cand.questionnaire_data && cand.questionnaire_data.shift) ||
    vac?.shift ||
    "To'liq kun (5/2)";
  const text = rawText
    .replaceAll("{ism}", cand.full_name || "")
    .replaceAll("{lavozim}", vac?.position || "")
    .replaceAll("{filial}", vac?.branch || "")
    .replaceAll("{maosh}", vac?.salary_band || "")
    .replaceAll("{smena}", shiftVal);

  const tgRes = await sendTelegramMessage(cand.telegram_chat_id, text);

  await logAudit({
    entityType: "application",
    entityId: app.id,
    actorId: params.actorId,
    actorName: params.actorName,
    action: "Telefonni ko'tarmadi — Telegram xabar yuborildi",
  });

  await logIntegration({
    direction: "outbound",
    system: "TelegramBot",
    eventType: "MISSED_CALL_NOTIFY",
    payloadSummary: `${cand.full_name}: ${tgRes.ok ? "Yuborildi" : tgRes.error}`,
    status: tgRes.ok ? "success" : "failed",
  });

  return tgRes.ok ? { ok: true } : { ok: false, error: tgRes.error };
}

export async function deleteRecruiterUser(userId: string) {
  if (userId === "u-admin") throw new Error("Asosiy adminni o'chirib bo'lmaydi.");
  const sb = getSupabase();
  await sb.from("ats_users").delete().eq("id", userId);
}

export async function savePositionProfile(params: {
  track: TrackType;
  positionName: string;
  expectationUz?: string;
  expectationRu?: string;
  criteria: { uz: string; ru: string }[];
}) {
  const sb = getSupabase();
  const id = `prof-${params.track}-${params.positionName}`.toLowerCase().replace(/\s+/g, "-");
  await sb.from("ats_position_profiles").upsert(
    {
      id,
      track: params.track,
      position_name: params.positionName.trim(),
      expectation_uz: params.expectationUz || "",
      expectation_ru: params.expectationRu || "",
      criteria: params.criteria,
      updated_at: new Date().toISOString(),
    },
    { onConflict: "track,position_name" }
  );
}

export async function deletePositionProfile(profileId: string) {
  const sb = getSupabase();
  await sb.from("ats_position_profiles").delete().eq("id", profileId);
}

export async function syncErpStaffingRows(
  rows: Omit<ErpStaffingRow, "id" | "updatedAt">[]
): Promise<{ openedVacancies: number }> {
  const sb = getSupabase();
  const nowIso = new Date().toISOString();

  // 1. Barcha shtat qatorlarini 1 ta batch upsert bilan saqlash
  const staffingPayload = rows.map((row) => {
    const city = row.city || "Toshkent";
    const sheetTab = row.sheetTab || "Aura-1";
    const region = row.region || "Toshkent shahri";
    const id = `erp-${sheetTab}-${row.branch}-${row.position}`.toLowerCase().replace(/\s+/g, "-");
    return {
      id,
      sheet_tab: sheetTab,
      region,
      city,
      branch: row.branch,
      position: row.position,
      track: row.track,
      plan_count: row.planCount,
      fact_count: row.factCount,
      shift: row.shift,
      salary_band: row.salaryBand,
      updated_at: nowIso,
    };
  });

  if (staffingPayload.length > 0) {
    await sb.from("ats_erp_staffing").upsert(staffingPayload, { onConflict: "branch,position" });
  }

  // 2. Mavjud barcha vakansiyalarni 1 ta SELECT bilan olish
  const { data: existingAll } = await sb
    .from("ats_vacancies")
    .select("id, branch, position, headcount, status, erp_request_id");

  const existingById = new Map((existingAll || []).map((v) => [v.id, v]));

  const toInsertVacs: Record<string, unknown>[] = [];
  const toUpdateVacs: { id: string; headcount: number; shift: string; salary_band: string }[] = [];
  const toInsertNotifs: Record<string, unknown>[] = [];
  const toCloseIds: string[] = [];
  const newlyOpened: { city: string; position: string; branch: string }[] = [];
  const activeSheetIds = new Set<string>();

  for (const row of rows) {
    const city = row.city || "Toshkent";
    const region = row.region || "Toshkent shahri";
    const detId = `vac-sh-${`${row.branch}-${row.position}`
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "")}`;
    if (activeSheetIds.has(detId)) continue; // Bir xil branch+position dublikatlarini oldini olish
    activeSheetIds.add(detId);

    const deficit = row.planCount - row.factCount;
    const existing = existingById.get(detId);

    if (deficit > 0) {
      if (!existing || existing.status === "closed") {
        toInsertVacs.push({
          id: detId,
          track: row.track,
          region,
          city,
          branch: row.branch,
          position: row.position,
          shift: row.shift || "To'liq kun",
          salary_band: row.salaryBand,
          headcount: deficit,
          filled_count: 0,
          sla_days: TRACK_CONFIGS[row.track].slaDays,
          erp_request_id: `SHEETS-${detId.slice(-6).toUpperCase()}`,
          responsible_recruiter_id: "u-admin",
          hiring_manager_name: "Sheets ERP",
          status: "open",
        });
        toInsertNotifs.push({
          id: uid("notif"),
          title: "Yangi vakansiya ochildi",
          message: `${row.branch} — ${row.position}: Shtat ${row.planCount}, Band ${row.factCount}. ${deficit} ta bo'sh o'rin ochildi!`,
          type: "warning",
        });
        newlyOpened.push({ city, position: row.position, branch: row.branch });
      } else if (existing.headcount !== deficit) {
        toUpdateVacs.push({
          id: detId,
          headcount: deficit,
          shift: row.shift || "To'liq kun",
          salary_band: row.salaryBand,
        });
      }
    } else if (existing && existing.status !== "closed") {
      toCloseIds.push(detId);
      toInsertNotifs.push({
        id: uid("notif"),
        title: "Vakansiya yopildi (Shtat to'ldi)",
        message: `${row.branch} — ${row.position} shtati to'lgani uchun vakansiya yopildi.`,
        type: "success",
      });
    }
  }

  // Sheets'dan o'chirilgan eski SHEETS-* vakansiyalarini ham yopish
  for (const v of existingAll || []) {
    if (
      v.status !== "closed" &&
      String(v.erp_request_id || "").startsWith("SHEETS-") &&
      !activeSheetIds.has(v.id)
    ) {
      toCloseIds.push(v.id);
    }
  }

  // MUHIM: Yangi vakansiyalar upsert xatosini tekshiramiz — agar saqlanmasa, bildirishnoma/Telegram spam yuborilmaydi!
  let insertSucceeded = true;
  if (toInsertVacs.length > 0) {
    const { error: vacInsErr } = await sb
      .from("ats_vacancies")
      .upsert(toInsertVacs, { onConflict: "id" });
    if (vacInsErr) {
      insertSucceeded = false;
      console.error("syncErpStaffingRows ats_vacancies upsert error:", vacInsErr.message);
    }
  }
  if (toUpdateVacs.length > 0) {
    for (const u of toUpdateVacs) {
      await sb
        .from("ats_vacancies")
        .update({ headcount: u.headcount, shift: u.shift, salary_band: u.salary_band })
        .eq("id", u.id);
    }
  }
  if (toCloseIds.length > 0) {
    for (const cid of toCloseIds) {
      const { count } = await sb
        .from("ats_applications")
        .select("id", { count: "exact", head: true })
        .eq("vacancy_id", cid);
      const { data: vRow } = await sb
        .from("ats_vacancies")
        .select("filled_count")
        .eq("id", cid)
        .maybeSingle();
      if ((!count || count === 0) && (!vRow?.filled_count || vRow.filled_count === 0)) {
        await sb.from("ats_vacancies").delete().eq("id", cid);
      } else {
        await sb.from("ats_vacancies").update({ status: "closed" }).eq("id", cid);
      }
    }
  }
  if (insertSucceeded && toInsertNotifs.length > 0) {
    // So'nggi 12 soat ichida aynan shu xabar yuborilgan bo'lsa qayta yozmaymiz
    const twelveHoursAgo = new Date(Date.now() - 12 * 3600 * 1000).toISOString();
    const { data: recentNotifs } = await sb
      .from("ats_notifications")
      .select("title, message")
      .gte("created_at", twelveHoursAgo);
    const recentSet = new Set(
      (recentNotifs || []).map((n) => `${n.title}::${n.message}`)
    );
    const uniqueNotifs = toInsertNotifs.filter(
      (n) => !recentSet.has(`${n.title}::${n.message}`)
    );
    if (uniqueNotifs.length > 0) {
      await sb.from("ats_notifications").insert(uniqueNotifs);
    }
  }
  if (insertSucceeded && newlyOpened.length > 0) {
    await notifyReservedCandidatesGrouped(newlyOpened);
  }

  if (newlyOpened.length > 0 || toCloseIds.length > 0) {
    await logIntegration({
      direction: "inbound",
      system: "GoogleSheets",
      eventType: "ERP_STAFFING_CHECK",
      payloadSummary: `${rows.length} qator tekshirildi: +${newlyOpened.length} ochildi, ${toCloseIds.length} yopildi.`,
      status: "success",
    });
  }

  return { openedVacancies: newlyOpened.length };
}
