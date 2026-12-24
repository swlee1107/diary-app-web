/**
 * Korean/English UI strings (mirroring the desktop app's src/i18n.py): the
 * Korean strings are the source keys; t() maps them to English. English is
 * the default display language for the public page — Korean is an explicit
 * choice persisted in localStorage.
 */

export type Lang = "ko" | "en";

const EN: Record<string, string> = {
  "일기": "Diary",
  "캡슐": "Capsules",
  "설정": "Settings",
  "저장됨": "Saved",
  "저장": "Save",
  "저장 중…": "Saving…",
  "삭제": "Delete",
  "복원": "Restore",
  "휴지통": "Trash",
  "휴지통 비우기": "Empty trash",
  "오늘": "Today",
  "어제": "Yesterday",
  "내일": "Tomorrow",
  "이전 날짜": "Previous day",
  "다음 날짜": "Next day",
  "날짜 선택": "Pick a date",
  "내용을 입력하세요…": "Write your entry…",
  "기분": "Mood",
  "기분을 선택하세요": "Pick a mood",
  "태그": "Tags",
  "태그 입력 (#daily #study)": "Tags (#daily #study)",
  "이 날짜의 일기가 없습니다. 오늘 하루를 기록해 보세요.": "No entry for this date. Write about your day.",
  "타임 캡슐": "Time capsules",
  "새 캡슐": "New capsule",
  "미래의 나에게 편지를 쓰세요": "Write a letter to your future self",
  "제목": "Title",
  "제목 (선택)": "Title (optional)",
  "내용": "Content",
  "열람 날짜": "Open on",
  "봉인하기": "Seal it",
  "봉인됨": "Sealed",
  "열기": "Open",
  "열람함": "Opened",
  "캡슐을 삭제합니다. 되돌릴 수 없습니다.": "Delete this capsule? This cannot be undone.",
  "아직 열 수 없습니다": "Still sealed",
  "까지 잠겨 있습니다": "unlocks on",
  "언어": "Language",
  "한국어": "Korean",
  "English": "English",
  "일기 동기화": "Diary sync",
  "지금 동기화": "Sync now",
  "마지막 동기화": "Last sync",
  "동기화 안 됨": "Never synced",
  "동기화 중…": "Syncing…",
  "동기화 완료": "Sync complete",
  "동기화 실패": "Sync failed",
  "기기 이름": "Device name",
  "이 기기 ID": "This device ID",
  "Google Drive 동기화": "Google Drive sync",
  "Google 계정으로 로그인": "Sign in with Google",
  "로그아웃": "Sign out",
  "로그인됨": "Signed in",
  "클라이언트 ID": "Client ID",
  "클라이언트 ID를 입력하세요 (Google Cloud OAuth 웹 클라이언트)": "Paste your client ID (Google Cloud OAuth web client)",
  "클라이언트 ID가 필요합니다": "A client ID is required",
  "Google Drive에 연결되지 않았습니다": "Not connected to Google Drive",
  "연결 중…": "Connecting…",
  "동기화 상태": "Sync status",
  "충돌 보관": "Preserved conflicts",
  "동기화 안내": "How sync works",
  "각 기기는 자기 스냅샷을 Drive appDataFolder에 올리고, 서로의 스냅샷을 병합합니다. 데이터는 여러분의 Google 계정에만 저장됩니다": "Each device uploads its own snapshot to your Drive appDataFolder and merges the others'. Data stays in your Google account only",
  "구글 연결이 해제되었습니다": "Signed out of Google",
  "연결됨": "Connected",
  "앱 정보": "About",
  "버전": "Version",
  "일기 데이터는 이 브라우저와 내 Google Drive에만 저장됩니다": "Diary data lives only in this browser and your own Google Drive",
  "확인": "OK",
  "취소": "Cancel",
  "필수 입력을 채워 주세요": "Please fill the required fields",
  "저장되지 않은 변경 사항이 사라질 수 있습니다": "Unsaved changes may be lost",
  "일기를 삭제합니다. 되돌릴 수 없습니다.": "Delete this entry? This cannot be undone.",
  "휴지통이 비어 있습니다": "Trash is empty",
  "복구됨": "Restored",
  "영구 삭제": "Delete permanently",
  "동기화: 휴대폰 QR": "Sync: phone QR",
  "데스크톱 앱에서 표시된 QR 코드를 스캔하세요": "Scan the QR code shown in the desktop app",
  "캡슐 제목을 입력하세요": "Name your capsule",
  "편지 내용을 입력하세요": "Write your letter",
  "열람 날짜를 선택하세요": "Choose the open date",
  "첫 일기": "First entry",

  // Sync engine status messages (lib/sync.ts)
  "클라우드 스냅샷 목록 가져오는 중…": "Fetching cloud snapshots…",
  "{did} 기기 스냅샷 병합 중…": "Merging snapshot from device {did}…",
  "변경 사항 클라우드에 올리는 중…": "Uploading changes to the cloud…",
  "신규 {n}편": "{n} new",
  "수정 {n}편": "{n} updated",
  "삭제 {n}편": "{n} deleted",
  "캡슐 {n}개": "{n} capsules",
  "캡슐 열람 {n}개": "{n} capsules opened",
  "캡슐 삭제 {n}개": "{n} capsules deleted",
  "변경 사항 없음": "No changes",
  "(오류 {n}건)": "({n} errors)",

  // Snapshot validation errors (lib/merge.ts)
  "스냅샷의 {label} 필드는 배열이어야 합니다": "Snapshot field {label} must be an array",
  "스냅샷의 {label} 항목 형식이 올바르지 않습니다": "Snapshot item {label} has an invalid type",
  "스냅샷의 {label} 항목에 {key}가 없습니다": "Snapshot item {label} is missing {key}",
  "스냅샷의 {label} 필드는 객체여야 합니다": "Snapshot field {label} must be an object",
  "스냅샷 형식이 올바르지 않습니다 (객체가 아님)": "Malformed snapshot (not an object)",
  "지원하지 않는 스냅샷 버전입니다: {version} (이 앱은 v{max})":
    "Unsupported snapshot version: {version} (this app supports up to v{max})",
  "스냅샷에 device_id가 없습니다": "Snapshot has no device_id",

  // Auth errors (lib/auth.ts)
  "GIS 스크립트를 로드할 수 없습니다 (브라우저 아님)": "Cannot load the GIS script (not a browser)",
  "GIS 스크립트 로드 실패": "Failed to load the GIS script",
  "Google 로그인이 아직 준비되지 않았습니다": "Google sign-in is not ready yet",
  "토큰을 받지 못했습니다": "Did not receive a token",

  // Drive transport (lib/drive.ts)
  "Drive API 오류 (HTTP {status}): {detail}": "Drive API error (HTTP {status}): {detail}",
};

let lang: Lang =
  (typeof localStorage !== "undefined" && localStorage.getItem("lang") === "ko" ? "ko" : "en");

export function getLang(): Lang {
  return lang;
}

export function setLang(next: Lang): void {
  lang = next;
  if (typeof localStorage !== "undefined") {
    localStorage.setItem("lang", next);
  }
}

export function t(ko: string): string {
  if (lang === "ko") return ko;
  return EN[ko] ?? ko;
}

/** t() with {placeholder} substitution (desktop tr().format() parity). */
export function tFormat(ko: string, params: Record<string, string | number>): string {
  let text = t(ko);
  for (const [key, value] of Object.entries(params)) {
    text = text.replaceAll(`{${key}}`, String(value));
  }
  return text;
}
