import { localDay, localDayBounds, timelineKey, TIMELINE_PREFIX } from "./timeline.js";

const timeFormat = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit", second: "2-digit" });
const dayFormat = new Intl.DateTimeFormat(undefined, { dateStyle: "full" });
const durationFormat = (milliseconds) => {
  const minutes = Math.floor(milliseconds / 60000);
  return `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, "0")}m`;
};

/** Mount in an empty element. Reads activity from local storage, never domains. */
export function mountTimeline(container) {
  if (!container) return;
  container.classList.add("timeline-card");
  container.setAttribute("aria-labelledby", "timeline-heading");
  container.innerHTML = `
    <div class="timeline-heading"><div><h2 id="timeline-heading">Daily activity</h2><p>See how your day unfolded.</p></div>
      <div class="timeline-day"><label for="timeline-date">Day</label><input id="timeline-date" type="date"></div></div>
    <div class="timeline-legend"><span><i class="timeline-swatch productive"></i> Productive</span><span><i class="timeline-swatch unproductive"></i> Unproductive</span><span><i class="timeline-swatch neutral"></i> Neutral or untracked</span></div>
    <p class="timeline-note">Darker shades show longer streaks. Times are local.</p>
    <div class="timeline-graph" aria-hidden="true"><div class="timeline-bar"></div><div class="timeline-axis"></div></div>
    <p class="timeline-summary" role="status"></p>
    <details class="timeline-details"><summary>Activity intervals</summary><ul class="timeline-intervals"></ul></details>`;
  const input = container.querySelector('#timeline-date');
  const bar = container.querySelector('.timeline-bar');
  const axis = container.querySelector('.timeline-axis');
  const summary = container.querySelector('.timeline-summary');
  const list = container.querySelector('.timeline-intervals');
  input.max = localDay(Date.now());
  input.value = input.max;
  let renderVersion = 0;
  async function render() {
    input.max = localDay(Date.now());
    const day = input.value;
    const bounds = localDayBounds(day);
    if (!bounds) return;
    const version = ++renderVersion;
    const key = timelineKey(day);
    const entries = globalThis.chrome?.storage?.local ? await chrome.storage.local.get(key) : {};
    if (version !== renderVersion) return;
    const segments = (entries[key] ?? []).filter((item) => Array.isArray(item) && item.length >= 4);
    bar.replaceChildren();
    axis.replaceChildren();
    list.replaceChildren();
    const date = new Date(bounds[0]);
    for (const [hour, label] of [[0, '12am'], [6, '6am'], [12, '12pm'], [18, '6pm'], [24, '12am']]) {
      const position = hour === 24 ? bounds[1] : new Date(date.getFullYear(), date.getMonth(), date.getDate(), hour).getTime();
      const tick = document.createElement('span');
      tick.textContent = label;
      tick.style.left = `${(position - bounds[0]) / (bounds[1] - bounds[0]) * 100}%`;
      if (hour === 0) tick.className = 'start';
      if (hour === 24) tick.className = 'end';
      axis.append(tick);
    }
    let productive = 0, unproductive = 0;
    for (const [rawStart, rawEnd, kind, tier] of segments) {
      const start = Math.max(bounds[0], rawStart), end = Math.min(bounds[1], rawEnd);
      if (!(end > start) || !['productive', 'unproductive'].includes(kind)) continue;
      if (kind === 'productive') productive += end - start;
      else unproductive += end - start;
      const mark = document.createElement('span');
      mark.className = `timeline-segment ${kind}`;
      mark.style.left = `${(start - bounds[0]) / (bounds[1] - bounds[0]) * 100}%`;
      mark.style.width = `${(end - start) / (bounds[1] - bounds[0]) * 100}%`;
      mark.style.setProperty('--tier', Math.min(6, Math.max(0, tier)));
      const text = `${timeFormat.format(start)}–${timeFormat.format(end)}: ${kind}, ${2 ** Math.min(30, tier)}× streak rate`;
      mark.title = text;
      bar.append(mark);
      const item = document.createElement('li');
      item.textContent = text;
      list.append(item);
    }
    summary.textContent = segments.length
      ? `${dayFormat.format(bounds[0])}: ${durationFormat(productive)} productive, ${durationFormat(unproductive)} unproductive. The rest was neutral or untracked.`
      : `No activity recorded for ${dayFormat.format(bounds[0])}. Activity is recorded from the time this feature is installed.`;
    if (!list.children.length) {
      const item = document.createElement('li');
      item.textContent = 'No recorded intervals.';
      list.append(item);
    }
  }
  input.addEventListener('change', render);
  globalThis.chrome?.storage?.onChanged?.addListener((changes, area) => {
    if (area === 'local' && Object.keys(changes).some((key) => key.startsWith(TIMELINE_PREFIX) && key === timelineKey(input.value))) render();
  });
  render();
}
