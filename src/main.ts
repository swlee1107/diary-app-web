import "./app.css";
import { t } from "./lib/i18n";
import { getClientId } from "./config";
import { getCachedToken, signIn } from "./lib/auth";
import { getDeviceId } from "./lib/db";
import { DriveClient } from "./lib/drive";
import { uploadOnly } from "./lib/sync";
import { renderCapsules } from "./ui/capsules";
import { renderDiary } from "./ui/diary";
import { renderSettings } from "./ui/settings";

const app = document.querySelector<HTMLDivElement>("#app");
if (app) {
  let currentTab: "diary" | "capsules" | "settings" = "diary";

  app.innerHTML = `
    <header class="topbar">
      <h1 class="app-title">📔 Diary</h1>
    </header>
    <main class="view"></main>
    <nav class="tabbar" role="tablist">
      <button type="button" class="tab-btn" data-tab="diary" role="tab">📖 <span>${t("일기")}</span></button>
      <button type="button" class="tab-btn" data-tab="capsules" role="tab">⏳ <span>${t("캡슐")}</span></button>
      <button type="button" class="tab-btn" data-tab="settings" role="tab">⚙️ <span>${t("설정")}</span></button>
    </nav>
  `;

  const view = app.querySelector<HTMLElement>(".view")!;
  const tabButtons = app.querySelectorAll<HTMLButtonElement>(".tab-btn");

  function render(): void {
    tabButtons.forEach((b) => b.classList.toggle("active", b.dataset.tab === currentTab));
    view.replaceChildren();
    if (currentTab === "diary") {
      renderDiary(view);
    } else if (currentTab === "capsules") {
      renderCapsules(view);
    } else {
      renderSettings(view);
    }
  }

  app.querySelector(".tabbar")!.addEventListener("click", (ev) => {
    const btn = (ev.target as HTMLElement).closest<HTMLButtonElement>(".tab-btn");
    if (!btn) return;
    currentTab = (btn.dataset.tab as typeof currentTab) ?? "diary";
    render();
  });

  // Language switches re-render everything.
  document.addEventListener("app:rerender", () => {
    document.title = "Diary";
    app.querySelector(".tabbar")!.querySelectorAll("span").forEach((span, i) => {
      span.textContent = [t("일기"), t("캡슐"), t("설정")][i] ?? span.textContent;
    });
    render();
  });

  // Exit-path parity with the desktop: when the tab goes hidden, push our
  // snapshot without merging (cheap, idempotent, fire-and-forget). Silent
  // token mode never opens a popup; without a fresh token this is a no-op.
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "hidden") {
      return;
    }
    const clientId = getClientId();
    if (!clientId || getCachedToken() === null) {
      return;
    }
    const client = new DriveClient(() => signIn(clientId, false));
    void getDeviceId()
      .then((deviceId) => uploadOnly(client, deviceId))
      .catch(() => {
        /* offline / token expired: nothing we can do while hidden */
      });
  });

  render();
}
