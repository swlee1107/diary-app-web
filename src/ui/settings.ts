/**
 * Settings view. 3c scope: language + device info + about.
 * 3d extends this with Google OAuth (client_id) and sync controls.
 */
import { getDeviceId } from "../lib/db";
import { getLang, setLang, t } from "../lib/i18n";
import { APP_VERSION } from "../version";

export function renderSettings(root: HTMLElement): void {
  root.innerHTML = `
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

  function syncLangButtons(): void {
    root.querySelectorAll<HTMLButtonElement>(".lang-btn").forEach((b) => {
      b.classList.toggle("selected", b.dataset.lang === getLang());
    });
  }
  syncLangButtons();

  root.querySelectorAll<HTMLButtonElement>(".lang-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      setLang((btn.dataset.lang as "ko" | "en") ?? "ko");
      syncLangButtons();
      // Re-render the whole app so every label switches language.
      document.dispatchEvent(new CustomEvent("app:rerender"));
    });
  });
}
