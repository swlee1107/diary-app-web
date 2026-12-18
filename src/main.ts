import "./app.css";
import { t } from "./lib/i18n";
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

  render();
}
