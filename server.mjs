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
// בלי ספריות חיצוניות: צריך רק Node.js בגרסה 18 ומעלה.

import http from "node:http";

const PORT = process.env.PORT || 3000;
const GEMINI_API_KEY = process.env.GEMINI_API_KEY || "";
const GEMINI_MODEL = process.env.GEMINI_MODEL || "gemini-3.6-flash"; // הכי מהיר בבדיקות (כ-3 שניות)
// מודלים חלופיים: אם המודל הראשי עמוס (503) או לא זמין, מנסים את הבא ברשימה
const GEMINI_FALLBACKS = (process.env.GEMINI_FALLBACK_MODELS ||
  "gemini-3.5-flash-lite,gemini-3.8-flash,gemini-3.1-flash-lite")
  .split(",").map((m) => m.trim()).filter(Boolean);
const GEMINI_MODELS = [GEMINI_MODEL, ...GEMINI_FALLBACKS.filter((m) => m !== GEMINI_MODEL)];
// שגיאות שבהן כדאי לנסות מודל אחר: עומס, מגבלת שימוש, מודל לא קיים, תקלה בשרת
const RETRY_STATUSES = new Set([404, 429, 500, 503]);
const YEMOT_TOKEN = process.env.YEMOT_TOKEN || ""; // מפתח API מממשק חומת האש של ימות המשיח
const REC_FOLDER = process.env.REC_FOLDER || "/99"; // תיקייה במערכת לשמירת ההקלטות הזמניות
const SECRET = process.env.LINE_SECRET || ""; // אם מוגדר, ימות המשיח צריך לשלוח key=...

// כתובות השירותים. אפשר לשנות לצורך בדיקות בלבד.
const YEMOT_API = process.env.YEMOT_API_URL || "https://www.call2all.co.il/ym/api/";
const GEMINI_API = process.env.GEMINI_API_URL || "https://generativelanguage.googleapis.com/v1beta/";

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
החזר JSON עם השדות: question - מה המתקשר אמר, כטקסט; answer - התשובה שלך; end - האם לסיים את השיחה.`;

const GREETING = "שלום וברוכים הבאים לקו הבינה, אחרי הצליל אמרו את שאלתכם, ובסיום הקישו סולמית, לסיום השיחה אמרו להתראות";
const NEXT_PROMPT = "שאלה נוספת, אחרי הצליל";
const RETRY_PROMPT = "לא שמעתי טוב, נא לומר שוב את השאלה אחרי הצליל, ובסיום הקישו סולמית";
const ERROR_TEXT = "סליחה, הייתה תקלה זמנית, נסו שוב אחרי הצליל";
const BUSY_TEXT = "סליחה, הקו עמוס כרגע, נסו שוב בעוד כמה דקות";
const MAX_ANSWER_CHARS = 1500; // הגבלת אורך התשובה המוקראת
const MODEL_TIMEOUT_MS = 12000; // זמן מקסימלי לכל מודל
const TOTAL_TIMEOUT_MS = 28000; // זמן מקסימלי לכל הניסיונות יחד, כדי שימות המשיח לא יוותר על השרת

const calls = new Map(); // ApiCallId -> { history, turn, pendingPath, lastSeen }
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
    .replace(/[*_#`>\[\]()"]/g, " ")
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

async function downloadRecording(path) {
  const url = `${YEMOT_API}DownloadFile?token=${encodeURIComponent(YEMOT_TOKEN)}&path=${encodeURIComponent("ivr2:" + path)}`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`הורדת ההקלטה נכשלה: ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

// מחיקת ההקלטה מהמערכת אחרי השימוש (לא קריטי אם נכשל)
function deleteRecording(path) {
  const url = `${YEMOT_API}FileAction?token=${encodeURIComponent(YEMOT_TOKEN)}&action=delete&what0=${encodeURIComponent("ivr2:" + path)}`;
  fetch(url).catch((e) => console.error("מחיקת הקלטה נכשלה:", e.message));
}

async function askGemini(history, audio) {
  const contents = [
    ...history,
    {
      role: "user",
      parts: [
        { inlineData: { mimeType: "audio/wav", data: audio.toString("base64") } },
        { text: "זו ההקלטה של המתקשר. ענה לפי ההנחיות." },
      ],
    },
  ];
  const body = JSON.stringify({
    systemInstruction: { parts: [{ text: SYSTEM_PROMPT }] },
    contents,
    generationConfig: {
      responseMimeType: "application/json",
      responseSchema: {
        type: "OBJECT",
        properties: {
          question: { type: "STRING" },
          answer: { type: "STRING" },
          end: { type: "BOOLEAN" },
        },
        required: ["question", "answer", "end"],
      },
    },
  });

  let data;
  let lastError;
  let allBusy = true;
  const deadline = Date.now() + TOTAL_TIMEOUT_MS;
  for (const model of GEMINI_MODELS) {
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
      // תם הזמן או בעיית רשת - עוברים למודל הבא
      lastError = new Error(`Gemini ${model}: ${e.name === "TimeoutError" ? "תם הזמן" : e.message}`);
      allBusy = false;
      console.warn(`מודל ${model} לא ענה בזמן, מנסה את הבא`);
      continue;
    }
    if (res.ok) {
      data = await res.json();
      if (model !== GEMINI_MODEL) console.log(`נענה על ידי מודל חלופי: ${model}`);
      break;
    }
    const errText = (await res.text()).slice(0, 300);
    lastError = new Error(`Gemini ${model} ${res.status}: ${errText}`);
    if (!RETRY_STATUSES.has(res.status)) throw lastError; // למשל מפתח שגוי - אין טעם לנסות מודל אחר
    if (res.status !== 429 && res.status !== 503) allBusy = false;
    console.warn(`מודל ${model} החזיר ${res.status}, מנסה את הבא`);
  }
  if (!data) {
    lastError.busy = allBusy; // כל המודלים עמוסים או במגבלת שימוש
    throw lastError;
  }
  const text = data.candidates?.[0]?.content?.parts?.map((p) => p.text || "").join("") || "";
  if (!text) {
    const reason = data.candidates?.[0]?.finishReason || data.promptFeedback?.blockReason;
    if (reason) return { question: "?", answer: "סליחה, על זה אני לא יכול לענות. אפשר לשאול משהו אחר" };
    throw new Error("Gemini החזיר תשובה ריקה");
  }
  const parsed = JSON.parse(text);
  return {
    question: (parsed.question || "").trim(),
    answer: (parsed.answer || "").trim(),
    end: parsed.end === true,
  };
}

async function handle(params) {
  const callId = params.ApiCallId || "unknown";

  if (params.hangup === "yes") {
    calls.delete(callId);
    return "noop=hangup";
  }

  let call = calls.get(callId);
  if (!call) {
    call = { history: [], turn: 0, pendingPath: null, lastSeen: Date.now() };
    calls.set(callId, call);
    return askToRecord(call, callId, GREETING);
  }
  call.lastSeen = Date.now();

  const path = call.pendingPath;
  if (!path) return askToRecord(call, callId, GREETING);

  let result;
  try {
    const audio = await downloadRecording(path);
    deleteRecording(path);
    result = await askGemini(call.history, audio);
  } catch (err) {
    console.error(`[${callId}] שגיאה:`, err.message);
    return askToRecord(call, callId, err.busy ? BUSY_TEXT : ERROR_TEXT);
  }

  if (!result.question || !result.answer) return askToRecord(call, callId, RETRY_PROMPT);

  console.log(`[${callId}] ${params.ApiPhone || ""} שאל: ${result.question}`);
  console.log(`[${callId}] ענה: ${result.answer}`);

  // ההיסטוריה נשמרת כטקסט (לא כהקלטות), כדי שהבקשות יישארו קטנות
  call.history.push(
    { role: "user", parts: [{ text: result.question }] },
    { role: "model", parts: [{ text: JSON.stringify(result) }] },
  );
  if (call.history.length > MAX_TURNS * 2) {
    call.history.splice(0, call.history.length - MAX_TURNS * 2);
  }

  // המתקשר ביקש לסיים: מקריאים ברכת פרידה ומנתקים
  if (result.end) {
    calls.delete(callId);
    return `id_list_message=t-${toTts(result.answer)}&go_to_folder=hangup`;
  }

  return askToRecord(call, callId, `${result.answer}, ${NEXT_PROMPT}`);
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
  const reply = await handle(params);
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
