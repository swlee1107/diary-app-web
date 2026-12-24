/**
 * Settings view. 3d scope: language + sync (Google OAuth client_id, sign in,
 * sync now) + device info + about.
 */
import { getClientId, setClientId } from "../config";
import { getCachedToken, signIn, signOut } from "../lib/auth";
import { getDeviceId, listConflicts } from "../lib/db";
import { DriveClient } from "../lib/drive";
import { getLang, setLang, t } from "../lib/i18n";
import { loadSyncState, reportSummary, syncOnce } from "../lib/sync";
import { APP_VERSION } from "../version";

export function renderSettings(root: HTMLElement): void {
  root.innerHTML = `
    <section class="card">
      <h2 class="card-title">${t("Google Drive 동기화")}</h2>
      <label class="sync-field">
        <span class="field-label">${t("클라이언트 ID")}</span>
        <input type="text" data-client-id autocomplete="off" spellcheck="false"
          placeholder="${t("클라이언트 ID를 입력하세요 (Google Cloud OAuth 웹 클라이언트)")}" />
      </label>
      <p class="muted sync-note">${t("동기화 안내")}: ${t("각 기기는 자기 스냅샷을 Drive appDataFolder에 올리고, 서로의 스냅샷을 병합합니다. 데이터는 여러분의 Google 계정에만 저장됩니다")}</p>
      <p class="sync-status" data-sync-status></p>
      <p class="muted" data-sync-detail></p>
      <div class="sync-actions">
        <button type="button" class="primary-btn" data-sync-login>${t("Google 계정으로 로그인")}</button>
        <button type="button" class="ghost-btn" data-sync-now hidden>${t("지금 동기화")}</button>
        <button type="button" class="ghost-btn" data-sync-logout hidden>${t("로그아웃")}</button>
      </div>
    </section>
    <section class="card">
      <h2 class="card-title">${t("언어")}</h2>
      <div class="lang-row">
        <button type="button" class="ghost-btn lang-btn" data-lang="ko">${t("한국어")}</button>
        <button type="button" class="ghost-btn lang-btn" data-lang="en">English</button>
      </div>
    </section>
    <section class="card">
      <h2 class="card-title">${t("이 기기 ID")}</h2>
      <code class="device-id" data-device-id></code>
      <p class="muted">${t("일기 데이터는 이 브라우저와 내 Google Drive에만 저장됩니다")}</p>
    </section>
    <section class="card">
      <h2 class="card-title">${t("앱 정보")}</h2>
      <p class="muted">${t("버전")}: <span data-version></span></p>
    </section>
  `;

  root.querySelector("[data-version]")!.textContent = APP_VERSION;

  void getDeviceId().then((id) => {
    root.querySelector<HTMLElement>("[data-device-id]")!.textContent = id;
  });

  // --- sync card -------------------------------------------------------------

  const clientInput = root.querySelector<HTMLInputElement>("[data-client-id]")!;
  const statusEl = root.querySelector<HTMLElement>("[data-sync-status]")!;
  const detailEl = root.querySelector<HTMLElement>("[data-sync-detail]")!;
  const loginBtn = root.querySelector<HTMLButtonElement>("[data-sync-login]")!;
  const syncBtn = root.querySelector<HTMLButtonElement>("[data-sync-now]")!;
  const logoutBtn = root.querySelector<HTMLButtonElement>("[data-sync-logout]")!;

  clientInput.value = getClientId();

  function connected(): boolean {
    return Boolean(getClientId()) && getCachedToken() !== null;
  }

  async function refreshDetail(): Promise<void> {
    if (!connected()) {
      detailEl.textContent = "";
      return;
    }
    const [state, conflicts] = await Promise.all([loadSyncState(), listConflicts()]);
    const parts: string[] = [];
    parts.push(
      `${t("마지막 동기화")}: ${state.last_sync ?? t("동기화 안 됨")}`,
    );
    if (conflicts.length > 0) {
      parts.push(`${t("충돌 보관")}: ${conflicts.length}`);
    }
    detailEl.textContent = parts.join(" · ");
  }

  function refreshUi(): void {
    const on = connected();
    loginBtn.hidden = on;
    syncBtn.hidden = !on;
    logoutBtn.hidden = !on;
    statusEl.textContent = on ? `✅ ${t("연결됨")}` : t("Google Drive에 연결되지 않았습니다");
    void refreshDetail();
  }

  clientInput.addEventListener("change", () => {
    setClientId(clientInput.value);
    refreshUi();
  });

  loginBtn.addEventListener("click", () => {
    setClientId(clientInput.value);
    const clientId = getClientId();
    if (!clientId) {
      statusEl.textContent = `⚠️ ${t("클라이언트 ID가 필요합니다")}`;
      return;
    }
    loginBtn.disabled = true;
    statusEl.textContent = `⏳ ${t("연결 중…")}`;
    void signIn(clientId, true)
      .then(() => {
        refreshUi();
      })
      .catch((exc: unknown) => {
        statusEl.textContent = `⚠️ ${t("동기화 실패")}: ${exc instanceof Error ? exc.message : String(exc)}`;
      })
      .finally(() => {
        loginBtn.disabled = false;
      });
  });

  logoutBtn.addEventListener("click", () => {
    void signOut().then(() => refreshUi());
  });

  syncBtn.addEventListener("click", () => {
    const clientId = getClientId();
    if (!clientId) {
      statusEl.textContent = `⚠️ ${t("클라이언트 ID가 필요합니다")}`;
      return;
    }
    syncBtn.disabled = true;
    statusEl.textContent = `⏳ ${t("동기화 중…")}`;
    const client = new DriveClient(() => signIn(clientId, true));
    void (async () => {
      const deviceId = await getDeviceId();
      const report = await syncOnce(client, deviceId);
      return report;
    })()
      .then(async (report) => {
        statusEl.textContent = `✅ ${t("동기화 완료")}: ${reportSummary(report)}`;
        await refreshDetail();
      })
      .catch((exc: unknown) => {
        statusEl.textContent = `⚠️ ${t("동기화 실패")}: ${exc instanceof Error ? exc.message : String(exc)}`;
      })
      .finally(() => {
        syncBtn.disabled = false;
      });
  });

  refreshUi();

  // --- language ---------------------------------------------------------------

  function syncLangButtons(): void {
    root.querySelectorAll<HTMLButtonElement>(".lang-btn").forEach((b) => {
      b.classList.toggle("selected", b.dataset.lang === getLang());
    });
  }
  syncLangButtons();

  root.querySelectorAll<HTMLButtonElement>(".lang-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      setLang((btn.dataset.lang as "ko" | "en") ?? "en");
      syncLangButtons();
      // Re-render the whole app so every label switches language.
      document.dispatchEvent(new CustomEvent("app:rerender"));
    });
  });
}
