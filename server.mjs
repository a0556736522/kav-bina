// קו בינה מלאכותית לטלפון כשר - שרת לשלוחת API של ימות המשיח, עם Gemini
//
// איך זה עובד:
// 1. המתקשר נכנס לשלוחה. ימות המשיח פונה לשרת הזה.
// 2. השרת עונה בפקודת read מסוג record: המתקשר מקליט את השאלה (הקלטה רגילה,
//    בלי זיהוי הדיבור של ימות המשיח, ולכן בלי עלות).
// 3. השרת מוריד את ההקלטה דרך ה-API של ימות המשיח ושולח אותה ל-Gemini.
//    Gemini גם מבין את הדיבור וגם עונה, בבקשה אחת.
// 4. התשובה מוקראת למתקשר (TTS של ימות המשיח), ומיד מוקלטת השאלה הבאה.
//
// תוספות:
// - זיכרון בין שיחות: השאלות והתשובות האחרונות של כל מספר טלפון נשמרות
//   כקובץ טקסט במערכת ימות המשיח עצמה, ונטענות כשהמתקשר חוזר.
// - זמני הגעה של אוטובוסים בזמן אמת לפי מספר תחנה (דרך curlbus.app).
// - תכנון מסלול בתחבורה ציבורית בעזרת חיפוש בגוגל (gemini-3.5-flash-lite).
//
// בלי ספריות חיצוניות: צריך רק Node.js בגרסה 18 ומעלה.

import http from "node:http";

const PORT = process.env.PORT || 3000;
const GEMINI_API_KEY = process.env.GEMINI_API_KEY || "";
const GEMINI_MODEL = process.env.GEMINI_MODEL || "gemini-3.5-flash-lite"; // ענה תוך כשנייה כש-3.6-flash לא ענה בזמן
// מודלים חלופיים: אם המודל הראשי עמוס (503) או לא זמין, מנסים את הבא ברשימה
const GEMINI_FALLBACKS = (process.env.GEMINI_FALLBACK_MODELS ||
  "gemini-3.1-flash-lite,gemini-3.6-flash,gemini-3.8-flash")
  .split(",").map((m) => m.trim()).filter(Boolean);
const GEMINI_MODELS = [GEMINI_MODEL, ...GEMINI_FALLBACKS.filter((m) => m !== GEMINI_MODEL)];
// מודל לחיפוש בגוגל. gemini-2.5-flash-lite כבר לא זמין למשתמשים חדשים (404).
// שימו לב: ייתכן שהחיפוש במודלים החדשים לא כלול בחבילה החינמית
const SEARCH_MODELS = (process.env.GEMINI_SEARCH_MODELS || "gemini-3.5-flash-lite")
  .split(",").map((m) => m.trim()).filter(Boolean);
// שגיאות שבהן כדאי לנסות מודל אחר: עומס, מגבלת שימוש, מודל לא קיים, תקלה בשרת
const RETRY_STATUSES = new Set([404, 429, 500, 503]);
const YEMOT_TOKEN = process.env.YEMOT_TOKEN || ""; // מפתח API מממשק חומת האש של ימות המשיח
const REC_FOLDER = process.env.REC_FOLDER || "/99"; // תיקייה במערכת להקלטות זמניות ולקבצי זיכרון
const SECRET = process.env.LINE_SECRET || ""; // אם מוגדר, ימות המשיח צריך לשלוח key=...
const MEMORY_ENABLED = process.env.MEMORY !== "no"; // זיכרון בין שיחות. לביטול: MEMORY=no
const MEMORY_TURNS = 10; // כמה שאלות-תשובות לזכור מכל מתקשר

// כתובות השירותים. אפשר לשנות לצורך בדיקות בלבד.
const YEMOT_API = process.env.YEMOT_API_URL || "https://www.call2all.co.il/ym/api/";
const GEMINI_API = process.env.GEMINI_API_URL || "https://generativelanguage.googleapis.com/v1beta/";
const BUS_API = process.env.BUS_API_URL || "https://curlbus.app/";

// ההנחיות לבינה המלאכותית - אפשר לשנות לפי הצורך
const SYSTEM_PROMPT = `אתה עוזר קולי בשם "קו הבינה", שעונה בטלפון למתקשרים מטלפון כשר.
בכל פנייה תקבל הקלטה קולית של המתקשר. הבן מה נאמר בה וענה.
כללים:
- ענה תמיד בעברית פשוטה וברורה, במשפטים קצרים, כי התשובה מוקראת בקול.
- תשובה רגילה: עד 3-4 משפטים. אם המתקשר מבקש פירוט, אפשר יותר, אבל לא יותר מ-10 משפטים.
- אל תשתמש ברשימות, כוכביות, סימני עיצוב, אימוג'ים, קישורים או כתובות אתרים.
- כתוב מספרים כך שיהיה נוח להקריא אותם.
- שמור על לשון נקייה וצנועה, ועל כבוד לערכי היהדות ולמתקשר.
- אל תעסוק בתכנים לא צנועים, ואם מבקשים - סרב בעדינות והצע נושא אחר.
- בשאלות הלכה למעשה: תן מידע כללי, והוסף שכדאי לשאול רב מוסמך.
- אם אתה לא יודע או לא בטוח - אמור זאת בפשטות.
- אם ההקלטה שקטה או לא ברורה, השאר את השדה question ריק.
- אם המתקשר מבקש לסיים את השיחה (למשל "תודה, להתראות", "זהו", "סיימתי"), סמן end כ-true וענה בברכת פרידה קצרה.
- אם המתקשר מבקש לשמוע שוב ("תחזור", "לא הבנתי", "עוד פעם"), חזור על התשובה הקודמת.
- אם המתקשר שואל על שיחות קודמות ("מה שאלתי בפעם הקודמת"), ענה לפי "שיחות קודמות" למטה.
תחבורה ציבורית (השדה action):
- "bus_arrivals": המתקשר שואל מתי מגיע אוטובוס לתחנה ואמר מספר תחנה. מלא stop_code (ספרות בלבד),
  ואם ציין קו - גם line (מספר הקו כפי שנאמר, למשל "402"). אם רוצה זמני הגעה ולא אמר מספר תחנה,
  אל תשתמש ב-action, ובקש ממנו את מספר התחנה (מופיע על השלט בתחנה).
- "route_search": המתקשר שואל איך להגיע ממקום למקום בתחבורה ציבורית, או על קווים, לוחות זמנים
  ושעות פעילות. מלא search_query - שאלה מלאה וברורה בעברית שכוללת מוצא, יעד ופרטים שנאמרו.
- אחרת: "none".
כשה-action אינו none, השדה answer יכול להיות קצר, הוא לא יוקרא.
החזר JSON עם השדות: question - מה המתקשר אמר, כטקסט; answer - התשובה שלך; end - האם לסיים את השיחה;
action, stop_code, line, search_query כמתואר.`;

const SEARCH_PROMPT = `אתה עוזר תחבורה ציבורית בישראל, שעונה בטלפון. חפש בגוגל ותן תשובה מעשית:
אילו קווים לקחת, מאיזו תחנה, איפה להחליף, וכמה זמן זה לוקח בערך.
ענה בעברית פשוטה, עד 6 משפטים קצרים, בלי רשימות, סימנים או קישורים, כי התשובה מוקראת בקול.
אם המידע לא ודאי, אמור זאת והמלץ לבדוק גם בקו המידע של משרד התחבורה בטלפון כוכבית 8787.`;

const GREETING = "שלום וברוכים הבאים לקו הבינה, אחרי הצליל אמרו את שאלתכם, ובסיום הקישו סולמית, לסיום השיחה אמרו להתראות";
const GREETING_BACK = "שלום וברוכים השבים לקו הבינה, אחרי הצליל אמרו את שאלתכם, ובסיום הקישו סולמית";
const NEXT_PROMPT = "שאלה נוספת, אחרי הצליל";
const RETRY_PROMPT = "לא שמעתי טוב, נא לומר שוב את השאלה אחרי הצליל, ובסיום הקישו סולמית";
const ERROR_TEXT = "סליחה, הייתה תקלה זמנית, נסו שוב אחרי הצליל";
const ROUTE_FAILED_TEXT = "סליחה, לא הצלחתי למצוא כרגע מידע על המסלול, אפשר לברר בקו המידע של משרד התחבורה בכוכבית 8787";
const BUSY_TEXT = "סליחה, הקו עמוס כרגע, נסו שוב בעוד כמה דקות";
const MAX_ANSWER_CHARS = 1500; // הגבלת אורך התשובה המוקראת
const MODEL_TIMEOUT_MS = 12000; // זמן מקסימלי לכל מודל
const TOTAL_TIMEOUT_MS = 20000; // זמן מקסימלי לשאלה הראשית לכל הניסיונות יחד
const REPLY_DEADLINE_MS = 32000; // זמן מקסימלי לתשובה כולה, כולל חיפוש, כדי שימות המשיח לא יוותר

const calls = new Map(); // ApiCallId -> { history, turn, pendingPath, lastSeen, phone, memory }
const MAX_TURNS = 20;
const CALL_TTL_MS = 30 * 60 * 1000;
const MAX_REC_SECONDS = 60;

setInterval(() => {
  const now = Date.now();
  for (const [id, c] of calls) if (now - c.lastSeen > CALL_TTL_MS) calls.delete(id);
}, 60 * 1000).unref();

// ימות המשיח משתמש בתווים . - & = , כמפרידים - מנקים אותם מהטקסט המוקרא
function toTts(text) {
  if (text.length > MAX_ANSWER_CHARS) {
    const cut = text.slice(0, MAX_ANSWER_CHARS);
    text = cut.slice(0, Math.max(cut.lastIndexOf("."), cut.lastIndexOf(","), 200));
  }
  return text
    .replace(/(\d)\.(\d)/g, "$1 נקודה $2") // 3.5 -> שלוש נקודה חמש
    .replace(/(\d)\s*[-–—]\s*(\d)/g, "$1 עד $2") // 5-10 -> 5 עד 10
    .replace(/%/g, " אחוז")
    .replace(/[*_#`>\[\]()"\/\\]/g, " ")
    .replace(/[.!?;:]+/g, ",")
    .replace(/[-–—=&]/g, " ")
    .replace(/\s*\n+\s*/g, ", ")
    .replace(/,(\s*,)+/g, ",")
    .replace(/\s{2,}/g, " ")
    .trim()
    .replace(/^,|,$/g, "")
    .trim();
}

// מקריא טקסט ומקליט את המתקשר לקובץ <REC_FOLDER>/<name>.wav
// שדות ההקלטה: שם פרמטר, no = לשאול מחדש, record, תיקייה, שם קובץ,
// no = בלי תפריט אישור, no = לא לשמור בניתוק, no = לא להוסיף לקובץ קיים, אורך מינימלי, אורך מקסימלי
function askToRecord(call, callId, text) {
  call.turn += 1;
  const name = `${callId.replace(/[^A-Za-z0-9]/g, "")}_${call.turn}`;
  call.pendingPath = `${REC_FOLDER}/${name}.wav`;
  return `read=t-${toTts(text)}=rec,no,record,${REC_FOLDER},${name},no,no,no,1,${MAX_REC_SECONDS}`;
}

// ---------- ימות המשיח: הקלטות וקבצי זיכרון ----------

async function downloadRecording(path) {
  const url = `${YEMOT_API}DownloadFile?token=${encodeURIComponent(YEMOT_TOKEN)}&path=${encodeURIComponent("ivr2:" + path)}`;
  const res = await fetch(url, { signal: AbortSignal.timeout(10000) });
  if (!res.ok) throw new Error(`הורדת ההקלטה נכשלה: ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

// מחיקת ההקלטה מהמערכת אחרי השימוש (לא קריטי אם נכשל)
function deleteRecording(path) {
  const url = `${YEMOT_API}FileAction?token=${encodeURIComponent(YEMOT_TOKEN)}&action=delete&what0=${encodeURIComponent("ivr2:" + path)}`;
  fetch(url).catch((e) => console.error("מחיקת הקלטה נכשלה:", e.message));
}

function memoryPath(phone) {
  return `ivr2:${REC_FOLDER.replace(/^\//, "")}/mem_${phone}.txt`;
}

// טעינת זיכרון של מתקשר. אם אין קובץ או שיש תקלה - מתחילים בלי זיכרון.
async function loadMemory(phone) {
  try {
    const res = await fetch(`${YEMOT_API}GetTextFile`, {
      method: "POST",
      body: new URLSearchParams({ token: YEMOT_TOKEN, what: memoryPath(phone) }),
      signal: AbortSignal.timeout(4000),
    });
    const data = await res.json();
    if (data.responseStatus !== "OK" || !data.contents) return [];
    const turns = JSON.parse(data.contents);
    return Array.isArray(turns) ? turns.slice(-MEMORY_TURNS) : [];
  } catch {
    return [];
  }
}

function saveMemory(phone, turns) {
  fetch(`${YEMOT_API}UploadTextFile`, {
    method: "POST",
    body: new URLSearchParams({
      token: YEMOT_TOKEN,
      what: memoryPath(phone),
      contents: JSON.stringify(turns.slice(-MEMORY_TURNS)),
    }),
  })
    .then((r) => r.json())
    .then((d) => { if (d.responseStatus !== "OK") console.error("שמירת זיכרון נכשלה:", d.message); })
    .catch((e) => console.error("שמירת זיכרון נכשלה:", e.message));
}

// מספר טלפון אמיתי בלבד (מספר חסוי לא נשמר)
function cleanPhone(p) {
  const digits = (p || "").replace(/\D/g, "");
  return digits.length >= 9 ? digits : "";
}

function memoryText(turns) {
  if (!turns.length) return "";
  const lines = turns.map((t) => `${t.d || ""}: המתקשר שאל: ${t.q} | ענית: ${t.a}`);
  return `\n\nשיחות קודמות עם המתקשר הזה (מהישנה לחדשה):\n${lines.join("\n")}`;
}

// ---------- תאריך ושעה ----------

// היום, השעה והתאריך (לועזי ועברי) לפי שעון ישראל. בלי זה המודל מנחש איזה יום היום.
// התאריך העברי מתחלף בשקיעה, ואין לנו זמן שקיעה מדויק: בשעות שבהן השקיעה אפשרית
// (16:00 עד 21:00, קיץ וחורף) מוסרים את שני התאריכים, והמודל מסביר זאת למתקשר.
function timeText(now = new Date()) {
  const tz = "Asia/Jerusalem";
  const [y, m, d] = now.toLocaleDateString("en-CA", { timeZone: tz }).split("-").map(Number);
  const time = now.toLocaleTimeString("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit" });
  const hour = Number(time.slice(0, 2));
  const noon = (plusDays) => new Date(Date.UTC(y, m - 1, d + plusDays, 12));
  const civil = noon(0).toLocaleDateString("he-IL", { timeZone: "UTC", weekday: "long", day: "numeric", month: "long", year: "numeric" });
  const hebrew = (plusDays) => noon(plusDays).toLocaleDateString("he-IL-u-ca-hebrew", { timeZone: "UTC", day: "numeric", month: "long", year: "numeric" });

  let hebrewText;
  if (hour < 16) hebrewText = `התאריך העברי: ${hebrew(0)}.`;
  else if (hour >= 21) hebrewText = `התאריך העברי (אחרי השקיעה): ${hebrew(1)}.`;
  else hebrewText = `התאריך העברי: עד השקיעה ${hebrew(0)}, ומהשקיעה ${hebrew(1)}. אינך יודע אם השקיעה כבר עברה, ולכן אם שואלים על התאריך העברי אמור את שניהם.`;

  return `\n\nהזמן עכשיו בישראל: ${civil}, השעה ${time}. ${hebrewText}
בכל שאלה על היום, התאריך או השעה הסתמך רק על הנתונים האלה, גם אם בשיחות קודמות נאמר אחרת.`;
}

// ---------- Gemini ----------

// שולח בקשה לרשימת מודלים לפי הסדר, עד שאחד מצליח. מחזיר את התשובה כ-JSON.
async function callGemini(models, body, totalMs) {
  let lastError;
  let allBusy = true;
  const deadline = Date.now() + totalMs;
  for (const model of models) {
    const timeLeft = deadline - Date.now();
    if (timeLeft < 3000) break; // לא נשאר מספיק זמן לנסות עוד מודל
    let res;
    try {
      res = await fetch(`${GEMINI_API}models/${model}:generateContent`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-goog-api-key": GEMINI_API_KEY },
        body,
        signal: AbortSignal.timeout(Math.min(MODEL_TIMEOUT_MS, timeLeft)),
      });
    } catch (e) {
      lastError = new Error(`Gemini ${model}: ${e.name === "TimeoutError" ? "תם הזמן" : e.message}`);
      allBusy = false;
      console.warn(`מודל ${model} לא ענה בזמן, מנסה את הבא`);
      continue;
    }
    if (res.ok) {
      if (model !== models[0]) console.log(`נענה על ידי מודל חלופי: ${model}`);
      return res.json();
    }
    const errText = (await res.text()).slice(0, 300);
    lastError = new Error(`Gemini ${model} ${res.status}: ${errText}`);
    if (!RETRY_STATUSES.has(res.status)) throw lastError; // למשל מפתח שגוי - אין טעם לנסות מודל אחר
    if (res.status !== 429 && res.status !== 503) allBusy = false;
    console.warn(`מודל ${model} החזיר ${res.status}, מנסה את הבא`);
  }
  lastError = lastError || new Error("Gemini: לא נשאר זמן");
  lastError.busy = allBusy;
  throw lastError;
}

function responseText(data) {
  return data.candidates?.[0]?.content?.parts?.map((p) => p.text || "").join("").trim() || "";
}

async function askGemini(history, audio, memory) {
  const body = JSON.stringify({
    systemInstruction: { parts: [{ text: SYSTEM_PROMPT + memoryText(memory) + timeText() }] },
    contents: [
      ...history,
      {
        role: "user",
        parts: [
          { inlineData: { mimeType: "audio/wav", data: audio.toString("base64") } },
          { text: "זו ההקלטה של המתקשר. ענה לפי ההנחיות." },
        ],
      },
    ],
    generationConfig: {
      responseMimeType: "application/json",
      responseSchema: {
        type: "OBJECT",
        properties: {
          question: { type: "STRING" },
          answer: { type: "STRING" },
          end: { type: "BOOLEAN" },
          action: { type: "STRING", enum: ["none", "bus_arrivals", "route_search"] },
          stop_code: { type: "STRING" },
          line: { type: "STRING" },
          search_query: { type: "STRING" },
        },
        required: ["question", "answer", "end", "action"],
      },
    },
  });

  const data = await callGemini(GEMINI_MODELS, body, TOTAL_TIMEOUT_MS);
  const text = responseText(data);
  if (!text) {
    const reason = data.candidates?.[0]?.finishReason || data.promptFeedback?.blockReason;
    if (reason) return { question: "?", answer: "סליחה, על זה אני לא יכול לענות. אפשר לשאול משהו אחר", end: false, action: "none" };
    throw new Error("Gemini החזיר תשובה ריקה");
  }
  const p = JSON.parse(text);
  return {
    question: (p.question || "").trim(),
    answer: (p.answer || "").trim(),
    end: p.end === true,
    action: p.action || "none",
    stop_code: (p.stop_code || "").replace(/\D/g, ""),
    line: (p.line || "").trim(),
    search_query: (p.search_query || "").trim(),
  };
}

// תכנון מסלול: שאלה למודל עם חיפוש בגוגל
async function searchRoute(query, msLeft) {
  const body = JSON.stringify({
    systemInstruction: { parts: [{ text: SEARCH_PROMPT + timeText() }] },
    contents: [{ role: "user", parts: [{ text: query }] }],
    tools: [{ google_search: {} }],
  });
  const data = await callGemini(SEARCH_MODELS, body, msLeft);
  return responseText(data);
}

// ---------- זמני הגעה בזמן אמת ----------

function minutesUntil(eta) {
  const t = new Date(String(eta).replace(" ", "T")).getTime();
  return Math.round((t - Date.now()) / 60000);
}

async function busArrivals(stopCode, line) {
  const res = await fetch(`${BUS_API}${stopCode}`, {
    headers: { Accept: "application/json" },
    signal: AbortSignal.timeout(8000),
  });
  const data = await res.json();
  if (data.errors?.length) return `לא מצאתי תחנה מספר ${stopCode}, כדאי לבדוק את המספר על השלט בתחנה`;

  // שמות תחנות כמו "ת.מרכזית תל אביב/הורדה" - מתאימים להקראה
  const place = (s) => (s || "").replace(/ת\.\s*מרכזית/g, "תחנה מרכזית").replace(/\s*\/\s*/g, ", ");
  const stopName = place(data.stop_info?.name?.HE);
  const city = data.stop_info?.address?.city_multilingual?.HE || "";
  let visits = (data.visits?.[stopCode] || [])
    .map((v) => ({
      line: v.line_name,
      to: place(v.static_info?.route?.destination?.name?.HE),
      min: minutesUntil(v.eta),
    }))
    .filter((v) => v.min >= 0);
  if (line) visits = visits.filter((v) => v.line === line);
  // הסרת כפילויות (אותו קו באותו זמן מופיע לפעמים פעמיים)
  const seen = new Set();
  visits = visits.filter((v) => {
    const k = `${v.line}|${v.min}`;
    return seen.has(k) ? false : seen.add(k);
  });
  visits.sort((a, b) => a.min - b.min);

  const where = `בתחנה ${stopName}${city ? ` ב${city}` : ""}`;
  if (!visits.length) {
    return line
      ? `${where}, קו ${line} לא צפוי להגיע בחצי השעה הקרובה`
      : `${where}, לא צפויים אוטובוסים בחצי השעה הקרובה`;
  }
  const parts = visits.slice(0, 5).map((v) => {
    const when = v.min === 0 ? "מגיע עכשיו" : v.min === 1 ? "בעוד דקה" : `בעוד ${v.min} דקות`;
    return `קו ${v.line}${v.to ? ` לכיוון ${v.to}` : ""}, ${when}`;
  });
  return `${where}: ${parts.join(". ")}`;
}

// ---------- טיפול בשיחה ----------

async function handle(params) {
  const callId = params.ApiCallId || "unknown";

  if (params.hangup === "yes") {
    calls.delete(callId);
    return "noop=hangup";
  }

  let call = calls.get(callId);
  if (!call) {
    const phone = MEMORY_ENABLED ? cleanPhone(params.ApiPhone) : "";
    call = { history: [], turn: 0, pendingPath: null, lastSeen: Date.now(), phone, memory: [] };
    calls.set(callId, call);
    if (phone) call.memory = await loadMemory(phone);
    return askToRecord(call, callId, call.memory.length ? GREETING_BACK : GREETING);
  }
  call.lastSeen = Date.now();

  const path = call.pendingPath;
  if (!path) return askToRecord(call, callId, GREETING);

  const started = Date.now();
  let result;
  try {
    const audio = await downloadRecording(path);
    deleteRecording(path);
    result = await askGemini(call.history, audio, call.memory);
  } catch (err) {
    console.error(`[${callId}] שגיאה:`, err.message);
    return askToRecord(call, callId, err.busy ? BUSY_TEXT : ERROR_TEXT);
  }

  if (!result.question || (!result.answer && result.action === "none")) {
    return askToRecord(call, callId, RETRY_PROMPT);
  }
  console.log(`[${callId}] שאל: ${result.question}`);

  // תחבורה ציבורית
  let answer = result.answer;
  try {
    if (result.action === "bus_arrivals" && result.stop_code) {
      console.log(`[${callId}] זמני הגעה: תחנה ${result.stop_code}${result.line ? ` קו ${result.line}` : ""}`);
      answer = await busArrivals(result.stop_code, result.line);
    } else if (result.action === "route_search") {
      // לא מקריאים את result.answer: הוא נכתב לפני החיפוש ועלול להיות ניחוש
      const query = result.search_query || result.question;
      console.log(`[${callId}] חיפוש מסלול: ${query}`);
      const msLeft = REPLY_DEADLINE_MS - (Date.now() - started);
      answer = (await searchRoute(query, msLeft)) || ROUTE_FAILED_TEXT;
    }
  } catch (err) {
    console.error(`[${callId}] שגיאה בתחבורה ציבורית:`, err.message);
    answer = result.action === "bus_arrivals"
      ? "סליחה, לא הצלחתי לקבל כרגע את זמני ההגעה, נסו שוב בעוד רגע"
      : ROUTE_FAILED_TEXT;
  }
  if (!answer) return askToRecord(call, callId, RETRY_PROMPT);
  console.log(`[${callId}] ענה: ${answer}`);

  // ההיסטוריה נשמרת כטקסט (לא כהקלטות), כדי שהבקשות יישארו קטנות
  call.history.push(
    { role: "user", parts: [{ text: result.question }] },
    { role: "model", parts: [{ text: JSON.stringify({ question: result.question, answer, end: result.end, action: "none" }) }] },
  );
  if (call.history.length > MAX_TURNS * 2) {
    call.history.splice(0, call.history.length - MAX_TURNS * 2);
  }

  // זיכרון בין שיחות
  if (call.phone) {
    const d = new Date().toLocaleDateString("he-IL", { timeZone: "Asia/Jerusalem" });
    call.memory.push({ d, q: result.question, a: answer.slice(0, 400) });
    call.memory = call.memory.slice(-MEMORY_TURNS);
    saveMemory(call.phone, call.memory);
  }

  // המתקשר ביקש לסיים: מקריאים ברכת פרידה ומנתקים
  if (result.end) {
    calls.delete(callId);
    return `id_list_message=t-${toTts(answer)}&go_to_folder=hangup`;
  }

  return askToRecord(call, callId, `${answer}, ${NEXT_PROMPT}`);
}

function readParams(req) {
  return new Promise((resolve) => {
    const url = new URL(req.url, "http://localhost");
    const params = Object.fromEntries(url.searchParams);
    if (req.method !== "POST") return resolve(params);
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      for (const [k, v] of new URLSearchParams(body)) params[k] = v;
      resolve(params);
    });
  });
}

const server = http.createServer(async (req, res) => {
  const path = new URL(req.url, "http://localhost").pathname;
  if (path === "/health") {
    res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
    return res.end("ok");
  }
  if (path !== "/yemot") {
    res.writeHead(404);
    return res.end();
  }
  const params = await readParams(req);
  if (SECRET && params.key !== SECRET) {
    res.writeHead(403);
    return res.end();
  }
  let reply;
  try {
    reply = await handle(params);
  } catch (err) {
    console.error("שגיאה לא צפויה:", err);
    reply = `id_list_message=t-${toTts(ERROR_TEXT)}`;
  }
  res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
  res.end(reply);
});

if (!GEMINI_API_KEY) console.warn("אזהרה: GEMINI_API_KEY לא מוגדר");
if (!YEMOT_TOKEN) console.warn("אזהרה: YEMOT_TOKEN לא מוגדר");

server.listen(PORT, () => {
  console.log(`קו הבינה (Gemini) פועל על פורט ${PORT}, כתובת: /yemot`);
});

// שמירה על השרת ער: בחבילה החינמית של Render השרת נרדם אחרי 15 דקות בלי פניות,
// וההתעוררות לוקחת עד דקה - ימות המשיח עלול לוותר ולהשמיע "אין מענה משרת API".
// Render מגדיר את RENDER_EXTERNAL_URL אוטומטית. אפשר לבטל עם KEEP_AWAKE=no
const SELF_URL = process.env.RENDER_EXTERNAL_URL;
if (SELF_URL && process.env.KEEP_AWAKE !== "no") {
  setInterval(() => {
    fetch(`${SELF_URL}/health`).catch(() => {});
  }, 10 * 60 * 1000);
  console.log("שמירה על השרת ער: פעילה");
}
