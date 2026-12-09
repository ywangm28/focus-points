import { evaluateAchievements } from "./achievements.js";

// container is an initially empty section supplied by the panel.
export function renderAchievements(container, storage, now = Date.now()) {
  const { achievements } = evaluateAchievements(storage, now);
  const sections = [
    { title: "Productive website visits", description: "Any amount of time on a productive website during the listed hour counts.", items: achievements.filter(({ id }) => id.startsWith("online-hour:") || id === "all-online-hours") },
    { title: "Full productive hours", description: "These separate achievements require a full, continuous productive clock hour.", items: achievements.filter(({ id }) => id.startsWith("hour:") || id === "all-hours") },
    { title: "Unproductive visits", items: achievements.filter(({ id }) => id.startsWith("unproductive-opens-under:")) },
    { title: "Daily scores", items: achievements.filter(({ id }) => id.startsWith("daily-score:") || id === "negative-day") },
    { title: "Time away", items: achievements.filter(({ id }) => id.startsWith("slacking-")) },
  ];
  const header = document.createElement("div");
  header.className = "achievements-heading";
  const title = document.createElement("h2");
  title.textContent = "Achievements";
  const count = document.createElement("p");
  count.textContent = `${achievements.filter((item) => item.unlocked).length} of ${achievements.length} unlocked`;
  header.append(title, count);
  const intro = document.createElement("p");
  intro.className = "achievement-intro";
  intro.textContent = "Hour achievements can be earned on different days. Full productive hours require continuous recorded activity; productive website visits need any amount of time on a productive website during each hour. Unproductive visit achievements count completed days after tracking starts. Time outside Chrome or with the extension off is unobserved.";
  const blocks = sections.map(({ title: sectionTitle, description, items }) => {
    const section = document.createElement("section");
    section.className = "achievement-group";
    const heading = document.createElement("h3");
    heading.textContent = sectionTitle;
    const list = document.createElement("ul");
    list.className = "achievement-list";
    for (const item of items) {
      const row = document.createElement("li");
      row.className = "achievement-card";
      row.dataset.unlocked = String(item.unlocked);
      const top = document.createElement("div");
      top.className = "achievement-card-top";
      const name = document.createElement("strong");
      name.textContent = item.title;
      const badge = document.createElement("span");
      badge.className = "achievement-badge";
      badge.textContent = item.unlocked ? "Unlocked" : "In progress";
      top.append(name, badge);
      const description = document.createElement("p");
      description.textContent = item.description;
      const progress = document.createElement("progress");
      progress.max = item.goal;
      progress.value = item.unlocked ? item.goal : Math.min(item.goal, item.progress);
      progress.setAttribute("aria-label", `${item.title}: ${item.progressLabel}`);
      const label = document.createElement("span");
      label.className = "achievement-progress-label";
      label.textContent = item.progressLabel;
      row.append(top, description, progress, label);
      list.append(row);
    }
    section.append(heading);
    if (description) {
      const detail = document.createElement("p");
      detail.className = "achievement-intro";
      detail.textContent = description;
      section.append(detail);
    }
    section.append(list);
    return section;
  });
  container.replaceChildren(header, intro, ...blocks);
}
