import "./app.css";
import { APP_VERSION } from "./version";

const app = document.querySelector<HTMLDivElement>("#app");
if (app) {
  app.innerHTML = `
    <main class="shell">
      <h1>Diary</h1>
      <p>v${APP_VERSION} - mobile web companion, under construction</p>
    </main>
  `;
}
