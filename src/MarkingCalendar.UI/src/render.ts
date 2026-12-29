import type {
  AppViewModel,
  CalendarEventViewModel,
  CategoryId,
  ChangedFieldViewModel,
  ChangeBatchViewModel,
  ChangeCountsViewModel,
  ChangeSummaryViewModel,
  CommandSink,
  UiCommand,
  ProductListGroup,
  ProductListRow,
  ThemePreference,
} from "./contracts";
import {
  buildUpcoming,
  filterEvents,
  groupFeed,
  highlightSegments,
  normalize,
  visibleCounts,
  type FeedCard,
  type FeedMonth,
} from "./feed";
import { codeDigits, searchProducts, type CodeMatch } from "./productSearch";
import { wordDiff, type DiffSegment } from "./wordDiff";
import { createProductGroupIcon } from "./productGroupIcon";
import { createPrintCalendar } from "./printCalendar";

const MONTHS = [
  "январь", "февраль", "март", "апрель", "май", "июнь",
  "июль", "август", "сентябрь", "октябрь", "ноябрь", "декабрь",
] as const;
const WEEKDAYS = ["вс", "пн", "вт", "ср", "чт", "пт", "сб"] as const;
const RU_COLLATOR = new Intl.Collator("ru-RU", { sensitivity: "base" });

const CHANGE_LABELS = {
  moved: "Перенесено",
  added: "Добавлено",
  changed: "Изменено",
  removed: "Удалено",
} as const;
const THEME_LABELS: Record<ThemePreference, string> = {
  auto: "Авто",
  light: "Светлая",
  dark: "Тёмная",
};
const GUIDE_STORAGE_KEY = "marking-calendar.guide.v2";
const GUIDE_STEPS = [
  {
    target: "feed",
    selector: '[data-guide="feed"]',
    title: "Лента событий",
    text: "События собраны по датам. «Подробнее» открывает полное описание и ссылку на источник.",
  },
  {
    target: "filters",
    selector: '[data-guide="filters"]',
    title: "Фильтры",
    text: "«Мой профиль» сохраняет выбор групп. «Временный отбор» действует только сейчас. Ctrl+K вернёт к поиску событий.",
  },
  {
    target: "changes",
    selector: '[data-guide="changes"]',
    title: "История изменений",
    text: "Здесь видны добавления, переносы, правки и удаления. Число у вкладки показывает новые проверки с изменениями.",
  },
  {
    target: "settings",
    selector: '[data-guide="settings"]',
    title: "Настройки и справка",
    text: "Профиль и справка находятся в меню «?». Тема выбирается рядом, в верхней панели.",
  },
] as const;

type ActiveView = "calendar" | "changes";
type OpenDialog = { readonly kind: "about" | "support" | "profile" | "products" } | {
  readonly kind: "events";
  readonly cardKey: string;
  readonly date: string;
  readonly group: string;
  readonly eventIds: ReadonlyArray<string>;
};

interface ProfileDraft {
  readonly roles: Set<string>;
  readonly sectors: Set<string>;
  readonly manualGroups: Map<string, boolean>;
  groups: Set<string>;
}

interface UiState {
  readonly activeCategories: Set<CategoryId>;
  readonly selectedGroups: Set<string>;
  readonly dismissedNoticeIds: Set<string>;
  readonly dismissedGroupSuggestions: Set<string>;
  initialized: boolean;
  groupMode: "mine" | "all";
  browsingGroups: Set<string> | null;
  query: string;
  groupQuery: string;
  showPast: boolean;
  onlyChanged: boolean;
  visibleDayLimit: number;
  activeView: ActiveView;
  dialog: OpenDialog | null;
  helpOpen: boolean;
  guideStep: number | null;
  theme: ThemePreference;
  historyMode: "mine" | "all";
  hasSelectedGroups: boolean;
  productsQuery: string;
  productsGroupId: string | null;
}

export interface MountedApp {
  update(model: AppViewModel): void;
  openChanges(batchId: string): void;
}

export function mountApp(root: HTMLElement, send: CommandSink): MountedApp {
  return new TimelineRenderer(root, send);
}

export function renderApp(root: HTMLElement, model: AppViewModel, send: CommandSink): void {
  mountApp(root, send).update(model);
}

class TimelineRenderer implements MountedApp {
  private readonly state: UiState = {
    activeCategories: new Set<CategoryId>(),
    selectedGroups: new Set<string>(),
    dismissedNoticeIds: new Set<string>(),
    dismissedGroupSuggestions: new Set<string>(),
    initialized: false,
    groupMode: "all",
    browsingGroups: null,
    query: "",
    groupQuery: "",
    showPast: false,
    onlyChanged: false,
    visibleDayLimit: 90,
    activeView: "calendar",
    dialog: null,
    helpOpen: false,
    guideStep: null,
    theme: "auto",
    historyMode: "all",
    hasSelectedGroups: false,
    productsQuery: "",
    productsGroupId: null,
  };
  private model: AppViewModel | null = null;
  private filteredEvents: ReadonlyArray<CalendarEventViewModel> = [];
  private selectionRevision = 0;
  private pendingSelection = 0;
  private pendingHistoryBatch: string | null = null;
  private exporting = false;
  private confirmed: AppViewModel | null = null;
  private savingProfile = false;
  private themeRequest = 0;
  private readonly cards = new Map<string, FeedCard>();
  private dialogController: DialogController | null = null;
  private profileDraft: ProfileDraft | null = null;
  private activeYear: number | null = null;
  private historyKey = "";
  private readonly viewScroll = { calendar: 0, changes: 0 };
  private guideCompleted: boolean;
  private guideReturn: { view: ActiveView; top: number } | null = null;
  private guideOpener: HTMLElement | null = null;
  private dismissedUpdateVersion: string | null = null;

  public constructor(
    private readonly root: HTMLElement,
    private readonly send: CommandSink,
  ) {
    this.guideCompleted = this.readGuideCompletion();
    this.mountShell();
    this.bindShell();
    this.bindNavigation();
    window.addEventListener("beforeprint", () => { if (this.model && !this.exporting) this.preparePrintCalendar(); });
  }

  public update(model: AppViewModel): void {
    const scrolling = this.root.ownerDocument.scrollingElement;
    const scrollTop = scrolling?.scrollTop ?? 0;
    const overlayBefore = this.overlayContent();
    const calendarBefore = this.calendarContent();
    const revision = model.selectionRevision ?? 0;
    if (revision >= (this.confirmed?.selectionRevision ?? 0)) this.confirmed = model;
    const selectionIsCurrent = this.confirmed === model && revision >= this.pendingSelection;
    this.selectionRevision = Math.max(this.selectionRevision, revision);
    if (selectionIsCurrent) this.pendingSelection = 0;
    this.model = !selectionIsCurrent && this.model
      ? { ...model, selectedGroups: Array.from(this.state.selectedGroups), profile: this.model.profile }
      : model;
    this.initializeState(model, selectionIsCurrent);
    if (this.savingProfile && selectionIsCurrent && revision === this.selectionRevision) {
      this.savingProfile = false;
      this.state.dialog = null;
      this.profileDraft = null;
      this.state.groupMode = this.state.historyMode = model.hasSelectedGroups ? "mine" : "all";
      this.state.browsingGroups = null;
      this.state.activeCategories.clear();
      for (const id of model.profile.roleCategories.length ? model.profile.roleCategories : model.categories.map(item => item.id)) {
        this.state.activeCategories.add(id);
      }
      this.closeOverlay(true);
    }
    this.applyTheme(model);
    this.renderHeader();
    if (calendarBefore !== this.calendarContent()) {
      this.renderGroups();
      this.renderCategories();
      this.renderCalendar();
    }
    this.renderHistory();
    this.renderViews();
    if (!this.requireModel().profile.onboardingCompleted && this.state.dialog === null) {
      this.state.dialog = { kind: "profile" };
      this.profileDraft = this.createProfileDraft();
    } else if (this.requireModel().profile.onboardingCompleted
      && !this.guideCompleted
      && this.state.guideStep === null
      && this.state.dialog === null) {
      this.state.guideStep = 0;
    }
    if (!this.savingProfile && (!this.dialogController || overlayBefore !== this.overlayContent())) this.renderOverlay();
    const status = this.root.querySelector<HTMLElement>(".products-status");
    if (status && model.products) status.textContent = this.productStatus(model);
    this.updateAboutStatus();
    this.renderAppUpdatePrompt();
    if (model.toast) showToast(
      required(this.root.querySelector<HTMLElement>(".toast")),
      model.toast,
      (batchId) => this.openHistoryBatch(batchId),
    );
    if (scrolling) scrolling.scrollTop = scrollTop;
  }

  public openChanges(batchId: string): void {
    if (!batchId) return;
    this.state.dismissedNoticeIds.add(batchId);
    if (this.state.dialog?.kind === "profile") {
      this.pendingHistoryBatch = batchId;
      const feedback = required(this.root.querySelector<HTMLElement>(".profile-dialog .dialog-feedback"));
      feedback.textContent = "Проверка откроется после закрытия настроек профиля.";
      feedback.hidden = false;
      return;
    }
    if (this.state.guideStep !== null) this.completeGuide();
    this.state.dialog = null;
    this.closeOverlay(false);
    this.openHistoryBatch(batchId);
  }

  private exportCalendar(type: "exportCalendar" | "printCalendar" | "saveCalendarPdf"): void {
    const events = this.filteredEvents;
    const count = events.length;
    if (!count || this.exporting) return;
    const opener = this.root.querySelector<HTMLButtonElement>(".print-actions button:focus");
    const output = required(this.root.querySelector<HTMLElement>(".export-result"));
    output.replaceChildren();
    output.hidden = true;
    if (type !== "exportCalendar") this.preparePrintCalendar();
    const pending = this.send(type === "exportCalendar"
      ? { type, eventIds: events.map(event => event.id) } : { type });
    if (!pending) return;
    this.exporting = true;
    this.updateExportActions();
    pending.then(({ ok, message }) => {
      this.exporting = false;
      this.updateExportActions();
      if (document.activeElement === document.body) opener?.focus({ preventScroll: true });
      if (ok && !message) return; // Save cancelled, or the system print dialog opened.
      const text = ok ? `Сохранено · ${message} · ${pluralEvents(count)}`
        : message ?? "Не удалось выполнить команду. Повторите попытку.";
      showToast(output, { kind: ok ? "success" : "error", message: text, action: null, batchId: null });
      if (!ok && events === this.filteredEvents) {
        const retry = actionButton("Повторить");
        retry.className = "toast-action";
        retry.addEventListener("click", () => {
          opener?.focus({ preventScroll: true });
          this.exportCalendar(type);
        });
        output.querySelector("span")?.after(retry);
      }
    });
  }

  private updateExportActions(): void {
    const count = this.filteredEvents.length;
    for (const button of this.root.querySelectorAll<HTMLButtonElement>(".print-actions button")) {
      button.disabled = !count || this.exporting;
      button.title = `Все события по текущим фильтрам · ${count}`;
    }
    required(this.root.querySelector('[data-action="export-calendar"]')).textContent = `Сохранить ICS · ${count}`;
  }

  private runAction(command: UiCommand, button?: HTMLButtonElement): void {
    const dialog = this.root.querySelector<HTMLElement>(".modal-layer .dialog");
    const status = required(this.root.querySelector<HTMLElement>(dialog ? ".dialog-feedback" : ".toast"));
    status.hidden = true;
    status.replaceChildren();
    if (button) button.disabled = true;
    this.send(command)?.then(({ ok, message }) => {
      if (!ok && button) button.disabled = false;
      if (ok && !command.type.startsWith("copy")) return;
      const text = ok ? (command.type === "copySupportUrl" ? "Ссылка скопирована" : "Сводка скопирована")
        : message ?? "Не удалось выполнить команду.";
      showToast(status, { kind: ok ? "success" : "error", message: text, action: null, batchId: null });
    });
  }

  private preparePrintCalendar(): void {
    const model = this.requireModel();
    const categories = model.categories.filter(category => this.selectedCategories().has(category.id)).map(category => category.label);
    const selected = this.calendarGroups();
    const groups = model.groups.filter(group => selected.has(group.key)).map(group => group.name);
    const groupFilter = this.state.groupMode === "mine" ? `Мои группы: ${groups.join(", ")}`
      : groups.length === model.groups.length ? "Все группы" : `Выбранные группы: ${groups.join(", ")}`;
    const filters = [
      groupFilter,
      `Категории: ${categories.join(", ")}`,
      this.state.showPast ? "Включая прошедшие события" : `С ${model.today.slice(5, 7)}.${model.today.slice(0, 4)} и продолжающиеся периоды`,
      ...(this.state.onlyChanged ? ["Правки за сегодня и 60 предыдущих дней"] : []),
      ...(this.state.query.trim().length >= 2 ? [`Поиск: ${this.state.query.trim()}`] : []),
    ].join(" · ");
    this.root.querySelector(".print-calendar")?.remove();
    this.root.append(createPrintCalendar(this.filteredEvents, model.updatedAt, filters));
  }

  private mountShell(): void {
    this.root.innerHTML = `
      <div class="app-shell">
        <header class="topbar">
          <div class="brand"><span class="brand-mark" aria-hidden="true">К</span><div><h1>Календарь маркировки</h1><span class="brand-sub">Честный Знак</span></div></div>
          <nav class="view-tabs" aria-label="Разделы">
            <button type="button" class="view-tab is-active" data-view="calendar" aria-current="page">Календарь</button>
            <button type="button" class="view-tab" data-view="changes" data-guide="changes">Изменения<span class="history-badge"></span></button>
          </nav>
          <div class="theme-control"><span>Тема</span><div class="theme-menu-control"><button type="button" class="theme-current" data-theme-current aria-label="Выбрать тему" aria-haspopup="listbox" aria-expanded="false"></button><div class="theme-menu" role="listbox" aria-label="Темы оформления" hidden><button type="button" role="option" data-theme="auto">Авто</button><button type="button" role="option" data-theme="light">Светлая</button><button type="button" role="option" data-theme="dark">Тёмная</button></div></div></div>
          <button class="status" type="button" data-action="refresh"><span class="status-dot"></span><span class="status-copy" aria-live="polite"><span class="status-action"></span><strong></strong><small class="status-checked-at"></small><small class="status-updated-at"></small><small class="status-products"></small></span></button>
          <div class="help-control" data-guide="settings">
            <button class="help-button" type="button" aria-label="Справка" aria-haspopup="menu" aria-controls="help-menu" aria-expanded="false" data-action="help">?</button>
            <div class="help-menu" id="help-menu" role="menu" aria-label="Справка" hidden>
              <button type="button" role="menuitem" data-action="guide">Краткий обзор</button>
              <button type="button" role="menuitem" data-action="profile">Настроить профиль</button>
              <button type="button" role="menuitem" data-action="products">Товарные перечни</button>
              <button type="button" role="menuitem" data-action="support">Поддержать разработку</button>
              <button type="button" role="menuitem" data-action="about">О программе и настройки</button>
            </div>
          </div>
        </header>
        <div class="layout">
          <aside class="sidebar" id="calendar-filters" aria-label="Фильтры календаря" data-guide="filters">
            <button type="button" class="skip-link" data-action="skip-to-search">К поиску событий · Ctrl+K</button>
            <section class="sidebar-section" data-section="groups">
              <h2><label for="group-query">Товарные группы</label></h2>
              <div class="group-mode" aria-label="Режим товарных групп">
                <button type="button" data-group-mode="mine" aria-pressed="false">Мой профиль</button>
                <button type="button" data-group-mode="all" aria-pressed="true">Временный отбор</button>
              </div>
              <small class="group-hint"></small>
              <input class="filter-field" type="search" id="group-query" data-filter="group-query" aria-describedby="group-summary" placeholder="Найти в списке групп">
              <small id="group-summary" class="group-summary" aria-live="polite"></small>
              <div class="group-selection" role="group" aria-label="Временный отбор во всём списке">
                <button type="button" class="secondary-button" data-select-groups="all" disabled></button>
                <button type="button" class="secondary-button" data-select-groups="none" disabled></button>
              </div>
              <div class="group-list"></div>
            </section>
            <section class="sidebar-section" data-section="categories"><h2>Категории</h2><div class="category-list"></div></section>
            <section class="sidebar-section" data-section="past">
              <label class="toggle"><input type="checkbox" data-filter="changed"> С недавними правками</label>
              <small>Сегодня и 60 предыдущих дней</small>
              <button type="button" class="text-button" data-action="recent-history">Все правки и удаления в истории</button>
              <label class="toggle"><input type="checkbox" data-filter="past"> Показать прошедшие</label>
            </section>
            <button type="button" class="secondary-button close-filters" data-action="close-filters">К событиям</button>
          </aside>
          <main class="content">
            <section class="calendar-view" aria-label="Календарь">
              <section class="group-suggestions" aria-label="Новые товарные группы" hidden></section>
              <div class="calendar-controls">
                <button type="button" class="skip-link" data-action="skip-to-filters">К фильтрам</button>
                <button type="button" class="secondary-button" data-action="toggle-filters" aria-controls="calendar-filters" aria-expanded="false" hidden>Фильтры</button>
                <input class="filter-field feed-search-field" type="search" data-filter="query" aria-keyshortcuts="Control+k" aria-label="Поиск событий от 2 символов" placeholder="Поиск событий от 2 символов" title="Поиск событий · Ctrl+K">
                <nav class="year-jump" aria-label="Переход по годам">
                  <button type="button" data-year-direction="previous" aria-label="Предыдущий год">‹</button>
                  <div class="year-menu-control">
                    <button type="button" class="year-current" data-year-current aria-label="Выбрать год" aria-haspopup="listbox" aria-expanded="false"></button>
                    <div class="year-menu" role="listbox" aria-label="Доступные годы" hidden></div>
                  </div>
                  <button type="button" data-year-direction="next" aria-label="Следующий год">›</button>
                </nav>
                <div class="print-actions">
                  <button type="button" class="secondary-button export-calendar" data-action="export-calendar" disabled>Сохранить ICS · 0</button>
                  <button type="button" class="secondary-button" data-action="save-calendar-pdf" disabled>Сохранить PDF</button>
                  <button type="button" class="secondary-button" data-action="print-calendar" disabled>Печать</button>
                </div>
                <div class="export-result" role="status" hidden></div>
              </div>
              <div class="feed-toolbar"><span class="filter-summary"></span><span class="feed-status" aria-live="polite"></span><button type="button" data-action="reset-filters">Сбросить отбор и поиск</button></div>
              <section class="upcoming" aria-label="Ближайшие события" hidden></section>
              <div class="timeline-feed" data-guide="feed"></div>
              <div class="load-more"></div>
            </section>
            <section class="changes-view" aria-label="История изменений" hidden>
              <div class="section-heading"><h2>История изменений</h2><div class="history-mode group-mode" aria-label="Изменения по товарным группам" hidden><button type="button" data-history-mode="mine" aria-pressed="false">Мои группы</button><button type="button" data-history-mode="all" aria-pressed="true">Все</button></div></div>
              <div class="history-list"></div>
            </section>
          </main>
        </div>
        <aside class="app-update-prompt" role="status" aria-live="polite" hidden></aside>
        <div class="toast" role="status" aria-live="polite" hidden></div>
      </div>
      <div class="modal-layer" hidden></div>`;
  }

  private bindShell(): void {
    required(this.root.querySelector<HTMLButtonElement>('[data-action="refresh"]'))
      .addEventListener("click", () => this.send({ type: "refresh" }));
    required(this.root.querySelector('[data-action="recent-history"]')).addEventListener("click", () => {
      this.state.historyMode = "all";
      this.renderHistory();
      this.activateView("changes");
    });
    this.root.querySelectorAll<HTMLButtonElement>(".view-tab").forEach((tab) => tab.addEventListener("click", () => {
      this.activateView(tab.dataset.view === "changes" ? "changes" : "calendar");
    }));
    required(this.root.querySelector<HTMLInputElement>('[data-filter="query"]')).addEventListener("input", (event) => {
      this.state.query = (event.currentTarget as HTMLInputElement).value;
      this.applyFilters();
    });
    required(this.root.querySelector<HTMLInputElement>('[data-filter="group-query"]')).addEventListener("input", (event) => {
      this.state.groupQuery = (event.currentTarget as HTMLInputElement).value;
      this.renderGroups();
    });
    required(this.root.querySelector<HTMLInputElement>('[data-filter="past"]')).addEventListener("change", (event) => {
      this.state.showPast = (event.currentTarget as HTMLInputElement).checked;
      this.state.visibleDayLimit = this.state.showPast ? Number.MAX_SAFE_INTEGER : 90;
      const today = this.requireModel().today;
      this.activeYear = Number(today.slice(0, 4));
      this.renderGroups();
      this.renderCategories();
      this.renderCalendar();
      this.root.ownerDocument.defaultView?.requestAnimationFrame(() => this.scrollToFeedDate(today));
    });
    required(this.root.querySelector<HTMLInputElement>('[data-filter="changed"]')).addEventListener("change", (event) => {
      this.state.onlyChanged = (event.currentTarget as HTMLInputElement).checked;
      this.applyFilters();
    });
    const themeCurrent = required(this.root.querySelector<HTMLButtonElement>("[data-theme-current]"));
    const themeMenu = required(this.root.querySelector<HTMLElement>(".theme-menu"));
    const themeOptions = Array.from(themeMenu.querySelectorAll<HTMLButtonElement>('[role="option"]'));
    const openThemeMenu = (focusIndex?: number): void => {
      themeMenu.hidden = false;
      themeCurrent.setAttribute("aria-expanded", "true");
      if (focusIndex !== undefined) themeOptions[focusIndex]?.focus();
    };
    themeCurrent.addEventListener("click", () => {
      if (themeMenu.hidden) openThemeMenu();
      else this.closeThemeMenu();
    });
    themeCurrent.addEventListener("keydown", (event) => {
      if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
      event.preventDefault();
      openThemeMenu(event.key === "ArrowDown" ? 0 : themeOptions.length - 1);
    });
    themeMenu.addEventListener("keydown", (event) => {
      if (event.key === "Escape") {
        event.preventDefault();
        this.closeThemeMenu();
        themeCurrent.focus();
        return;
      }
      if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
      event.preventDefault();
      const current = themeOptions.indexOf(document.activeElement as HTMLButtonElement);
      const offset = event.key === "ArrowDown" ? 1 : -1;
      themeOptions[(current + offset + themeOptions.length) % themeOptions.length]?.focus();
    });
    themeMenu.addEventListener("click", (event) => {
      const theme = event.target instanceof Element
        ? event.target.closest<HTMLButtonElement>("[data-theme]")?.dataset.theme
        : undefined;
      if (theme !== "auto" && theme !== "light" && theme !== "dark") return;
      this.state.theme = theme;
      this.applyTheme(this.requireModel());
      this.renderThemePicker();
      this.closeThemeMenu();
      themeCurrent.focus();
      const request = ++this.themeRequest;
      this.savePreference({ type: "setTheme", theme })?.then(result => {
        if (result.ok || request !== this.themeRequest) return;
        this.state.theme = this.requireModel().theme;
        this.applyTheme(this.requireModel());
        this.renderThemePicker();
        this.preferenceError(result.message);
      });
    });
    required(this.root.querySelector<HTMLElement>(".group-list")).addEventListener("change", (event) => {
      const checkbox = event.target instanceof HTMLInputElement ? event.target.closest<HTMLInputElement>("[data-group]") : null;
      if (!checkbox?.dataset.group) return;
      const selected = this.state.groupMode === "mine"
        ? this.state.selectedGroups
        : this.state.browsingGroups ??= new Set(this.calendarGroups());
      if (checkbox.checked) selected.add(checkbox.dataset.group);
      else selected.delete(checkbox.dataset.group);
      this.applyGroupSelection();
    });
    this.root.querySelectorAll<HTMLButtonElement>("[data-select-groups]").forEach((button) => button.addEventListener("click", () => {
      this.state.groupMode = "all";
      this.state.browsingGroups = button.dataset.selectGroups === "all"
        ? new Set(this.requireModel().groups.map(group => group.key))
        : new Set<string>();
      this.applyGroupSelection();
    }));
    this.root.querySelectorAll<HTMLButtonElement>("[data-group-mode]").forEach((button) => button.addEventListener("click", () => {
      this.state.groupMode = button.dataset.groupMode === "mine" ? "mine" : "all";
      this.applyFilters();
    }));
    const categoryList = required(this.root.querySelector<HTMLElement>(".category-list"));
    categoryList.addEventListener("click", (event) => {
      const button = event.target instanceof Element ? event.target.closest<HTMLButtonElement>("[data-category]") : null;
      if (button?.dataset.category) this.toggleCategory(button.dataset.category as CategoryId);
    });
    categoryList.addEventListener("keydown", (event) => {
      if (event.key !== "Enter" && event.key !== " ") return;
      const button = event.target instanceof Element ? event.target.closest<HTMLButtonElement>("[data-category]") : null;
      if (!button?.dataset.category) return;
      event.preventDefault();
      this.toggleCategory(button.dataset.category as CategoryId);
    });
    required(this.root.querySelector<HTMLButtonElement>('[data-action="reset-filters"]')).addEventListener("click", () => this.resetFilters());
    for (const [action, type] of [
      ["export-calendar", "exportCalendar"], ["print-calendar", "printCalendar"], ["save-calendar-pdf", "saveCalendarPdf"],
    ] as const) {
      required(this.root.querySelector(`[data-action="${action}"]`)).addEventListener("click", () => this.exportCalendar(type));
    }
    required(this.root.querySelector<HTMLElement>(".load-more")).addEventListener("click", (event) => {
      if (!(event.target instanceof Element) || !event.target.closest('[data-action="load-more"]')) return;
      this.state.visibleDayLimit += 90;
      this.renderCalendar();
    });
    required(this.root.querySelector<HTMLElement>(".timeline-feed")).addEventListener("click", (event) => {
      const button = event.target instanceof Element ? event.target.closest<HTMLButtonElement>("[data-card-key]") : null;
      const card = button?.dataset.cardKey ? this.cards.get(button.dataset.cardKey) : null;
      if (card) this.openCard(card, button ?? undefined);
    });
    this.root.querySelectorAll<HTMLButtonElement>("[data-history-mode]").forEach((button) => button.addEventListener("click", () => {
      this.state.historyMode = button.dataset.historyMode === "mine" ? "mine" : "all";
      this.renderHistory();
      this.markDisplayedHistory();
    }));
    required(this.root.querySelector<HTMLElement>(".history-list")).addEventListener("click", (event) => {
      const copy = event.target instanceof Element ? event.target.closest<HTMLButtonElement>("[data-copy-batch]") : null;
      if (copy?.dataset.copyBatch) {
        this.runAction({ type: "copyBatch", batchId: copy.dataset.copyBatch, ...(copy.hasAttribute("data-mine") ? { mineOnly: true } : {}) });
        return;
      }
    });
    required(this.root.querySelector<HTMLElement>(".upcoming")).addEventListener("click", (event) => {
      const button = event.target instanceof Element
        ? event.target.closest<HTMLButtonElement>("[data-upcoming-date], [data-upcoming-more]")
        : null;
      if (!button) return;
      const date = button.dataset.upcomingDate ?? button.dataset.upcomingMore;
      if (date) this.scrollToFeedDate(date, true);
    });
    required(this.root.querySelector<HTMLElement>(".group-suggestions")).addEventListener("click", (event) => {
      const button = event.target instanceof Element ? event.target.closest<HTMLButtonElement>("[data-add-group], [data-hide-group]") : null;
      const key = button?.dataset.addGroup ?? button?.dataset.hideGroup;
      if (!button || !key) return;
      if (button.dataset.addGroup) {
        this.state.selectedGroups.add(key);
        this.state.hasSelectedGroups = true;
        this.state.groupMode = "mine";
        this.state.historyMode = "mine";
        this.sendSelectedGroups();
        this.applyFilters();
      } else {
        this.state.dismissedGroupSuggestions.add(key);
        this.savePreference({ type: "hideGroupSuggestion", key })?.then(result => {
          if (result.ok) return;
          this.state.dismissedGroupSuggestions.delete(key);
          this.renderGroupSuggestions();
          this.preferenceError(result.message);
        });
        this.renderGroupSuggestions();
      }
    });
    const yearCurrent = required(this.root.querySelector<HTMLButtonElement>("[data-year-current]"));
    const yearMenu = required(this.root.querySelector<HTMLElement>(".year-menu"));
    yearCurrent.addEventListener("click", () => {
      yearMenu.hidden = !yearMenu.hidden;
      yearCurrent.setAttribute("aria-expanded", String(!yearMenu.hidden));
      if (!yearMenu.hidden) {
        const current = yearMenu.querySelector<HTMLElement>('[aria-selected="true"]');
        current?.focus({ preventScroll: true });
        current?.scrollIntoView?.({ block: "nearest" });
      }
    });
    yearCurrent.addEventListener("keydown", event => {
      if (event.key === "ArrowDown" || event.key === "ArrowUp") { event.preventDefault(); yearCurrent.click(); }
    });
    yearMenu.addEventListener("keydown", event => {
      if (event.key === "Tab") { this.closeYearMenu(); yearCurrent.focus(); return; }
      if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
      event.preventDefault();
      const items = Array.from(yearMenu.querySelectorAll<HTMLButtonElement>("[data-year]"));
      const index = items.indexOf(document.activeElement as HTMLButtonElement);
      const next = event.key === "Home" ? 0 : event.key === "End" ? items.length - 1
        : index + (event.key === "ArrowDown" ? 1 : -1);
      items[next]?.focus();
    });
    yearMenu.addEventListener("click", (event) => {
      const button = event.target instanceof Element ? event.target.closest<HTMLButtonElement>("[data-year]") : null;
      if (button?.dataset.year) this.jumpToYear(button.dataset.year);
    });
    this.root.querySelectorAll<HTMLButtonElement>("[data-year-direction]").forEach((button) => button.addEventListener("click", () => {
      const offset = button.dataset.yearDirection === "previous" ? -1 : 1;
      const years = Array.from(yearMenu.querySelectorAll<HTMLButtonElement>("[data-year]"), (item) => Number(item.dataset.year));
      const nextYear = years[years.indexOf(this.activeYear ?? Number.NaN) + offset];
      if (nextYear !== undefined) this.jumpToYear(String(nextYear));
    }));
    this.root.addEventListener("click", (event) => {
      if (!(event.target instanceof Element) || !event.target.closest(".year-jump")) this.closeYearMenu();
      if (!(event.target instanceof Element) || !event.target.closest(".theme-control")) this.closeThemeMenu();
    });
    this.root.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && !yearMenu.hidden) {
        this.closeYearMenu();
        yearCurrent.focus();
      }
      if (event.key === "Escape" && !themeMenu.hidden) {
        this.closeThemeMenu();
        themeCurrent.focus();
      }
    });
    this.bindHelpMenu();
  }

  private bindNavigation(): void {
    const sidebar = required(this.root.querySelector<HTMLElement>(".sidebar"));
    const toggle = required(this.root.querySelector<HTMLButtonElement>('[data-action="toggle-filters"]'));
    const layout = required(this.root.querySelector<HTMLElement>(".layout"));
    const toolbar = required(this.root.querySelector<HTMLElement>(".feed-toolbar"));
    const narrow = window.matchMedia?.("(max-width: 900px)");
    const placeFilters = (): void => {
      toggle.hidden = !narrow?.matches;
      if (narrow?.matches) toolbar.after(sidebar);
      else layout.prepend(sidebar);
      this.showFilters(false);
    };
    placeFilters();
    narrow?.addEventListener("change", placeFilters);
    const openFilters = (): void => {
      this.showFilters(true);
      this.root.querySelector<HTMLInputElement>('[data-filter="group-query"]')?.focus();
    };
    toggle.addEventListener("click", () => { if (sidebar.hidden) openFilters(); else this.showFilters(false); });
    required(this.root.querySelector('[data-action="skip-to-filters"]')).addEventListener("click", openFilters);
    for (const action of ["skip-to-search", "close-filters"]) {
      required(this.root.querySelector(`[data-action="${action}"]`)).addEventListener("click", () => this.focusSearch());
    }
    sidebar.addEventListener("keydown", event => {
      if (event.key === "Escape" && !toggle.hidden) { this.showFilters(false); toggle.focus(); }
    });
    this.root.ownerDocument.addEventListener("keydown", event => {
      if (event.ctrlKey && event.code === "KeyK" && this.state.activeView === "calendar" &&
          !this.root.querySelector(".app-shell[inert]") && this.root.isConnected) {
        event.preventDefault();
        this.focusSearch();
      }
    });
    const pane = required(this.root.querySelector<HTMLElement>(".content"));
    pane.addEventListener("scroll", () => this.syncYear(), { passive: true });
    window.addEventListener("scroll", () => this.syncYear(), { passive: true });
    const controls = required(this.root.querySelector<HTMLElement>(".calendar-controls"));
    const header = required(this.root.querySelector<HTMLElement>(".topbar"));
    if (typeof ResizeObserver !== "undefined") {
      const resize = new ResizeObserver(() => {
        layout.style.setProperty("--top-height", header.offsetHeight + "px");
        layout.style.setProperty("--controls-height", controls.offsetHeight + "px");
        const highlight = this.root.querySelector<HTMLElement>(".guide-highlight");
        if (highlight) this.positionGuideHighlight(highlight, this.guideTarget());
        this.syncYear();
      });
      resize.observe(controls);
      resize.observe(header);
    }
  }

  private showFilters(expand: boolean): void {
    const toggle = required(this.root.querySelector<HTMLButtonElement>('[data-action="toggle-filters"]'));
    const sidebar = required(this.root.querySelector<HTMLElement>(".sidebar"));
    toggle.setAttribute("aria-expanded", String(expand));
    toggle.textContent = expand ? "Скрыть фильтры" : "Фильтры";
    sidebar.hidden = this.state.activeView !== "calendar" || (!toggle.hidden && !expand);
  }

  private focusSearch(): void {
    this.showFilters(false);
    const search = required(this.root.querySelector<HTMLInputElement>('[data-filter="query"]'));
    search.focus();
    search.select();
  }

  private bindHelpMenu(): void {
    const helpButton = required(this.root.querySelector<HTMLButtonElement>('[data-action="help"]'));
    const helpMenu = required(this.root.querySelector<HTMLElement>(".help-menu"));
    const helpControl = required(this.root.querySelector<HTMLElement>(".help-control"));
    const appShell = required(this.root.querySelector<HTMLElement>(".app-shell"));
    const items = Array.from(helpMenu.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'));
    const open = (focusIndex?: number): void => {
      this.state.helpOpen = true;
      helpMenu.hidden = false;
      helpButton.setAttribute("aria-expanded", "true");
      if (focusIndex !== undefined) items[focusIndex]?.focus();
    };
    const close = (restoreFocus = false): void => {
      this.state.helpOpen = false;
      helpMenu.hidden = true;
      helpButton.setAttribute("aria-expanded", "false");
      if (restoreFocus) helpButton.focus();
    };
    helpButton.addEventListener("click", () => { if (helpMenu.hidden) open(); else close(); });
    helpButton.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && !helpMenu.hidden) { event.preventDefault(); close(true); return; }
      if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
      event.preventDefault();
      open(event.key === "ArrowDown" ? 0 : items.length - 1);
    });
    helpMenu.addEventListener("keydown", (event) => {
      if (event.key === "Escape") { event.preventDefault(); close(true); return; }
      if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
      event.preventDefault();
      const current = items.indexOf(document.activeElement as HTMLButtonElement);
      const offset = event.key === "ArrowDown" ? 1 : -1;
      items[(current + offset + items.length) % items.length]?.focus();
    });
    appShell.addEventListener("click", (event) => {
      if (!helpMenu.hidden && event.target instanceof Node && !helpControl.contains(event.target)) close();
    });
    required(this.root.querySelector<HTMLButtonElement>('[data-action="guide"]')).addEventListener("click", () => {
      close();
      this.startGuide(helpButton);
    });
    required(this.root.querySelector<HTMLButtonElement>('[data-action="support"]')).addEventListener("click", () => {
      close();
      this.state.dialog = { kind: "support" };
      this.renderOverlay(helpButton);
    });
    required(this.root.querySelector<HTMLButtonElement>('[data-action="products"]')).addEventListener("click", () => {
      close();
      this.state.dialog = { kind: "products" };
      this.renderOverlay(helpButton);
    });
    required(this.root.querySelector<HTMLButtonElement>('[data-action="profile"]')).addEventListener("click", () => {
      close();
      this.state.dialog = { kind: "profile" };
      this.profileDraft = this.createProfileDraft();
      this.renderOverlay(helpButton);
    });
    required(this.root.querySelector<HTMLButtonElement>('[data-action="about"]')).addEventListener("click", () => {
      close();
      this.state.dialog = { kind: "about" };
      this.renderOverlay(helpButton);
    });
  }

  private initializeState(model: AppViewModel, selectionIsCurrent: boolean): void {
    for (const group of model.groups) {
      if (group.renamedFrom && this.state.browsingGroups?.delete(normalize(group.renamedFrom))) {
        this.state.browsingGroups.add(group.key);
      }
    }
    if (selectionIsCurrent) {
      const changed = model.selectedGroups.length !== this.state.selectedGroups.size
        || model.selectedGroups.some(group => !this.state.selectedGroups.has(group));
      this.state.selectedGroups.clear();
      for (const group of model.selectedGroups) this.state.selectedGroups.add(group);
      this.state.hasSelectedGroups = model.hasSelectedGroups;
      if (changed) {
        this.state.historyMode = model.hasSelectedGroups ? "mine" : "all";
      }
    }
    if (this.state.initialized) return;
    this.state.groupMode = this.state.selectedGroups.size > 0 ? "mine" : "all";
    this.state.hasSelectedGroups = model.hasSelectedGroups;
    this.state.historyMode = model.hasSelectedGroups ? "mine" : "all";
    this.state.theme = model.theme;
    for (const category of model.profile.roleCategories.length > 0 ? model.profile.roleCategories : model.categories.map(item => item.id)) this.state.activeCategories.add(category);
    this.state.initialized = true;
  }

  private applyTheme(model: AppViewModel): void {
    if (this.state.theme === "auto") delete document.documentElement.dataset.theme;
    else document.documentElement.dataset.theme = this.state.theme;
    for (const category of model.categories) {
      document.documentElement.style.setProperty(`--category-light-${category.id}`, category.color);
      document.documentElement.style.setProperty(`--category-dark-${category.id}`, category.colorDark);
    }
  }

  private renderHeader(): void {
    const model = this.requireModel();
    const status = required(this.root.querySelector<HTMLButtonElement>(".status"));
    const { kind, message, checkedAt, source, productsChecking } = model.status;
    const productError = model.about.publicHistoryEnabled && model.products?.kind === "error";
    status.disabled = kind === "checking" || !!productsChecking;
    status.title = status.disabled ? "Дождитесь окончания проверки"
      : model.about.publicHistoryEnabled ? "Проверить календарь и перечни" : "Проверить календарь";
    required(status.querySelector<HTMLElement>(".status-action")).textContent = kind === "checking"
      ? "Календарь" : productsChecking ? "Проверяем перечни…" : "Календарь · Проверить";
    required(status.querySelector<HTMLElement>("strong")).textContent = message;
    required(status.querySelector<HTMLElement>(".status-updated-at")).textContent =
      `${source ? source + " · " : ""}Данные от ${model.updatedAt}`;
    required(status.querySelector<HTMLElement>(".status-checked-at")).textContent = kind === "checking"
      ? "" : kind === "error"
      ? (checkedAt ? `Последняя попытка ${checkedAt}` : "Последняя попытка не удалась")
      : (checkedAt ? `Проверено ${checkedAt}` : "Ещё не проверено");
    required(status.querySelector<HTMLElement>(".status-products")).textContent =
      productError && !status.disabled ? "Перечни не обновлены · повторите проверку" : "";
    required(status.querySelector<HTMLElement>(".status-dot")).dataset.kind =
      status.disabled ? "checking" : productError ? "error" : kind;
    required(this.root.querySelector<HTMLElement>(".history-badge")).textContent = model.history.unreadCount > 0 ? String(model.history.unreadCount) : "";
    this.renderThemePicker();
  }

  private renderThemePicker(): void {
    const current = required(this.root.querySelector<HTMLButtonElement>("[data-theme-current]"));
    current.textContent = THEME_LABELS[this.state.theme];
    current.setAttribute("aria-label", `Выбрать тему, выбрана ${THEME_LABELS[this.state.theme]}`);
    this.root.querySelectorAll<HTMLButtonElement>("[data-theme]").forEach((button) => {
      button.setAttribute("aria-selected", String(button.dataset.theme === this.state.theme));
    });
  }

  private closeThemeMenu(): void {
    const menu = required(this.root.querySelector<HTMLElement>(".theme-menu"));
    const current = required(this.root.querySelector<HTMLButtonElement>("[data-theme-current]"));
    menu.hidden = true;
    current.setAttribute("aria-expanded", "false");
  }

  private renderGroups(): void {
    const model = this.requireModel();
    const list = required(this.root.querySelector<HTMLElement>(".group-list"));
    const focus = list.querySelector<HTMLInputElement>("input:focus")?.dataset.group;
    const scroll = list.scrollTop;
    list.replaceChildren();
    const query = normalize(this.state.groupQuery);
    const selected = this.calendarGroups();
    const countEvents = filterEvents(model.events, {
      query: this.state.query,
      selectedGroups: new Set<string>(),
      groupMode: "all",
      categories: this.selectedCategories(),
      showPast: this.state.showPast,
      onlyChanged: this.state.onlyChanged,
    }, model.today);
    const counts = new Map<string, number>();
    for (const event of countEvents) counts.set(normalize(event.group), (counts.get(normalize(event.group)) ?? 0) + 1);
    const groups = model.groups
      .map((group) => ({ ...group, filteredCount: counts.get(group.key) ?? 0 }))
      .filter((group) => !query || normalize(group.name).includes(query))
      .sort((left, right) => Number(left.filteredCount === 0) - Number(right.filteredCount === 0)
        || RU_COLLATOR.compare(left.name, right.name));
    required(this.root.querySelector(".group-summary")).textContent =
      `В списке ${groups.length} из ${model.groups.length} · выбрано ${selected.size}`;
    required(this.root.querySelector(".group-hint")).textContent = this.state.groupMode === "mine"
      ? "Изменения флажков сохраняются в профиле" : "Профиль не изменится";
    for (const button of this.root.querySelectorAll<HTMLButtonElement>("[data-select-groups]")) {
      const label = button.dataset.selectGroups === "all" ? "Выбрать все" : "Снять все";
      button.textContent = `${label} ${model.groups.length}`;
      button.title = `${button.textContent} групп во временном отборе. Профиль не изменится`;
    }
    if (!groups.length && query) {
      const clear = actionButton("Группы не найдены. Очистить поиск");
      clear.addEventListener("click", () => {
        const input = required(this.root.querySelector<HTMLInputElement>('[data-filter="group-query"]'));
        input.value = "";
        input.dispatchEvent(new Event("input"));
        input.focus();
      });
      list.append(clear);
    }
    for (const group of groups) {
      const label = document.createElement("label");
      label.classList.toggle("is-empty", group.filteredCount === 0);
      const checkbox = document.createElement("input");
      checkbox.type = "checkbox";
      checkbox.dataset.group = group.key;
      checkbox.checked = selected.has(group.key);
      const name = document.createElement("span");
      name.className = "group-name";
      name.textContent = group.name;
      if (group.isNew) {
        const badge = document.createElement("small");
        badge.className = "group-new-badge";
        badge.textContent = "новая";
        name.append(" ", badge);
      }
      if (group.renamedFrom) {
        const renamed = document.createElement("small");
        renamed.className = "group-renamed-from";
        renamed.textContent = `ранее: ${group.renamedFrom}`;
        name.append(renamed);
      }
      if (group.isCompleted && !normalize(group.name).endsWith("(завершен)")) {
        const completed = document.createElement("small");
        completed.className = "group-completed-badge";
        completed.textContent = "завершено";
        name.append(" ", completed);
      }
      const count = document.createElement("span");
      count.className = "filter-count";
      count.textContent = String(group.filteredCount);
      label.append(checkbox, createProductGroupIcon(group.name), name, count);
      list.append(label);
      if (query) {
        const only = actionButton("Только эту группу");
        only.dataset.onlyGroup = group.key;
        only.setAttribute("aria-label", `Только эту группу, ${group.name}. Временный отбор`);
        only.addEventListener("click", () => {
          this.state.groupMode = "all";
          this.state.browsingGroups = new Set([group.key]);
          this.applyGroupSelection();
          this.focusSearch();
        });
        list.append(only);
      }
    }
    list.scrollTop = scroll;
    if (focus) {
      const inputs = Array.from(list.querySelectorAll<HTMLInputElement>("[data-group]"));
      (inputs.find(item => item.dataset.group === focus) ?? inputs[0]
        ?? this.root.querySelector<HTMLInputElement>('[data-filter="group-query"]'))?.focus({ preventScroll: true });
    }
    required(this.root.querySelector<HTMLButtonElement>('[data-select-groups="all"]')).disabled =
      this.state.groupMode === "all" && model.groups.every(group => selected.has(group.key));
    required(this.root.querySelector<HTMLButtonElement>('[data-select-groups="none"]')).disabled =
      this.state.groupMode === "all" && selected.size === 0;
    this.root.querySelectorAll<HTMLButtonElement>("[data-group-mode]").forEach((button) => {
      const active = button.dataset.groupMode === this.state.groupMode;
      button.classList.toggle("is-active", active);
      button.setAttribute("aria-pressed", String(active));
    });
  }

  private renderCategories(): void {
    const model = this.requireModel();
    const list = required(this.root.querySelector<HTMLElement>(".category-list"));
    const current = Array.from(list.querySelectorAll<HTMLButtonElement>("[data-category]"));
    if (current.length !== model.categories.length || current.some((item, index) => item.dataset.category !== model.categories[index]?.id)) {
      list.replaceChildren();
    }
    const countEvents = filterEvents(model.events, {
      query: this.state.query,
      selectedGroups: this.calendarGroups(),
      groupMode: "mine",
      categories: new Set(model.categories.map((category) => category.id)),
      showPast: this.state.showPast,
      onlyChanged: this.state.onlyChanged,
    }, model.today);
    for (const category of model.categories) {
      const categoryCount = countEvents.filter((event) => event.category === category.id).length;
      const active = this.isCategoryActive(category.id);
      const existing = list.querySelector<HTMLButtonElement>(`[data-category="${category.id}"]`);
      const button = existing ?? document.createElement("button");
      button.type = "button";
      button.className = `category-filter legend-chip${active ? " is-active" : ""}`;
      button.dataset.category = category.id;
      button.setAttribute("aria-pressed", String(active));
      const swatch = document.createElement("span");
      swatch.className = "category-swatch legend-swatch";
      swatch.style.backgroundColor = `var(--category-current-${category.id}, ${category.color})`;
      const label = document.createElement("span");
      label.textContent = category.label;
      const number = document.createElement("span");
      number.className = "filter-count";
      number.textContent = String(categoryCount);
      const check = document.createElement("span");
      check.className = "legend-check";
      check.setAttribute("aria-hidden", "true");
      check.textContent = active ? "✓" : "+";
      button.replaceChildren(swatch, label, number, check);
      if (!existing) list.append(button);
    }
  }

  private renderCalendar(): void {
    const model = this.requireModel();
    const selected = this.calendarGroups();
    const filters = {
      query: this.state.query, selectedGroups: selected, groupMode: "mine" as const,
      categories: this.selectedCategories(), showPast: this.state.showPast, onlyChanged: this.state.onlyChanged,
    };
    const filtered = filterEvents(model.events, filters, model.today);
    this.filteredEvents = filtered;
    const ongoing = this.state.showPast ? [] : filtered.filter(event => event.isContinuing);
    const allMonths = groupFeed(ongoing.length ? filtered.filter(event => !event.isContinuing) : filtered);
    const yearMonths = this.state.showPast ? allMonths
      : groupFeed(filterEvents(model.events, { ...filters, showPast: true }, model.today));
    this.updateExportActions();
    required(this.root.querySelector<HTMLElement>(".export-result")).hidden = true;
    this.renderGroupSuggestions();
    this.renderUpcoming();
    const totalCounts = visibleCounts(allMonths);
    const visibleMonths = takeDays(allMonths, this.state.visibleDayLimit);
    const shownCounts = visibleCounts(visibleMonths);
    this.cards.clear();
    const feed = required(this.root.querySelector<HTMLElement>(".timeline-feed"));
    const expanded = !!feed.querySelector(".ongoing[open]");
    feed.replaceChildren();
    if (ongoing.length) {
      const section = document.createElement("details");
      section.className = "ongoing";
      section.open = expanded || normalize(this.state.query).length >= 2 || !visibleMonths.length;
      const heading = document.createElement("summary");
      heading.textContent = `Продолжаются по календарю ЧЗ · ${pluralEvents(ongoing.length)}`;
      section.append(heading);
      for (const card of groupFeed(ongoing).flatMap(month => month.days.flatMap(day => day.cards))) {
        this.cards.set(card.key, card);
        section.append(this.renderCard(card, card.key));
      }
      feed.append(section);
    }
    if (!filtered.length) {
      const empty = document.createElement("div");
      empty.className = "feed-empty";
      empty.textContent = !selected.size && this.state.groupMode === "mine" ? "В профиле пока нет групп."
        : !selected.size ? "Не выбрано ни одной товарной группы."
        : !this.state.activeCategories.size ? "Не выбрано ни одной категории."
        : normalize(this.state.query).length >= 2 ? "Совпадений по запросу в текущем отборе нет."
        : this.state.onlyChanged && !model.history.batches.length ? "История пока пуста. Событий с недавними правками нет."
        : this.state.onlyChanged ? "Нет действующих записей с правками за сегодня и 60 предыдущих дней. Удаления смотрите в истории."
        : "По выбранным фильтрам событий нет.";
      if (!selected.size) {
        const all = actionButton("Показать все группы");
        all.addEventListener("click", () => {
          required(this.root.querySelector<HTMLButtonElement>('[data-select-groups="all"]')).click();
          this.focusSearch();
        });
        empty.append(" ", all);
      } else if (yearMonths.length && !this.state.showPast) {
        const past = actionButton("Показать прошедшие");
        past.addEventListener("click", () => required(this.root.querySelector<HTMLInputElement>('[data-filter="past"]')).click());
        empty.append(" ", past);
      }
      feed.append(empty);
    } else this.renderMonths(feed, visibleMonths, model.today);
    const status = required(this.root.querySelector<HTMLElement>(".feed-status"));
    status.textContent = (normalize(this.state.query).length === 1 ? "Для поиска введите ещё один символ · " : "")
      + `По фильтрам ${filtered.length} из ${model.eventCount}`
      + (shownCounts.events < totalCounts.events ? ` · На экране ${shownCounts.events + ongoing.length}` : "");
    const activeParts = [
      this.state.groupMode === "mine" ? selectedGroupsLabel(selected.size)
        : model.groups.every(group => selected.has(group.key)) ? "все группы"
        : pluralNoun(selected.size, "группа", "группы", "групп"),
      pluralNoun(this.selectedCategories().size, "категория", "категории", "категорий"),
      this.state.showPast ? "с прошедшими" : "с текущего месяца и продолжающиеся",
      ...(this.state.onlyChanged ? ["с недавними правками"] : []),
    ];
    required(this.root.querySelector<HTMLElement>(".filter-summary")).textContent = activeParts.join(" · ");
    const more = required(this.root.querySelector<HTMLElement>(".load-more"));
    more.replaceChildren();
    if (totalCounts.days > shownCounts.days) {
      const remaining = totalCounts.days - shownCounts.days;
      const next = Math.min(90, remaining);
      const button = document.createElement("button");
      button.type = "button";
      button.className = "secondary-button";
      button.dataset.action = "load-more";
      const nextEvents = visibleCounts(takeDays(allMonths, shownCounts.days + next)).events - shownCounts.events;
      button.textContent = `Показать ещё ${pluralNoun(next, "дату", "даты", "дат")} · ${pluralEvents(nextEvents)}`;
      more.append(button);
    }
    this.renderYearNavigation(yearMonths);
    this.syncYear();
  }

  private renderGroupSuggestions(): void {
    const section = required(this.root.querySelector<HTMLElement>(".group-suggestions"));
    const suggestions = this.requireModel().groupSuggestions
      .filter(item => !this.state.dismissedGroupSuggestions.has(item.key) && !this.state.selectedGroups.has(item.key));
    section.replaceChildren();
    section.hidden = suggestions.length === 0;
    for (const suggestion of suggestions) {
      const item = document.createElement("article");
      item.className = "group-suggestion";
      const copy = document.createElement("div");
      const title = document.createElement("strong");
      title.textContent = `${suggestion.message}: ${suggestion.name}`;
      const detail = document.createElement("span");
      const first = suggestion.firstEventDate ? `, первое ${formatDate(suggestion.firstEventDate)}` : "";
      detail.textContent = `${pluralNoun(suggestion.eventCount, "событие", "события", "событий")}${first}`;
      copy.append(title, detail);
      const actions = document.createElement("div");
      const add = actionButton("Добавить в мои", "primary");
      add.dataset.addGroup = suggestion.key;
      const hide = actionButton("Скрыть");
      hide.dataset.hideGroup = suggestion.key;
      actions.append(add, hide);
      item.append(copy, actions);
      section.append(item);
    }
  }

  private renderUpcoming(): void {
    const model = this.requireModel();
    const result = buildUpcoming(this.filteredEvents, model.today);
    const section = required(this.root.querySelector<HTMLElement>(".upcoming"));
    section.replaceChildren();
    section.hidden = false;

    const heading = document.createElement("header");
    heading.className = "upcoming-heading";
    const title = document.createElement("h2");
    title.textContent = "Ближайшее";
    const windowLabel = document.createElement("span");
    windowLabel.className = "upcoming-window";
    windowLabel.textContent = `в пределах ${result.actualDays} дней`;
    heading.append(title, windowLabel);
    if (result.nextDate) {
      const more = document.createElement("button");
      more.type = "button";
      more.className = "upcoming-more";
      more.dataset.upcomingMore = result.nextDate;
      more.textContent = `Ещё ${pluralNoun(result.totalDates - result.tiles.length, "дата", "даты", "дат")}`;
      heading.append(more);
    }
    section.append(heading);

    if (result.tiles.length === 0) {
      const empty = document.createElement("p");
      empty.className = "upcoming-empty";
      empty.textContent = "Ближайших событий по выбранным фильтрам нет";
      section.append(empty);
      return;
    }

    const tiles = document.createElement("div");
    tiles.className = "upcoming-tiles";
    for (const tile of result.tiles) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "upcoming-tile";
      button.dataset.upcomingDate = tile.date;
      button.title = tile.groups.join(", ");
      const dateRow = document.createElement("span");
      dateRow.className = "upcoming-date-row";
      const date = document.createElement("span");
      date.className = "upcoming-date";
      date.textContent = formatDate(tile.date);
      const relative = document.createElement("span");
      relative.className = "upcoming-relative";
      const ongoing = tile.ongoingCount === 1 ? "продолжается" : "продолжаются";
      relative.textContent = tile.ongoingCount === tile.eventCount ? ongoing : relativeDayLabel(model.today, tile.date);
      dateRow.append(date, relative);

      const groups = document.createElement("span");
      groups.className = "upcoming-groups";
      for (const groupName of tile.groups) {
        const group = document.createElement("span");
        group.className = "upcoming-group";
        const name = document.createElement("span");
        name.className = "upcoming-group-name";
        name.textContent = groupName;
        name.title = groupName;
        group.append(createProductGroupIcon(groupName), name);
        groups.append(group);
      }

      const meta = document.createElement("span");
      meta.className = "upcoming-meta";
      const count = document.createElement("span");
      count.className = "upcoming-count";
      count.textContent = pluralNoun(tile.eventCount, "событие", "события", "событий");
      if (tile.ongoingCount > 0 && tile.ongoingCount < tile.eventCount) {
        count.textContent += ` · ${ongoing} · ${tile.ongoingCount}`;
      }
      meta.append(count);
      const hiddenGroups = tile.groupCount - tile.groups.length;
      if (hiddenGroups > 0) {
        const moreGroups = document.createElement("span");
        moreGroups.className = "upcoming-hidden-groups";
        moreGroups.textContent = `ещё ${pluralNoun(hiddenGroups, "группа", "группы", "групп")}`;
        meta.append(moreGroups);
      }
      button.append(dateRow, groups, meta);
      tiles.append(button);
    }
    section.append(tiles);
  }

  private scrollToFeedDate(date: string, fromTile = false): void {
    const ongoing = this.root.querySelector<HTMLDetailsElement>(".ongoing");
    const ongoingOnly = fromTile && date === this.requireModel().today
      && !this.filteredEvents.some(event => (event.start ?? event.end) === date);
    if (ongoing && ongoingOnly) {
      ongoing.open = true;
      const title = required(ongoing.querySelector("summary"));
      this.scrollContentTo(title, "start");
      title.focus({ preventScroll: true });
      return;
    }
    // The archive keeps ongoing intervals on their original day, not on the "Сегодня" divider.
    const targetDate = ongoingOnly
      ? this.filteredEvents.find(event => event.start && event.start < date && event.end && event.end >= date)?.start ?? date
      : date;
    const selector = `[data-date="${targetDate}"]`;
    let target = this.root.querySelector<HTMLElement>(selector);
    if (!target && this.root.querySelector('[data-action="load-more"]')) {
      this.state.visibleDayLimit = Number.MAX_SAFE_INTEGER;
      this.renderCalendar();
      target = this.root.querySelector<HTMLElement>(selector);
    }
    if (!target) {
      if (fromTile) showToast(required(this.root.querySelector<HTMLElement>(".toast")), {
        kind: "error", message: "Дата больше не входит в отбор. Проверьте фильтры.", action: null, batchId: null,
      });
      return;
    }
    this.scrollContentTo(target, "center");
    if (fromTile) {
      target.tabIndex = -1;
      target.focus({ preventScroll: true });
    }
  }

  private scrollContentTo(target: HTMLElement, block: "start" | "center"): void {
    const behavior = window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches ? "instant" : "smooth";
    const content = required(this.root.querySelector<HTMLElement>(".content"));
    const bounds = target.getBoundingClientRect();
    const heading = target.closest(".changes-view")?.querySelector<HTMLElement>(".section-heading")
      ?? target.parentElement?.closest(".feed-month")?.querySelector<HTMLElement>(".feed-month-header");
    if (heading) target.style.setProperty("--section-height", heading.offsetHeight + "px");
    const offset = parseFloat(getComputedStyle(target).scrollMarginTop) || 0;
    if (getComputedStyle(content).overflowY === "auto") {
      const room = content.clientHeight - offset - bounds.height;
      content.scrollTo({
        top: content.scrollTop + bounds.top - content.getBoundingClientRect().top - offset
          - (block === "center" ? Math.max(0, room / 2) : 0),
        behavior,
      });
    } else {
      target.scrollIntoView?.({ behavior, block: bounds.height + 2 * offset > window.innerHeight ? "start" : block });
    }
  }

  private renderMonths(container: HTMLElement, months: ReadonlyArray<FeedMonth>, today: string): void {
    let todayHandled = false;
    let hasPastDay = false;
    const seenYears = new Set<number>();
    for (const month of months) {
      const firstDay = month.days[0];
      if (!todayHandled && firstDay && firstDay.date > today) {
        container.append(todayDivider(today));
        todayHandled = true;
      }
      const section = document.createElement("section");
      section.className = "feed-month";
      section.dataset.feedYear = String(month.year);
      if (!seenYears.has(month.year)) { section.id = `year-${month.year}`; seenYears.add(month.year); }
      const heading = document.createElement("header");
      heading.className = "feed-month-header";
      const title = document.createElement("h2");
      title.textContent = MONTHS[month.month - 1] ?? "";
      const year = document.createElement("span");
      year.textContent = String(month.year);
      const count = document.createElement("span");
      count.className = "month-count";
      count.textContent = pluralEvents(month.eventCount);
      heading.append(title, year, count);
      section.append(heading);
      for (const day of month.days) {
        if (!todayHandled && day.date > today) {
          section.append(todayDivider(today));
          todayHandled = true;
        }
        const row = document.createElement("div");
        row.className = "feed-day";
        row.classList.toggle("is-past", day.cards.every(card => card.events.every(event => event.isPast)));
        row.dataset.date = day.date;
        const date = document.createElement("div");
        date.className = "day-mark";
        const value = document.createElement("strong");
        value.textContent = day.date.slice(8, 10) + "." + day.date.slice(5, 7);
        const weekday = document.createElement("span");
        weekday.textContent = day.date === today ? "сегодня" : weekdayName(day.date);
        date.append(value, weekday);
        const cards = document.createElement("div");
        cards.className = "feed-cards";
        for (const card of day.cards) {
          const key = card.key;
          this.cards.set(key, card);
          cards.append(this.renderCard(card, key));
        }
        row.append(date, cards);
        section.append(row);
        if (day.date < today) hasPastDay = true;
        else if (day.date === today) todayHandled = true;
      }
      container.append(section);
    }
    if (!todayHandled && hasPastDay) container.append(todayDivider(today));
  }

  private renderCard(card: FeedCard, key: string): HTMLElement {
    const model = this.requireModel();
    const article = document.createElement("article");
    article.className = "feed-card";
    const title = document.createElement("h3");
    title.className = "card-title";
    const groupName = document.createElement("span");
    appendHighlighted(groupName, card.group, this.state.query);
    title.append(createProductGroupIcon(card.group), groupName);
    const rows = document.createElement("div");
    rows.className = "card-rows";
    for (const event of card.events) {
      const row = document.createElement("div");
      row.className = "event-row";
      row.dataset.eventId = event.id;
      const category = model.categories.find((item) => item.id === event.category);
      row.style.setProperty("--event-color", `var(--category-current-${event.category}, ${category?.color ?? "#6b7783"})`);
      const tag = document.createElement("span");
      tag.className = "event-tag";
      const tagText = document.createElement("span");
      appendHighlighted(tagText, event.typeLabel, this.state.query);
      tag.append(tagText);
      const text = document.createElement("span");
      text.className = "event-stage";
      appendHighlighted(text, event.stage, this.state.query);
      if (event.end && event.start && event.end !== event.start) {
        const period = document.createElement("span");
        period.className = "event-period";
        period.textContent = calendarPeriod(event);
        text.append(" ", period);
      }
      const query = normalize(this.state.query);
      if (query.length >= 2 && ![card.group, event.typeLabel, event.stage].some(value => normalize(value).includes(query))) {
        const match = [event.description, event.type, event.period].find(value => normalize(value).includes(query));
        if (match) {
          const snippet = document.createElement("small");
          snippet.className = "match-fragment";
          snippet.textContent = match === event.description ? "В описании · " : match === event.type ? "В типе · " : "В периоде · ";
          appendFragment(snippet, match, query);
          text.append(snippet);
        }
      }
      row.append(tag, text);
      if (event.recentChange) {
        const change = document.createElement("span");
        change.className = `change-badge change-${event.recentChange.kind}`;
        change.textContent = recentChangeLabel(event, event.recentChange);
        row.append(change);
      }
      if (event.moveCount >= 2) {
        const moves = document.createElement("span");
        moves.className = "move-count-badge";
        moves.textContent = `переносилось ${pluralNoun(event.moveCount, "раз", "раза", "раз")}`;
        row.append(moves);
      }
      rows.append(row);
    }
    const button = document.createElement("button");
    button.type = "button";
    button.className = "card-details";
    button.dataset.cardKey = key;
    button.setAttribute("aria-label", `Подробнее, ${card.group}, ${formatDate(card.date)}, ${pluralEvents(card.events.length)}`);
    button.textContent = "Подробнее";
    article.append(title, rows, button);
    return article;
  }

  private renderYearNavigation(months: ReadonlyArray<FeedMonth>): void {
    const current = required(this.root.querySelector<HTMLButtonElement>("[data-year-current]"));
    const menu = required(this.root.querySelector<HTMLElement>(".year-menu"));
    const navigation = required(current.closest<HTMLElement>(".year-jump"));
    const years = [...new Set(months.map((month) => month.year))];
    menu.replaceChildren();
    for (const year of years) {
      const button = document.createElement("button");
      button.type = "button";
      button.dataset.year = String(year);
      button.tabIndex = -1;
      button.setAttribute("role", "option");
      button.textContent = String(year);
      menu.append(button);
    }
    navigation.hidden = years.length === 0 || !this.filteredEvents.length;
    const todayYear = Number(this.requireModel().today.slice(0, 4));
    const selectedYear = years.includes(this.activeYear ?? Number.NaN)
      ? this.activeYear
      : years.includes(todayYear)
        ? todayYear
        : years.find((year) => year >= todayYear) ?? years.at(-1);
    this.activeYear = selectedYear ?? null;
    this.updateYearNavigation();
  }

  private syncYear(): void {
    if (this.state.activeView !== "calendar" || this.state.guideStep !== null
        || !this.root.isConnected || this.root.querySelector(".year-menu:not([hidden])")) return;
    const controls = required(this.root.querySelector<HTMLElement>(".calendar-controls"));
    const header = required(this.root.querySelector<HTMLElement>(".topbar"));
    const top = Math.max(0, controls.getBoundingClientRect().bottom, header.getBoundingClientRect().bottom);
    const months = this.root.querySelectorAll<HTMLElement>(".feed-month");
    for (const month of months) {
      if (month.getBoundingClientRect().bottom <= top + 1) continue;
      const year = Number(month.dataset.feedYear);
      if (year !== this.activeYear) {
        this.activeYear = year;
        this.updateYearNavigation();
      }
      break;
    }
  }

  private updateYearNavigation(): void {
    const current = required(this.root.querySelector<HTMLButtonElement>("[data-year-current]"));
    const menu = required(this.root.querySelector<HTMLElement>(".year-menu"));
    const previous = required(this.root.querySelector<HTMLButtonElement>('[data-year-direction="previous"]'));
    const next = required(this.root.querySelector<HTMLButtonElement>('[data-year-direction="next"]'));
    const years = Array.from(menu.querySelectorAll<HTMLButtonElement>("[data-year]"), (item) => Number(item.dataset.year));
    const selectedIndex = years.indexOf(this.activeYear ?? Number.NaN);
    current.textContent = this.activeYear === null ? "—" : String(this.activeYear);
    current.setAttribute("aria-label", this.activeYear === null ? "Перейти к году" : `Перейти к году, показан ${this.activeYear}`);
    current.title = "Перейти к году. Выбор прошлых лет включает прошедшие события";
    previous.disabled = selectedIndex <= 0;
    next.disabled = selectedIndex < 0 || selectedIndex >= years.length - 1;
    menu.querySelectorAll<HTMLButtonElement>("[data-year]").forEach((button) => {
      button.setAttribute("aria-selected", String(Number(button.dataset.year) === this.activeYear));
    });
  }

  private jumpToYear(year: string): void {
    if (!year) return;
    this.activeYear = Number(year);
    this.updateYearNavigation();
    if (!this.root.querySelector(`#year-${year}`)) {
      if (!this.state.showPast && year <= this.requireModel().today.slice(0, 4)) {
        this.state.showPast = true;
        required(this.root.querySelector<HTMLInputElement>('[data-filter="past"]')).checked = true;
        showToast(required(this.root.querySelector<HTMLElement>(".toast")), {
          kind: "success", message: "Включён показ прошедших событий", action: null, batchId: null,
        }, () => {});
      }
      this.state.visibleDayLimit = Number.MAX_SAFE_INTEGER;
      this.renderGroups();
      this.renderCategories();
      this.renderCalendar();
    }
    this.closeYearMenu();
    const target = this.root.querySelector<HTMLElement>(`#year-${year}`);
    if (target) {
      this.scrollContentTo(target, "start");
      target.tabIndex = -1;
      target.focus({ preventScroll: true });
    }
  }

  private closeYearMenu(): void {
    const menu = required(this.root.querySelector<HTMLElement>(".year-menu"));
    const current = required(this.root.querySelector<HTMLButtonElement>("[data-year-current]"));
    menu.hidden = true;
    current.setAttribute("aria-expanded", "false");
  }

  private renderHistory(): void {
    const hasSelectedGroups = this.state.hasSelectedGroups;
    if (!hasSelectedGroups) this.state.historyMode = "all";
    const mode = required(this.root.querySelector<HTMLElement>(".history-mode"));
    mode.hidden = !hasSelectedGroups;
    mode.querySelectorAll<HTMLButtonElement>("[data-history-mode]").forEach((button) => {
      const active = button.dataset.historyMode === this.state.historyMode;
      button.classList.toggle("is-active", active);
      button.setAttribute("aria-pressed", String(active));
    });
    const { groups, history } = this.requireModel();
    const list = required(this.root.querySelector<HTMLElement>(".history-list"));
    const pending = this.pendingSelection > 0 && !this.savingProfile;
    const known = pending ? groups.map(group => group.key) : null;
    const key = JSON.stringify([this.state.historyMode, pending ? [...this.state.selectedGroups] : null, known,
      history.batches.map(batch => [batch.id, batch.checkedAt, batch.items])]);
    if (this.historyKey !== key) {
      this.historyKey = key;
      renderHistory(list, history.batches, this.state.historyMode, this.state.selectedGroups, known && new Set(known));
    }
    const unread = new Set(history.batches.filter(batch => batch.isUnread).map(batch => batch.id));
    list.querySelectorAll<HTMLElement>("[data-batch-id]").forEach(row =>
      row.classList.toggle("is-unread", unread.has(row.dataset.batchId!)));
  }

  private markDisplayedHistory(): void {
    const batchIds = Array.from(this.root.querySelectorAll<HTMLElement>(".history-batch.is-unread"), item => item.dataset.batchId!);
    if (batchIds.length) this.send({ type: "markHistorySeen", batchIds });
  }

  private renderViews(): void {
    const calendarActive = this.state.activeView === "calendar";
    required(this.root.querySelector<HTMLElement>(".calendar-view")).hidden = !calendarActive;
    required(this.root.querySelector<HTMLElement>(".changes-view")).hidden = calendarActive;
    const toggle = required(this.root.querySelector('[data-action="toggle-filters"]'));
    this.showFilters(toggle.getAttribute("aria-expanded") === "true");
    required(this.root.querySelector<HTMLElement>(".layout")).classList.toggle("is-changes", !calendarActive);
    this.root.querySelectorAll<HTMLButtonElement>(".view-tab").forEach((tab) => {
      const active = tab.dataset.view === this.state.activeView;
      tab.classList.toggle("is-active", active);
      if (active) tab.setAttribute("aria-current", "page"); else tab.removeAttribute("aria-current");
    });
  }

  private scrollArea(): Element {
    const content = required(this.root.querySelector<HTMLElement>(".content"));
    return getComputedStyle(content).overflowY === "auto" ? content
      : this.root.ownerDocument.scrollingElement ?? this.root.ownerDocument.documentElement;
  }

  private activateView(view: ActiveView): void {
    if (view !== this.state.activeView) {
      this.viewScroll[this.state.activeView] = this.scrollArea().scrollTop;
      this.state.activeView = view;
      this.renderViews();
      this.scrollArea().scrollTop = this.viewScroll[view];
    }
    if (view === "changes") this.markDisplayedHistory();
  }

  private toggleCategory(category: CategoryId): void {
    if (this.state.activeCategories.has(category)) this.state.activeCategories.delete(category);
    else this.state.activeCategories.add(category);
    this.applyFilters();
  }

  private applyFilters(): void {
    // The independently scrolling feed would otherwise retain an unrelated point in the old results.
    required(this.root.querySelector<HTMLElement>(".content")).scrollTop = 0;
    this.state.visibleDayLimit = 90;
    this.renderGroups();
    this.renderCategories();
    this.renderCalendar();
  }

  private resetFilters(): void {
    const model = this.requireModel();
    this.state.query = "";
    this.state.groupQuery = "";
    this.activeYear = null;
    required(this.root.querySelector<HTMLInputElement>('[data-filter="group-query"]')).value = "";
    this.state.showPast = false;
    this.state.onlyChanged = false;
    this.state.groupMode = "all";
    this.state.browsingGroups = null;
    this.state.activeCategories.clear();
    for (const category of model.categories) this.state.activeCategories.add(category.id);
    required(this.root.querySelector<HTMLInputElement>('[data-filter="query"]')).value = "";
    required(this.root.querySelector<HTMLInputElement>('[data-filter="past"]')).checked = false;
    required(this.root.querySelector<HTMLInputElement>('[data-filter="changed"]')).checked = false;
    this.applyFilters();
  }

  private calendarGroups(): ReadonlySet<string> {
    return this.state.groupMode === "mine" ? this.state.selectedGroups
      : this.state.browsingGroups ?? new Set(this.requireModel().groups.map(group => group.key));
  }

  private savePreference(command: UiCommand) {
    const error = this.root.querySelector<HTMLElement>('.toast[data-kind="error"]');
    if (error) error.hidden = true;
    return this.send(command);
  }

  private applyGroupSelection(restore?: AppViewModel["profile"]): void {
    if (this.state.groupMode === "mine") {
      const hasSelection = this.state.selectedGroups.size > 0;
      if (!this.state.hasSelectedGroups || !hasSelection) this.state.historyMode = hasSelection ? "mine" : "all";
      this.state.hasSelectedGroups = hasSelection;
      this.sendSelectedGroups(restore);
    }
    this.applyFilters();
    this.renderHistory();
  }

  private sendSelectedGroups(restore?: AppViewModel["profile"]): void {
    const groups = this.requireModel().groups.map((group) => group.key).filter((key) => this.state.selectedGroups.has(key));
    const model = this.requireModel();
    const manualGroups = { ...model.profile.manualGroups };
    const previous = new Set(model.selectedGroups);
    for (const key of new Set([...previous, ...this.state.selectedGroups])) {
      if (previous.has(key) !== this.state.selectedGroups.has(key)) manualGroups[key] = this.state.selectedGroups.has(key);
    }
    this.model = { ...model, selectedGroups: groups, profile: restore ?? { ...model.profile, manualGroups } };
    const revision = this.pendingSelection = ++this.selectionRevision;
    // Undo must also restore which choices were inherited from a sector.
    const action: UiCommand = restore
      ? { type: "saveProfile", roles: restore.selectedRoles, sectors: restore.selectedSectors, groups,
          manualGroups: restore.manualGroups, selectionRevision: revision }
      : { type: "setGroups", groups, selectionRevision: revision };
    this.savePreference(action)?.then(result => {
      if (revision !== this.selectionRevision || !this.confirmed) return;
      if (!result.ok) {
        this.pendingSelection = 0;
        this.update(this.confirmed);
        this.preferenceError(result.message);
        return;
      }
      if (!restore) this.showGroupUndo(previous, model.profile);
    });
  }

  private preferenceError(message: string | null): void {
    const text = message ?? "Не удалось сохранить настройки.";
    const alert = this.root.querySelector<HTMLElement>(".about-error");
    if (alert) alert.textContent = text;
    else showToast(required(this.root.querySelector<HTMLElement>(".toast")),
      { kind: "error", message: text, action: null, batchId: null }, () => {});
  }

  private showGroupUndo(previous: Set<string>, profile: AppViewModel["profile"]): void {
    const toast = required(this.root.querySelector<HTMLElement>(".toast"));
    showToast(toast, { kind: "success", message: "Группы профиля сохранены", action: null, batchId: null }, () => {});
    const undo = actionButton("Отменить");
    undo.className = "toast-action";
    const revision = this.selectionRevision;
    undo.addEventListener("click", () => {
      toast.hidden = true;
      if (revision !== this.selectionRevision) return;
      this.state.selectedGroups.clear();
      for (const key of previous) this.state.selectedGroups.add(key);
      this.state.groupMode = "mine";
      this.applyGroupSelection(profile);
    });
    toast.append(undo);
  }

  private selectedCategories(): Set<CategoryId> {
    return new Set(this.state.activeCategories);
  }

  private isCategoryActive(category: CategoryId): boolean {
    return this.state.activeCategories.has(category);
  }

  private openCard(card: FeedCard, opener?: HTMLElement): void {
    this.state.dialog = {
      kind: "events",
      cardKey: card.key,
      date: card.date,
      group: card.group,
      eventIds: card.events.map((event) => event.id),
    };
    this.renderOverlay(opener);
  }

  private calendarContent(): string {
    if (!this.model) return "";
    const { today, groups, events, categories, selectedGroups, groupSuggestions, selectionRevision } = this.model;
    return JSON.stringify([today, groups, events, categories, selectedGroups, groupSuggestions, selectionRevision]);
  }

  private eventProducts(name: string) {
    const model = this.requireModel();
    const groupKey = normalize(name);
    const productGroup = model.groups.find((group) => group.key === groupKey);
    const catalog = productGroup?.hasGoodsPage === false ? undefined : model.products?.catalog.groups;
    const projectId = (productGroup?.groupUrl ?? productGroup?.goodsUrl)?.match(/\/business\/projects\/([^/?#]+)/)?.[1];
    const catalogGroup = catalog?.find((group) => group.id === projectId)
      ?? catalog?.find((group) => normalize(group.name) === groupKey);
    return { productGroup, catalogGroup };
  }

  private overlayContent(): string {
    const model = this.model;
    if (!model) return "";
    const dialog = this.state.dialog;
    switch (dialog?.kind) {
      case "profile": return JSON.stringify([dialog, model.profile.roles, model.profile.sectors, model.groups]);
      case "events": return JSON.stringify([dialog, model.events.filter(event => dialog.eventIds.includes(event.id)), model.categories, this.eventProducts(dialog.group)]);
      case "about": return "about";
      case "support": return JSON.stringify([dialog, model.about.supportUrl]);
      case "products": return JSON.stringify([dialog, model.products?.catalog.groups ?? model.groups]);
      default: return this.state.guideStep === null ? JSON.stringify(model.updateNotice) : "guide";
    }
  }

  private renderOverlay(opener?: HTMLElement): void {
    const model = this.requireModel();
    if (this.state.dialog?.kind === "support") { this.showSupport(opener); return; }
    if (this.state.dialog?.kind === "about") { this.showAbout(opener); return; }
    if (this.state.dialog?.kind === "profile") { this.showProfile(opener); return; }
    if (this.state.dialog?.kind === "products") { this.showProducts(opener); return; }
    if (this.state.dialog?.kind === "events") {
      const card = this.state.dialog;
      const events = card.eventIds.flatMap((eventId) => {
        const event = model.events.find((item) => item.id === eventId);
        return event ? [event] : [];
      });
      if (events.length > 0) { this.showEvents(card, events, opener); return; }
      this.state.dialog = null;
    }
    if (this.state.guideStep !== null) {
      this.showGuide(opener);
      return;
    }
    if (model.updateNotice && !this.state.dismissedNoticeIds.has(model.updateNotice.batchId)) {
      this.showNotice(model.updateNotice);
      return;
    }
    this.closeOverlay(false);
  }

  private startGuide(opener?: HTMLElement): void {
    this.guideReturn = { view: this.state.activeView, top: this.scrollArea().scrollTop };
    this.activateView("calendar");
    this.state.guideStep = 0;
    this.guideOpener = opener ?? this.helpButton();
    this.renderOverlay(this.guideOpener);
  }

  private guideTarget(): HTMLElement {
    const step = GUIDE_STEPS[this.state.guideStep ?? 0]!;
    if (step.target === "filters") {
      const toggle = required(this.root.querySelector<HTMLElement>('[data-action="toggle-filters"]'));
      if (!toggle.hidden) return toggle;
    }
    return required(this.root.querySelector<HTMLElement>(step.selector));
  }

  private showGuide(opener?: HTMLElement): void {
    const index = this.state.guideStep ?? 0;
    const step = GUIDE_STEPS[index];
    if (!step) {
      this.finishGuide();
      return;
    }
    const target = this.guideTarget();
    if (index === 0 || step.target === "filters") this.scrollArea().scrollTop = 0;
    else target.scrollIntoView?.({ block: "nearest", inline: "nearest", behavior: "instant" });

    const layer = required(this.root.querySelector<HTMLElement>(".modal-layer"));
    layer.classList.add("is-guide");
    const stage = document.createElement("div");
    stage.className = "guide-stage";
    const highlight = document.createElement("div");
    highlight.className = "guide-highlight";
    highlight.dataset.guideTarget = step.target;
    const dialog = document.createElement("section");
    dialog.className = "guide-dialog";
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-modal", "true");
    dialog.setAttribute("aria-labelledby", "guide-title");
    dialog.setAttribute("aria-describedby", "guide-text");
    const heading = document.createElement("div");
    heading.className = "guide-heading";
    const progress = document.createElement("span");
    progress.className = "guide-progress";
    progress.textContent = `${index + 1} из ${GUIDE_STEPS.length}`;
    const skip = actionButton("Пропустить");
    skip.dataset.action = "guide-skip";
    heading.append(progress, skip);
    const title = document.createElement("h2");
    title.id = "guide-title";
    title.textContent = step.title;
    const text = document.createElement("p");
    text.id = "guide-text";
    text.textContent = step.text;
    const actions = document.createElement("div");
    actions.className = "guide-actions";
    const back = actionButton("Назад");
    back.dataset.action = "guide-back";
    back.disabled = index === 0;
    const next = actionButton(index === GUIDE_STEPS.length - 1 ? "Готово" : "Далее", "primary");
    next.dataset.action = "guide-next";
    actions.append(back, next);
    dialog.append(heading, title, text, actions);
    stage.append(highlight, dialog);

    this.guideOpener ??= opener ?? this.helpButton();
    const controller = this.openOverlay(stage, this.guideOpener, next, () => this.completeGuide());
    this.positionGuideHighlight(highlight, target);
    skip.addEventListener("click", controller.requestClose);
    back.addEventListener("click", () => {
      if (index === 0) return;
      controller.close(false);
      this.state.guideStep = index - 1;
      this.showGuide(this.guideOpener ?? undefined);
    });
    next.addEventListener("click", () => {
      if (index === GUIDE_STEPS.length - 1) {
        controller.requestClose();
        return;
      }
      controller.close(false);
      this.state.guideStep = index + 1;
      this.showGuide(this.guideOpener ?? undefined);
    });
  }

  private positionGuideHighlight(highlight: HTMLElement, target: HTMLElement): void {
    const padding = 6;
    const header = required(this.root.querySelector<HTMLElement>(".topbar"));
    const dialog = required(this.root.querySelector<HTMLElement>(".guide-dialog"));
    let rect = target.getBoundingClientRect();
    const overlapsDialog = rect.right > dialog.offsetLeft && rect.left < dialog.offsetLeft + dialog.offsetWidth;
    const limit = overlapsDialog ? dialog.offsetTop - padding * 2 : window.innerHeight - padding;
    if (!header.contains(target) && rect.top + Math.min(rect.height, 180) > limit) {
      target.scrollIntoView?.({ block: "start", behavior: "instant" });
      rect = target.getBoundingClientRect();
    }
    const left = Math.max(padding, rect.left - padding);
    const top = Math.max(padding, rect.top - padding, header.contains(target) ? 0 : header.getBoundingClientRect().bottom);
    const right = Math.min(window.innerWidth - padding, rect.right + padding);
    const bottom = Math.min(limit, rect.bottom + padding);
    highlight.style.left = `${left}px`;
    highlight.style.top = `${top}px`;
    highlight.style.width = `${Math.max(0, right - left)}px`;
    highlight.style.height = `${Math.max(0, bottom - top)}px`;
  }

  private finishGuide(): void {
    if (this.state.guideStep === null) return;
    this.completeGuide();
    this.closeOverlay(true);
  }

  private completeGuide(): void {
    this.state.guideStep = null;
    this.guideCompleted = true;
    this.guideOpener = null;
    if (this.guideReturn) this.activateView(this.guideReturn.view);
    this.scrollArea().scrollTop = this.guideReturn?.top ?? 0;
    this.guideReturn = null;
    this.root.querySelector<HTMLElement>(".modal-layer")?.classList.remove("is-guide");
    try {
      this.root.ownerDocument.defaultView?.localStorage.setItem(GUIDE_STORAGE_KEY, "done");
    } catch {
      // The guide still stays dismissed for the current session when storage is unavailable.
    }
  }

  private readGuideCompletion(): boolean {
    try {
      return this.root.ownerDocument.defaultView?.localStorage.getItem(GUIDE_STORAGE_KEY) === "done";
    } catch {
      return false;
    }
  }

  private showEvents(
    card: Extract<OpenDialog, { kind: "events" }>,
    events: ReadonlyArray<CalendarEventViewModel>,
    opener?: HTMLElement,
  ): void {
    const model = this.requireModel();
    const { productGroup, catalogGroup } = this.eventProducts(card.group);
    const dialog = document.createElement("section");
    const previous = this.root.querySelector<HTMLElement>(".event-dialog");
    dialog.className = "dialog event-dialog";
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-modal", "true");
    dialog.setAttribute("aria-labelledby", "event-dialog-title");
    const header = document.createElement("header");
    header.className = "drawer-header";
    const title = document.createElement("h2");
    title.id = "event-dialog-title";
    title.className = "drawer-title";
    title.textContent = `${formatDate(card.date)} · ${card.group}`;
    const close = actionButton("Закрыть");
    close.classList.add("drawer-close");
    header.append(title, close);
    const list = document.createElement("div");
    list.className = "drawer-events";
    const eventOpener = opener ?? Array.from(this.root.querySelectorAll<HTMLElement>("[data-card-key]"))
      .find((item) => item.dataset.cardKey === card.cardKey);
    for (const [index, event] of events.entries()) {
      const category = this.requireModel().categories.find((item) => item.id === event.category);
      const article = document.createElement("article");
      article.className = "drawer-event";
      article.style.setProperty("--event-color", `var(--category-current-${event.category}, ${category?.color ?? "#6b7783"})`);
      const badge = document.createElement("span");
      badge.className = "drawer-category";
      badge.textContent = category?.label ?? event.typeLabel;
      const type = document.createElement("h3");
      type.textContent = event.type;
      const stage = document.createElement("p");
      stage.className = "drawer-stage";
      stage.textContent = event.stage;
      article.append(badge);
      if (normalize(event.type) !== normalize(badge.textContent)) article.append(type);
      article.append(stage);
      const period = document.createElement("p");
      period.className = "drawer-period";
      period.textContent = calendarPeriod(event);
      article.append(period);
      if (event.description) {
        const description = document.createElement("p");
        description.className = "drawer-description";
        appendHighlighted(description, event.description, this.state.query);
        article.append(description);
      }
      if (event.url) {
        const actions = document.createElement("div");
        actions.className = "drawer-actions";
        const source = actionButton("Открыть источник", "primary");
        source.dataset.sourceEventId = event.id;
        source.setAttribute("aria-label", `Открыть источник, событие ${index + 1} — ${event.type}, ${event.stage}`);
        source.addEventListener("click", () => this.runAction({ type: "openExternal", url: event.url ?? "" }));
        actions.append(source);
        article.append(actions);
      }
      if (event.history.length > 0) article.append(renderEventHistory(event, this.requireModel().updatedAt));
      list.append(article);
    }
    dialog.append(header, list);
    const groupActions = document.createElement("div");
    groupActions.className = "drawer-group-actions";
    const groupUrl = productGroup?.groupUrl ?? (catalogGroup ? new URL("../", catalogGroup.sourceUrl).href : null);
    if (groupUrl && !events.some(event => event.url === groupUrl)) {
      const groupPage = actionButton("Страница группы на ЧЗ");
      groupPage.dataset.groupPage = "";
      groupPage.addEventListener("click", () => this.runAction({ type: "openExternal", url: groupUrl }));
      groupActions.append(groupPage);
    }
    if (!catalogGroup && productGroup?.hasGoodsPage !== false && productGroup?.goodsUrl) {
      const goods = actionButton("Перечень товаров на ЧЗ");
      goods.dataset.goodsEventId = events[0]?.id ?? "";
      goods.addEventListener("click", () => this.runAction({ type: "openExternal", url: productGroup.goodsUrl! }));
      groupActions.append(goods);
    }
    if (groupActions.childElementCount) dialog.append(groupActions);
    if (catalogGroup) {
      const included = document.createElement("section");
      included.className = "event-products";
      included.append(renderProductScope(catalogGroup, (url) => this.runAction({ type: "openExternal", url })));
      if (catalogGroup.conditions) included.append(productText("Условия и исключения", catalogGroup.conditions));
      const details = document.createElement("details");
      const summary = document.createElement("summary");
      details.open = !!previous?.querySelector(".event-products details[open]");
      summary.textContent = "Коды и подробности по источнику";
      details.append(summary);
      for (const row of catalogGroup.rows) details.append(renderProductRow(row, "", (url) => this.runAction({ type: "openExternal", url })));
      const source = actionButton("Перечень на сайте ЧЗ");
      source.addEventListener("click", () => this.runAction({ type: "openExternal", url: catalogGroup.sourceUrl }));
      details.append(source);
      included.append(details);
      const checked = document.createElement("p");
      checked.className = "products-dates";
      checked.textContent = `Источник проверен: ${formatLocalDateTime(catalogGroup.checkedAt)}`;
      included.append(checked);
      dialog.append(included);
    } else if (productGroup) {
      const unavailable = productText("Какие товары входят", "Перечень этой группы пока недоступен в справочнике.");
      unavailable.className = "event-products";
      dialog.append(unavailable);
    }
    const top = previous?.scrollTop ?? 0;
    const active = previous?.querySelector(".event-products summary:focus") && dialog.querySelector<HTMLElement>(".event-products summary");
    const controller = this.openOverlay(dialog, eventOpener, active ?? close, () => { this.state.dialog = null; });
    dialog.scrollTop = top;
    close.addEventListener("click", controller.requestClose);
  }

  private productStatus(model: AppViewModel): string {
    if (!model.about.publicHistoryEnabled) return "Автоматическое обновление общих данных отключено. Открыта локальная копия.";
    return model.status.productsChecking ? "Проверяем перечни…" : model.products?.message ?? "";
  }

  private showProducts(opener?: HTMLElement): void {
    const model = this.requireModel();
    const dialog = document.createElement("section");
    dialog.className = "dialog products-dialog";
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-modal", "true");
    dialog.setAttribute("aria-labelledby", "products-title");
    const heading = document.createElement("div");
    heading.className = "products-heading";
    const title = document.createElement("h2");
    title.id = "products-title";
    title.textContent = "Товарные перечни";
    const close = actionButton("Закрыть");
    close.dataset.productsClose = "";
    heading.append(title, close);
    dialog.append(heading);

    if (!model.products) {
      const unavailable = document.createElement("p");
      unavailable.textContent = "Справочник недоступен. Откройте официальный перечень на сайте Честного Знака.";
      dialog.append(unavailable);
      const links = document.createElement("div");
      links.className = "products-sources";
      for (const group of model.groups.filter((item) => item.goodsUrl)) {
        const link = actionButton(group.name);
        link.addEventListener("click", () => this.runAction({ type: "openExternal", url: group.goodsUrl ?? "" }));
        links.append(link);
      }
      dialog.append(links);
      const controller = this.openOverlay(dialog, opener ?? this.helpButton(), close, () => { this.state.dialog = null; });
      close.addEventListener("click", controller.requestClose);
      return;
    }

    const previous = this.root.querySelector<HTMLElement>(".products-results");
    const previousTop = previous?.scrollTop ?? 0;
    const catalog = model.products.catalog.groups;
    const status = document.createElement("p");
    status.className = "products-status";
    status.textContent = this.productStatus(model);
    const controls = document.createElement("div");
    controls.className = "products-controls";
    const groups = document.createElement("select");
    groups.className = "filter-field";
    groups.dataset.productGroup = "";
    groups.setAttribute("aria-label", "Искать в товарной группе");
    groups.add(new Option("Все группы", ""));
    for (const group of catalog) groups.add(new Option(group.name, group.id));
    if (catalog.some(group => group.id === this.state.productsGroupId)) groups.value = this.state.productsGroupId!;
    const search = document.createElement("input");
    search.type = "search";
    search.className = "filter-field products-search";
    search.dataset.productsSearch = "";
    search.placeholder = "Название, пример, код ТН ВЭД или ОКПД 2";
    search.setAttribute("aria-label", search.placeholder);
    search.value = this.state.productsQuery;
    const reset = actionButton("Все группы");
    const count = document.createElement("span");
    count.className = "products-count";
    count.setAttribute("role", "status");
    controls.append(search, groups, reset);
    const results = document.createElement("div");
    results.className = "products-results";
    dialog.append(status, controls, count, results);
    const openSource = (url: string): void => { this.runAction({ type: "openExternal", url }); };
    const showAll = (): void => {
      groups.value = "";
      renderResults();
      search.focus();
    };
    const renderResults = (): void => {
      results.replaceChildren();
      results.scrollTop = 0;
      const query = this.state.productsQuery = search.value;
      this.state.productsGroupId = groups.value || null;
      reset.hidden = !groups.value;
      const scope = groups.value ? catalog.filter(group => group.id === groups.value) : catalog;
      const matches = searchProducts(scope, query);
      const groupCount = new Set(matches.map(item => item.group.id)).size;
      count.textContent = `По запросу · ${pluralNoun(groupCount, "группа", "группы", "групп")}`
        + (codeDigits(query) ? " · Сверьте условия и исключения ЧЗ" : "");
      const jumps = document.createElement("nav");
      jumps.className = "products-jumps";
      jumps.setAttribute("aria-label", "Перейти к группе в результатах");
      if (groupCount > 1 && query.trim()) results.append(jumps);
      const linked = new Set<string>();
      let previousKind = "name";
      for (const { group, kind, rows, groupMatch } of matches) {
        if (kind !== previousKind && kind !== "name") {
          const label = document.createElement("h3");
          label.textContent = {
            exact: "Точные совпадения", prefix: "Начало кода", mention: "Упоминания и исключения",
            broader: "Более общие позиции ТН ВЭД · сверьте условия",
          }[kind];
          results.append(label);
          previousKind = kind;
        }
        const section = document.createElement("section");
        section.className = "products-group";
        section.dataset.resultKey = `${group.id}-${kind}`;
        const name = document.createElement("h3");
        name.tabIndex = -1;
        appendHighlighted(name, group.name, query);
        if (jumps.parentElement && !linked.has(group.id)) {
          linked.add(group.id);
          const jump = actionButton(group.name);
          jump.dataset.jumpGroup = group.id;
          jump.addEventListener("click", () => {
            name.focus({ preventScroll: true });
            name.scrollIntoView?.({ block: "start" });
          });
          jumps.append(jump);
        }
        const dates = document.createElement("p");
        dates.className = "products-dates";
        dates.textContent = `${group.sourceHeading} · Проверено ${formatLocalDateTime(group.checkedAt)} · Изменено ${formatLocalDateTime(group.changedAt)}`;
        const source = actionButton("Открыть на сайте ЧЗ");
        source.addEventListener("click", () => openSource(group.sourceUrl));
        section.append(name, dates);
        if (groupMatch) section.append(renderCodeMatch(groupMatch));
        const overview = document.createElement("details");
        overview.open = kind === "name" && (query.trim().length > 0 || !!groups.value);
        const summary = document.createElement("summary");
        summary.textContent = "Состав группы и общие условия";
        overview.append(summary, renderProductScope(group, openSource, query));
        if (group.conditions) overview.append(productText("Общие условия", group.conditions));
        if (kind === "name") section.append(overview);
        if (rows.length) {
          const list = kind === "name" ? document.createElement("details") : section;
          if (list !== section) {
            const heading = document.createElement("summary");
            heading.textContent = `Коды и подробности по источнику · ${rows.length}`;
            list.append(heading);
            section.append(list);
          }
          for (const { row, match } of rows) list.append(renderProductRow(row, query, openSource, match));
        }
        if (kind !== "name") section.append(overview);
        section.append(source);
        results.append(section);
      }
      if (!matches.length) {
        const empty = document.createElement("div");
        empty.className = "products-empty";
        empty.textContent = groups.value ? `В группе «${groups.selectedOptions[0]?.text}» совпадений нет. `
          : "Ничего не найдено в загруженных перечнях. ";
        empty.append("Это не означает отсутствие требований Честного Знака. ");
        if (groups.value) {
          const expand = actionButton("Искать во всех группах");
          expand.addEventListener("click", showAll);
          empty.append(expand);
        }
        results.append(empty);
      }
    };
    search.addEventListener("input", renderResults);
    groups.addEventListener("change", renderResults);
    reset.addEventListener("click", showAll);
    renderResults();
    let focus: HTMLElement = this.root.querySelector("[data-product-group]:focus") ? groups : search;
    if (previous) {
      const byKey = new Map(Array.from(previous.querySelectorAll<HTMLElement>("[data-result-key]"),
        section => [section.dataset.resultKey, section]));
      for (const section of results.querySelectorAll<HTMLElement>("[data-result-key]")) {
        const old = byKey.get(section.dataset.resultKey);
        if (!old) continue;
        const panels = section.querySelectorAll("details");
        old.querySelectorAll("details").forEach((panel, index) => {
          const current = panels[index];
          if (!current) return;
          current.open = panel.open;
          if (panel.querySelector("summary:focus")) focus = current.querySelector("summary") ?? search;
        });
      }
    }
    const controller = this.openOverlay(dialog, opener ?? this.helpButton(), focus, () => { this.state.dialog = null; });
    results.scrollTop = previousTop;
    close.addEventListener("click", controller.requestClose);
  }

  private showSupport(opener?: HTMLElement): void {
    const model = this.requireModel();
    const dialog = document.createElement("section");
    dialog.className = "dialog support-dialog";
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-modal", "true");
    dialog.setAttribute("aria-labelledby", "support-title");
    const kicker = document.createElement("p");
    kicker.className = "dialog-kicker";
    kicker.textContent = "CloudTips · ₽";
    const title = document.createElement("h2");
    title.id = "support-title";
    title.textContent = "Поддержать разработку";
    const qr = document.createElement("img");
    qr.className = "support-qr";
    qr.src = "/support-cloudtips-qr.png";
    qr.alt = "QR-код страницы поддержки CloudTips";
    qr.width = 296;
    qr.height = 296;
    const url = document.createElement("code");
    url.className = "support-url";
    url.textContent = model.about.supportUrl;
    const actions = document.createElement("div");
    actions.className = "dialog-actions";
    const open = actionButton("Открыть страницу", "primary");
    open.dataset.action = "open-support";
    open.addEventListener("click", () => this.runAction({ type: "openExternal", url: model.about.supportUrl }));
    const copy = actionButton("Скопировать ссылку");
    copy.dataset.action = "copy-support";
    copy.addEventListener("click", () => this.runAction({ type: "copySupportUrl" }));
    const close = actionButton("Закрыть");
    actions.append(open, copy, close);
    dialog.append(kicker, title, qr, url, actions);
    const controller = this.openOverlay(dialog, opener ?? this.helpButton(), open, () => { this.state.dialog = null; });
    close.addEventListener("click", controller.requestClose);
  }

  private renderAppUpdatePrompt(): void {
    const model = this.requireModel();
    const prompt = required(this.root.querySelector<HTMLElement>(".app-update-prompt"));
    const version = model.appUpdate.version ?? "";
    if (!required(this.root.querySelector<HTMLElement>(".modal-layer")).hidden
      || model.appUpdate.kind !== "ready"
      || !model.appUpdate.canRestart
      || this.dismissedUpdateVersion === version) {
      prompt.hidden = true;
      prompt.replaceChildren();
      return;
    }

    if (!prompt.hidden && prompt.dataset.version === version) return;
    prompt.dataset.version = version;
    const copy = document.createElement("div");
    copy.className = "app-update-prompt-copy";
    const title = document.createElement("strong");
    title.textContent = version ? `Обновление ${version} загружено` : "Обновление загружено";
    const detail = document.createElement("span");
    detail.textContent = "Перезапустите приложение, чтобы установить его";
    copy.append(title, detail);

    const actions = document.createElement("div");
    actions.className = "app-update-prompt-actions";
    this.appendUpdateActions(actions);
    prompt.replaceChildren(copy, actions);
    prompt.hidden = false;
  }

  private appendUpdateActions(container: HTMLElement): void {
    const restart = actionButton("Перезапустить и обновить", "primary");
    restart.dataset.action = "restart-update";
    restart.addEventListener("click", () => this.runAction({ type: "restartForUpdate" }, restart));
    const later = actionButton("Позже");
    later.dataset.action = "update-later";
    later.addEventListener("click", () => {
      this.dismissedUpdateVersion = this.requireModel().appUpdate.version ?? "";
      if (this.dialogController) this.dialogController.requestClose();
      else this.renderAppUpdatePrompt();
    });
    container.append(restart, later);
  }

  private showAbout(opener?: HTMLElement): void {
    const model = this.requireModel();
    const dialog = document.createElement("section");
    dialog.className = "dialog about-dialog";
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-modal", "true");
    dialog.setAttribute("aria-labelledby", "about-title");
    const title = document.createElement("h2");
    title.id = "about-title";
    title.textContent = `${model.about.name} ${model.about.version}`;
    const details = document.createElement("dl");
    details.className = "about-details";
    appendDetail(details, "Разработчик", model.about.developer);
    appendDetail(details, "Владелец и издатель", model.about.publisher);
    const disclaimer = document.createElement("p");
    disclaimer.className = "about-disclaimer";
    disclaimer.textContent = model.about.disclaimer;
    const publicHistorySetting = document.createElement("label");
    publicHistorySetting.className = "public-history-setting";
    const publicHistoryToggle = document.createElement("input");
    publicHistoryToggle.type = "checkbox";
    publicHistoryToggle.checked = model.about.publicHistoryEnabled;
    publicHistoryToggle.dataset.action = "public-history";
    const publicHistoryText = document.createElement("span");
    publicHistoryText.textContent = "Загружать общую историю и товарные перечни";
    const note = document.createElement("small");
    note.className = "about-note";
    note.textContent = "Календарь проверяется независимо от этой настройки.";
    note.id = "about-sync";
    publicHistoryToggle.setAttribute("aria-describedby", note.id);
    publicHistorySetting.append(publicHistoryToggle, publicHistoryText);
    const error = document.createElement("p");
    error.className = "about-error";
    error.setAttribute("role", "alert");
    const bindPreference = (input: HTMLInputElement, type: "setPublicHistory" | "setChangeNotifications"): void => {
      input.addEventListener("click", event => {
        if (input.ariaDisabled === "true") event.preventDefault();
      });
      input.addEventListener("change", () => {
        error.textContent = "";
        const reply = this.savePreference({ type, enabled: input.checked });
        if (!reply) return;
        // A disabled checkbox drops keyboard focus outside the open dialog in WebView2.
        input.ariaDisabled = "true";
        reply.then(result => {
          input.removeAttribute("aria-disabled");
          this.updateAboutStatus();
          if (!result.ok) this.preferenceError(result.message);
        });
      });
    };
    bindPreference(publicHistoryToggle, "setPublicHistory");
    const notificationSetting = document.createElement("label");
    notificationSetting.className = "public-history-setting";
    const notificationToggle = document.createElement("input");
    notificationToggle.type = "checkbox";
    notificationToggle.checked = model.about.changeNotificationsEnabled;
    notificationToggle.dataset.action = "change-notifications";
    const notificationText = document.createElement("span");
    notificationText.textContent = "Уведомлять об изменениях";
    notificationSetting.append(notificationToggle, notificationText);
    bindPreference(notificationToggle, "setChangeNotifications");
    const updateStatus = document.createElement("div");
    updateStatus.className = "app-update-status";
    updateStatus.append(document.createElement("strong"), document.createElement("small"));
    const actions = document.createElement("div");
    actions.className = "dialog-actions";
    const repository = actionButton("GitHub");
    repository.dataset.action = "open-repository";
    repository.addEventListener("click", () => this.runAction({ type: "openExternal", url: model.about.repositoryUrl }));
    const publicHistory = actionButton("История на GitHub");
    publicHistory.dataset.action = "open-public-history";
    publicHistory.addEventListener("click", () => this.runAction({ type: "openExternal", url: model.about.historyUrl }));
    const logs = actionButton("Открыть журнал");
    logs.dataset.action = "open-logs";
    logs.addEventListener("click", () => this.runAction({ type: "openLogs" }));
    const close = actionButton("Закрыть");
    actions.append(repository, publicHistory, logs, close);
    dialog.append(title, details, disclaimer, publicHistorySetting, note, notificationSetting, error, updateStatus, actions);
    const controller = this.openOverlay(dialog, opener ?? this.helpButton(), publicHistoryToggle, () => { this.state.dialog = null; });
    close.addEventListener("click", controller.requestClose);
    this.updateAboutStatus();
  }

  private updateAboutStatus(): void {
    const dialog = this.root.querySelector<HTMLElement>(".about-dialog");
    if (!dialog) return;
    const { about, appUpdate: update } = this.requireModel();
    const shared = required(dialog.querySelector<HTMLInputElement>('[data-action="public-history"]'));
    const notifications = required(dialog.querySelector<HTMLInputElement>('[data-action="change-notifications"]'));
    if (!shared.ariaDisabled) shared.checked = about.publicHistoryEnabled;
    if (!notifications.ariaDisabled) notifications.checked = about.changeNotificationsEnabled;
    const status = required(dialog.querySelector<HTMLElement>(".app-update-status"));
    status.dataset.kind = update.kind;
    required(status.querySelector("strong")).textContent = update.message;
    required(status.querySelector("small")).textContent = update.version
      ? `Версия ${update.version}${update.progress === null ? "" : ` · ${update.progress}%`}`
      : "Обновление приложения";
    const restart = dialog.querySelector<HTMLButtonElement>('[data-action="restart-update"]');
    if (update.canRestart && !restart) {
      this.appendUpdateActions(status);
    } else if (!update.canRestart) {
      restart?.remove();
      status.querySelector('[data-action="update-later"]')?.remove();
    }
  }

  private createProfileDraft(): ProfileDraft {
    const profile = this.requireModel().profile;
    const draft: ProfileDraft = {
      roles: new Set(profile.selectedRoles),
      sectors: new Set(profile.selectedSectors),
      manualGroups: new Map(Object.entries(profile.manualGroups)),
      groups: new Set<string>(),
    };
    const calculated = this.calculateProfileGroups(draft);
    for (const key of this.state.selectedGroups) {
      if (!calculated.has(key)) draft.manualGroups.set(key, true);
    }
    draft.groups = this.calculateProfileGroups(draft);
    return draft;
  }

  private calculateProfileGroups(draft: ProfileDraft): Set<string> {
    const selected = new Set<string>();
    for (const sector of this.requireModel().profile.sectors) {
      if (!draft.sectors.has(sector.id)) continue;
      for (const key of sector.groupKeys) selected.add(key);
    }
    for (const [key, included] of draft.manualGroups) {
      if (included) selected.add(key);
      else selected.delete(key);
    }
    return selected;
  }

  private showProfile(opener?: HTMLElement): void {
    const model = this.requireModel();
    const draft = this.profileDraft ?? this.createProfileDraft();
    this.profileDraft = draft;
    const dialog = document.createElement("section");
    dialog.className = "dialog profile-dialog";
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-modal", "true");
    dialog.setAttribute("aria-labelledby", "profile-title");
    const title = document.createElement("h2");
    title.id = "profile-title";
    title.textContent = model.profile.onboardingCompleted ? "Настройка календаря" : "Настройка календаря · можно пропустить";
    const intro = document.createElement("p");
    intro.textContent = "Можно выбрать несколько ролей. Они задают категории событий. Без ролей видны все категории. Направления подбирают группы. Ручной выбор важнее.";

    const rolesTitle = document.createElement("h3");
    rolesTitle.textContent = "Роль в работе с маркировкой";
    const roles = document.createElement("div");
    roles.className = "profile-chips";
    for (const role of model.profile.roles) {
      const button = actionButton(role.label);
      button.dataset.profileRole = role.id;
      button.setAttribute("aria-pressed", String(draft.roles.has(role.id)));
      button.addEventListener("click", () => {
        if (draft.roles.has(role.id)) draft.roles.delete(role.id); else draft.roles.add(role.id);
        button.setAttribute("aria-pressed", String(draft.roles.has(role.id)));
        summarize();
      });
      roles.append(button);
    }

    const sectorsTitle = document.createElement("h3");
    sectorsTitle.textContent = "Направления деятельности и число групп в каждом";
    const sectors = document.createElement("div");
    sectors.className = "profile-chips";
    for (const sector of model.profile.sectors) {
      const button = actionButton(`${sector.label} · ${sector.activeGroupCount}`);
      button.dataset.profileSector = sector.id;
      button.setAttribute("aria-pressed", String(draft.sectors.has(sector.id)));
      button.addEventListener("click", () => {
        if (draft.sectors.has(sector.id)) draft.sectors.delete(sector.id); else draft.sectors.add(sector.id);
        draft.groups = this.calculateProfileGroups(draft);
        button.setAttribute("aria-pressed", String(draft.sectors.has(sector.id)));
        list.querySelectorAll<HTMLInputElement>("[data-profile-group]").forEach(input => {
          input.checked = draft.groups.has(input.dataset.profileGroup!);
        });
        summarize();
      });
      sectors.append(button);
    }

    const details = document.createElement("details");
    details.className = "profile-groups";
    const summary = document.createElement("summary");
    summary.textContent = "Настроить товарные группы вручную";
    const list = document.createElement("div");
    const keys = new Set(model.profile.sectors.flatMap(sector => sector.groupKeys));
    for (const group of model.groups) if (!group.isCompleted || draft.groups.has(group.key)) keys.add(group.key);
    for (const key of keys) {
      const group = model.groups.find(item => item.key === key);
      const label = document.createElement("label");
      const checkbox = document.createElement("input");
      checkbox.type = "checkbox";
      checkbox.dataset.profileGroup = key;
      checkbox.checked = draft.groups.has(key);
      checkbox.addEventListener("change", () => {
        draft.manualGroups.set(key, checkbox.checked);
        draft.groups = this.calculateProfileGroups(draft);
        summarize();
      });
      label.append(checkbox, document.createTextNode(group?.name ?? key));
      list.append(label);
    }
    details.append(summary, list);

    const actions = document.createElement("div");
    actions.className = "dialog-actions";
    const skip = actionButton(model.profile.onboardingCompleted ? "Отменить" : "Настроить позже");
    skip.dataset.action = "profile-skip";
    const save = actionButton("Сохранить", "primary");
    save.dataset.action = "profile-save";
    const body = document.createElement("div");
    body.className = "profile-body";
    body.append(intro, rolesTitle, roles, sectorsTitle, sectors, details);
    const total = document.createElement("div");
    total.className = "profile-total";
    total.setAttribute("aria-live", "polite");
    const error = document.createElement("div");
    error.className = "profile-error";
    error.setAttribute("role", "alert");
    const summarize = (): void => {
      const categories = new Set(model.profile.roles.filter(role => draft.roles.has(role.id)).flatMap(role => role.categories));
      const labels = model.categories.filter(item => !categories.size || categories.has(item.id)).map(item => item.label);
      const count = draft.groups.size ? pluralNoun(draft.groups.size, "группа", "группы", "групп") : "Без подписок · лента всех групп";
      total.textContent = `${count} · ${pluralNoun(labels.length, "категория", "категории", "категорий")} — ${labels.join(", ")}`;
    };
    summarize();
    actions.append(skip, save);
    const footer = document.createElement("footer");
    footer.append(total, error, actions);
    dialog.append(title, body, footer);
    const skipProfile = (): void => {
      this.state.dialog = null;
      this.profileDraft = null;
      if (!model.profile.onboardingCompleted) {
        this.savePreference({ type: "skipProfile" })?.then(result => {
          if (!result.ok) this.preferenceError(result.message);
        });
      }
    };
    const controller = this.openOverlay(dialog, opener ?? this.helpButton(), roles.querySelector("button") ?? save, skipProfile);
    skip.addEventListener("click", controller.requestClose);
    const setSaving = (busy: boolean): void => {
      this.savingProfile = busy;
      dialog.setAttribute("aria-busy", String(busy));
      if (busy) dialog.focus({ preventScroll: true });
      body.inert = skip.disabled = save.disabled = busy;
      save.textContent = busy ? "Сохраняем…" : "Повторить";
    };
    save.addEventListener("click", () => {
      error.textContent = "";
      setSaving(true);
      const roles = model.profile.roles.map(role => role.id).filter(id => draft.roles.has(id));
      const sectors = model.profile.sectors.map(sector => sector.id).filter(id => draft.sectors.has(id));
      const revision = this.pendingSelection = ++this.selectionRevision;
      this.savePreference({ type: "saveProfile", roles, sectors, groups: Array.from(draft.groups),
        manualGroups: Object.fromEntries(draft.manualGroups), selectionRevision: revision })?.then(result => {
        if (result.ok || revision !== this.selectionRevision) return;
        this.pendingSelection = 0;
        setSaving(false);
        const applied = pluralNoun(this.state.selectedGroups.size, "группа", "группы", "групп");
        error.textContent = `${result.message} В сохранённом профиле ${applied}. Черновик оставлен в форме.`;
        skip.textContent = "Отменить";
        save.focus();
      });
    });
  }

  private showNotice(notice: NonNullable<AppViewModel["updateNotice"]>): void {
    const { batchId, counts, items } = notice;
    const dialog = document.createElement("section");
    dialog.className = "dialog update-dialog";
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-modal", "true");
    dialog.setAttribute("aria-labelledby", "update-title");
    const title = document.createElement("h2");
    title.id = "update-title";
    title.textContent = notice.mineCount > 0
      ? `Календарь обновлён: ${pluralNoun(notice.mineCount, "изменение", "изменения", "изменений")} по вашим группам`
        + (notice.othersCount ? `, ещё ${notice.othersCount} по остальным` : "")
      : "Календарь обновлён";
    const list = document.createElement("div");
    list.className = "notice-list";
    for (const item of items.slice(0, 8)) { const row = summaryRow(item); row.classList.add("notice-item"); list.append(row); }
    const actions = document.createElement("div");
    actions.className = "dialog-actions";
    const all = actionButton(`Все изменения · ${counts.total}`, "primary");
    all.dataset.action = "all-changes";
    const close = actionButton("Закрыть");
    close.dataset.action = "close-notice";
    const copy = actionButton(`Копировать все · ${counts.total}`);
    copy.dataset.action = "copy-notice";
    copy.addEventListener("click", () => this.runAction({ type: "copyNotice", batchId }));
    actions.append(copy, all, close);
    const limit = document.createElement("span");
    limit.className = "notice-limit";
    limit.textContent = `Показано ${list.childElementCount} из ${counts.total}`;
    const body = document.createElement("div");
    body.className = "notice-body";
    body.append(renderChangeCounts(counts), list);
    dialog.append(title, limit, body, actions);
    const dismiss = (): void => {
      this.state.dismissedNoticeIds.add(batchId);
      this.send({ type: "dismissNotice", batchId });
    };
    const controller = this.openOverlay(dialog, null, title, dismiss);
    all.addEventListener("click", () => {
      controller.close(false);
      this.state.dismissedNoticeIds.add(batchId);
      this.openHistoryBatch(batchId, notice.relatedBatchIds ?? [batchId]);
    });
    close.addEventListener("click", controller.requestClose);
  }

  private openHistoryBatch(batchId: string, relatedBatchIds: ReadonlyArray<string> = [batchId]): void {
    this.state.historyMode = "all";
    this.renderHistory();
    this.activateView("changes");
    const related = new Set([batchId, ...relatedBatchIds]);
    const targets = Array.from(this.root.querySelectorAll<HTMLElement>("[data-batch-id]"))
      .filter((item) => item.dataset.batchId !== undefined && related.has(item.dataset.batchId));
    if (!targets.length) {
      const first = this.root.querySelector<HTMLElement>(".history-batch, .history-empty");
      if (first) targets.push(first);
      showToast(required(this.root.querySelector<HTMLElement>(".toast")), {
        kind: "error", message: "Эта проверка больше недоступна. Открыто начало истории.", action: null, batchId: null,
      }, () => {});
    }
    if (targets.length > 0) {
      for (const target of targets) target.classList.add("is-highlighted");
      const target = targets.find(item => item.dataset.batchId === batchId) ?? targets[0]!;
      target.tabIndex = -1;
      target.focus({ preventScroll: true });
      this.scrollContentTo(target, "start");
      window.setTimeout(() => {
        for (const target of targets) target.classList.remove("is-highlighted");
      }, 2_000);
    }
    this.send({ type: "openChanges", batchId });
  }

  private openOverlay(dialog: HTMLElement, opener: HTMLElement | null | undefined, initialFocus: HTMLElement, onRequestClose: () => void): DialogController {
    this.dialogController?.close(false);
    const layer = required(this.root.querySelector<HTMLElement>(".modal-layer"));
    if (dialog.classList.contains("dialog")) {
      const feedback = document.createElement("div");
      feedback.className = "dialog-feedback";
      feedback.setAttribute("role", "status");
      feedback.hidden = true;
      dialog.insertBefore(feedback, dialog.querySelector(":scope > .dialog-actions"));
    }
    this.dialogController = openDialog(layer, dialog, {
      opener, initialFocus, onRequestClose,
      onClosed: () => {
        this.dialogController = null;
        this.renderAppUpdatePrompt();
        if (this.pendingHistoryBatch || this.model?.updateNotice) queueMicrotask(() => {
          // A redraw can replace the dialog in the same turn. Preserve the active editor.
          if (this.dialogController) return;
          const notice = this.model?.updateNotice;
          if (this.pendingHistoryBatch) {
            const id = this.pendingHistoryBatch;
            this.pendingHistoryBatch = null;
            this.openHistoryBatch(id);
          } else if (notice && !this.state.dismissedNoticeIds.has(notice.batchId)) this.showNotice(notice);
        });
      },
    });
    this.renderAppUpdatePrompt();
    return this.dialogController;
  }

  private closeOverlay(restoreFocus: boolean): void {
    this.dialogController?.close(restoreFocus);
    this.dialogController = null;
    const layer = required(this.root.querySelector<HTMLElement>(".modal-layer"));
    layer.classList.remove("is-guide");
    layer.hidden = true;
    layer.replaceChildren();
  }

  private helpButton(): HTMLButtonElement {
    return required(this.root.querySelector<HTMLButtonElement>('[data-action="help"]'));
  }

  private requireModel(): AppViewModel {
    if (!this.model) throw new Error("Модель приложения ещё не получена.");
    return this.model;
  }
}

interface DialogController {
  close(restoreFocus?: boolean): void;
  requestClose(): void;
}

interface DialogOptions {
  readonly opener?: HTMLElement | null;
  readonly initialFocus?: HTMLElement | null;
  readonly onRequestClose: () => void;
  readonly onClosed: () => void;
}

function openDialog(layer: HTMLElement, dialog: HTMLElement, options: DialogOptions): DialogController {
  const opener = options.opener ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
  const shell = required(layer.parentElement?.querySelector<HTMLElement>(".app-shell") ?? null);
  shell.setAttribute("inert", "");
  let closed = false;
  const close = (restoreFocus = true): void => {
    if (closed) return;
    closed = true;
    layer.onclick = null;
    layer.onkeydown = null;
    layer.hidden = true;
    layer.replaceChildren();
    shell.removeAttribute("inert");
    options.onClosed();
    if (restoreFocus && opener) {
      const current = opener.isConnected ? opener : opener.dataset.cardKey
        ? Array.from(shell.querySelectorAll<HTMLElement>("[data-card-key]")).find(button => button.dataset.cardKey === opener.dataset.cardKey)
        : null;
      (current ?? shell.querySelector<HTMLElement>('[data-filter="query"]'))?.focus({ preventScroll: true });
    }
  };
  const requestClose = (): void => {
    if (dialog.getAttribute("aria-busy") === "true") return;
    options.onRequestClose();
    close();
  };
  const focusable = (): HTMLElement[] => Array.from(dialog.querySelectorAll<HTMLElement>(
    'button, a[href], input, select, textarea, summary, [tabindex]',
  )).filter(item => item.tabIndex >= 0 && !item.matches(":disabled")
    && !item.closest("[inert], [hidden], details:not([open]) > :not(summary)")
    && (item.checkVisibility?.({ visibilityProperty: true }) ?? true));
  layer.replaceChildren(dialog);
  layer.hidden = false;
  layer.onclick = (event) => { if (event.target === layer) requestClose(); };
  layer.onkeydown = (event) => {
    if (event.key === "Escape") { event.preventDefault(); requestClose(); return; }
    if (event.key !== "Tab") return;
    const items = focusable();
    if (items.length === 0) { event.preventDefault(); dialog.focus(); return; }
    const first = items[0];
    const last = items.at(-1);
    const outsideOrder = document.activeElement === dialog || (document.activeElement === initial && initial.tabIndex < 0);
    if (event.shiftKey && (document.activeElement === first || outsideOrder)) {
      event.preventDefault(); last?.focus();
    } else if (!event.shiftKey && (document.activeElement === last || outsideOrder)) {
      event.preventDefault(); first?.focus();
    }
  };
  dialog.tabIndex = -1;
  const initial = options.initialFocus ?? focusable()[0] ?? dialog;
  if (initial.tabIndex < 0) initial.tabIndex = -1;
  initial.focus({ preventScroll: true });
  return { close, requestClose };
}

function takeDays(months: ReadonlyArray<FeedMonth>, limit: number): FeedMonth[] {
  let remaining = limit;
  const result: FeedMonth[] = [];
  for (const month of months) {
    if (remaining <= 0) break;
    const days = month.days.slice(0, remaining);
    if (days.length > 0) result.push({ ...month, days, eventCount: days.reduce((sum, day) => sum + day.eventCount, 0) });
    remaining -= days.length;
  }
  return result;
}

function renderHistory(
  container: HTMLElement,
  batches: ReadonlyArray<ChangeBatchViewModel>,
  mode: "mine" | "all",
  selectedGroups: ReadonlySet<string>,
  knownGroups: ReadonlySet<string> | null,
): void {
  const expanded = new Set(Array.from(container.querySelectorAll<HTMLElement>('.diff-toggle[aria-expanded="true"]'),
    item => item.closest<HTMLElement>("[data-change-key]")?.dataset.changeKey));
  container.replaceChildren();
  for (const batch of batches) {
    const shown = mode === "all" ? batch.items : batch.items.filter(entry => {
      // Only preview a pending edit. The confirmed history tracks renames and re-used names.
      if (!knownGroups) return entry.mine;
      const keys = [entry.groupKey, entry.previousGroupKey].filter((key): key is string => !!key);
      return keys.some(key => selectedGroups.has(key)) || (!keys.some(key => knownGroups.has(key)) && entry.mine);
    });
    if (shown.length === 0) continue;
    const article = document.createElement("article");
    article.className = `history-batch${batch.isUnread ? " is-unread" : ""}`;
    article.dataset.batchId = batch.id;
    const heading = document.createElement("h3");
    heading.textContent = batch.checkedAt;
    heading.title = "Время проверки по местному времени";
    const header = document.createElement("header");
    header.append(heading);
    const copy = (mineOnly: boolean, text: string): void => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "copy-summary";
      button.dataset.copyBatch = batch.id;
      if (mineOnly) {
        button.dataset.mine = "";
        button.disabled = knownGroups !== null;
      }
      button.textContent = text;
      header.append(button);
    };
    if (mode === "mine") copy(true, `Копировать мои · ${shown.length}`);
    if (mode === "all" || shown.length < batch.items.length) {
      copy(false, `${mode === "mine" ? "Всю проверку" : "Копировать все"} · ${batch.items.length}`);
    }
    article.append(header);
    for (const [kind, label] of [
      ["moved", "Перенесены сроки"],
      ["added", "Добавлены события"],
      ["changed", "Изменены события"],
      ["removed", "Удалены события"],
      ["groupAdded", "Добавлены товарные группы"],
      ["groupRenamed", "Переименованы товарные группы"],
      ["groupRemoved", "Удалены товарные группы"],
    ] as const) {
      const items = shown.filter(item => item.kind === kind);
      if (items.length === 0) continue;
      const section = document.createElement("section");
      section.className = "history-kind";
      section.dataset.historyKind = kind;
      const title = document.createElement("h4");
      title.textContent = label;
      const list = document.createElement("ul");
      for (const item of items) {
        const row = summaryRow(item, true);
        if (item.changedFields.length) {
          row.dataset.changeKey = JSON.stringify([batch.id, kind, item.title, item.detail, item.stage]);
          if (expanded.has(row.dataset.changeKey)) row.querySelector<HTMLButtonElement>(".diff-toggle")?.click();
        }
        list.append(row);
      }
      section.append(title, list);
      article.append(section);
    }
    container.append(article);
  }
  if (container.childElementCount === 0) {
    const empty = document.createElement("p");
    empty.className = "history-empty";
    empty.textContent = mode === "mine" ? "По вашим группам изменений пока нет" : "Изменений пока нет";
    container.append(empty);
  }
}

function renderChangeCounts(
  counts: ChangeCountsViewModel,
): HTMLElement {
  const grid = document.createElement("div");
  grid.className = "change-counts notice-counts";
  const appendTile = (label: string, value: number, extra: string): void => {
    if (!value) return;
    const tile = document.createElement("div");
    tile.className = `change-count notice-count ${extra}`;
    const number = document.createElement("strong");
    number.textContent = String(value);
    const caption = document.createElement("span");
    caption.textContent = label;
    tile.append(caption, number);
    grid.append(tile);
  };
  for (const kind of ["moved", "added", "changed", "removed"] as const) appendTile(`${CHANGE_LABELS[kind]} событий`, counts[kind], `change-${kind}`);
  for (const [label, value] of [
    ["Добавлено групп", counts.groupsAdded ?? 0],
    ["Переименовано групп", counts.groupsRenamed ?? 0],
    ["Удалено групп", counts.groupsRemoved ?? 0],
  ] as const) {
    if (value !== 0) appendTile(label, value, "change-group");
  }
  return grid;
}

function summaryRow(item: ChangeSummaryViewModel, grouped = false): HTMLElement {
  const row = document.createElement(grouped ? "li" : "div");
  row.className = `change-row change-${item.kind}`;
  const marker = document.createElement("span");
  marker.className = "change-marker";
  marker.setAttribute("aria-hidden", "true");
  marker.textContent = item.kind === "moved" || item.kind === "groupRenamed" ? "→"
    : item.kind === "added" || item.kind === "groupAdded" ? "+"
    : item.kind === "removed" || item.kind === "groupRemoved" ? "−" : "•";
  const copy = document.createElement("span");
  const title = document.createElement("strong");
  const groupChange = grouped && (item.kind === "groupAdded" || item.kind === "groupRenamed" || item.kind === "groupRemoved");
  title.textContent = groupChange ? item.detail : item.title;
  const detail = document.createElement("small");
  detail.textContent = !grouped && item.kind in CHANGE_LABELS
    ? `${CHANGE_LABELS[item.kind as keyof typeof CHANGE_LABELS]} · ${item.detail}` : item.detail;
  copy.append(title);
  if (!groupChange) copy.append(detail);
  if (item.stage && item.stage !== item.title) {
    const stage = document.createElement("span");
    stage.className = "change-stage";
    stage.textContent = item.stage;
    copy.append(stage);
  }
  if (item.changedFields.length > 0) appendDiffDisclosure(copy, item.changedFields);
  if (!grouped) row.append(marker);
  row.append(copy);
  return row;
}

function calendarPeriod(event: CalendarEventViewModel): string {
  const dates = event.start && event.end && event.start !== event.end
    ? `${formatDate(event.start)} – ${formatDate(event.end)}`
    : event.start ? formatDate(event.start) : event.end ? `до ${formatDate(event.end)}` : event.period;
  return `Период в календаре ЧЗ · ${dates}`;
}

function appendFragment(container: HTMLElement, value: string, query: string): void {
  const segments = highlightSegments(value, query);
  const index = segments.findIndex(part => part.match);
  if (index < 0) return;
  const before = segments[index - 1]?.text ?? "";
  const after = segments[index + 1]?.text ?? "";
  const mark = document.createElement("mark");
  mark.textContent = segments[index]!.text;
  container.append(before.length > 55 ? "…" + before.slice(-55) : before, mark,
    after.length > 75 || segments[index + 2] ? after.slice(0, 75) + "…" : after);
}

function appendHighlighted(container: HTMLElement, value: string, query: string): void {
  for (const segment of highlightSegments(value, query)) {
    if (segment.match) {
      const mark = document.createElement("mark");
      mark.textContent = segment.text;
      container.append(mark);
    } else container.append(segment.text);
  }
}

const toastTimers = new WeakMap<HTMLElement, number>();

function showToast(
  toast: HTMLElement,
  model: NonNullable<AppViewModel["toast"]>,
  openChanges?: (batchId: string) => void,
): void {
  window.clearTimeout(toastTimers.get(toast));
  const dismiss = (): void => {
    toast.hidden = true;
    toast.replaceChildren();
    toastTimers.delete(toast);
  };
  toast.dataset.kind = model.kind;
  toast.replaceChildren();
  const message = document.createElement("span");
  message.textContent = model.message;
  toast.append(message);
  if (model.action === "openChanges" && model.batchId) {
    const action = document.createElement("button");
    action.type = "button";
    action.className = "toast-action";
    action.textContent = "Посмотреть";
    action.addEventListener("click", () => {
      toast.hidden = true;
      openChanges?.(model.batchId ?? "");
    });
    toast.append(action);
  }
  toast.hidden = false;
  if (model.kind === "error") {
    const close = actionButton("Закрыть");
    close.className = "toast-action";
    close.addEventListener("click", dismiss);
    toast.append(close);
  } else if (!toast.classList.contains("export-result")) {
    toastTimers.set(toast, window.setTimeout(dismiss, 5_000));
  }
}

function appendDetail(list: HTMLDListElement, label: string, value: string): void {
  const term = document.createElement("dt");
  term.textContent = `${label}:`;
  const description = document.createElement("dd");
  description.textContent = value;
  list.append(term, description);
}

function actionButton(label: string, kind = "secondary"): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  button.className = `dialog-button ${kind}`;
  button.textContent = label;
  return button;
}

function productText(title: string, text: string): HTMLElement {
  const block = document.createElement("div");
  const heading = document.createElement("h4");
  heading.textContent = title;
  const value = document.createElement("p");
  value.textContent = text;
  block.append(heading, value);
  return block;
}

function renderProductScope(group: ProductListGroup, openExternal: (url: string) => void, query = ""): HTMLElement {
  const block = document.createElement("div");
  block.className = "product-scope";
  const heading = document.createElement("h3");
  heading.textContent = "Какие товары входят";
  block.append(heading);
  if (!group.scope) {
    const unavailable = document.createElement("p");
    unavailable.textContent = "Сохранённый перечень ещё не содержит проверенных наименований товаров. Доступны исходные коды и условия ЧЗ.";
    block.append(unavailable);
    return block;
  }
  if (group.scope.description) {
    const description = document.createElement("p");
    description.textContent = group.scope.description;
    block.append(description);
  }
  const names = document.createElement("ul");
  names.className = "event-product-names";
  for (const name of group.scope.names) {
    const item = document.createElement("li");
    appendHighlighted(item, name, query);
    names.append(item);
  }
  if (names.childElementCount) block.insertBefore(names, heading.nextSibling);
  if (group.examples.length) {
    const examples = productText("Примеры товаров по данным ЧЗ", "");
    appendHighlighted(required(examples.querySelector("p")), group.examples.join("; "), query);
    examples.className = "products-examples";
    block.append(examples);
  }
  if (group.scope.sourceUrl !== group.sourceUrl) {
    const source = actionButton("Пояснение группы на ЧЗ");
    source.addEventListener("click", () => openExternal(group.scope!.sourceUrl));
    block.append(source);
  }
  return block;
}

function renderCodeMatch(match: CodeMatch): HTMLElement {
  const block = document.createElement("div");
  block.className = "product-match";
  block.dataset.match = match.kind;
  const field = document.createElement("strong");
  field.textContent = match.kind === "broader" ? "ТН ВЭД · в источнике более общий код" : match.field;
  const mark = document.createElement("mark");
  mark.textContent = match.code;
  block.append(field, match.before, mark, match.after);
  return block;
}

function renderProductRow(row: ProductListRow, query: string, openExternal: (url: string) => void, match?: CodeMatch): HTMLElement {
  const article = document.createElement("article");
  article.className = "product-row";
  const name = document.createElement("h4");
  name.textContent = row.sourceName;
  const section = document.createElement("p");
  section.textContent = row.section;
  if (match) article.append(renderCodeMatch(match));
  article.append(name, section);
  const codes = document.createElement("details");
  const summary = document.createElement("summary");
  summary.textContent = "Исходные коды и условия";
  codes.append(summary);
  if (row.conditions) codes.append(productText("Условия и исключения", row.conditions));
  if (row.tnvedText) codes.append(productText("ТН ВЭД", row.tnvedText));
  if (row.okpd2Text) codes.append(productText("ОКПД 2", row.okpd2Text));
  article.append(codes);
  const digits = codeDigits(query);
  const visibleMeanings = digits ? row.meanings.filter(meaning => codeDigits(meaning.code).includes(digits)) : row.meanings;
  if (visibleMeanings.length > 0) {
    const meanings = document.createElement("details");
    meanings.className = "product-meanings";
    const title = document.createElement("summary");
    title.textContent = "Справка о кодах ТН ВЭД";
    const hint = document.createElement("p");
    hint.className = "product-meanings-hint";
    hint.textContent = "Общие описания классификатора, включая упомянутые в исключениях коды. Условия применимости указаны в перечне ЧЗ.";
    meanings.append(title, hint);
    for (const meaning of visibleMeanings) {
      const item = document.createElement("div");
      const text = document.createElement("p");
      text.textContent = `${meaning.code} — ${meaning.name}`;
      const context = document.createElement("details");
      const summary = document.createElement("summary");
      summary.textContent = "Описание по ЕЭК";
      const description = document.createElement("p");
      description.textContent = meaning.sourceContext;
      const source = actionButton("Источник ЕЭК");
      source.addEventListener("click", () => openExternal(meaning.sourceUrl));
      context.append(summary, description, source);
      item.append(text, context);
      meanings.append(item);
    }
    codes.append(meanings);
  }
  return article;
}

function formatLocalDateTime(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString("ru-RU", { dateStyle: "short", timeStyle: "short" });
}

function weekdayName(value: string): string {
  const timestamp = Date.parse(`${value}T12:00:00Z`);
  return WEEKDAYS[new Date(timestamp).getUTCDay()] ?? "";
}

function recentChangeLabel(event: CalendarEventViewModel, change: CalendarEventViewModel["history"][number]): string {
  if (change.kind === "added") return "новое";
  if (change.kind !== "moved") return "изменено";
  if (change.previousEnd !== event.end) return change.previousStart === event.start ? "изменено окончание" : "изменён период";
  return change.previousStart ? `перенесено с ${formatDate(change.previousStart)}` : "перенесено";
}

function renderEventHistory(event: CalendarEventViewModel, updatedAt: string): HTMLElement {
  const section = document.createElement("section");
  section.className = "event-history";
  const title = document.createElement("h4");
  title.textContent = "История события";
  const checked = document.createElement("span");
  checked.className = "event-history-checked";
  checked.textContent = `Данные от ${updatedAt}`;
  const list = document.createElement("ol");
  list.className = "event-history-list";
  for (const entry of [...event.history].sort((left, right) => right.checkedAt.localeCompare(left.checkedAt))) {
    const item = document.createElement("li");
    item.className = `event-history-item change-${entry.kind}`;
    const checkedDate = formatDate(entry.checkedAt.slice(0, 10));
    let summary: string;
    if (entry.kind === "moved") {
      summary = `${checkedDate} — ${entry.periodChange ?? "перенесено"}`;
    } else if (entry.kind === "added") summary = `${checkedDate} — добавлено`;
    else if (entry.kind === "changed") summary = `${checkedDate} — изменена формулировка`;
    else summary = `${checkedDate} — удалено`;
    if (entry.changedFields.length === 0) item.textContent = summary;
    else {
      const label = document.createElement("span");
      label.className = "event-history-summary";
      label.textContent = summary;
      item.append(label);
      appendDiffDisclosure(item, entry.changedFields);
    }
    list.append(item);
  }
  section.append(title, checked, list);
  return section;
}

function appendDiffDisclosure(container: HTMLElement, fields: ReadonlyArray<ChangedFieldViewModel>): void {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "diff-toggle";
  button.textContent = "Показать отличия";
  button.setAttribute("aria-expanded", "false");
  const panel = renderChangedFields(fields);
  panel.hidden = true;
  button.addEventListener("click", () => {
    panel.hidden = !panel.hidden;
    button.setAttribute("aria-expanded", String(!panel.hidden));
    button.textContent = panel.hidden ? "Показать отличия" : "Скрыть отличия";
  });
  container.append(button, panel);
}

function renderChangedFields(fields: ReadonlyArray<ChangedFieldViewModel>): HTMLElement {
  const panel = document.createElement("div");
  panel.className = "text-diff";
  for (const field of fields) {
    const section = document.createElement("section");
    section.className = "text-diff-field";
    const title = document.createElement("h5");
    title.textContent = changedFieldLabel(field.field);
    const difference = wordDiff(field.previous, field.current);
    section.append(title, diffSide("Было", difference.previous), diffSide("Стало", difference.current));
    panel.append(section);
  }
  return panel;
}

function diffSide(label: string, segments: ReadonlyArray<DiffSegment>): HTMLElement {
  const row = document.createElement("div");
  row.className = "text-diff-side";
  const heading = document.createElement("strong");
  heading.textContent = label;
  const text = document.createElement("span");
  segments.forEach((segment, index) => {
    if (index > 0) text.append(" ");
    const part = segment.kind === "delete"
      ? document.createElement("del")
      : segment.kind === "insert" ? document.createElement("ins") : document.createElement("span");
    part.textContent = segment.text;
    text.append(part);
  });
  row.append(heading, text);
  return row;
}

function changedFieldLabel(field: ChangedFieldViewModel["field"]): string {
  if (field === "stage") return "Этап";
  if (field === "description") return "Описание";
  if (field === "period") return "Период";
  return "Ссылка";
}

function formatDate(value: string): string {
  const [year, month, day] = value.split("-");
  return year && month && day ? `${day}.${month}.${year}` : value;
}

function todayDivider(today: string): HTMLElement {
  const marker = document.createElement("div");
  marker.className = "today-line";
  marker.dataset.date = today;
  marker.textContent = `Сегодня · ${formatDate(today)}`;
  return marker;
}

function relativeDayLabel(today: string, date: string): string {
  const days = Math.round((Date.parse(`${date}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000);
  if (days === 0) return "сегодня";
  return `через ${pluralNoun(days, "день", "дня", "дней")}`;
}

function pluralNoun(count: number, one: string, few: string, many: string): string {
  const lastTwo = count % 100;
  const last = count % 10;
  const noun = lastTwo >= 11 && lastTwo <= 14 ? many : last === 1 ? one : last >= 2 && last <= 4 ? few : many;
  return `${count} ${noun}`;
}

function selectedGroupsLabel(count: number): string {
  const lastTwo = count % 100;
  const last = count % 10;
  if (lastTwo < 11 || lastTwo > 14) {
    if (last === 1) return `${count} моя группа`;
    if (last >= 2 && last <= 4) return `${count} мои группы`;
  }
  return `${count} моих групп`;
}

const pluralEvents = (count: number): string => pluralNoun(count, "событие", "события", "событий");

function required<T>(value: T | null): T {
  if (value === null) throw new Error("Не найден обязательный элемент интерфейса.");
  return value;
}
