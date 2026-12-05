import { NextRequest, NextResponse } from "next/server";
import {
  addDocument,
  calculateExactAge,
  createApplicationFromLead,
  createReserveCandidate,
  getSupabase,
  normalizePhone,
  trackBotFunnelStep,
} from "@/lib/supabase-db";
import { DEFAULT_BRANCH_PROFILES, sendTelegramMessage, sendTelegramPhoto } from "@/lib/telegram";
import { handleOnboardingCallback, handleOnboardingMessage } from "@/lib/onboarding-bot";
import { handleKdpCallback, handleKdpCommand } from "@/lib/kdp-bot";
import { handleManagerCallback, handleManagerCommand } from "@/lib/manager-bot";
import { handleHiredEmployeeMenuCommand } from "@/lib/lms-integration";
import { TRACK_CONFIGS } from "@/lib/stages";
import { CandidateSource, TrackType } from "@/types/ats";

const SHIFTS = ["1-smena (09:00–18:00)", "2-smena (14:00–23:00)", "2/2 smena", "To'liq kun (5/2)"];

type Step =
  | "idle"
  | "hasExp"
  | "firstName"
  | "lastName"
  | "birthDate"
  | "address"
  | "phone"
  | "gender"
  | "marital"
  | "pregnant"
  | "student"
  | "education"
  | "uzLang"
  | "ruLang"
  | "totalExp"
  | "lastWork"
  | "illness"
  | "illnessNote"
  | "photo"
  | "source"
  | "consent";

interface SessionState {
  mode: "apply" | "reserve";
  step: Step;
  region?: string;
  city?: string;
  branch?: string;
  vacancyId?: string;
  position?: string;
  shift?: string;
  avatarUrl?: string;
  answers: Record<string, string>;
}

const STEP_ORDER: Step[] = [
  "hasExp",
  "firstName",
  "birthDate",
  "address",
  "phone",
  "gender",
  "marital",
  "student",
  "education",
  "uzLang",
  "ruLang",
  "totalExp",
  "lastWork",
  "illness",
  "photo",
  "source",
  "consent",
];

function getProgressHeader(step: Step): string {
  const idx = STEP_ORDER.indexOf(step);
  if (idx === -1) return "";
  const pct = Math.min(5, Math.max(1, Math.ceil(((idx + 1) / STEP_ORDER.length) * 5)));
  const bar = "🟩".repeat(pct) + "⬜".repeat(5 - pct);
  const section =
    idx <= 1
      ? "Tajriba"
      : idx <= 8
      ? "Shaxsiy ma'lumotlar"
      : idx <= 13
      ? "Ta'lim va tillar"
      : idx <= 14
      ? "Sog'liq"
      : "Foto va Tasdiqlash";
  return `${bar} <i>${section}</i>\n\n`;
}

async function getSession(chatId: number): Promise<SessionState | null> {
  const sb = getSupabase();
  const { data } = await sb
    .from("ats_bot_sessions")
    .select("state")
    .eq("chat_id", String(chatId))
    .maybeSingle();
  return (data?.state as SessionState) || null;
}

async function saveSession(chatId: number, state: SessionState) {
  const sb = getSupabase();
  await sb.from("ats_bot_sessions").upsert(
    {
      chat_id: String(chatId),
      state,
      updated_at: new Date().toISOString(),
    },
    { onConflict: "chat_id" }
  );
}

async function clearSession(chatId: number) {
  const sb = getSupabase();
  await sb.from("ats_bot_sessions").delete().eq("chat_id", String(chatId));
}

async function tgCall(token: string, method: string, body: Record<string, unknown>) {
  const payload =
    method === "sendMessage" || method === "editMessageText"
      ? { disable_web_page_preview: true, ...body }
      : body;
  await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
}

async function editOrSend(
  token: string,
  chatId: number,
  messageId: number | undefined,
  text: string,
  replyMarkup?: Record<string, unknown>
) {
  if (messageId) {
    await tgCall(token, "editMessageText", {
      chat_id: chatId,
      message_id: messageId,
      text,
      parse_mode: "HTML",
      ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
    });
  } else {
    await tgCall(token, "sendMessage", {
      chat_id: chatId,
      text,
      parse_mode: "HTML",
      ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
    });
  }
}

async function askNextQuestion(token: string, chatId: number, st: SessionState) {
  const funnelMap: Partial<Record<Step, string>> = {
    hasExp: "shift",
    firstName: "personal",
    phone: "phone",
    gender: "details",
    photo: "photo",
    source: "source",
    consent: "consent",
  };
  if (funnelMap[st.step]) {
    await trackBotFunnelStep({ chatId, step: funnelMap[st.step]! });
  }
  const hdr = getProgressHeader(st.step);
  switch (st.step) {
    case "hasExp":
      return tgCall(token, "sendMessage", {
        chat_id: chatId,
        text: `${hdr}Tanlangan lavozim bo'yicha avval ishlaganmisiz?`,
        parse_mode: "HTML",
        reply_markup: {
          inline_keyboard: [
            [
              { text: "✅ Ha, tajribam bor", callback_data: "ans:hasExp:Ha" },
              { text: "❌ Yo'q", callback_data: "ans:hasExp:Yo'q" },
            ],
          ],
        },
      });
    case "firstName":
      return sendTelegramMessage(
        String(chatId),
        `${hdr}Familiya va ismingizni bittada kiriting:\n<i>Namuna: Mavlonov Ali</i>`
      );
    case "lastName":
      return sendTelegramMessage(String(chatId), `${hdr}Familiyangizni kiriting:`);
    case "birthDate":
      return sendTelegramMessage(
        String(chatId),
        `${hdr}Tug'ilgan sanangizni kiriting (masalan: 10.08.2002):`
      );
    case "address":
      return sendTelegramMessage(
        String(chatId),
        `${hdr}Yashash manzilingizni kiriting (tuman, ko'cha, uy):`
      );
    case "phone":
      return tgCall(token, "sendMessage", {
        chat_id: chatId,
        text: `${hdr}📱 Telefon raqamingizni yozing (masalan: +998901234567):`,
        parse_mode: "HTML",
        reply_markup: {
          keyboard: [[{ text: "📋 Bo'sh ish o'rinlari" }, { text: "📄 Ariza holati" }]],
          resize_keyboard: true,
        },
      });
    case "gender":
      return tgCall(token, "sendMessage", {
        chat_id: chatId,
        text: `${hdr}Jinsingizni tanlang:`,
        parse_mode: "HTML",
        reply_markup: {
          inline_keyboard: [
            [
              { text: "👨 Erkak", callback_data: "ans:gender:Erkak" },
              { text: "👩 Ayol", callback_data: "ans:gender:Ayol" },
            ],
            [{ text: "⬅️ Orqaga", callback_data: "back_step" }],
          ],
        },
      });
    case "marital": {
      const isMale = st.answers.gender === "Erkak";
      const opts = isMale
        ? ["Uylangan", "Uylanmagan", "Ajrashgan"]
        : ["Turmush qurgan", "Turmush qurmagan", "Ajrashgan"];
      return tgCall(token, "sendMessage", {
        chat_id: chatId,
        text: `${hdr}Oilaviy holatingiz:`,
        parse_mode: "HTML",
        reply_markup: {
          inline_keyboard: [
            ...opts.map((opt) => [{ text: opt, callback_data: `ans:marital:${opt}` }]),
            [{ text: "⬅️ Orqaga", callback_data: "back_step" }],
          ],
        },
      });
    }
    case "pregnant":
      return tgCall(token, "sendMessage", {
        chat_id: chatId,
        text: `${hdr}Homiladormisiz?`,
        parse_mode: "HTML",
        reply_markup: {
          inline_keyboard: [
            [
              { text: "Ha", callback_data: "ans:pregnant:Ha" },
              { text: "Yo'q", callback_data: "ans:pregnant:Yo'q" },
            ],
            [{ text: "⬅️ Orqaga", callback_data: "back_step" }],
          ],
        },
      });
    case "student":
      return tgCall(token, "sendMessage", {
        chat_id: chatId,
        text: `${hdr}Hozirda talabamisiz?`,
        parse_mode: "HTML",
        reply_markup: {
          inline_keyboard: [
            [
              { text: "Ha", callback_data: "ans:student:Ha" },
              { text: "Yo'q", callback_data: "ans:student:Yo'q" },
            ],
            [{ text: "⬅️ Orqaga", callback_data: "back_step" }],
          ],
        },
      });
    case "education":
      return tgCall(token, "sendMessage", {
        chat_id: chatId,
        text: `${hdr}Ma'lumot darajangiz:`,
        parse_mode: "HTML",
        reply_markup: {
          inline_keyboard: [
            [{ text: "O'rta", callback_data: "ans:education:O'rta" }],
            [{ text: "O'rta maxsus", callback_data: "ans:education:O'rta maxsus" }],
            [{ text: "Tugallanmagan oliy", callback_data: "ans:education:Tugallanmagan oliy" }],
            [{ text: "Oliy ma'lumot", callback_data: "ans:education:Oliy ma'lumot" }],
            [{ text: "⬅️ Orqaga", callback_data: "back_step" }],
          ],
        },
      });
    case "uzLang":
      return tgCall(token, "sendMessage", {
        chat_id: chatId,
        text: `${hdr}O'zbek tili darajangiz:`,
        parse_mode: "HTML",
        reply_markup: {
          inline_keyboard: [
            [{ text: "Ilg'or (erkin gapiraman)", callback_data: "ans:uzLang:Ilg'or" }],
            [{ text: "O'rta", callback_data: "ans:uzLang:O'rta" }],
            [{ text: "Past", callback_data: "ans:uzLang:Past" }],
            [{ text: "⬅️ Orqaga", callback_data: "back_step" }],
          ],
        },
      });
    case "ruLang":
      return tgCall(token, "sendMessage", {
        chat_id: chatId,
        text: `${hdr}Rus tili darajangiz:`,
        parse_mode: "HTML",
        reply_markup: {
          inline_keyboard: [
            [{ text: "Ilg'or (erkin gapiraman)", callback_data: "ans:ruLang:Ilg'or" }],
            [{ text: "O'rta", callback_data: "ans:ruLang:O'rta" }],
            [{ text: "Past", callback_data: "ans:ruLang:Past" }],
            [{ text: "⬅️ Orqaga", callback_data: "back_step" }],
          ],
        },
      });
    case "totalExp":
      return tgCall(token, "sendMessage", {
        chat_id: chatId,
        text: `${hdr}Umumiy ish tajribangiz:`,
        parse_mode: "HTML",
        reply_markup: {
          inline_keyboard: [
            [
              { text: "Tajribasiz", callback_data: "ans:totalExp:Tajribasiz" },
              { text: "1 yilgacha", callback_data: "ans:totalExp:1 yilgacha" },
            ],
            [
              { text: "1–3 yil", callback_data: "ans:totalExp:1-3 yil" },
              { text: "3–5 yil", callback_data: "ans:totalExp:3-5 yil" },
            ],
            [{ text: "5+ yil", callback_data: "ans:totalExp:5+ yil" }],
            [{ text: "⬅️ Orqaga", callback_data: "back_step" }],
          ],
        },
      });
    case "lastWork":
      return sendTelegramMessage(
        String(chatId),
        `${hdr}Oxirgi ish joyingiz va nima sababdan ketganingizni yozing (agar ishlamagan bo'lsangiz «Yo'q» deb yozing):`
      );
    case "illness":
      return tgCall(token, "sendMessage", {
        chat_id: chatId,
        text: `${hdr}Sog'lig'ingiz bo'yicha og'ir kasallik turi yoki ishga cheklovlar bormi?`,
        parse_mode: "HTML",
        reply_markup: {
          inline_keyboard: [
            [{ text: "❌ Yo'q, sog'lomman", callback_data: "ans:illness:Yo'q" }],
            [{ text: "⚠️ Ha, bor (izoh qoldiraman)", callback_data: "ans:illness:Ha" }],
          ],
        },
      });
    case "illnessNote":
      return sendTelegramMessage(
        String(chatId),
        `${hdr}Iltimos, sog'lig'ingizdagi kasallik turi yoki cheklov haqida qisqacha izoh yozing:`
      );
    case "photo":
      return sendTelegramMessage(
        String(chatId),
        `${hdr}📸 Iltimos, o'zingizning aniq yuz rasmingizni (selfi yoki 3x4 rasm) yuboring:`
      );
    case "source":
      return tgCall(token, "sendMessage", {
        chat_id: chatId,
        text: `${hdr}📢 Biz haqimizda qayerdan eshitdingiz / vakansiyani qayerda ko'rdingiz?`,
        parse_mode: "HTML",
        reply_markup: {
          inline_keyboard: [
            [
              { text: "👥 Tanish", callback_data: "ans:source:Tanish" },
              { text: "📢 OLX", callback_data: "ans:source:OLX" },
            ],
            [
              { text: "📸 Instagram", callback_data: "ans:source:Instagram" },
              { text: "✈️ Telegram kanal", callback_data: "ans:source:Telegram kanal" },
            ],
            [{ text: "💼 hh.uz", callback_data: "ans:source:hh.uz" }],
            [{ text: "⬅️ Orqaga", callback_data: "back_step" }],
          ],
        },
      });
    case "consent": {
      const a = st.answers;
      const summary =
        `📋 <b>To'liq anketangizni tekshiring:</b>\n\n` +
        `📍 <b>Hudud:</b> ${a.region || "—"}\n` +
        `🏢 <b>Filial:</b> ${a.branch || "—"}\n` +
        `💼 <b>Lavozim:</b> ${a.position || "—"}\n` +
        `🕒 <b>Smena:</b> ${a.shift || "—"}\n` +
        `🛠 <b>Lavozimda tajriba:</b> ${a.hasExp || "—"}\n` +
        `👤 <b>F.I.O:</b> ${a.lastName || ""} ${a.firstName || ""}\n` +
        `🎂 <b>Tug'ilgan sana:</b> ${a.birthDate || "—"}\n` +
        `🏠 <b>Manzil:</b> ${a.address || "—"}\n` +
        `📱 <b>Telefon:</b> ${a.phone || "—"}\n` +
        `⚧ <b>Jinsi:</b> ${a.gender || "—"}\n` +
        `💍 <b>Oilaviy holat:</b> ${a.marital || "—"}\n` +
        (a.pregnant ? `🤰 <b>Homiladorlik:</b> ${a.pregnant}\n` : "") +
        `🎓 <b>Talaba:</b> ${a.student || "—"} | <b>Ma'lumot:</b> ${a.education || "—"}\n` +
        `🗣 <b>O'zbek tili:</b> ${a.uzLang || "—"} | <b>Rus tili:</b> ${a.ruLang || "—"}\n` +
        `⏳ <b>Umumiy tajriba:</b> ${a.totalExp || "—"}\n` +
        `🏭 <b>Oxirgi ish joyi:</b> ${a.lastWork || "—"}\n` +
        `🏥 <b>Sog'liq / Cheklov:</b> ${a.illness || "Yo'q"}\n` +
        `📢 <b>Manba:</b> ${a.source || "—"}\n` +
        `📸 <b>Foto:</b> ${st.avatarUrl ? "✅ Yuklandi" : "—"}\n\n` +
        `Ma'lumotlarni tasdiqlab, yuborishga ruxsat berasizmi?`;
      return tgCall(token, "sendMessage", {
        chat_id: chatId,
        text: summary,
        parse_mode: "HTML",
        reply_markup: {
          inline_keyboard: [
            [{ text: "✅ Hammasi to'g'ri, yuborish", callback_data: "consent:yes" }],
            [{ text: "❌ Bekor qilish", callback_data: "cancel" }],
          ],
        },
      });
    }
  }
}

export async function POST(req: NextRequest) {
  try {
    const update = await req.json();
    const token = process.env.TELEGRAM_BOT_TOKEN?.trim();
    if (!token) return NextResponse.json({ ok: false });

    const sb = getSupabase();

    if (update.callback_query) {
      const cq = update.callback_query;
      const chatId = cq.message?.chat?.id as number;
      const msgId = cq.message?.message_id as number | undefined;
      const data = cq.data as string;

      await tgCall(token, "answerCallbackQuery", { callback_query_id: cq.id });

      if (data.startsWith("onboard:")) {
        await handleOnboardingCallback(token, chatId, msgId, data);
        return NextResponse.json({ ok: true });
      }

      if (data.startsWith("kdp:")) {
        const fromName =
          [cq.from?.first_name, cq.from?.last_name].filter(Boolean).join(" ") || "KDP";
        await handleKdpCallback(token, chatId, msgId, data, fromName);
        return NextResponse.json({ ok: true });
      }

      if (data.startsWith("mgr:")) {
        const fromName =
          [cq.from?.first_name, cq.from?.last_name].filter(Boolean).join(" ") || "Menejer";
        await handleManagerCallback(token, chatId, msgId, data, fromName);
        return NextResponse.json({ ok: true });
      }

      if (data === "cancel") {
        await clearSession(chatId);
        await trackBotFunnelStep({
          chatId,
          username: cq.from?.username,
          firstName: cq.from?.first_name,
          step: "start",
          status: "cancelled",
        });
        await editOrSend(
          token,
          chatId,
          msgId,
          "❌ Ariza bekor qilindi. Yangidan boshlash uchun «📋 Bo'sh ish o'rinlari» tugmasini bosing."
        );
        return NextResponse.json({ ok: true });
      }

      if (data.startsWith("vacancy_closed:")) {
        const [, decision, appId] = data.split(":");
        if (decision === "keep" && appId) {
          await sb
            .from("ats_applications")
            .update({ status: "reserved" })
            .eq("id", appId);
          await editOrSend(
            token,
            chatId,
            msgId,
            "✅ Rahmat! Anketangiz kadrlar zaxiramizda saqlandi. Yangi imkoniyatlar ochilishi bilan siz bilan bog'lanamiz."
          );
        } else if (decision === "drop" && appId) {
          await sb
            .from("ats_applications")
            .update({
              status: "rejected",
              rejection_reason: "Vakansiya yopildi — nomzod zaxirada qolishni rad etdi",
            })
            .eq("id", appId);
          await editOrSend(
            token,
            chatId,
            msgId,
            "Tushunarli. Qiziqish bildirganingiz uchun katta rahmat! Kelgusida omad tilaymiz."
          );
        }
        return NextResponse.json({ ok: true });
      }

      if (data === "back_step") {
        const st = await getSession(chatId);
        if (st && st.step !== "idle") {
          const idx = STEP_ORDER.indexOf(st.step);
          if (idx > 0) {
            st.step = STEP_ORDER[idx - 1];
            await saveSession(chatId, st);
            await askNextQuestion(token, chatId, st);
          }
        }
        return NextResponse.json({ ok: true });
      }

      if (data === "resume_anketa") {
        const st = await getSession(chatId);
        if (st && st.step && st.step !== "idle") {
          await sendTelegramMessage(
            String(chatId),
            "✅ <b>Ajoyib!</b> To'xtagan joyingizdan davom etamiz:"
          );
          await askNextQuestion(token, chatId, st);
          return NextResponse.json({ ok: true });
        }
        const { data: allVacs } = await sb
          .from("ats_vacancies")
          .select("region")
          .in("status", ["open", "accepted"])
          .gt("headcount", 0)
          .not("id", "like", "vac-res-%")
          .not("id", "like", "vac-city-%");
        const regions = Array.from(
          new Set((allVacs || []).map((v) => v.region).filter(Boolean))
        ).filter((r) => r !== "Boshqa hudud") as string[];
        await editOrSend(
          token,
          chatId,
          msgId,
          regions.length > 0
            ? "✅ <b>Davom etamiz!</b> Qaysi hududda ishlamoqchisiz? Hududni tanlang:"
            : "Hozircha shtat bo'yicha ochiq vakansiyalar mavjud emas.",
          regions.length > 0
            ? {
                inline_keyboard: regions.map((r) => [
                  { text: `📍 ${r}`, callback_data: `reg:${r}` },
                ]),
              }
            : undefined
        );
        return NextResponse.json({ ok: true });
      }

      if (data === "back:reg") {
        const { data: allVacs } = await sb
          .from("ats_vacancies")
          .select("region")
          .in("status", ["open", "accepted"])
          .gt("headcount", 0)
          .not("id", "like", "vac-res-%")
          .not("id", "like", "vac-city-%");
        const regions = Array.from(
          new Set((allVacs || []).map((v) => v.region).filter(Boolean))
        ).filter((r) => r !== "Boshqa hudud") as string[];
        await editOrSend(
          token,
          chatId,
          msgId,
          regions.length > 0
            ? "Qaysi hududda ishlamoqchisiz? Hududni tanlang:"
            : "Hozircha shtat bo'yicha ochiq vakansiyalar mavjud emas.",
          regions.length > 0
            ? {
                inline_keyboard: regions.map((r) => [
                  { text: `📍 ${r}`, callback_data: `reg:${r}` },
                ]),
              }
            : undefined
        );
        return NextResponse.json({ ok: true });
      }

      // 1. Viloyat tanlandi -> Faqat shtatda ochiq vakansiyasi bor filiallar chiqadi
      if (data.startsWith("reg:")) {
        const region = data.replace("reg:", "");
        await trackBotFunnelStep({
          chatId,
          username: cq.from?.username,
          firstName: cq.from?.first_name,
          step: "region",
        });
        const { data: vacs } = await sb
          .from("ats_vacancies")
          .select("*")
          .eq("region", region)
          .in("status", ["open", "accepted"])
          .gt("headcount", 0)
          .not("id", "like", "vac-res-%")
          .not("id", "like", "vac-city-%");

        const branches = Array.from(
          new Set((vacs || []).map((v) => v.branch).filter(Boolean))
        );
        const city = vacs?.[0]?.city || region;

        await saveSession(chatId, {
          mode: "apply",
          step: "idle",
          region,
          city,
          answers: { region, city },
        });

        await editOrSend(
          token,
          chatId,
          msgId,
          branches.length > 0
            ? `📍 Hudud: <b>${region}</b>\nFilialni (yoki Bosh ofisni) tanlang:`
            : `📍 <b>${region}</b> hududida hozircha ochiq vakansiyalar mavjud emas.`,
          {
            inline_keyboard: [
              ...branches.map((b) => [{ text: `🏢 ${b}`, callback_data: `branch:${b}` }]),
              [{ text: "⬅️ Orqaga", callback_data: "back:reg" }],
            ],
          }
        );
        return NextResponse.json({ ok: true });
      }

      // 2. Filial tanlandi -> Faqat shtatdagi ochiq vakansiyalar (zaxira vakansiyalarisiz)
      if (data.startsWith("branch:")) {
        const branch = data.replace("branch:", "");
        await trackBotFunnelStep({
          chatId,
          username: cq.from?.username,
          firstName: cq.from?.first_name,
          step: "branch",
        });
        const st = (await getSession(chatId)) || {
          mode: "apply",
          step: "idle",
          answers: {},
        };
        st.branch = branch;
        st.answers.branch = branch;
        await saveSession(chatId, st);

        const { data: openVacs } = await sb
          .from("ats_vacancies")
          .select("*")
          .in("status", ["open", "accepted"])
          .gt("headcount", 0)
          .not("id", "like", "vac-res-%")
          .not("id", "like", "vac-city-%")
          .eq("branch", branch);

        // Tanlangan filial rasmi, ma'lumoti va lokatsiyasini vakansiyalardan oldin yuborish
        const { data: setRow } = await sb
          .from("ats_settings")
          .select("data")
          .eq("id", "default")
          .maybeSingle();
        const savedProfiles = Array.isArray(setRow?.data?.branchProfiles)
          ? (setRow.data.branchProfiles as Array<{
              name?: string;
              photoUrl?: string;
              description?: string;
              locationUrl?: string;
            }>)
          : [];
        const mergedProfiles =
          savedProfiles.length > 0
            ? savedProfiles
            : DEFAULT_BRANCH_PROFILES;
        const matchedBranch =
          mergedProfiles.find(
            (b) => (b.name || "").trim().toLowerCase() === branch.trim().toLowerCase()
          ) ||
          DEFAULT_BRANCH_PROFILES.find(
            (b) => b.name.trim().toLowerCase() === branch.trim().toLowerCase()
          );

        const branchInfoParts: string[] = [`🏢 <b>${matchedBranch?.name || branch}</b>`];
        if (matchedBranch?.description?.trim()) {
          branchInfoParts.push(matchedBranch.description.trim());
        }
        if (matchedBranch?.locationUrl?.trim()) {
          const cleanUrl = matchedBranch.locationUrl.trim();
          branchInfoParts.push(
            `📍 <b>Xaritada:</b> <a href="${cleanUrl}">Manzilni ko'rish ↗</a>`
          );
        }
        const branchCaption = branchInfoParts.join("\n\n");

        const vacMarkup = {
          inline_keyboard: [
            ...(openVacs || []).map((v) => [
              {
                text: `💼 ${v.position} (${v.headcount} ta o'rin)`,
                callback_data: `vac:${v.id}`,
              },
            ]),
            [{ text: "⬅️ Orqaga", callback_data: `reg:${st.region || ""}` }],
          ],
        };

        const vacPromptText =
          (openVacs || []).length > 0
            ? `🏢 <b>${branch}</b> — Ochiq lavozimni tanlang:`
            : `🏢 <b>${branch}</b> filialida hozircha ochiq vakansiyalar yo'q.`;

        if (matchedBranch?.photoUrl?.trim()) {
          await sendTelegramPhoto(String(chatId), matchedBranch.photoUrl.trim(), branchCaption);
          await sendTelegramMessage(String(chatId), vacPromptText, vacMarkup);
        } else if (matchedBranch?.description?.trim() || matchedBranch?.locationUrl?.trim()) {
          await editOrSend(
            token,
            chatId,
            msgId,
            `${branchCaption}\n\n${vacPromptText}`,
            vacMarkup
          );
        } else {
          await editOrSend(token, chatId, msgId, vacPromptText, vacMarkup);
        }
        return NextResponse.json({ ok: true });
      }

      if (data.startsWith("passive:")) {
        const position = data.replace("passive:", "");
        await trackBotFunnelStep({
          chatId,
          username: cq.from?.username,
          firstName: cq.from?.first_name,
          step: "position",
        });
        const st = (await getSession(chatId)) || {
          mode: "reserve",
          step: "idle",
          answers: {},
        };
        st.mode = "reserve";
        st.position = position;
        st.answers.position = position;
        await saveSession(chatId, st);

        const { data: setRow } = await sb
          .from("ats_settings")
          .select("data")
          .eq("id", "default")
          .maybeSingle();
        const shifts: string[] =
          setRow?.data?.shifts && setRow.data.shifts.length > 0 ? setRow.data.shifts : SHIFTS;

        await editOrSend(
          token,
          chatId,
          msgId,
          `📋 <b>${position}</b> (Zaxira arizasi — ${st.branch || "Filial"})\n\n` +
            `Hozirda ushbu lavozim bo'yicha ochiq o'rin bo'lmasa ham, anketangizni qoldirishingiz mumkin!\n\n🕒 Qulay smenani tanlang:`,
          {
            inline_keyboard: [
              ...shifts.map((sh) => [{ text: sh, callback_data: `shift:${sh}` }]),
              [{ text: "⬅️ Orqaga", callback_data: `branch:${st.branch || ""}` }],
            ],
          }
        );
        return NextResponse.json({ ok: true });
      }

      // 3. Lavozim tanlandi -> "Sizdan kutamiz" + Smena
      if (data.startsWith("vac:")) {
        const vacId = data.replace("vac:", "");
        await trackBotFunnelStep({
          chatId,
          username: cq.from?.username,
          firstName: cq.from?.first_name,
          step: "position",
        });
        const { data: vac } = await sb
          .from("ats_vacancies")
          .select("*")
          .eq("id", vacId)
          .maybeSingle();
        if (!vac) return NextResponse.json({ ok: true });

        const st = (await getSession(chatId)) || {
          mode: "apply",
          step: "idle",
          answers: {},
        };
        st.vacancyId = vac.id;
        st.position = vac.position;
        st.region = vac.region || st.region;
        st.city = vac.city || st.city;
        st.answers.position = vac.position;
        await saveSession(chatId, st);

        const { data: prof } = await sb
          .from("ats_position_profiles")
          .select("expectation_uz")
          .eq("track", vac.track)
          .ilike("position_name", vac.position)
          .maybeSingle();

        const expText =
          prof?.expectation_uz ||
          `✨ <b>${vac.position}</b> lavozimi bo'yicha sizdan mas'uliyat, xushmuomalalik va jamoaviy ishlashni kutamiz!`;

        const { data: setRow } = await sb
          .from("ats_settings")
          .select("data")
          .eq("id", "default")
          .maybeSingle();
        const shifts: string[] = setRow?.data?.shifts?.length ? setRow.data.shifts : SHIFTS;

        await editOrSend(token, chatId, msgId, `${expText}\n\n🕒 Qulay smenani tanlang:`, {
          inline_keyboard: [
            ...shifts.map((s) => [{ text: s, callback_data: `shift:${s}` }]),
            [{ text: "⬅️ Orqaga", callback_data: `branch:${st.branch || vac.branch}` }],
          ],
        });
        return NextResponse.json({ ok: true });
      }

      // 4. Smena tanlandi -> Anketa boshlanadi
      if (data.startsWith("shift:")) {
        const shift = data.replace("shift:", "");
        const st = (await getSession(chatId)) || {
          mode: "apply",
          step: "idle",
          answers: {},
        };
        st.shift = shift;
        st.answers.shift = shift;
        st.step = "hasExp";
        await saveSession(chatId, st);
        await askNextQuestion(token, chatId, st);
        return NextResponse.json({ ok: true });
      }

      if (data.startsWith("reserve:")) {
        const city = data.replace("reserve:", "");
        const st: SessionState = {
          mode: "reserve",
          step: "hasExp",
          region: city,
          city,
          answers: { region: city, city, branch: city, position: "Umumiy ariza" },
        };
        await saveSession(chatId, st);
        await askNextQuestion(token, chatId, st);
        return NextResponse.json({ ok: true });
      }

      // Inline savollar
      if (data.startsWith("ans:")) {
        const [, field, val] = data.split(":");
        const st = await getSession(chatId);
        if (!st || st.step === "idle") return NextResponse.json({ ok: true });

        st.answers[field] = val;

        if (field === "hasExp") st.step = "firstName";
        else if (field === "gender") st.step = "marital";
        else if (field === "marital") {
          if (st.answers.gender === "Ayol" && val === "Turmush qurgan") {
            st.step = "pregnant";
          } else {
            st.step = "student";
          }
        } else if (field === "pregnant") st.step = "student";
        else if (field === "student") st.step = "education";
        else if (field === "education") st.step = "uzLang";
        else if (field === "uzLang") st.step = "ruLang";
        else if (field === "ruLang") st.step = "totalExp";
        else if (field === "totalExp") st.step = "lastWork";
        else if (field === "illness") {
          st.step = val === "Ha" ? "illnessNote" : "photo";
        } else if (field === "source") {
          st.step = "consent";
        }

        await saveSession(chatId, st);
        await askNextQuestion(token, chatId, st);
        return NextResponse.json({ ok: true });
      }

      // Yakuniy tasdiqlash
      if (data === "consent:yes") {
        const st = await getSession(chatId);
        if (!st || !st.answers.phone) return NextResponse.json({ ok: true });
        const fullName = `${st.answers.lastName || ""} ${st.answers.firstName || ""}`.trim();

        if (st.mode === "reserve" && st.city) {
          await createReserveCandidate({
            phone: st.answers.phone,
            fullName,
            region: st.region,
            city: st.city,
            branch: st.answers.branch,
            position: st.answers.position,
            shift: st.shift,
            birthDate: st.answers.birthDate,
            gender: st.answers.gender,
            address: st.answers.address,
            experienceYears: st.answers.totalExp,
            education: st.answers.education,
            lastWorkplace: st.answers.lastWork,
            telegramChatId: String(chatId),
            telegramUsername: cq.from?.username ? `@${cq.from.username}` : undefined,
            avatarUrl: st.avatarUrl,
            questionnaireData: { botLang: "uz", ...st.answers },
          });
        } else if (st.vacancyId) {
          await createApplicationFromLead({
            phone: st.answers.phone,
            fullName,
            vacancyId: st.vacancyId,
            source: (st.answers.source as CandidateSource) || "Telegram bot",
            birthDate: st.answers.birthDate,
            gender: st.answers.gender,
            city: st.city,
            address: st.answers.address,
            experienceYears: st.answers.totalExp,
            education: st.answers.education,
            lastWorkplace: st.answers.lastWork,
            telegramChatId: String(chatId),
            telegramUsername: cq.from?.username ? `@${cq.from.username}` : undefined,
            avatarUrl: st.avatarUrl,
            questionnaireData: { botLang: "uz", ...st.answers },
          });
        }

        const exactAge = calculateExactAge(st.answers.birthDate);
        const isUnderage = exactAge !== null && exactAge < 18;

        await clearSession(chatId);
        await trackBotFunnelStep({
          chatId,
          username: cq.from?.username,
          firstName: cq.from?.first_name,
          step: "completed",
          status: "completed",
        });
        await editOrSend(
          token,
          chatId,
          msgId,
          isUnderage
            ? `ℹ️ <b>Arizangiz qabul qilindi va kadrlar zaxirasiga olindi!</b>\n\n` +
                `Biz xodimlarni <b>18 yoshdan</b> boshlab ishga qabul qilamiz (sizning yoshingiz: <b>${exactAge} yosh</b>). ` +
                `18 yoshga to'lishingiz bilan siz bilan bog'lanamiz! 🤝`
            : "✅ Arizangiz muvaffaqiyatli qabul qilindi! Har bir bosqich o'zgarishi haqida shu bot orqali xabar olasiz."
        );
        return NextResponse.json({ ok: true });
      }
      return NextResponse.json({ ok: true });
    }

    const msg = update.message;
    if (!msg) return NextResponse.json({ ok: true });
    const chatId = msg.chat.id as number;
    const text = (msg.text || "").trim();

    if (text) {
      const fromName =
        [msg.from?.first_name, msg.from?.last_name].filter(Boolean).join(" ") || "Foydalanuvchi";
      const handledKdp = await handleKdpCommand(token, chatId, text, fromName);
      if (handledKdp) {
        return NextResponse.json({ ok: true });
      }
      const handledMgr = await handleManagerCommand(token, chatId, text, fromName);
      if (handledMgr) {
        return NextResponse.json({ ok: true });
      }
      const handledHired = await handleHiredEmployeeMenuCommand(chatId, text);
      if (handledHired) {
        return NextResponse.json({ ok: true });
      }
    }

    if (text === "/start") {
      await clearSession(chatId);
      await trackBotFunnelStep({
        chatId,
        username: msg.from?.username,
        firstName: msg.from?.first_name,
        step: "start",
      });
      await tgCall(token, "sendMessage", {
        chat_id: chatId,
        text: "Assalomu alaykum! Rekruting ATS tizimiga xush kelibsiz.\nBo'sh ish o'rinlarini ko'rish uchun tugmani bosing:",
        reply_markup: {
          keyboard: [[{ text: "📋 Bo'sh ish o'rinlari" }, { text: "📄 Ariza holati" }]],
          resize_keyboard: true,
        },
      });
      return NextResponse.json({ ok: true });
    }

    if (text !== "📋 Bo'sh ish o'rinlari" && text !== "📄 Ariza holati") {
      const handledOnboarding = await handleOnboardingMessage(token, chatId, msg);
      if (handledOnboarding) {
        return NextResponse.json({ ok: true });
      }
    }

    if (text === "📋 Bo'sh ish o'rinlari") {
      await clearSession(chatId);
      await trackBotFunnelStep({
        chatId,
        username: msg.from?.username,
        firstName: msg.from?.first_name,
        step: "vacancies_menu",
      });
      // 6-band: Avvalgi anketa bor-yo'qligini tekshirish
      const { data: existingCand } = await sb
        .from("ats_candidates")
        .select("id, full_name")
        .eq("telegram_chat_id", String(chatId))
        .maybeSingle();

      if (existingCand) {
        const { data: blApp } = await sb
          .from("ats_applications")
          .select("id")
          .eq("candidate_id", existingCand.id)
          .eq("status", "blacklist")
          .limit(1)
          .maybeSingle();

        if (blApp) {
          await sendTelegramMessage(
            String(chatId),
            "Kechirasiz, sizning arizangiz hozirda tizim tomonidan qabul qilinmaydi."
          );
          return NextResponse.json({ ok: true });
        }

        await sendTelegramMessage(
          String(chatId),
          `ℹ️ <b>${existingCand.full_name}</b>, sizda tizimda avval to'ldirilgan anketa mavjud. Yangi ariza topshirsangiz, ma'lumotlaringiz yangilanadi.`
        );
      }

      const { data: allVacs } = await sb
        .from("ats_vacancies")
        .select("region")
        .in("status", ["open", "accepted"])
        .gt("headcount", 0)
        .not("id", "like", "vac-res-%")
        .not("id", "like", "vac-city-%");
      const regions = Array.from(
        new Set((allVacs || []).map((v) => v.region).filter(Boolean))
      ).filter((r) => r !== "Boshqa hudud") as string[];

      await tgCall(token, "sendMessage", {
        chat_id: chatId,
        text:
          regions.length > 0
            ? "Qaysi hududda ishlamoqchisiz? Hududni tanlang:"
            : "Hozircha shtat bo'yicha ochiq vakansiyalar mavjud emas.",
        reply_markup:
          regions.length > 0
            ? {
                inline_keyboard: regions.map((r) => [
                  { text: `📍 ${r}`, callback_data: `reg:${r}` },
                ]),
              }
            : undefined,
      });
      return NextResponse.json({ ok: true });
    }

    if (text === "📄 Ariza holati") {
      const { data: cand } = await sb
        .from("ats_candidates")
        .select("id")
        .eq("telegram_chat_id", String(chatId))
        .maybeSingle();
      if (!cand) {
        await sendTelegramMessage(String(chatId), "Siz hali ariza topshirmagansiz.");
        return NextResponse.json({ ok: true });
      }
      const { data: apps } = await sb
        .from("ats_applications")
        .select("*")
        .eq("candidate_id", cand.id);
      const lines = (apps || []).map((a) => {
        const stages = TRACK_CONFIGS[a.track as TrackType]?.stages || [];
        const curIdx = stages.findIndex((s) => s.id === a.current_stage);
        const stLabel = stages[curIdx]?.labelUz || a.current_stage;
        const bar = stages.map((_, idx) => (idx <= curIdx ? "🟢" : "⚪")).join(" ");
        return `💼 Bosqich: <b>${stLabel}</b>\n${bar}`;
      });
      await sendTelegramMessage(
        String(chatId),
        lines.length ? lines.join("\n\n") : "Arizalar topilmadi."
      );
      return NextResponse.json({ ok: true });
    }

    const st = await getSession(chatId);

    // Rasm yuborilganda: agar anketa "photo" qadamida bo'lsa avatar sifatida saqlanadi, aks holda pasport hujjati
    if (msg.photo) {
      const photo = msg.photo[msg.photo.length - 1];
      if (st && st.step === "photo") {
        st.avatarUrl = `/api/telegram/file?file_id=${photo.file_id}`;
        st.step = "source";
        await saveSession(chatId, st);
        await askNextQuestion(token, chatId, st);
        return NextResponse.json({ ok: true });
      }

      const { data: cand } = await sb
        .from("ats_candidates")
        .select("id, full_name")
        .eq("telegram_chat_id", String(chatId))
        .maybeSingle();
      if (cand) {
        const { data: app } = await sb
          .from("ats_applications")
          .select("id")
          .eq("candidate_id", cand.id)
          .order("applied_at", { ascending: false })
          .limit(1)
          .maybeSingle();
        if (app) {
          await addDocument({
            applicationId: app.id,
            docType: "pasport_id",
            fileName: `tg_passport_${photo.file_id.slice(0, 8)}.jpg`,
            fileUrl: `/api/telegram/file?file_id=${photo.file_id}`,
            actorName: cand.full_name,
          });
          await sendTelegramMessage(String(chatId), "✅ Pasport / ID karta rasmingiz qabul qilindi!");
        }
      }
      return NextResponse.json({ ok: true });
    }

    if (!st || st.step === "idle") return NextResponse.json({ ok: true });

    if (st.step === "firstName") {
      const cleanName = text.replace(/\s+/g, " ").trim();
      const parts = cleanName.split(" ").filter(Boolean);
      if (parts.length < 2) {
        await sendTelegramMessage(
          String(chatId),
          "Iltimos, familiya va ismingizni to'liq bittada yozing.\n<i>Namuna: Mavlonov Ali</i>"
        );
        return NextResponse.json({ ok: true });
      }
      st.answers.lastName = parts[0];
      st.answers.firstName = parts.slice(1).join(" ");
      st.answers.fullName = cleanName;
      st.step = "birthDate";
    } else if (st.step === "lastName") {
      st.answers.lastName = text;
      st.step = "birthDate";
    } else if (st.step === "birthDate") {
      st.answers.birthDate = text;
      st.step = "address";
    } else if (st.step === "address") {
      st.answers.address = text;
      st.step = "phone";
    } else if (st.step === "phone" || msg.contact) {
      st.answers.phone = normalizePhone(msg.contact?.phone_number || text);
      st.step = "gender";
      await tgCall(token, "sendMessage", {
        chat_id: chatId,
        text: "✅ Telefon raqam qabul qilindi.",
        reply_markup: {
          keyboard: [[{ text: "📋 Bo'sh ish o'rinlari" }, { text: "📄 Ariza holati" }]],
          resize_keyboard: true,
        },
      });
    } else if (st.step === "lastWork") {
      st.answers.lastWork = text;
      st.step = "illness";
    } else if (st.step === "illnessNote") {
      st.answers.illness = `Ha: ${text}`;
      st.step = "photo";
    }

    await saveSession(chatId, st);
    await askNextQuestion(token, chatId, st);
    return NextResponse.json({ ok: true });
  } catch {
    return NextResponse.json({ ok: true });
  }
}
