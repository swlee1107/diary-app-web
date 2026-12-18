/**
 * Diary view: one entry per day, edit + trash, mobile-first.
 * Mirrors the desktop editor semantics: mood presets from widgets.py,
 * space-separated tags, deleted_at trash with purge.
 */
import { getEntry, listTrash, nowUtc, purgeEntry, putEntry, restoreEntry, todayLocal } from "../lib/db";
import { t } from "../lib/i18n";

export const MOODS = ["😊", "😢", "😡", "😴", "🤔", "😍", "😰", "🙂", "😐", "🥳", "😔", ""];

/** Shift a 'YYYY-MM-DD' local date by days. */
function shiftDate(iso: string, days: number): string {
  const d = new Date(`${iso}T12:00:00`);
  d.setDate(d.getDate() + days);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

export function renderDiary(root: HTMLElement): void {
  let currentDate = todayLocal();
  let mood = "";

  root.innerHTML = `
    <section class="card">
      <div class="date-nav">
        <button type="button" class="icon-btn" data-nav="-1" aria-label="${t("이전 날짜")}">‹</button>
        <input type="date" class="date-input" value="${currentDate}" aria-label="${t("날짜 선택")}" />
        <button type="button" class="icon-btn" data-nav="1" aria-label="${t("다음 날짜")}">›</button>
        <button type="button" class="ghost-btn" data-today>${t("오늘")}</button>
      </div>
      <div class="mood-row" role="radiogroup" aria-label="${t("기분")}">
        ${MOODS.map(
          (m) =>
            `<button type="button" class="mood-chip${m === "" ? " mood-clear" : ""}" data-mood="${m}" role="radio" aria-checked="false">${m === "" ? "×" : m}</button>`,
        ).join("")}
      </div>
      <textarea class="entry-text" rows="10" placeholder="${t("내용을 입력하세요…")}"></textarea>
      <input type="text" class="tags-input" placeholder="${t("태그 입력 (#daily #study)")}" aria-label="${t("태그")}" />
      <div class="entry-actions">
        <span class="entry-status" role="status"></span>
        <button type="button" class="danger-btn" data-trash hidden>${t("삭제")}</button>
        <button type="button" class="primary-btn" data-save>${t("저장")}</button>
      </div>
    </section>
    <section class="card trash-card" hidden>
      <h2 class="card-title">${t("휴지통")}</h2>
      <ul class="trash-list"></ul>
    </section>
  `;

  const dateInput = root.querySelector<HTMLInputElement>(".date-input")!;
  const moodRow = root.querySelector<HTMLDivElement>(".mood-row")!;
  const textarea = root.querySelector<HTMLTextAreaElement>(".entry-text")!;
  const tagsInput = root.querySelector<HTMLInputElement>(".tags-input")!;
  const status = root.querySelector<HTMLSpanElement>(".entry-status")!;
  const trashBtn = root.querySelector<HTMLButtonElement>("[data-trash]")!;
  const saveBtn = root.querySelector<HTMLButtonElement>("[data-save]")!;
  const trashCard = root.querySelector<HTMLElement>(".trash-card")!;
  const trashList = root.querySelector<HTMLUListElement>(".trash-list")!;

  async function loadTrash(): Promise<void> {
    const rows = await listTrash();
    trashCard.hidden = rows.length === 0;
    trashList.innerHTML = rows
      .map(
        (r) => `
        <li class="trash-item">
          <span class="trash-date">${r.entry_date}</span>
          <span class="trash-preview">${escapeHtml(r.content.slice(0, 24))}</span>
          <button type="button" class="ghost-btn" data-restore="${r.entry_date}">${t("복원")}</button>
          <button type="button" class="ghost-btn danger" data-purge="${r.entry_date}">${t("영구 삭제")}</button>
        </li>`,
      )
      .join("");
  }

  async function load(): Promise<void> {
    const e = await getEntry(currentDate);
    textarea.value = e?.content ?? "";
    tagsInput.value = e?.tags ?? "";
    mood = e?.mood ?? "";
    status.textContent = "";
    syncMoodChips();
    trashBtn.hidden = !e;
    placeholderIfEmpty(e === undefined);
  }

  function placeholderIfEmpty(noEntry: boolean): void {
    textarea.placeholder = noEntry ? t("이 날짜의 일기가 없습니다. 오늘 하루를 기록해 보세요.") : t("내용을 입력하세요…");
  }

  function syncMoodChips(): void {
    moodRow.querySelectorAll<HTMLButtonElement>(".mood-chip").forEach((chip) => {
      chip.classList.toggle("selected", chip.dataset.mood === mood);
      chip.setAttribute("aria-checked", chip.dataset.mood === mood ? "true" : "false");
    });
  }

  async function save(): Promise<void> {
    saveBtn.disabled = true;
    saveBtn.textContent = t("저장 중…");
    try {
      await putEntry({
        entry_date: currentDate,
        content: textarea.value,
        mood: mood === "" ? null : mood,
        tags: tagsInput.value === "" ? null : tagsInput.value,
        deleted_at: null,
      });
      status.textContent = `✓ ${t("저장됨")}`;
      trashBtn.hidden = false;
      placeholderIfEmpty(textarea.value === "");
      await loadTrash();
    } finally {
      saveBtn.disabled = false;
      saveBtn.textContent = t("저장");
    }
  }

  dateInput.addEventListener("change", () => {
    if (dateInput.value) {
      currentDate = dateInput.value;
      void load();
    }
  });

  root.querySelectorAll<HTMLButtonElement>("[data-nav]").forEach((btn) => {
    btn.addEventListener("click", () => {
      currentDate = shiftDate(currentDate, Number(btn.dataset.nav));
      dateInput.value = currentDate;
      void load();
    });
  });

  root.querySelector<HTMLButtonElement>("[data-today]")!.addEventListener("click", () => {
    currentDate = todayLocal();
    dateInput.value = currentDate;
    void load();
  });

  moodRow.addEventListener("click", (ev) => {
    const chip = (ev.target as HTMLElement).closest<HTMLButtonElement>(".mood-chip");
    if (!chip) return;
    mood = chip.dataset.mood ?? "";
    syncMoodChips();
    void save();
  });

  saveBtn.addEventListener("click", () => void save());
  textarea.addEventListener("keydown", (ev) => {
    if ((ev.ctrlKey || ev.metaKey) && ev.key === "Enter") {
      ev.preventDefault();
      void save();
    }
  });

  trashBtn.addEventListener("click", async () => {
    if (!confirm(t("일기를 삭제합니다. 되돌릴 수 없습니다."))) return;
    // Move to trash = desktop's deleted_at flag (restorable), not a purge.
    await putEntry({ entry_date: currentDate, deleted_at: nowUtc() });
    textarea.value = "";
    tagsInput.value = "";
    mood = "";
    syncMoodChips();
    trashBtn.hidden = true;
    await loadTrash();
  });

  trashList.addEventListener("click", async (ev) => {
    const btn = (ev.target as HTMLElement).closest<HTMLButtonElement>("[data-restore]");
    if (btn) {
      await restoreEntry(btn.dataset.restore!);
      await loadTrash();
      await load();
      return;
    }
    const purgeBtn = (ev.target as HTMLElement).closest<HTMLButtonElement>("[data-purge]");
    if (purgeBtn && confirm(t("영구 삭제"))) {
      await purgeEntry(purgeBtn.dataset.purge!);
      await loadTrash();
    }
  });

  void load();
  void loadTrash();
}

export function escapeHtml(s: string): string {
  return s
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}
