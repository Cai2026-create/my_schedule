/**
 * 日程前端：无构建步骤的原生 ES 模块。
 * 数据全部来自同源 /api，时间统一用 epoch 毫秒，展示时转本地时区。
 */

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const HOUR_HEIGHT = 56;
const MAX_REMINDERS = 10;
const WEEKDAYS = ["一", "二", "三", "四", "五", "六", "日"];

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];

class ApiError extends Error {
  constructor(message, status, code) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
  }
}

async function api(path, options = {}) {
  const headers = { "Content-Type": "application/json", ...(options.headers || {}) };
  const response = await fetch(path, { ...options, headers });
  const text = await response.text();
  let body = null;
  if (text) {
    try {
      body = JSON.parse(text);
    } catch {
      body = null;
    }
  }
  if (!response.ok) {
    throw new ApiError(
      body?.error?.message || `请求失败（${response.status}）`,
      response.status,
      body?.error?.code,
    );
  }
  return body;
}

/* ------------------------------ 时间工具 ------------------------------ */

function pad2(value) {
  return String(value).padStart(2, "0");
}

function startOfDay(ts) {
  const date = new Date(ts);
  date.setHours(0, 0, 0, 0);
  return date.getTime();
}

function addDays(ts, days) {
  const date = new Date(ts);
  date.setDate(date.getDate() + days);
  return date.getTime();
}

function startOfWeek(ts) {
  const day = startOfDay(ts);
  const offset = (new Date(day).getDay() + 6) % 7;
  return addDays(day, -offset);
}

function fmtTime(ts) {
  const date = new Date(ts);
  return `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

function fmtMonthDay(ts) {
  const date = new Date(ts);
  return `${date.getMonth() + 1}月${date.getDate()}日`;
}

function fmtShortDate(ts) {
  const date = new Date(ts);
  return `${date.getMonth() + 1}/${date.getDate()}`;
}

function weekdayName(ts) {
  return `周${WEEKDAYS[(new Date(ts).getDay() + 6) % 7]}`;
}

function dateKey(ts) {
  const date = new Date(ts);
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

function toDateInput(ts) {
  return dateKey(ts);
}

function toTimeInput(ts) {
  return fmtTime(ts);
}

function combine(dateText, timeText) {
  if (!dateText || !timeText) return Number.NaN;
  const [year, month, day] = dateText.split("-").map(Number);
  const [hour, minute] = timeText.split(":").map(Number);
  if (![year, month, day, hour, minute].every(Number.isFinite)) return Number.NaN;
  const date = new Date(year, month - 1, day, hour, minute, 0, 0);
  if (
    date.getFullYear() !== year ||
    date.getMonth() !== month - 1 ||
    date.getDate() !== day ||
    date.getHours() !== hour ||
    date.getMinutes() !== minute
  ) {
    return Number.NaN;
  }
  return date.getTime();
}

function isSameDay(a, b) {
  return dateKey(a) === dateKey(b);
}

function relativeDay(ts) {
  const today = startOfDay(Date.now());
  const target = startOfDay(ts);
  const diff = Math.round((target - today) / DAY);
  if (diff === 0) return "今天";
  if (diff === 1) return "明天";
  if (diff === 2) return "后天";
  if (diff === -1) return "昨天";
  return fmtMonthDay(ts);
}

function esc(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function highlight(text, keyword) {
  const safe = esc(text);
  if (!keyword) return safe;
  const pattern = keyword.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return safe.replace(new RegExp(pattern, "gi"), (match) => `<mark>${match}</mark>`);
}

/* ------------------------------ 状态与元素 ------------------------------ */

const state = {
  view: "week",
  anchor: Date.now(),
  filter: { status: "todo", importantOnly: false },
  week: null,
  upcoming: null,
  search: null,
  searchQuery: "",
  loadingToken: 0,
  weekScroll: null,
  editing: null,
  importing: null,
  maintenance: {
    archive: { count: 0, cutoff: null },
    recycle: { count: 0, cutoff: null },
  },
  ticking: false,
};

const main = $("#main");
const searchInput = $("#searchInput");
const statusFilter = $("#statusFilter");
const importantFilter = $("#importantFilter");
const searchTab = $("#searchTab");
const editorDialog = $("#editorDialog");
const editorForm = $("#editorForm");
const importDialog = $("#importDialog");
const importForm = $("#importForm");
const maintenanceDialog = $("#maintenanceDialog");
const toastHost = $("#toasts");

let searchTimer = 0;

function toast(title, message = "", type = "info", timeout = 4200) {
  const node = document.createElement("div");
  node.className = `toast ${type}`;
  node.innerHTML = `
    <div>
      <strong>${esc(title)}</strong>
      ${message ? `<p>${esc(message)}</p>` : ""}
    </div>
    <button type="button" aria-label="关闭">×</button>
  `;
  $("button", node).addEventListener("click", () => node.remove());
  toastHost.append(node);
  if (timeout > 0) {
    setTimeout(() => node.remove(), timeout);
  }
}

function filterQuery() {
  const params = new URLSearchParams();
  params.set("status", state.filter.status);
  if (state.filter.importantOnly) params.set("important", "1");
  return params.toString();
}

function hasOpenDialog() {
  return $$("dialog[open]").length > 0;
}

/* ------------------------------ 加载与渲染 ------------------------------ */

function renderLoading() {
  main.innerHTML = `
    <div class="week-shell">
      <div class="loading"><span class="spinner"></span>载入中…</div>
    </div>
  `;
}

function renderError(error) {
  main.innerHTML = `
    <div class="empty">
      <div class="empty-icon">
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <circle cx="12" cy="12" r="8.5" fill="none" stroke="currentColor" stroke-width="1.6" />
          <path d="M12 7.5v5.5M12 16.4v.1" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" />
        </svg>
      </div>
      <strong>载入失败</strong>
      <p>${esc(error?.message || "请稍后重试")}</p>
      <button type="button" class="ghost" id="retryBtn">重试</button>
    </div>
  `;
  $("#retryBtn").addEventListener("click", () => refresh());
}

async function refresh() {
  const token = ++state.loadingToken;
  if (state.view === "search" && !state.searchQuery) {
    renderSearchPrompt();
    return;
  }
  renderLoading();
  try {
    if (state.view === "week") {
      const items = await api(
        `/api/agenda/week?anchor=${state.anchor}&${filterQuery()}`,
      );
      if (token !== state.loadingToken) return;
      state.week = items;
      renderWeek();
    } else if (state.view === "upcoming") {
      const items = await api(
        `/api/agenda/upcoming?days=30&${filterQuery()}`,
      );
      if (token !== state.loadingToken) return;
      state.upcoming = items;
      renderUpcoming();
    } else {
      const result = await api(
        `/api/search?q=${encodeURIComponent(state.searchQuery)}&${filterQuery()}&limit=200`,
      );
      if (token !== state.loadingToken) return;
      state.search = result;
      renderSearch();
    }
    updateTodayLabel();
  } catch (error) {
    if (token !== state.loadingToken) return;
    renderError(error);
  }
}

function updateTodayLabel() {
  const now = Date.now();
  $("#todayLabel").textContent = `${fmtMonthDay(now)} · ${weekdayName(now)}`;
}

/* ------------------------------ 周视图 ------------------------------ */

function renderWeek() {
  const items = state.week ?? [];
  const previousScroll = $("#weekScroll")?.scrollTop;
  if (previousScroll != null) state.weekScroll = previousScroll;

  const weekStart = startOfWeek(state.anchor);
  const weekEnd = addDays(weekStart, 6);
  const now = Date.now();
  const thisWeek = startOfWeek(now);
  const weekOffset = Math.round((weekStart - thisWeek) / (7 * DAY));
  const offsetLabel =
    weekOffset === 0 ? "本周" : weekOffset === -1 ? "上周" : weekOffset === 1 ? "下周" : "";
  const rangeLabel =
    new Date(weekStart).getMonth() === new Date(weekEnd).getMonth()
      ? `${fmtMonthDay(weekStart)} – ${new Date(weekEnd).getDate()}日`
      : `${fmtMonthDay(weekStart)} – ${fmtMonthDay(weekEnd)}`;

  const heads = Array.from({ length: 7 }, (_, index) => {
    const day = addDays(weekStart, index);
    const isToday = isSameDay(day, now);
    const weekend = index >= 5;
    return `
      <div class="day-head ${isToday ? "today" : ""} ${weekend ? "weekend" : ""}" data-day-start="${day}" title="点击新建">
        <div class="dow">${weekdayName(day)}</div>
        <div class="dnum">${new Date(day).getDate()}</div>
      </div>
    `;
  }).join("");

  const timeLabels = Array.from({ length: 23 }, (_, index) => {
    const hour = index + 1;
    return `<span class="time-label" style="top:${hour * HOUR_HEIGHT}px">${pad2(hour)}:00</span>`;
  }).join("");

  const columns = Array.from({ length: 7 }, (_, index) => {
    const dayStart = addDays(weekStart, index);
    const dayEnd = addDays(dayStart, 1);
    const weekend = index >= 5;
    const laidOut = layoutDay(items, dayStart, dayEnd);
    const blocks = laidOut
      .map((row) => renderEventBlock(row, dayStart, dayEnd))
      .join("");
    const nowLine =
      isSameDay(dayStart, now) && now < dayEnd
        ? `<div class="now-line" style="top:${(((now - dayStart) / HOUR) * HOUR_HEIGHT).toFixed(1)}px"></div>`
        : "";
    return `
      <div class="day-col ${weekend ? "weekend" : ""}" data-day-start="${dayStart}">
        ${nowLine}
        ${blocks}
      </div>
    `;
  }).join("");

  main.innerHTML = `
    <div class="week-shell">
      <div class="week-toolbar">
        <div class="week-range">
          <h2>${rangeLabel}</h2>
          <span>${new Date(weekStart).getFullYear()}年${offsetLabel ? ` · ${offsetLabel}` : ""}</span>
        </div>
        <div class="week-nav">
          <button type="button" class="arrow" data-nav="-1" aria-label="上一周">
            <svg viewBox="0 0 20 20"><path d="m12.5 5-5 5 5 5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>
          </button>
          <button type="button" class="ghost" data-nav="today">今天</button>
          <button type="button" class="arrow" data-nav="1" aria-label="下一周">
            <svg viewBox="0 0 20 20"><path d="m7.5 5 5 5-5 5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>
          </button>
        </div>
      </div>
      <div class="week-head"><div class="corner"></div>${heads}</div>
      <div class="week-scroll" id="weekScroll">
        <div class="week-canvas">
          <div class="time-col">${timeLabels}</div>
          ${columns}
        </div>
      </div>
    </div>
  `;

  const scroll = $("#weekScroll");
  scroll.scrollTop = state.weekScroll ?? Math.max(0, (new Date().getHours() - 1) * HOUR_HEIGHT);
  scroll.addEventListener(
    "scroll",
    () => {
      state.weekScroll = scroll.scrollTop;
    },
    { passive: true },
  );

  $$("[data-nav]", main).forEach((button) => {
    button.addEventListener("click", () => {
      const nav = button.dataset.nav;
      state.anchor = nav === "today" ? Date.now() : addDays(state.anchor, Number(nav) * 7);
      refresh();
    });
  });

  $$(".day-head", main).forEach((head) => {
    head.addEventListener("click", () => {
      const dayStart = Number(head.dataset.dayStart);
      openNewAt(dayStart, 9 * 60);
    });
  });

  $$(".day-col", main).forEach((column) => {
    column.addEventListener("click", (event) => {
      if (event.target.closest(".event")) return;
      const rect = column.getBoundingClientRect();
      const minutes = Math.min(
        23 * 60 + 45,
        Math.max(0, Math.round((event.clientY - rect.top) / HOUR_HEIGHT * 60 / 15) * 15),
      );
      openNewAt(Number(column.dataset.dayStart), minutes);
    });
  });

  $$(".event", main).forEach((node) => {
    node.addEventListener("click", (event) => {
      event.stopPropagation();
      openEditor(node.dataset.id);
    });
  });
}

function layoutDay(items, dayStart, dayEnd) {
  const rows = [];
  for (const item of items) {
    const { event } = item;
    if (event.deletedAt) continue;
    const end = Math.max(item.effectiveEnd ?? event.startAt, event.startAt);
    if (event.endAt === null) {
      if (event.startAt < dayStart || event.startAt >= dayEnd) continue;
    } else if (event.startAt >= dayEnd || end <= dayStart) {
      continue;
    }
    const isPoint = event.endAt === null;
    const start = Math.max(event.startAt, dayStart);
    const visibleEnd = isPoint
      ? Math.min(start + 30 * MINUTE, dayEnd)
      : Math.min(Math.max(end, start + 15 * MINUTE), dayEnd);
    rows.push({
      item,
      isPoint,
      start,
      startMin: (start - dayStart) / MINUTE,
      endMin: (visibleEnd - dayStart) / MINUTE,
      column: 0,
      columns: 1,
    });
  }

  rows.sort((a, b) => a.start - b.start || b.endMin - a.endMin);

  let cluster = [];
  let clusterEnd = -Infinity;
  const flush = () => {
    if (cluster.length === 0) return;
    const columnEnds = [];
    for (const row of cluster) {
      let column = columnEnds.findIndex((end) => end <= row.startMin);
      if (column === -1) {
        column = columnEnds.length;
        columnEnds.push(row.endMin);
      } else {
        columnEnds[column] = row.endMin;
      }
      row.column = column;
    }
    for (const row of cluster) row.columns = columnEnds.length;
    cluster = [];
    clusterEnd = -Infinity;
  };

  for (const row of rows) {
    if (cluster.length > 0 && row.start >= dayStart + clusterEnd * MINUTE) {
      flush();
    }
    cluster.push(row);
    clusterEnd = Math.max(clusterEnd, row.endMin);
  }
  flush();
  return rows;
}

function renderEventBlock(row, dayStart, dayEnd) {
  const { item, isPoint } = row;
  const { event } = item;
  const top = (row.startMin / 60) * HOUR_HEIGHT;
  const height = isPoint ? 26 : Math.max(28, ((row.endMin - row.startMin) / 60) * HOUR_HEIGHT);
  const width = 100 / row.columns;
  const left = row.column * width;
  const continuesBefore = event.startAt < dayStart;
  const continuesAfter = (item.effectiveEnd ?? event.startAt) > dayEnd;
  const classes = [
    "event",
    event.important ? "important" : "",
    event.status === "done" ? "done" : "",
    isPoint ? "point" : "",
    continuesBefore ? "continue-before" : "",
    continuesAfter ? "continue-after" : "",
  ]
    .filter(Boolean)
    .join(" ");

  const timeLabel = isPoint
    ? `截止 ${fmtTime(event.startAt)}`
    : `${fmtTime(Math.max(event.startAt, dayStart))}–${fmtTime(Math.min(item.effectiveEnd ?? event.startAt, dayEnd))}`;

  return `
    <button type="button" class="${classes}" data-id="${esc(event.id)}"
      style="top:${top.toFixed(1)}px;height:${height.toFixed(1)}px;left:${left.toFixed(2)}%;width:calc(${width.toFixed(2)}% - 3px)"
      title="${esc(event.title)}">
      ${isPoint ? '<span class="event-dot"></span>' : ""}
      <span class="event-title">${esc(event.title)}</span>
      <span class="event-time">${timeLabel}</span>
    </button>
  `;
}

/* ------------------------------ 未来 30 天 ------------------------------ */

function renderUpcoming() {
  const items = state.upcoming ?? [];
  if (items.length === 0) {
    main.innerHTML = emptyState(
      "菜",
      "未来 30 天没有日程",
      "换个筛选条件，或者新建一个日程。",
      true,
    );
    bindEmptyNew();
    return;
  }

  const groups = new Map();
  for (const item of items) {
    const key = dateKey(item.event.startAt);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(item);
  }

  const body = [...groups.entries()]
    .map(([key, groupItems]) => {
      const ts = groupItems[0].event.startAt;
      const today = isSameDay(ts, Date.now());
      return `
        <section class="day-group">
          <h3 class="${today ? "today" : ""}">
            <span class="date-badge">${new Date(ts).getDate()}</span>
            ${relativeDay(ts)} <span class="weekday">${weekdayName(ts)}</span>
          </h3>
          ${groupItems.map((item) => renderListItem(item, false)).join("")}
        </section>
      `;
    })
    .join("");

  main.innerHTML = `
    <div class="list-view">
      <div class="list-head">
        <h2>未来 30 天</h2>
        <p>${items.length} 个日程</p>
      </div>
      ${body}
    </div>
  `;
  bindListItems();
}

/* ------------------------------ 搜索 ------------------------------ */

function renderSearchPrompt() {
  main.innerHTML = emptyState(
    "搜",
    "搜索日程",
    "输入标题或描述中的关键词，按 Enter 开始。",
  );
}

function renderSearch() {
  const result = state.search;
  if (!result) {
    renderSearchPrompt();
    return;
  }
  if (result.items.length === 0) {
    main.innerHTML = emptyState(
      "空",
      "没有匹配的日程",
      `没有找到包含“${result.keyword}”的日程，换个词试试。`,
    );
    return;
  }

  main.innerHTML = `
    <div class="list-view">
      <div class="list-head">
        <h2>搜索结果</h2>
        <p>“${esc(result.keyword)}” · 共 ${result.total} 条</p>
      </div>
      ${result.items.map((item) => renderListItem(item, true)).join("")}
    </div>
  `;
  bindListItems();
}

function renderListItem(item, showDate) {
  const { event } = item;
  const important = event.important;
  const done = event.status === "done";
  const timeStrong = showDate ? fmtShortDate(event.startAt) : fmtTime(event.startAt);
  const timeSub = showDate
    ? fmtTime(event.startAt)
    : event.endAt === null
      ? "截止"
      : `${fmtTime(event.startAt)}–${fmtTime(item.effectiveEnd)}`;

  const badges = [
    important ? '<span class="badge important">重要</span>' : "",
    item.overdue ? '<span class="badge overdue">已逾期</span>' : "",
    done ? '<span class="badge done">已完成</span>' : "",
    item.reminders?.length
      ? `<span class="badge reminder">${item.reminders.length} 条提醒</span>`
      : "",
  ]
    .filter(Boolean)
    .join("");

  const keyword = showDate ? state.searchQuery : "";
  return `
    <button type="button" class="item-row ${important ? "important" : ""} ${done ? "done" : ""}" data-id="${esc(event.id)}">
      <span class="item-time"><strong>${timeStrong}</strong>${timeSub}</span>
      <span class="item-main">
        <span class="item-title">${highlight(event.title, keyword)}</span>
        ${event.description ? `<span class="item-desc">${highlight(event.description, keyword)}</span>` : ""}
      </span>
      <span class="item-meta">${badges}</span>
    </button>
  `;
}

function bindListItems() {
  $$(".item-row", main).forEach((node) => {
    node.addEventListener("click", () => openEditor(node.dataset.id));
  });
}

function emptyState(iconText, title, description, withNew = false) {
  return `
    <div class="empty">
      <div class="empty-icon">${esc(iconText)}</div>
      <strong>${esc(title)}</strong>
      <p>${esc(description)}</p>
      ${withNew ? '<button type="button" class="primary" id="emptyNewBtn">新建日程</button>' : ""}
    </div>
  `;
}

function bindEmptyNew() {
  $("#emptyNewBtn")?.addEventListener("click", () => {
    const now = Date.now();
    const rounded = Math.ceil(now / (30 * MINUTE)) * 30 * MINUTE;
    openNewAt(startOfDay(rounded), (rounded - startOfDay(rounded)) / MINUTE);
  });
}

/* ------------------------------ 编辑器 ------------------------------ */

function openNewAt(dayStart, minutes) {
  const start = dayStart + minutes * MINUTE;
  state.editing = { id: null, event: null, reminders: [] };
  $("#editorEyebrow").textContent = "新建";
  $("#editorHeading").textContent = "新建日程";
  $("#evTitle").value = "";
  $("#evDescription").value = "";
  $("#evImportant").checked = false;
  $("#evHasEnd").checked = false;
  $("#evDate").value = toDateInput(start);
  $("#evStartTime").value = toTimeInput(start);
  $("#evEndDate").value = toDateInput(start);
  $("#evEndTime").value = toTimeInput(start + HOUR);
  $("#endFields").hidden = true;
  $("#editorError").hidden = true;
  $("#toggleEvent").hidden = true;
  $("#deleteEvent").hidden = true;
  $("#restoreEvent").hidden = true;
  $("#saveEvent").disabled = false;
  setReminders([]);
  showDialog(editorDialog);
  setTimeout(() => $("#evTitle").focus(), 30);
}

async function openEditor(id) {
  try {
    const data = await api(`/api/events/${encodeURIComponent(id)}`);
    const { event, reminders } = data;
    state.editing = { id: event.id, event, reminders };
    const deleted = Boolean(event.deletedAt);

    $("#editorEyebrow").textContent = deleted ? "回收站" : "编辑";
    $("#editorHeading").textContent = event.title || "日程";
    $("#evTitle").value = event.title;
    $("#evDescription").value = event.description ?? "";
    $("#evImportant").checked = event.important;
    $("#evHasEnd").checked = event.endAt !== null;
    $("#evDate").value = toDateInput(event.startAt);
    $("#evStartTime").value = toTimeInput(event.startAt);
    const end = event.endAt ?? event.startAt + HOUR;
    $("#evEndDate").value = toDateInput(end);
    $("#evEndTime").value = toTimeInput(end);
    $("#endFields").hidden = event.endAt === null;
    $("#editorError").hidden = true;

    $("#saveEvent").disabled = deleted;
    $("#toggleEvent").hidden = deleted;
    $("#deleteEvent").hidden = deleted;
    $("#restoreEvent").hidden = !deleted;
    $("#toggleEvent").textContent = event.status === "done" ? "撤回完成" : "标记完成";

    const mapped = (reminders ?? []).map((reminder) => {
      if (reminder.kind === "relative") {
        return { kind: "relative", minutes: reminder.offsetMinutes ?? 30 };
      }
      return {
        kind: "absolute",
        dayOffset: reminder.dayOffset ?? 1,
        timeOfDay: reminder.timeOfDay ?? "08:00",
      };
    });
    setReminders(mapped);
    showDialog(editorDialog);
  } catch (error) {
    toast("无法打开日程", error.message, "error");
  }
}

function showDialog(dialog) {
  if (dialog.open) return;
  if (typeof dialog.showModal === "function") dialog.showModal();
  else dialog.setAttribute("open", "");
}

function closeDialog(dialog) {
  if (dialog.open) dialog.close();
  else dialog.removeAttribute("open");
}

function setReminders(reminders) {
  const list = $("#reminderList");
  list.innerHTML = "";
  if (reminders.length === 0) {
    list.innerHTML = '<div class="reminder-empty">还没有提醒，保存后不会主动通知</div>';
  } else {
    reminders.forEach((reminder) => addReminderRow(reminder));
  }
  updateReminderControls();
}

function addReminderRow(reminder) {
  const list = $("#reminderList");
  $(".reminder-empty", list)?.remove();
  if ($$(".reminder-row", list).length >= MAX_REMINDERS) {
    toast("提醒数量已达上限", `最多 ${MAX_REMINDERS} 条`, "warn");
    return;
  }

  const kind = reminder.kind === "absolute" ? "absolute" : "relative";
  let minutes = Number(reminder.minutes ?? 30);
  if (!Number.isFinite(minutes) || minutes <= 0) minutes = 30;
  let unit = 1;
  if (minutes % 1440 === 0 && minutes >= 1440) unit = 1440;
  else if (minutes % 60 === 0) unit = 60;

  const row = document.createElement("div");
  row.className = "reminder-row";
  row.dataset.kind = kind;

  const kindSelect = document.createElement("select");
  kindSelect.className = "reminder-kind";
  kindSelect.innerHTML =
    '<option value="relative">相对</option><option value="absolute">绝对</option>';
  kindSelect.value = kind;

  const relativeWrap = document.createElement("span");
  relativeWrap.className = "relative-fields";
  relativeWrap.style.display = kind === "relative" ? "flex" : "none";
  relativeWrap.style.alignItems = "center";
  relativeWrap.style.gap = "7px";

  const label = document.createElement("span");
  label.className = "reminder-label";
  label.textContent = "提前";
  const number = document.createElement("input");
  number.type = "number";
  number.className = "reminder-num";
  number.min = "1";
  number.value = String(Math.round(minutes / unit));
  const unitSelect = document.createElement("select");
  unitSelect.className = "reminder-unit";
  unitSelect.innerHTML =
    '<option value="1">分钟</option><option value="60">小时</option><option value="1440">天</option>';
  unitSelect.value = String(unit);
  relativeWrap.append(label, number, unitSelect);

  const absoluteWrap = document.createElement("span");
  absoluteWrap.className = "absolute-fields";
  absoluteWrap.style.display = kind === "absolute" ? "flex" : "none";
  absoluteWrap.style.alignItems = "center";
  absoluteWrap.style.gap = "7px";

  const before = document.createElement("span");
  before.className = "reminder-label";
  before.textContent = "提前";
  const days = document.createElement("input");
  days.type = "number";
  days.className = "reminder-days";
  days.min = "0";
  days.max = "3650";
  days.value = String(reminder.dayOffset ?? 1);
  const dayLabel = document.createElement("span");
  dayLabel.className = "reminder-label";
  dayLabel.textContent = "天的";
  const time = document.createElement("input");
  time.type = "time";
  time.className = "reminder-time";
  time.value = reminder.timeOfDay ?? "08:00";
  absoluteWrap.append(before, days, dayLabel, time);

  const remove = document.createElement("button");
  remove.type = "button";
  remove.className = "remove-reminder";
  remove.setAttribute("aria-label", "删除提醒");
  remove.innerHTML =
    '<svg viewBox="0 0 20 20"><path d="m5 5 10 10M15 5 5 15" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></svg>';

  kindSelect.addEventListener("change", () => {
    row.dataset.kind = kindSelect.value;
    relativeWrap.style.display = kindSelect.value === "relative" ? "flex" : "none";
    absoluteWrap.style.display = kindSelect.value === "absolute" ? "flex" : "none";
  });
  remove.addEventListener("click", () => {
    row.remove();
    if ($$(".reminder-row", list).length === 0) {
      list.innerHTML = '<div class="reminder-empty">还没有提醒，保存后不会主动通知</div>';
    }
    updateReminderControls();
  });

  row.append(kindSelect, relativeWrap, absoluteWrap, remove);
  list.append(row);
  updateReminderControls();
}

function updateReminderControls() {
  const count = $$(".reminder-row", $("#reminderList")).length;
  const button = $("#addReminder");
  button.disabled = count >= MAX_REMINDERS;
  button.textContent = count >= MAX_REMINDERS ? "已达上限" : "+ 添加提醒";
}

function readReminders() {
  const result = [];
  for (const row of $$(".reminder-row", $("#reminderList"))) {
    const kind = row.dataset.kind;
    if (kind === "relative") {
      const value = Number($(".reminder-num", row).value);
      const unit = Number($(".reminder-unit", row).value);
      if (!Number.isInteger(value) || value <= 0) {
        throw new Error("相对提醒的提前量必须是正整数");
      }
      result.push({ kind: "relative", offsetMinutes: value * unit });
    } else {
      const days = Number($(".reminder-days", row).value);
      const time = $(".reminder-time", row).value;
      if (!Number.isInteger(days) || days < 0 || days > 3650) {
        throw new Error("绝对提醒的天数必须在 0..3650 之间");
      }
      if (!/^\d{2}:\d{2}$/.test(time)) {
        throw new Error("绝对提醒需要选择时刻");
      }
      result.push({ kind: "absolute", dayOffset: days, timeOfDay: time });
    }
  }
  return result;
}

function readEditor() {
  const title = $("#evTitle").value.trim();
  if (!title) throw new Error("请填写标题");
  const startAt = combine($("#evDate").value, $("#evStartTime").value);
  if (!Number.isFinite(startAt)) throw new Error("开始日期或时间无效");
  const hasEnd = $("#evHasEnd").checked;
  let endAt = null;
  if (hasEnd) {
    const endDate = $("#evEndDate").value || $("#evDate").value;
    endAt = combine(endDate, $("#evEndTime").value);
    if (!Number.isFinite(endAt)) throw new Error("结束日期或时间无效");
    if (endAt <= startAt) throw new Error("结束时间必须晚于开始时间");
  }
  return {
    input: {
      title,
      description: $("#evDescription").value.trim(),
      startAt,
      endAt,
      important: $("#evImportant").checked,
      reminders: readReminders(),
    },
  };
}

function reminderSpecs(reminders) {
  return (reminders ?? []).map((reminder) =>
    reminder.kind === "relative"
      ? { kind: "relative", offsetMinutes: reminder.offsetMinutes }
      : {
          kind: "absolute",
          dayOffset: reminder.dayOffset,
          timeOfDay: reminder.timeOfDay,
        },
  );
}

function sameReminderSpecs(left, right) {
  return JSON.stringify(reminderSpecs(left)) === JSON.stringify(reminderSpecs(right));
}

async function saveEditor(event) {
  event.preventDefault();
  const editing = state.editing;
  if (!editing) return;
  const button = $("#saveEvent");
  try {
    const { input } = readEditor();
    if (editing.id && sameReminderSpecs(editing.reminders, input.reminders)) {
      // 提醒没改动就不提交，交给服务端按新时间重算并保留已投递状态
      delete input.reminders;
    }
    button.disabled = true;
    if (editing.id) {
      await api(`/api/events/${encodeURIComponent(editing.id)}`, {
        method: "PATCH",
        body: JSON.stringify(input),
      });
      toast("已保存", input.title, "success");
    } else {
      await api("/api/events", {
        method: "POST",
        body: JSON.stringify(input),
      });
      toast("已创建", input.title, "success");
    }
    closeDialog(editorDialog);
    refresh();
  } catch (error) {
    const box = $("#editorError");
    box.textContent = error.message;
    box.hidden = false;
  } finally {
    button.disabled = false;
  }
}

async function toggleComplete() {
  const editing = state.editing;
  if (!editing?.event) return;
  const done = editing.event.status === "done";
  try {
    await api(
      `/api/events/${encodeURIComponent(editing.id)}/${done ? "reopen" : "complete"}`,
      { method: "POST" },
    );
    toast(done ? "已撤回完成" : "已完成", editing.event.title, "success");
    closeDialog(editorDialog);
    refresh();
  } catch (error) {
    toast("操作失败", error.message, "error");
  }
}

async function deleteEvent() {
  const editing = state.editing;
  if (!editing?.id) return;
  try {
    await api(`/api/events/${encodeURIComponent(editing.id)}`, { method: "DELETE" });
    toast("已移入回收站", "在“全部”筛选下可找到并恢复", "info");
    closeDialog(editorDialog);
    refresh();
  } catch (error) {
    toast("删除失败", error.message, "error");
  }
}

async function restoreEvent() {
  const editing = state.editing;
  if (!editing?.id) return;
  try {
    await api(`/api/events/${encodeURIComponent(editing.id)}/restore`, {
      method: "POST",
    });
    toast("已恢复", editing.event?.title ?? "", "success");
    closeDialog(editorDialog);
    refresh();
  } catch (error) {
    toast("恢复失败", error.message, "error");
  }
}

/* ------------------------------ 搜索与视图切换 ------------------------------ */

function setView(view) {
  state.view = view;
  $$(".tabs button").forEach((button) => {
    button.classList.toggle("active", button.dataset.view === view);
  });
  searchTab.hidden = view !== "search";
  if (view === "search" && !state.searchQuery) {
    searchInput.focus();
    return;
  }
  refresh();
}

function queueSearch() {
  clearTimeout(searchTimer);
  searchTimer = window.setTimeout(runSearch, 280);
}

function runSearch() {
  const query = searchInput.value.trim();
  state.searchQuery = query;
  if (!query) {
    state.search = null;
    searchTab.hidden = true;
    if (state.view === "search") {
      state.view = "week";
      $$(".tabs button").forEach((button) => {
        button.classList.toggle("active", button.dataset.view === "week");
      });
      refresh();
    }
    return;
  }
  searchTab.hidden = false;
  setView("search");
}

/* ------------------------------ 导入导出 ------------------------------ */

function resetImportDialog() {
  state.importing = null;
  $("#importFile").value = "";
  $("#importFileName").textContent = "选择 JSON 文件";
  $("#importError").hidden = true;
  $("#startImport").disabled = true;
  $('input[name="importMode"][value="merge"]').checked = true;
  $("#importDrop").classList.remove("dragging");
}

async function pickImportFile(file) {
  if (!file) return;
  if (!/\.json$/i.test(file.name) && file.type !== "application/json") {
    $("#importError").textContent = "请选择 .json 文件";
    $("#importError").hidden = false;
    return;
  }
  try {
    const text = await file.text();
    JSON.parse(text);
    state.importing = { file, text };
    $("#importFileName").textContent = file.name;
    $("#importError").hidden = true;
    $("#startImport").disabled = false;
  } catch {
    state.importing = null;
    $("#importFileName").textContent = "选择 JSON 文件";
    $("#importError").textContent = "文件不是合法的 JSON";
    $("#importError").hidden = false;
    $("#startImport").disabled = true;
  }
}

async function submitImport(event) {
  event.preventDefault();
  if (!state.importing) return;
  const mode = $('input[name="importMode"]:checked').value;
  if (mode === "replace" && !window.confirm("替换会清空当前全部日程（自动备份），确定继续？")) {
    return;
  }
  const button = $("#startImport");
  button.disabled = true;
  try {
    const result = await api(`/api/import?mode=${mode}`, {
      method: "POST",
      body: state.importing.text,
    });
    closeDialog(importDialog);
    const parts = [`导入 ${result.imported} 条`];
    if (result.skipped) parts.push(`跳过 ${result.skipped} 条`);
    if (result.deleted) parts.push(`清除 ${result.deleted} 条`);
    if (result.failures?.length) parts.push(`失败 ${result.failures.length} 条`);
    toast("导入完成", parts.join("，"), result.failures?.length ? "warn" : "success");
    refresh();
  } catch (error) {
    const box = $("#importError");
    box.textContent = error.message;
    box.hidden = false;
  } finally {
    button.disabled = false;
  }
}

async function exportData() {
  try {
    const document = await api("/api/export?includeDeleted=0");
    const blob = new Blob([JSON.stringify(document, null, 2)], {
      type: "application/json",
    });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `agenda-${dateKey(Date.now())}.json`;
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast("已导出", `${document.events?.length ?? 0} 个日程`, "success");
  } catch (error) {
    toast("导出失败", error.message, "error");
  }
}

/* ------------------------------ 维护 ------------------------------ */

async function previewMaintenance(kind) {
  const key = kind;
  try {
    const result = await api(`/api/maintenance/preview?kind=${kind}`);
    state.maintenance[key] = { count: result.count, cutoff: result.cutoff };
    const label = kind === "archive" ? "归档" : "回收站";
    const target = $(`#${kind}Preview`);
    target.textContent =
      result.count > 0
        ? `可清理 ${result.count} 条 · 截止 ${fmtMonthDay(result.cutoff)}`
        : "没有可清理的记录";
    $(`[data-purge="${kind}"]`).disabled = result.count === 0;
  } catch (error) {
    toast("预览失败", error.message, "error");
  }
}

async function purgeMaintenance(kind) {
  const info = state.maintenance[kind];
  const label = kind === "archive" ? "归档" : "回收站";
  if (!info.count) return;
  if (!window.confirm(`确定永久删除 ${info.count} 条${label}记录？清理前会自动备份。`)) {
    return;
  }
  try {
    const result = await api("/api/maintenance/purge", {
      method: "POST",
      body: JSON.stringify({ kind, dryRun: false }),
    });
    toast(
      "清理完成",
      result.backupPath ? `已备份到 ${result.backupPath}` : `删除 ${result.count} 条`,
      "success",
      6000,
    );
    state.maintenance[kind] = { count: 0, cutoff: info.cutoff };
    $(`#${kind}Preview`).textContent = "已清理";
    $(`[data-purge="${kind}"]`).disabled = true;
    refresh();
  } catch (error) {
    toast("清理失败", error.message, "error");
  }
}

/* ------------------------------ 提醒轮询与通知 ------------------------------ */

function updateNotifyButton() {
  const button = $("#notifyBtn");
  const granted = "Notification" in window && Notification.permission === "granted";
  button.classList.toggle("active", granted);
  button.title = granted ? "浏览器通知已开启" : "开启浏览器通知";
  button.setAttribute("aria-label", button.title);
}

async function enableNotifications() {
  if (!("Notification" in window)) {
    toast("当前浏览器不支持通知", "仍会在页面内用浮层提醒", "warn");
    return;
  }
  if (Notification.permission === "granted") {
    toast("通知已开启", "", "success");
    return;
  }
  const permission = await Notification.requestPermission();
  updateNotifyButton();
  if (permission === "granted") toast("通知已开启", "提醒到点时会弹出系统通知", "success");
  else toast("未开启通知", "仍会在页面内显示提醒", "warn");
}

function showReminder(event) {
  const time = fmtTime(event.startAt);
  const body = `${event.title} · ${time}`;
  toast("日程提醒", body, "info", 8000);
  if ("Notification" in window && Notification.permission === "granted") {
    try {
      new Notification(event.important ? "重要日程提醒" : "日程提醒", {
        body,
        tag: `agenda-${event.id}`,
      });
    } catch {
      /* 系统通知失败时保留页面浮层 */
    }
  }
}

async function pollReminders() {
  if (state.ticking || document.hidden) return;
  state.ticking = true;
  try {
    const result = await api("/api/reminders/tick", { method: "POST" });
    if (result?.delivered?.length) {
      for (const reminder of result.delivered) {
        try {
          const data = await api(`/api/events/${encodeURIComponent(reminder.eventId)}`);
          showReminder(data.event);
        } catch {
          /* 事件可能已删除 */
        }
      }
    }
  } catch {
    /* 提醒轮询失败不打扰用户 */
  } finally {
    state.ticking = false;
  }
}

/* ------------------------------ 事件绑定与启动 ------------------------------ */

function bindEvents() {
  searchInput.addEventListener("input", queueSearch);
  searchInput.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      clearTimeout(searchTimer);
      runSearch();
    }
    if (event.key === "Escape") {
      searchInput.value = "";
      runSearch();
      searchInput.blur();
    }
  });

  $$(".tabs button").forEach((button) => {
    button.addEventListener("click", () => setView(button.dataset.view));
  });

  statusFilter.addEventListener("click", (event) => {
    const button = event.target.closest("button[data-status]");
    if (!button) return;
    state.filter.status = button.dataset.status;
    $$("button", statusFilter).forEach((item) => item.classList.toggle("active", item === button));
    refresh();
  });

  importantFilter.addEventListener("change", () => {
    state.filter.importantOnly = importantFilter.checked;
    refresh();
  });

  $("#newBtn").addEventListener("click", () => {
    const now = Date.now();
    const rounded = Math.ceil(now / (30 * MINUTE)) * 30 * MINUTE;
    openNewAt(startOfDay(rounded), (rounded - startOfDay(rounded)) / MINUTE);
  });

  $("#exportBtn").addEventListener("click", exportData);
  $("#importBtn").addEventListener("click", () => {
    resetImportDialog();
    showDialog(importDialog);
  });
  $("#maintenanceBtn").addEventListener("click", () => {
    $("#maintenanceError").hidden = true;
    showDialog(maintenanceDialog);
  });
  $("#notifyBtn").addEventListener("click", enableNotifications);

  $$("[data-close-dialog]").forEach((button) => {
    button.addEventListener("click", () => closeDialog(button.closest("dialog")));
  });

  $("#evHasEnd").addEventListener("change", () => {
    const enabled = $("#evHasEnd").checked;
    $("#endFields").hidden = !enabled;
    if (enabled) {
      const start = combine($("#evDate").value, $("#evStartTime").value);
      if (Number.isFinite(start)) {
        const end = start + HOUR;
        $("#evEndDate").value = toDateInput(end);
        $("#evEndTime").value = toTimeInput(end);
      }
    }
  });

  $("#addReminder").addEventListener("click", () => addReminderRow({ kind: "relative", minutes: 30 }));
  editorForm.addEventListener("submit", saveEditor);
  $("#toggleEvent").addEventListener("click", toggleComplete);
  $("#deleteEvent").addEventListener("click", deleteEvent);
  $("#restoreEvent").addEventListener("click", restoreEvent);

  $("#importFile").addEventListener("change", (event) => {
    pickImportFile(event.target.files?.[0]);
  });
  $("#importDrop").addEventListener("dragover", (event) => {
    event.preventDefault();
    $("#importDrop").classList.add("dragging");
  });
  $("#importDrop").addEventListener("dragleave", () => {
    $("#importDrop").classList.remove("dragging");
  });
  $("#importDrop").addEventListener("drop", (event) => {
    event.preventDefault();
    $("#importDrop").classList.remove("dragging");
    pickImportFile(event.dataTransfer?.files?.[0]);
  });
  importForm.addEventListener("submit", submitImport);

  $$("[data-preview]").forEach((button) => {
    button.addEventListener("click", () => previewMaintenance(button.dataset.preview));
  });
  $$("[data-purge]").forEach((button) => {
    button.addEventListener("click", () => purgeMaintenance(button.dataset.purge));
  });

  document.addEventListener("keydown", (event) => {
    const target = event.target;
    const typing =
      target instanceof HTMLElement &&
      (target.matches("input, textarea, select") || target.isContentEditable);
    if (hasOpenDialog() || typing) return;
    if (event.key === "/") {
      event.preventDefault();
      searchInput.focus();
    } else if (event.key === "n" || event.key === "N") {
      event.preventDefault();
      $("#newBtn").click();
    } else if (event.key === "ArrowLeft" && state.view === "week") {
      state.anchor = addDays(state.anchor, -7);
      refresh();
    } else if (event.key === "ArrowRight" && state.view === "week") {
      state.anchor = addDays(state.anchor, 7);
      refresh();
    }
  });
}

function startClock() {
  updateTodayLabel();
  setTimeout(pollReminders, 2500);
  setInterval(pollReminders, 60_000);
  setInterval(() => {
    updateTodayLabel();
    const line = $(".now-line");
    if (line) {
      const today = startOfDay(Date.now());
      line.style.top = `${(((Date.now() - today) / HOUR) * HOUR_HEIGHT).toFixed(1)}px`;
    }
  }, 60_000);
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) {
      updateTodayLabel();
      pollReminders();
    }
  });
}

async function boot() {
  updateTodayLabel();
  updateNotifyButton();
  bindEvents();
  startClock();
  await refresh();
}

boot();
