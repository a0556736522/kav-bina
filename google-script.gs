// החיבור של קו הבינה למייל ולדרייב שלך. הקוד הזה רץ בתוך חשבון הגוגל שלך.
//
// התקנה (פעם אחת):
// 1. נכנסים ל-script.google.com, "פרויקט חדש", מוחקים את מה שכתוב ומדביקים את כל הקובץ הזה. שומרים.
// 2. כדי שאפשר יהיה להקריא גם קובצי PDF: ליד "שירותים" לוחצים +, בוחרים Drive API ולוחצים "הוספה".
// 3. למעלה בוחרים בפונקציה setup ולוחצים "הפעלה". גוגל יבקש אישור לגשת למייל ולדרייב.
//    ביומן שלמטה יופיע מפתח ארוך.
// 4. "פריסה" > "פריסה חדשה" > סוג: "אפליקציית אינטרנט". הפעלה בתור: אני. למי יש גישה: כולם.
//    מעתיקים את הכתובת שמסתיימת ב-/exec.
// 5. ב-Render, תחת Environment, מוסיפים:
//    GOOGLE_SCRIPT_URL = הכתובת, GOOGLE_SCRIPT_KEY = המפתח, MAIL_PIN = קוד של 6 עד 10 ספרות,
//    MAIL_PHONES = הטלפון שלך (רק ממנו אפשר להיכנס, ורק לו הקו אומר כמה מיילים חדשים יש).
//
// מי שיש לו גם את הכתובת וגם את המפתח יכול לקרוא את המייל והדרייב שלך, לכן לא שולחים אותם לאף אחד.
// לניתוק: "פריסה" > "ניהול פריסות" > העברה לארכיון. להחלפת המפתח: מפעילים את newKey ומעדכנים ב-Render.
// אחרי שינוי בקוד הזה צריך "ניהול פריסות" > עריכה > גרסה חדשה.

const MAX_FILE_BYTES = 20 * 1024 * 1024; // להשמעה ולצירוף למייל
const MAX_TEXT = 60000;

function setup() {
  const properties = PropertiesService.getScriptProperties();
  if (!properties.getProperty("KEY")) properties.setProperty("KEY", (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, ""));
  GmailApp.getInboxUnreadCount();
  DriveApp.getRootFolder();
  console.log("הכול מוכן. המפתח ל-GOOGLE_SCRIPT_KEY: " + properties.getProperty("KEY"));
}

function newKey() {
  PropertiesService.getScriptProperties().deleteProperty("KEY");
  setup();
}

// כל הפעולות שהקו יכול לבקש. אין כאן מחיקה של מיילים או קבצים
const ACTIONS = {
  count: countMail,
  list: listMail,
  read: readMail,
  contacts: listContacts,
  send: sendMail,
  files: findFiles,
  text: fileText,
  audio: fileAudio,
};

function doPost(e) {
  let reply;
  try {
    const request = JSON.parse(e.postData.contents);
    const key = PropertiesService.getScriptProperties().getProperty("KEY");
    const action = Object.keys(ACTIONS).includes(request.action) && ACTIONS[request.action];
    if (!key || request.key !== key) reply = { error: "key" };
    else if (!action) reply = { error: "action" };
    else reply = action(request);
  } catch (err) {
    console.error(err); // נראה רק לך, תחת "ביצועים"
    reply = { error: err.message === "size" ? "size" : "failed" };
  }
  return ContentService.createTextOutput(JSON.stringify(reply)).setMimeType(ContentService.MimeType.JSON);
}

// ---------- מייל ----------

function countMail() {
  return {
    unread: GmailApp.getInboxUnreadCount(),
    recent: GmailApp.search("in:inbox is:unread newer_than:1d", 0, 50).length,
  };
}

// מכל התכתבות: ההודעה האחרונה שקיבלת
function listMail() {
  const me = Session.getEffectiveUser().getEmail().toLowerCase();
  const threads = GmailApp.search("in:inbox", 0, 15);
  const list = GmailApp.getMessagesForThreads(threads).map((messages, i) => {
    const real = messages.filter((m) => !m.isDraft());
    const m = real.filter((x) => !x.getFrom().toLowerCase().includes(me)).pop() || real.pop();
    return m && {
      id: m.getId(),
      seen: !threads[i].isUnread(),
      from: m.getFrom(),
      replyTo: m.getReplyTo() || m.getFrom(),
      subject: m.getSubject(),
      date: m.getDate().toISOString(),
    };
  });
  return { unread: GmailApp.getInboxUnreadCount(), list: list.filter(Boolean) };
}

// מחזיר את כל ההודעות שלא נקראו בהתכתבות, או את ההודעה עצמה, ומסמן כנקרא
function readMail(request) {
  const message = GmailApp.getMessageById(request.id);
  const thread = message.getThread();
  const unread = thread.getMessages().filter((m) => m.isUnread() && !m.isDraft());
  const parts = (unread.length ? unread : [message]).map((m) => ({ from: m.getFrom(), text: m.getPlainBody().slice(0, MAX_TEXT) }));
  thread.markRead();
  return { parts };
}

// האנשים שהתכתבת איתם לאחרונה, מהנפוץ לנדיר.
function listContacts() {
  const me = Session.getEffectiveUser().getEmail().toLowerCase();
  const found = {};
  const add = (header, weight) => {
    for (const part of (header || "").match(/(?:"[^"]*"|[^,"])+/g) || []) {
      const address = (/<([^<>\s]+@[^<>\s]+)>/.exec(part) || /^\s*([^\s<>"]+@[^\s<>"]+)\s*$/.exec(part) || [])[1];
      if (!address || address.toLowerCase() === me || /no-?_?reply|do-?not|notification|mailer-daemon|newsletter/i.test(address)) continue;
      const entry = (found[address.toLowerCase()] = found[address.toLowerCase()] || { name: "", address, weight: 0 });
      entry.weight += weight;
      entry.name = entry.name || (part.includes("<") ? part.replace(/<.*/, "").replace(/["']/g, "").trim() : "");
    }
  };
  for (const messages of GmailApp.getMessagesForThreads(GmailApp.search("in:sent", 0, 60))) {
    for (const m of messages.slice(-2)) {
      if (m.getFrom().toLowerCase().includes(me)) add(m.getTo(), 3);
      else add(m.getFrom(), 1);
    }
  }
  for (const messages of GmailApp.getMessagesForThreads(GmailApp.search("in:inbox", 0, 60))) add(messages[messages.length - 1].getFrom(), 1);
  const contacts = Object.values(found).sort((a, b) => b.weight - a.weight).slice(0, 300).map(({ name, address }) => ({ name, address }));
  return { contacts };
}

// שולח לנמען אחד בלבד, או עונה להודעה. הקו מגיע לכאן רק אחרי שהמתקשר שמע הכול והקיש 1
function sendMail(request) {
  const options = {};
  if (request.fileId) {
    const file = DriveApp.getFileById(request.fileId);
    if (file.getSize() > MAX_FILE_BYTES) throw new Error("size");
    options.attachments = [/^application\/vnd\.google-apps\./.test(file.getMimeType()) ? file.getAs("application/pdf") : file.getBlob()];
  }
  if (request.replyId) {
    GmailApp.getMessageById(request.replyId).reply(request.body, options);
    return { sent: true };
  }
  const to = request.to === "me" ? Session.getEffectiveUser().getEmail() : request.to;
  if (!/^[^\s,;<>"]+@[^\s,;<>"]+\.[^\s,;<>"]+$/.test(to)) throw new Error("address");
  GmailApp.sendEmail(to, request.subject, request.body, options);
  return { sent: true };
}

// ---------- דרייב ----------

// עד חמישה קבצים, מהחדש לישן: לפי השם, ואם אין, לפי התוכן. בלי מילים: הקבצים מהחודש האחרון
function findFiles(request) {
  const words = (request.query || "").split(/\s+/).filter(Boolean).slice(0, 6).map((w) => w.replace(/[\\']/g, "\\$&"));
  const all = (field) => words.map((w) => `${field} contains '${w}'`).join(" and ");
  const monthAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const searches = words.length
    ? [all("title"), all("fullText"), words.length > 1 && `(${words.map((w) => `title contains '${w}'`).join(" or ")})`].filter(Boolean)
    : [`modifiedDate > '${monthAgo}'`];
  for (const search of searches) {
    const found = [];
    const files = DriveApp.searchFiles(`${search} and trashed = false and mimeType != 'application/vnd.google-apps.folder'`);
    while (files.hasNext() && found.length < 40) {
      const file = files.next();
      found.push({ id: file.getId(), name: file.getName(), type: file.getMimeType(), date: file.getLastUpdated().toISOString() });
    }
    if (found.length) return { files: found.sort((a, b) => (a.date < b.date ? 1 : -1)).slice(0, 5) };
  }
  return { files: [] };
}

function fileText(request) {
  const file = DriveApp.getFileById(request.id);
  const type = file.getMimeType();
  let text = "";
  if (type === "application/vnd.google-apps.document") {
    text = DocumentApp.openById(request.id).getBody().getText();
  } else if (type === "application/vnd.google-apps.spreadsheet") {
    text = SpreadsheetApp.openById(request.id).getSheets().slice(0, 3)
      .map((sheet) => sheet.getDataRange().getDisplayValues().slice(0, 200).map((row) => row.filter(Boolean).join(", ")).filter(Boolean).join("\n"))
      .join("\n");
  } else if (type === "application/pdf") {
    text = pdfText(file);
  } else if (type === "application/vnd.openxmlformats-officedocument.wordprocessingml.document") {
    text = wordText(file);
  } else if (/^text\//.test(type)) {
    text = file.getBlob().getDataAsString();
    if (text.includes("\ufffd")) text = file.getBlob().getDataAsString("windows-1255"); // קובץ טקסט ישן בעברית
  }
  return { text: text.slice(0, MAX_TEXT) };
}

// קובץ וורד הוא קובץ דחוס, והטקסט נמצא באחד הקבצים שבתוכו
function wordText(file) {
  const inside = Utilities.unzip(file.getBlob().setContentType("application/zip")).find((blob) => blob.getName() === "word/document.xml");
  if (!inside) return "";
  return inside.getDataAsString()
    .replace(/<w:(?:tab|br)\b[^>]*>/g, " ")
    .replace(/<\/w:p>/g, "\n")
    .replace(/<[^>]*>/g, "")
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");
}

// גוגל ממיר את ה-PDF למסמך זמני, קוראים אותו, והוא עובר מיד לאשפה. צריך את השירות Drive API (שלב 2)
function pdfText(file) {
  if (typeof Drive === "undefined") return "";
  const copy = Drive.Files.create({ name: "זמני של קו הבינה", mimeType: "application/vnd.google-apps.document" }, file.getBlob(), { ocrLanguage: "he" });
  try {
    return DocumentApp.openById(copy.id).getBody().getText();
  } finally {
    DriveApp.getFileById(copy.id).setTrashed(true);
  }
}

function fileAudio(request) {
  const file = DriveApp.getFileById(request.id);
  if (file.getSize() > MAX_FILE_BYTES) throw new Error("size");
  return { data: Utilities.base64Encode(file.getBlob().getBytes()) };
}
