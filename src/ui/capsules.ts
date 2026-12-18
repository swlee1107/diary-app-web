/**
 * Time capsule view: date-locked letters to your future self.
 * Unlock rule matches the desktop (capsule_dialog.py): open_date <= today
 * (local date). Rows are immutable except the monotonic opened flag.
 */
import { deleteCapsule, getCapsule, listCapsules, openCapsule, putCapsule, todayLocal } from "../lib/db";
import { t } from "../lib/i18n";
import { escapeHtml } from "./diary";

export function renderCapsules(root: HTMLElement): void {
  root.innerHTML = `
    <section class="card">
      <h2 class="card-title">${t("새 캡슐")}</h2>
      <p class="muted">${t("미래의 나에게 편지를 쓰세요")}</p>
      <form class="capsule-form">
        <input type="text" class="capsule-title" maxlength="60" placeholder="${t("제목 (선택)")}" aria-label="${t("제목")}" />
        <textarea class="capsule-content" rows="5" placeholder="${t("편지 내용을 입력하세요")}" aria-label="${t("내용")}" required></textarea>
        <label class="field-label" for="capsule-open-date">${t("열람 날짜")}</label>
        <input type="date" id="capsule-open-date" class="capsule-open-date" value="${nextYearLocal()}" required />
        <button type="submit" class="primary-btn">${t("봉인하기")}</button>
      </form>
    </section>
    <section class="capsule-list"></section>
  `;

  const form = root.querySelector<HTMLFormElement>(".capsule-form")!;
  const titleInput = root.querySelector<HTMLInputElement>(".capsule-title")!;
  const contentInput = root.querySelector<HTMLTextAreaElement>(".capsule-content")!;
  const openDateInput = root.querySelector<HTMLInputElement>(".capsule-open-date")!;
  const list = root.querySelector<HTMLElement>(".capsule-list")!;

  form.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    if (contentInput.value.trim() === "" || openDateInput.value === "") {
      alert(t("필수 입력을 채워 주세요"));
      return;
    }
    await putCapsule({
      open_date: openDateInput.value,
      content: contentInput.value,
      title: titleInput.value === "" ? null : titleInput.value,
    });
    titleInput.value = "";
    contentInput.value = "";
    await load();
  });

  list.addEventListener("click", async (ev) => {
    const target = ev.target as HTMLElement;
    const openBtn = target.closest<HTMLButtonElement>("[data-open]");
    if (openBtn) {
      await openCapsule(openBtn.dataset.open!);
      await load();
      return;
    }
    const delBtn = target.closest<HTMLButtonElement>("[data-delete]");
    if (delBtn && confirm(t("캡슐을 삭제합니다. 되돌릴 수 없습니다."))) {
      await deleteCapsule(delBtn.dataset.delete!);
      await load();
    }
  });

  async function load(): Promise<void> {
    const today = todayLocal();
    const caps = await listCapsules();
    list.innerHTML = caps
      .map((c) => {
        const unlocked = c.open_date <= today;
        const state =
          c.opened
            ? `<span class="badge badge-open">${t("열람함")}</span>`
            : unlocked
              ? `<button type="button" class="primary-btn" data-open="${c.uuid}">${t("열기")}</button>`
              : `<span class="badge badge-sealed">${t("봉인됨")}</span>`;
        const body =
          c.opened
            ? `<p class="capsule-letter">${escapeHtml(c.content)}</p>`
            : unlocked
              ? `<p class="muted">${t("열기")} →</p>`
              : `<p class="muted">${t("까지 잠겨 있습니다")} <strong>${c.open_date}</strong></p>`;
        return `
        <article class="card capsule-card">
          <header class="capsule-head">
            <h3 class="capsule-title">${c.title ? escapeHtml(c.title) : t("타임 캡슐")}</h3>
            <span class="capsule-dates">${t("열람 날짜")}: ${c.open_date}</span>
          </header>
          ${body}
          <footer class="capsule-foot">
            ${state}
            <button type="button" class="ghost-btn danger" data-delete="${c.uuid}">${t("삭제")}</button>
          </footer>
        </article>`;
      })
      .join("");
    // Toggle the open button only when unlocked (defense in depth: the
    // engine's monotonic flag is the real gate).
    list.querySelectorAll<HTMLButtonElement>("[data-open]").forEach(async (btn) => {
      const c = await getCapsule(btn.dataset.open!);
      if (c && c.open_date > today) {
        btn.disabled = true;
      }
    });
  }

  void load();
}

function nextYearLocal(): string {
  const d = new Date();
  d.setFullYear(d.getFullYear() + 1);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}
