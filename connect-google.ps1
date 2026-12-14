# מחבר את קו הבינה למייל ולדרייב שלך, פעם אחת, מהמחשב שלך.
#
# לפני כן, במסוף של גוגל (console.cloud.google.com): מפעילים את Gmail API ואת Google Drive API,
# ויוצרים OAuth client מסוג Desktop app. מקבלים שם מזהה (Client ID) וסוד (Client secret).
#
# הפעלה:  powershell -ExecutionPolicy Bypass -File connect-google.ps1
# נפתח דף בדפדפן. מדביקים בו את המזהה והסוד, מאשרים בגוגל, ולוחצים "העתקת המפתח".
# את המפתח מדביקים ב-Render תחת Environment, בשם GOOGLE_KEY.
#
# הדף זמין רק במחשב הזה (127.0.0.1). המפתח לא נכתב לקובץ ולא מוצג על המסך, רק עובר ללוח ההעתקה.
# מי שיש לו את המפתח יכול לקרוא את המייל והדרייב שלך, לכן לא שולחים אותו לאף אחד.
# לניתוק: myaccount.google.com/connections, בוחרים את קו הבינה ומסירים את הגישה.

param([int]$Port = 0, [switch]$NoBrowser)

$ErrorActionPreference = 'Stop'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
Add-Type -AssemblyName System.Web

$AuthUrl = 'https://accounts.google.com/o/oauth2/v2/auth'
$TokenUrl = 'https://oauth2.googleapis.com/token'
$GmailUrl = 'https://gmail.googleapis.com/gmail/v1/users/me/labels/INBOX'
$DriveUrl = 'https://www.googleapis.com/drive/v3/files?pageSize=1&fields=files(id)'

# קריאה, סימון כנקרא ושליחה של מיילים; קריאה של קבצים; ויצירת מסמך זמני להקראת PDF ו-Word
$Scopes = 'https://www.googleapis.com/auth/gmail.modify', 'https://www.googleapis.com/auth/drive.readonly', 'https://www.googleapis.com/auth/drive.file'

function New-Random {
  $bytes = New-Object byte[] 32
  $random = [Security.Cryptography.RandomNumberGenerator]::Create()
  $random.GetBytes($bytes)
  $random.Dispose()
  [Convert]::ToBase64String($bytes).TrimEnd('=').Replace('+', '-').Replace('/', '_')
}

function Get-Challenge([string]$verifier) {
  $sha = [Security.Cryptography.SHA256]::Create()
  $hash = $sha.ComputeHash([Text.Encoding]::ASCII.GetBytes($verifier))
  $sha.Dispose()
  [Convert]::ToBase64String($hash).TrimEnd('=').Replace('+', '-').Replace('/', '_')
}

function Get-Page([string]$title, [string]$body) {
  @"
<!doctype html><html lang="he" dir="rtl"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>$title</title>
<style>body{font:17px/1.6 "Segoe UI",Arial,sans-serif;max-width:34em;margin:3em auto;padding:0 1.2em;color:#1d2733;background:#f6f8fa}
h1{font-size:1.5em}label{display:block;margin:1.1em 0 .3em;font-weight:600}input{width:100%;box-sizing:border-box;padding:.6em;font:15px Consolas,monospace;direction:ltr;border:1px solid #9aa7b4;border-radius:6px}
button{margin-top:1.3em;padding:.6em 1.4em;font:inherit;font-weight:600;color:#fff;background:#1a5fb4;border:0;border-radius:6px;cursor:pointer}code{direction:ltr;unicode-bidi:isolate;background:#e4e9ee;padding:.1em .35em;border-radius:4px}
.bad{color:#a51d2d;font-weight:600}.good{color:#1c6b36;font-weight:600}</style>
<h1>$title</h1>$body</html>
"@
}

function Get-StartPage([string]$problem) {
  $note = if ($problem) { "<p class=bad>$problem</p>" } else { '' }
  Get-Page 'חיבור קו הבינה לגוגל' @"
$note<p>מהחלון שנפתח במסוף של גוגל אחרי יצירת ה-OAuth client, מעתיקים לכאן את שני הערכים. הם נשארים במחשב הזה.</p>
<form method=post action=/start autocomplete=off>
<label for=id>Client ID</label><input id=id name=id required spellcheck=false>
<label for=secret>Client secret</label><input id=secret name=secret type=password required autocomplete=new-password>
<button>המשך לאישור בגוגל</button></form>
<p>בדף של גוגל: בוחרים את החשבון, ואם מופיעה אזהרה שהאפליקציה לא אומתה, לוחצים "מתקדם" ואז על המעבר לקו הבינה. זו האפליקציה שלך. אחר כך <b>מסמנים את כל ההרשאות</b> וממשיכים.</p>
"@
}

function Get-DonePage([bool]$copied) {
  $note = if ($copied) { '<p class=good>המפתח הועתק. עכשיו מדביקים אותו ב-Render.</p>' } else { '<p class=good>גוגל אישר, והגישה למייל ולדרייב נבדקה ועובדת.</p>' }
  Get-Page 'החיבור מוכן' @"
$note<form method=post action=/copy><button>העתקת המפתח</button></form>
<p>ב-<a href="https://dashboard.render.com" target=_blank rel=noreferrer>Render</a> נכנסים לשירות kav-bina, ל-Environment, לוחצים Edit ומוסיפים:</p>
<ol><li><code>GOOGLE_KEY</code> - מדביקים את המפתח</li><li><code>MAIL_PIN</code> - קוד של 6 עד 10 ספרות, שרק אתה יודע</li><li><code>MAIL_PHONES</code> - הטלפון שממנו אתה מתקשר לקו</li></ol>
<p>שומרים ולוחצים Save and deploy. המפתח נותן גישה למייל ולדרייב שלך, לכן לא שולחים אותו לאף אחד.</p>
<form method=post action=/finish><button>סיימתי, לסגור</button></form>
"@
}

function Get-ErrorBody($failure) {
  if ($failure.ErrorDetails.Message) { return $failure.ErrorDetails.Message }
  $response = $failure.Exception.Response
  if (-not $response) { return $failure.Exception.Message }
  try { (New-Object IO.StreamReader $response.GetResponseStream()).ReadToEnd() } catch { $failure.Exception.Message }
}

# מחליף את הקוד שגוגל שלח בהרשאה קבועה, ובודק שהיא באמת עובדת. מחזיר תיאור של הבעיה, או כלום
function Complete-Login([string]$code) {
  try {
    $reply = Invoke-RestMethod -Method Post -Uri $TokenUrl -Body @{
      code = $code; client_id = $script:clientId; client_secret = $script:clientSecret
      redirect_uri = $script:redirect; code_verifier = $script:verifier; grant_type = 'authorization_code'
    }
  } catch {
    $body = Get-ErrorBody $_
    if ($body -match 'invalid_client') { return 'גוגל לא מכיר את המזהה או את הסוד. צריך להעתיק אותם שוב.' }
    return 'גוגל לא השלים את החיבור. אפשר לנסות שוב.'
  }
  $granted = "$($reply.scope)" -split ' '
  if (@($Scopes | Where-Object { $granted -notcontains $_ }).Count) { return 'לא סומנו כל ההרשאות. צריך להתחיל שוב, ובדף של גוגל לסמן את כולן.' }
  if (-not $reply.refresh_token) { return 'גוגל לא נתן הרשאה קבועה. אפשר לנסות שוב.' }
  foreach ($check in @(@('Gmail API', $GmailUrl), @('Google Drive API', $DriveUrl))) {
    try {
      $null = Invoke-RestMethod -Uri $check[1] -Headers @{ Authorization = "Bearer $($reply.access_token)" }
    } catch {
      if ((Get-ErrorBody $_) -match 'accessNotConfigured|SERVICE_DISABLED') { return "במסוף של גוגל צריך להפעיל את $($check[0]), לחכות כמה דקות ולנסות שוב." }
      return "הגישה דרך $($check[0]) לא עבדה. אפשר לנסות שוב בעוד כמה דקות."
    }
  }
  $script:key = "$($script:clientId)|$($script:clientSecret)|$($reply.refresh_token)"
}

function Read-Request($stream) {
  $stream.ReadTimeout = 2000 # הדפדפן פותח לפעמים חיבור בלי לשלוח בו כלום
  $buffer = New-Object byte[] 8192
  $text = ''
  while ($text.Length -lt 60000) {
    $count = $stream.Read($buffer, 0, $buffer.Length)
    if (-not $count) { return }
    $text += [Text.Encoding]::ASCII.GetString($buffer, 0, $count)
    $end = $text.IndexOf("`r`n`r`n")
    if ($end -lt 0) { continue }
    $head = $text.Substring(0, $end)
    $length = if ($head -match '(?im)^Content-Length:\s*(\d+)') { [int]$Matches[1] } else { 0 }
    if ($text.Length -lt $end + 4 + $length) { continue }
    $site = if ($head -match '(?im)^Host:\s*(\S+)') { $Matches[1] } else { '' }
    $origin = if ($head -match '(?im)^Origin:\s*(\S+)') { $Matches[1] } else { '' }
    $method, $target, $null = ($head -split "`r`n")[0] -split ' '
    return @{
      Method = $method
      Url = New-Object Uri "http://$address$target"
      Host = $site
      Origin = $origin
      Form = [Web.HttpUtility]::ParseQueryString($text.Substring($end + 4, $length))
    }
  }
}

function Send-Reply($stream, [string]$status, [string]$html, [string]$location) {
  $body = [Text.Encoding]::UTF8.GetBytes($html)
  $head = "HTTP/1.1 $status`r`nContent-Type: text/html; charset=utf-8`r`nContent-Length: $($body.Length)`r`nCache-Control: no-store`r`nX-Frame-Options: DENY`r`nConnection: close`r`n"
  if ($location) { $head += "Location: $location`r`n" }
  $bytes = [Text.Encoding]::ASCII.GetBytes("$head`r`n")
  $stream.Write($bytes, 0, $bytes.Length)
  $stream.Write($body, 0, $body.Length)
}

function Invoke-Page($stream, $request) {
  $path = $request.Url.AbsolutePath
  # רק הדף עצמו יכול לשלוח לכאן, לא אתר אחר שפתוח בדפדפן
  if ($request.Host -ne $address -or ($request.Method -eq 'POST' -and $request.Origin -ne "http://$address")) { return Send-Reply $stream '403 Forbidden' '' }
  if ($request.Method -eq 'POST' -and $path -eq '/start') {
    $script:clientId = "$($request.Form['id'])".Trim()
    $script:clientSecret = "$($request.Form['secret'])".Trim()
    if ($clientId -notmatch '^[\w.-]+\.apps\.googleusercontent\.com$') { return Send-Reply $stream '200 OK' (Get-StartPage 'המזהה (Client ID) צריך להסתיים ב-<code>.apps.googleusercontent.com</code>') }
    if ($clientSecret -notmatch '^[\w-]+$') { return Send-Reply $stream '200 OK' (Get-StartPage 'הסוד (Client secret) לא הועתק במלואו.') }
    $script:verifier = New-Random
    $script:state = New-Random
    $query = [ordered]@{
      client_id = $clientId; redirect_uri = $redirect; response_type = 'code'; scope = $Scopes -join ' '; access_type = 'offline'
      prompt = 'consent'; state = $state; code_challenge = Get-Challenge $verifier; code_challenge_method = 'S256'; hl = 'iw'
    }
    $pairs = $query.GetEnumerator() | ForEach-Object { "$($_.Key)=$([Uri]::EscapeDataString($_.Value))" }
    return Send-Reply $stream '303 See Other' '' "$AuthUrl`?$($pairs -join '&')"
  }
  if ($path -eq '/done') {
    $answer = [Web.HttpUtility]::ParseQueryString($request.Url.Query)
    if (-not $script:state -or $answer['state'] -cne $script:state) { return Send-Reply $stream '303 See Other' '' '/' }
    $script:state = '' # כל אישור משמש פעם אחת
    $problem = if ($answer['code']) { Complete-Login $answer['code'] } else { 'הגישה לא אושרה בדף של גוגל. אפשר לנסות שוב.' }
    if ($problem) { return Send-Reply $stream '200 OK' (Get-StartPage $problem) }
    return Send-Reply $stream '303 See Other' '' '/' # כדי שהקוד לא יישאר בשורת הכתובת
  }
  if ($request.Method -eq 'POST' -and $path -eq '/copy' -and $script:key) {
    Set-Clipboard -Value $script:key
    return Send-Reply $stream '200 OK' (Get-DonePage $true)
  }
  if ($request.Method -eq 'POST' -and $path -eq '/finish') {
    $script:finished = $true
    return Send-Reply $stream '200 OK' (Get-Page 'סגור' '<p>אפשר לסגור את הדף.</p>')
  }
  if ($path -ne '/') { return Send-Reply $stream '404 Not Found' '' }
  Send-Reply $stream '200 OK' $(if ($script:key) { Get-DonePage $false } else { Get-StartPage '' })
}

$listener = New-Object Net.Sockets.TcpListener ([Net.IPAddress]::Loopback, $Port)
$listener.Start()
$address = "127.0.0.1:$($listener.LocalEndpoint.Port)"
$redirect = "http://$address/done"
$clientId = $clientSecret = $verifier = $state = $key = ''
$finished = $false
$closeAt = (Get-Date).AddHours(2)
Write-Host "http://$address/"
if (-not $NoBrowser) { Start-Process "http://$address/" }

try {
  while (-not $finished -and (Get-Date) -lt $closeAt) {
    if (-not $listener.Pending()) { Start-Sleep -Milliseconds 50; continue }
    $client = $listener.AcceptTcpClient()
    try {
      $stream = $client.GetStream()
      $request = Read-Request $stream
      if ($request) { Invoke-Page $stream $request }
    } catch [IO.IOException] {
      # הדפדפן סגר את החיבור, או לא שלח בו כלום
    } finally {
      $client.Close()
    }
  }
} finally {
  $listener.Stop()
}
Write-Host 'closed'
