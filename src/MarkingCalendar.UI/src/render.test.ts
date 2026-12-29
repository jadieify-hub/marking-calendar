import { beforeEach, describe, expect, it, vi } from "vitest";
import { mountApp, renderApp } from "./render";
import type { AppViewModel } from "./contracts";
import bundledProducts from "../../MarkingCalendar.App/Resources/bundled-products.json";

const model = {
  updatedAt: "02.09.2026, 10:00",
  eventCount: 2,
  today: "2026-09-02",
  groups: [
    { key: "игрушки", name: "Игрушки", eventCount: 1 },
    { key: "обувь", name: "Обувь", eventCount: 1 },
  ],
  groupSuggestions: [],
  profile: { roles: [], sectors: [], selectedRoles: [], selectedSectors: [], manualGroups: {}, roleCategories: [], onboardingCompleted: true },
  selectedGroups: [],
  hasSelectedGroups: false,
  theme: "auto",
  categories: [
    { id: "retail", label: "Розничная продажа", color: "#1f93bb", colorDark: "#3fbde4" },
    { id: "marking", label: "Маркировка", color: "#1e9a63", colorDark: "#3fc98a" },
  ],
  events: [
    { id: "1", start: "2026-09-01", end: null, period: "с 1 сентября", group: "Игрушки", type: "Розничная продажа", typeLabel: "Розничная продажа", stage: "Старт", description: "", url: null, category: "retail", recentChange: null, moveCount: 0, history: [] },
    { id: "2", start: "2027-01-01", end: null, period: "с 1 января", group: "Обувь", type: "Маркировка", typeLabel: "Маркировка", stage: "Старт", description: "", url: null, category: "marking", recentChange: null, moveCount: 0, history: [] },
  ],
  archives: [],
  comparison: null,
  history: { unreadCount: 0, batches: [] },
  status: { kind: "ready", message: "Данные актуальны" },
  toast: null,
  updateNotice: null,
  appUpdate: { kind: "current", message: "Установлена последняя версия", progress: null, version: null, canRestart: false },
  about: { name: "Календарь маркировки", version: "0.1.5", developer: "Руслан Керусов", publisher: "KRS", repositoryUrl: "https://github.com/jadieify-hub/marking-calendar", historyUrl: "https://github.com/jadieify-hub/marking-calendar/blob/data/CHANGELOG.md", supportUrl: "https://pay.cloudtips.ru/p/53698013", disclaimer: "Независимый проект", publicHistoryEnabled: true, changeNotificationsEnabled: true },
} as const;

const GUIDE_STORAGE_KEY = "marking-calendar.guide.v2";
const SUPPORT_PROMPT_STORAGE_KEY = "marking-calendar.support-prompt.v1";

const products = {
  kind: "ready" as const,
  message: "Справочник доступен офлайн",
  catalog: {
    schemaVersion: 1,
    revision: "test",
    groups: [
      {
        id: "homeware", name: "Товары для дома", sourceUrl: "https://честныйзнак.рф/business/projects/homeware/marking_goods/",
        sourceHeading: "Товары для дома", sourceHash: "a", revision: "a", changedAt: "2026-09-01T10:00:00+03:00", checkedAt: "2026-09-18T10:00:00+03:00",
        conditions: "Кроме медицинских изделий", examples: ["Посуда"],
        scope: { names: ["Предметы домашнего обихода"], description: "", sourceUrl: "https://честныйзнак.рф/business/projects/homeware/marking_goods/" },
        rows: [{ section: "Первый этап", sourceName: "Предметы домашнего обихода", tnvedText: "3924 10 000 0", okpd2Text: "", conditions: "Кроме одноразовых изделий", meanings: [{ code: "3924100000", name: "Посуда столовая", searchTerms: ["кухонная утварь"], sourceUrl: "https://eec.eaeunion.org/upload/files/catr/psn/psn39.pdf", sourceContext: "Изделия столовые и кухонные" }] }],
      },
      {
        id: "cosmetics", name: "Косметика и бытовая химия", sourceUrl: "https://честныйзнак.рф/business/projects/cosmetics/mark_goods/",
        sourceHeading: "Косметика", sourceHash: "b", revision: "b", changedAt: "2026-09-02T10:00:00+03:00", checkedAt: "2026-09-18T10:00:00+03:00",
        conditions: "С учётом исключений", examples: ["Зубные ёршики", "Шампунь"],
        scope: { names: ["Средства для волос"], description: "", sourceUrl: "https://честныйзнак.рф/business/projects/cosmetics/mark_goods/" },
        rows: [{ section: "Средства ухода", sourceName: "Средства для волос", tnvedText: "3305, кроме 3307 41 000 0", okpd2Text: "20.42", conditions: "Кроме ароматических средств кода 3307 41 000 0", meanings: [
          { code: "3305", name: "Средства для волос", searchTerms: ["шампунь"], sourceUrl: "https://eec.eaeunion.org/upload/files/catr/psn/psn33.pdf", sourceContext: "Средства для волос" },
          { code: "3307410000", name: "Агарбатти и прочие благовония", searchTerms: [], sourceUrl: "https://eec.eaeunion.org/upload/files/catr/psn/psn33.pdf", sourceContext: "Средства для ароматизации или дезодорирования помещений, включая благовония" },
        ] }],
      },
      {
        id: "grocery", name: "Бакалея", sourceUrl: "https://честныйзнак.рф/business/projects/grocery/mark_goods/",
        sourceHeading: "Бакалея", sourceHash: "c", revision: "c", changedAt: "2026-09-03T10:00:00+03:00", checkedAt: "2026-09-18T10:00:00+03:00", conditions: "", examples: [], rows: [],
      },
    ],
  },
};

describe("renderApp", () => {
  it("prints every matching event beyond the visible page without changing the profile", () => {
    const root = document.createElement("div");
    const send = vi.fn();
    const events = Array.from({ length: 95 }, (_, index) => ({
      ...model.events[0], id: `print-${index}`,
      start: new Date(Date.UTC(2026, 8, index + 1)).toISOString().slice(0, 10),
      stage: `Событие ${index + 1}`,
    }));
    renderApp(root, { ...model, events: [...events, model.events[1]], eventCount: 96,
      selectedGroups: ["игрушки"], hasSelectedGroups: true }, send);
    expect(root.querySelector('[data-action="load-more"]')).not.toBeNull();
    const exportButton = root.querySelector<HTMLButtonElement>('[data-action="export-calendar"]')!;
    expect(exportButton.textContent).toBe("Сохранить ICS · 95");
    exportButton.click();
    expect(send).toHaveBeenCalledWith({ type: "exportCalendar", eventIds: events.map(event => event.id) });
    const print = root.querySelector<HTMLButtonElement>('[data-action="print-calendar"]');
    expect(print).not.toBeNull();
    print!.click();
    const sheet = root.querySelector(".print-calendar")!;
    expect(sheet.querySelectorAll("tbody tr")).toHaveLength(95);
    expect(sheet.textContent).toContain("Событие 95");
    expect(sheet.textContent).toContain("Мои группы: Игрушки");
    expect(sheet.textContent).not.toContain("Обувь");
    expect(sheet.querySelector("thead")?.textContent).toContain(model.updatedAt);
    expect(sheet.querySelector("thead")?.textContent).toContain("Календарь маркировки");
    expect(sheet.querySelector("thead")?.textContent).not.toContain("Мои группы");
    expect(sheet.querySelectorAll("th[scope=col]")).toHaveLength(4);
    expect(send).toHaveBeenCalledWith({ type: "printCalendar" });
    root.querySelector<HTMLButtonElement>('[data-action="save-calendar-pdf"]')!.click();
    expect(send).toHaveBeenCalledWith({ type: "saveCalendarPdf" });
    expect(root.querySelectorAll(".print-calendar")).toHaveLength(1);
    expect(send).not.toHaveBeenCalledWith(expect.objectContaining({ type: "setGroups" }));
  });

  it("prints the actual temporary group filter without changing subscriptions", () => {
    const root = document.createElement("div");
    const send = vi.fn();
    renderApp(root, model, send);
    const pdf = root.querySelector<HTMLButtonElement>('[data-action="save-calendar-pdf"]')!;
    pdf.click();
    expect(root.querySelector(".print-calendar")?.textContent).toContain("Все группы");
    expect(root.querySelectorAll(".print-calendar tbody tr")).toHaveLength(2);
    const shoes = root.querySelector<HTMLInputElement>('[data-group="обувь"]')!;
    shoes.checked = false;
    shoes.dispatchEvent(new Event("change", { bubbles: true }));
    pdf.click();
    expect(root.querySelector(".print-calendar")?.textContent).toContain("Выбранные группы: Игрушки");
    expect(root.querySelector(".print-calendar")?.textContent).not.toContain("Обувь");
    expect(root.querySelectorAll(".print-calendar tbody tr")).toHaveLength(1);
    expect(send).not.toHaveBeenCalledWith(expect.objectContaining({ type: "setGroups" }));
  });

  it("uses the current category and search filters for PDF and disables printing an empty selection", () => {
    const root = document.createElement("div");
    const send = vi.fn();
    renderApp(root, model, send);
    const category = root.querySelector<HTMLButtonElement>('[data-category="marking"]')!;
    category.click();
    const pdf = root.querySelector<HTMLButtonElement>('[data-action="save-calendar-pdf"]');
    expect(pdf).not.toBeNull();
    pdf!.click();
    expect(root.querySelectorAll(".print-calendar tbody tr")).toHaveLength(1);
    expect(root.querySelector(".print-calendar tbody")?.textContent).toContain("Игрушки");
    const search = root.querySelector<HTMLInputElement>('[data-filter="query"]')!;
    search.value = "Нет такого события";
    search.dispatchEvent(new Event("input", { bubbles: true }));
    expect(root.querySelector<HTMLButtonElement>('[data-action="print-calendar"]')?.disabled).toBe(true);
    expect(root.querySelector<HTMLButtonElement>('[data-action="save-calendar-pdf"]')?.disabled).toBe(true);
  });

  it("keeps the submitted PDF selection if the calendar changes during saving", () => {
    const root = document.createElement("div");
    renderApp(root, model, () => new Promise(() => {}));
    root.querySelector<HTMLButtonElement>('[data-action="save-calendar-pdf"]')!.click();
    root.querySelector<HTMLButtonElement>('[data-category="marking"]')!.click();
    window.dispatchEvent(new Event("beforeprint"));
    expect(root.querySelectorAll(".print-calendar tbody tr")).toHaveLength(2);
  });

  it("prepares a fresh table for native printing before and after filter changes", () => {
    const root = document.createElement("div");
    renderApp(root, model, vi.fn());
    window.dispatchEvent(new Event("beforeprint"));
    expect(root.querySelectorAll(".print-calendar tbody tr")).toHaveLength(2);
    root.querySelector<HTMLButtonElement>('[data-category="marking"]')!.click();
    window.dispatchEvent(new Event("beforeprint"));
    expect(root.querySelectorAll(".print-calendar tbody tr")).toHaveLength(1);
    expect(root.querySelector(".print-calendar tbody")?.textContent).not.toContain("Обувь");
  });

  it.each(["игрушки", "детские игрушки"])("shows a rename for a subscription under either name: %s", (selected) => {
    const root = document.createElement("div");
    const rename = { kind: "groupRenamed" as const, title: "Переименована товарная группа", detail: "Игрушки → Детские игрушки", stage: "", changedFields: [], mine: true, groupKey: "детские игрушки", previousGroupKey: "игрушки" };
    const counts = { moved: 0, added: 0, changed: 0, removed: 0, total: 1, groupsRenamed: 1 };
    renderApp(root, {
      ...model, groups: [...model.groups, { key: "детские игрушки", name: "Детские игрушки", eventCount: 1 }],
      selectedGroups: [selected], hasSelectedGroups: true,
      history: { unreadCount: 0, batches: [{ id: "rename", checkedAt: "23.09.2026, 13:25", isUnread: false, counts, mineCount: 1, othersCount: 0, items: [rename] }] },
      comparison: { baseRetrievedAt: "21.09.2026, 10:06", counts, mineCount: 1, othersCount: 0, items: [rename] },
      updateNotice: { batchId: "rename", counts, mineCount: 1, othersCount: 0, items: [rename] },
    }, vi.fn());
    for (const selector of [".history-batch", ".update-dialog"]) {
      expect(root.querySelector(`${selector} .change-row`)?.textContent).toContain(rename.detail);
    }
    expect(root.querySelector(".history-batch h3")?.textContent).toBe("23.09.2026, 13:25");
  });

  it.each([["mine", true], ["all", true], ["all", false]] as const)("preserves the renamed group selection in %s filters: %s", (mode, checked) => {
    const root = document.createElement("div");
    const send = vi.fn();
    const app = mountApp(root, send);
    app.update({ ...model, selectedGroups: ["игрушки"], hasSelectedGroups: true });
    if (mode === "all") {
      root.querySelector<HTMLButtonElement>('[data-select-groups="none"]')!.click();
      const checkbox = root.querySelector<HTMLInputElement>('[data-group="игрушки"]')!;
      checkbox.checked = checked;
      checkbox.dispatchEvent(new Event("change", { bubbles: true }));
    }
    expect(root.querySelector<HTMLInputElement>('[data-group="игрушки"]')?.checked).toBe(checked);
    app.update({
      ...model, selectedGroups: ["детские игрушки"], hasSelectedGroups: true,
      groups: [{ key: "детские игрушки", name: "Детские игрушки", renamedFrom: "Игрушки", eventCount: 1 }, model.groups[1]],
      events: [{ ...model.events[0], group: "Детские игрушки" }, model.events[1]],
    });
    expect(root.querySelector('[data-group="игрушки"]')).toBeNull();
    expect(root.querySelector<HTMLInputElement>('[data-group="детские игрушки"]')?.checked).toBe(checked);
    expect(root.querySelector(".group-list")?.textContent).toContain("Детские игрушки");
    expect(root.querySelector('[data-group-mode="' + mode + '"]')?.getAttribute("aria-pressed")).toBe("true");
    expect(send).not.toHaveBeenCalledWith(expect.objectContaining({ type: "setGroups" }));
  });

  it("keeps codes separate and ranks actual source codes before mentions and exclusions", () => {
    const root = document.createElement("div");
    document.body.append(root);
    renderApp(root, { ...model, products: { ...products, catalog: bundledProducts } }, vi.fn());
    root.querySelector<HTMLButtonElement>('[data-action="products"]')!.click();
    const search = root.querySelector<HTMLInputElement>("[data-products-search]")!;
    const find = (value: string): void => { search.value = value; search.dispatchEvent(new Event("input")); };
    find("04010402");
    expect(root.querySelector(".products-empty")).not.toBeNull();
    const frozenRows = bundledProducts.groups.find(group => group.id === "semi_frozen")!.rows
      .filter(row => row.tnvedText.includes("0406 10 800 0"));
    for (const query of ["0406", "04 06", "04.06"]) {
      find(query);
      expect(Array.from(root.querySelectorAll<HTMLElement>(".product-match"), hit => hit.dataset.match))
        .toEqual(["exact", "exact", "exact", "exact", ...frozenRows.map(() => "prefix"), "mention"]);
      expect(root.querySelector('[data-match="prefix"] mark')?.textContent).toBe("0406 10 800 0");
      expect(root.querySelector('[data-match="mention"]')?.textContent).toContain("204060");
      expect(root.querySelector(".products-count")?.textContent).toContain("4 группы");
    }
    root.querySelector<HTMLButtonElement>('[data-jump-group="dairy"]')!.click();
    expect(document.activeElement?.textContent).toContain("Молочная продукция");
    const next = new KeyboardEvent("keydown", { key: "Tab", cancelable: true, bubbles: true });
    document.activeElement!.dispatchEvent(next);
    expect(next.defaultPrevented).toBe(false);
    find("2523 10 000 0");
    const exclusion = root.querySelector<HTMLElement>(".product-match")!;
    expect(exclusion.dataset.match).toBe("mention");
    expect(exclusion.textContent).toContain("за исключением 2523 10 000 0");
    expect(exclusion.closest("details:not([open])")).toBeNull();
    find("10.51");
    expect(root.querySelector('[data-match="exact"]')?.textContent).toContain("ОКПД 2");
    const group = root.querySelector<HTMLSelectElement>("[data-product-group]")!;
    group.value = "autoparts";
    group.dispatchEvent(new Event("change"));
    find("зубные   ершики");
    expect(root.querySelector(".products-empty")?.textContent).toContain("Автозапчасти");
    expect(root.querySelector(".products-empty")?.textContent).toContain("не означает отсутствие требований");
    root.querySelector<HTMLButtonElement>(".products-empty button")!.click();
    expect(search.value).toBe("зубные   ершики");
    expect(group.value).toBe("");
    expect(root.querySelectorAll(".products-group")).toHaveLength(1);
    expect(root.querySelector(".products-results mark")?.textContent?.toLowerCase()).toContain("зубные ёршики");
    root.remove();
  });

  it("keeps a broader source position separate from a ten-digit code and respects nested exclusions", () => {
    const root = document.createElement("div");
    renderApp(root, { ...model, products: { ...products, catalog: bundledProducts } }, vi.fn());
    root.querySelector<HTMLButtonElement>('[data-action="products"]')!.click();
    const search = root.querySelector<HTMLInputElement>("[data-products-search]")!;
    const find = (value: string): void => { search.value = value; search.dispatchEvent(new Event("input")); };
    find("2936 90 000 9");
    expect(Array.from(root.querySelectorAll(".product-match mark"), el => el.textContent)).toEqual(["2936 90 000 9", "2936"]);
    expect(root.querySelector('[data-match="broader"]')?.closest("section")?.querySelector("h3")?.textContent)
      .toBe(bundledProducts.groups.find(group => group.id === "dietarysup")!.name);
    find("2936010000");
    expect(root.querySelector('[data-match="exact"]')).toBeNull();
    expect(root.querySelector('[data-match="broader"] strong')?.textContent).toContain("более общий код");
    find("2106108000");
    const frozen = Array.from(root.querySelectorAll(".products-group")).find(el => el.querySelector("h3")?.textContent?.startsWith("Полуфабрикаты"));
    expect(frozen?.querySelector('[data-match="mention"] mark')?.textContent).toBe("2106 10");
    expect(frozen?.querySelector('[data-match="broader"]')).toBeNull();
  });

  it("does not find sports nutrition by broad tariff meanings and keeps numeric lookup available", () => {
    const root = document.createElement("div");
    renderApp(root, { ...model, products: { ...products, catalog: bundledProducts } }, vi.fn());
    root.querySelector<HTMLButtonElement>('[data-action="help"]')!.click();
    root.querySelector<HTMLButtonElement>('[data-action="products"]')!.click();
    const group = root.querySelector<HTMLSelectElement>("[data-product-group]")!;
    group.value = "sportpit";
    group.dispatchEvent(new Event("change"));
    const search = root.querySelector<HTMLInputElement>('[data-products-search]')!;
    search.value = "воды";
    search.dispatchEvent(new Event("input", { bubbles: true }));
    expect(root.querySelector(".products-results .products-group")).toBeNull();
    search.value = "2202100000";
    search.dispatchEvent(new Event("input", { bubbles: true }));
    expect(root.querySelector(".products-results")?.textContent).toContain("Спортивное питание");
    expect(root.querySelector(".products-results")?.textContent).toContain("СГР");
  });

  it("keeps a qualifier attached to the whole product name instead of splitting at semicolons", () => {
    const root = document.createElement("div");
    const { name } = bundledProducts.groups.find((group) => group.id === "children")!;
    renderApp(root, { ...model,
      products: { ...products, catalog: bundledProducts },
      groups: [{ key: name.toLocaleLowerCase("ru-RU"), name, eventCount: 1 }],
      events: [{ ...model.events[0], group: name }],
    }, vi.fn());
    root.querySelector<HTMLButtonElement>("[data-card-key]")!.click();
    expect(root.querySelectorAll(".event-product-names li")).toHaveLength(4);
    expect(root.querySelector(".event-product-names li")?.textContent).toContain("до 14 лет");
  });

  it("searches catalog names, codes and group examples without hiding example-only matches", () => {
    const root = document.createElement("div");
    renderApp(root, { ...model, products }, vi.fn());
    root.querySelector<HTMLButtonElement>('[data-action="help"]')!.click();
    root.querySelector<HTMLButtonElement>('[data-action="products"]')!.click();
    const search = root.querySelector<HTMLInputElement>('[data-products-search]')!;

    search.value = "шампунь";
    search.dispatchEvent(new Event("input", { bubbles: true }));
    expect(root.querySelector(".products-dialog")?.textContent).toContain("Средства для волос");
    search.value = "3924 10.000 0";
    search.dispatchEvent(new Event("input", { bubbles: true }));
    expect(root.querySelector(".products-dialog")?.textContent).toContain("Предметы домашнего обихода");
    search.value = "зубные ершики";
    search.dispatchEvent(new Event("input", { bubbles: true }));
    expect(root.querySelector(".products-examples")?.textContent).toContain("Зубные ёршики");
    expect(root.querySelector(".products-dialog")?.textContent).toContain("С учётом исключений");
  });

  it("shows the source exclusion when searching an excluded code and hides unrelated meanings", () => {
    const root = document.createElement("div");
    renderApp(root, { ...model, products }, vi.fn());
    root.querySelector<HTMLButtonElement>('[data-action="help"]')!.click();
    root.querySelector<HTMLButtonElement>('[data-action="products"]')!.click();
    const search = root.querySelector<HTMLInputElement>('[data-products-search]')!;
    search.value = "3307410000";
    search.dispatchEvent(new Event("input", { bubbles: true }));

    expect(root.querySelector(".product-match")?.textContent).toContain("кроме 3307 41 000 0");
    expect(root.querySelector<HTMLDetailsElement>(".product-row > details")?.open).toBe(false);
    expect(root.querySelector(".product-row")?.textContent).toContain("Кроме ароматических средств");
    expect(root.querySelector(".product-meanings")?.textContent).toContain("включая упомянутые в исключениях");
    expect(root.querySelector(".product-meanings")?.textContent).toContain("3307410000 — Агарбатти и прочие благовония");
    expect(root.querySelector(".product-meanings")?.textContent).not.toContain("3305 — Средства для волос");
  });

  it("keeps the active product result and the feed intact when only source status changes", () => {
    const root = document.createElement("div");
    document.body.append(root);
    const mounted = mountApp(root, vi.fn());
    mounted.update({ ...model, products });
    const card = root.querySelector(".feed-card");
    root.querySelector<HTMLButtonElement>('[data-action="products"]')!.click();
    const results = root.querySelector<HTMLElement>(".products-results")!;
    const details = results.querySelector("details")!;
    details.open = true;
    const summary = details.querySelector("summary")!;
    summary.focus();
    results.scrollTop = 320;

    mounted.update({ ...model, products: { ...products, message: "Только что проверено" } });

    expect(root.querySelector(".products-status")?.textContent).toBe("Только что проверено");
    expect(root.querySelector(".products-results")?.scrollTop).toBe(320);
    expect(document.activeElement).toBe(summary);
    expect(root.querySelector(".feed-card")).toBe(card);
    root.remove();
  });

  it("opens a catalog group without calendar events and preserves search and group across updates", () => {
    const root = document.createElement("div");
    const mounted = mountApp(root, vi.fn());
    mounted.update({ ...model, products });
    root.querySelector<HTMLButtonElement>('[data-action="help"]')!.click();
    root.querySelector<HTMLButtonElement>('[data-action="products"]')!.click();
    const group = root.querySelector<HTMLSelectElement>("[data-product-group]")!;
    group.value = "homeware";
    group.dispatchEvent(new Event("change"));
    const search = root.querySelector<HTMLInputElement>('[data-products-search]')!;
    search.value = "посуда";
    search.dispatchEvent(new Event("input", { bubbles: true }));

    const updatedProducts = {
      ...products,
      kind: "error" as const,
      message: "Не удалось обновить справочник",
      catalog: { ...products.catalog, groups: products.catalog.groups.map((group) => group.id === "homeware"
        ? { ...group, rows: group.rows.map((row) => ({ ...row, sourceName: "Обновлённые предметы домашнего обихода" })) }
        : group) },
    };
    mounted.update({ ...model, products: updatedProducts });

    expect(root.querySelector<HTMLInputElement>('[data-products-search]')?.value).toBe("посуда");
    expect(root.querySelector<HTMLSelectElement>("[data-product-group]")?.value).toBe("homeware");
    expect(root.querySelector(".products-dialog")?.textContent).toContain("Не удалось обновить справочник");
    expect(root.querySelector(".products-dialog")?.textContent).toContain("Обновлённые предметы домашнего обихода");
  });

  it("shows goods within the event and keeps external links for other groups", () => {
    const root = document.createElement("div");
    document.body.append(root);
    const send = vi.fn();
    const event = { ...model.events[0], id: "goods", group: "Товары для дома", url: "https://честныйзнак.рф/business/projects/homeware/" };
    renderApp(root, {
      ...model, products,
      groups: [{ key: "товары для дома", name: "Товары для дома", eventCount: 1, goodsUrl: products.catalog.groups[0]!.sourceUrl }],
      events: [event],
    }, send);
    const cardOpener = root.querySelector<HTMLButtonElement>("[data-card-key]")!;
    cardOpener.click();
    expect(root.querySelector(".event-products")?.textContent).toContain("Предметы домашнего обихода");
    const shell = root.querySelector(".app-shell")!;
    expect(shell.hasAttribute("inert")).toBe(true);
    const summary = root.querySelector<HTMLElement>(".event-products > details > summary")!;
    summary.focus();
    summary.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true }));
    expect(document.activeElement).toBe(root.querySelector(".drawer-close"));
    document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", shiftKey: true, bubbles: true }));
    expect(document.activeElement).toBe(summary);
    summary.click();
    summary.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", cancelable: true, bubbles: true }));
    expect(document.activeElement).toBe(summary);
    expect(root.querySelector(".products-dialog")).toBeNull();
    root.querySelector<HTMLElement>(".event-dialog")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(document.activeElement).toBe(cardOpener);
    expect(shell.hasAttribute("inert")).toBe(false);

    renderApp(root, {
      ...model, products,
      groups: [{ key: "игрушки", name: "Игрушки", eventCount: 1, goodsUrl: "https://честныйзнак.рф/business/projects/children/marking_goods/" }],
      events: [{ ...event, group: "Игрушки" }],
    }, send);
    root.querySelector<HTMLButtonElement>("[data-card-key]")!.click();
    root.querySelector<HTMLButtonElement>('[data-goods-event-id="goods"]')!.click();
    expect(send).toHaveBeenCalledWith({ type: "openExternal", url: "https://честныйзнак.рф/business/projects/children/marking_goods/" });
  });

  it("uses the group link after a catalog rename and refreshes exclusions even without an event URL", () => {
    const root = document.createElement("div");
    const send = vi.fn();
    const mounted = mountApp(root, send);
    const state: AppViewModel = { ...model,
      products: { catalog: bundledProducts, kind: "cached", message: "Сохранённая версия" },
      groups: [{ ...model.groups[0], groupUrl: "https://честныйзнак.рф/business/projects/children/" }],
      events: [model.events[0]],
    };
    mounted.update(state);
    root.querySelector<HTMLButtonElement>("[data-card-key]")!.click();
    const inline = root.querySelector(".event-products");
    expect(inline?.textContent).toContain("Какие товары входят");
    expect(inline?.querySelector(".event-product-names")?.textContent).toContain("куклы");
    expect(inline?.textContent).toContain("воздушных шаров");
    expect(inline?.textContent).toContain("до 14 лет");
    root.querySelector<HTMLButtonElement>("[data-group-page]")!.click();
    expect(send).toHaveBeenCalledWith({ type: "openExternal", url: "https://честныйзнак.рф/business/projects/children/" });
    root.querySelector<HTMLDetailsElement>(".event-products details")!.open = true;
    root.querySelector<HTMLElement>(".event-dialog")!.scrollTop = 160;
    mounted.update({ ...state, products: { ...state.products!, catalog: { ...bundledProducts, groups: bundledProducts.groups.map(group => ({ ...group, conditions: group.conditions + " Уточнение источника" })) } } });
    expect(root.querySelector(".event-products")?.textContent).toContain("Уточнение источника");
    expect(root.querySelector(".event-products details[open]")).not.toBeNull();
    expect(root.querySelector(".event-dialog")?.scrollTop).toBe(160);
    expect(send.mock.calls.every(([command]) => command.type === "openExternal")).toBe(true);
  });

  it("labels the shared data setting consistently in both states", () => {
    const enabledRoot = document.createElement("div");
    renderApp(enabledRoot, model, vi.fn());
    enabledRoot.querySelector<HTMLButtonElement>('[data-action="help"]')!.click();
    enabledRoot.querySelector<HTMLButtonElement>('[data-action="about"]')!.click();
    expect(enabledRoot.querySelector('[data-action="public-history"]')?.parentElement?.textContent)
      .toBe("Загружать общую историю и товарные перечни");

    const disabledRoot = document.createElement("div");
    renderApp(disabledRoot, { ...model, about: { ...model.about, publicHistoryEnabled: false } }, vi.fn());
    disabledRoot.querySelector<HTMLButtonElement>('[data-action="help"]')!.click();
    disabledRoot.querySelector<HTMLButtonElement>('[data-action="about"]')!.click();
    expect(disabledRoot.querySelector('[data-action="public-history"]')?.parentElement?.textContent)
      .toBe("Загружать общую историю и товарные перечни");
    expect(disabledRoot.querySelector(".about-note")?.textContent).toContain("независимо");
  });
  it.each(["all", "none"])("keeps the profile intact when bulk selection is %s", (selection) => {
    const root = document.createElement("div");
    const send = vi.fn();
    const mounted = mountApp(root, send);
    const profiled: AppViewModel = { ...model, selectedGroups: ["игрушки"], hasSelectedGroups: true,
      profile: { ...model.profile, selectedSectors: ["shop"], manualGroups: { "обувь": false },
        sectors: [{ id: "shop", label: "Торговля", activeGroupCount: 2, groupKeys: ["игрушки", "обувь"] }],
      },
    };
    mounted.update(profiled);
    const query = root.querySelector<HTMLInputElement>('[data-filter="group-query"]')!;
    query.value = "игрушки";
    query.dispatchEvent(new Event("input", { bubbles: true }));
    root.querySelector<HTMLButtonElement>(`[data-select-groups="${selection}"]`)!.click();

    expect(send).not.toHaveBeenCalled();
    expect(root.querySelector('[data-group-mode="all"]')!.getAttribute("aria-pressed")).toBe("true");
    expect(root.querySelector<HTMLButtonElement>('[data-select-groups="all"]')!.disabled).toBe(selection === "all");
    expect(root.querySelector<HTMLButtonElement>('[data-select-groups="none"]')!.disabled).toBe(selection === "none");
    query.value = "";
    query.dispatchEvent(new Event("input", { bubbles: true }));
    mounted.update({ ...profiled, status: { kind: "checking", message: "Проверка" } });
    expect(root.querySelectorAll("[data-group]:checked")).toHaveLength(selection === "all" ? 2 : 0);
    expect(root.querySelectorAll(".event-row")).toHaveLength(selection === "all" ? 2 : 0);
    expect(root.querySelectorAll(".upcoming-tile")).toHaveLength(selection === "all" ? 1 : 0);
    expect(root.querySelector('[data-category="marking"] .filter-count')!.textContent).toBe(selection === "all" ? "1" : "0");

    root.querySelector<HTMLButtonElement>('[data-group-mode="mine"]')!.click();
    expect(root.querySelector<HTMLInputElement>('[data-group="игрушки"]')!.checked).toBe(true);
    expect(root.querySelector<HTMLInputElement>('[data-group="обувь"]')!.checked).toBe(false);
    expect(root.querySelectorAll(".event-row")).toHaveLength(1);
    root.querySelector<HTMLButtonElement>('[data-group-mode="all"]')!.click();
    expect(root.querySelectorAll("[data-group]:checked")).toHaveLength(selection === "all" ? 2 : 0);
    const shoes = root.querySelector<HTMLInputElement>('[data-group="обувь"]')!;
    shoes.checked = selection === "none";
    shoes.dispatchEvent(new Event("change", { bubbles: true }));
    expect(send).not.toHaveBeenCalled();
    expect(root.querySelectorAll(".event-row")).toHaveLength(1);
    root.querySelector<HTMLButtonElement>('[data-action="export-calendar"]')!.click();
    expect(send).toHaveBeenLastCalledWith({ type: "exportCalendar", eventIds: [selection === "all" ? "1" : "2"] });

    root.querySelector<HTMLButtonElement>('[data-action="help"]')!.click();
    root.querySelector<HTMLButtonElement>('[data-action="profile"]')!.click();
    expect(root.querySelectorAll("[data-profile-group]:checked")).toHaveLength(1);
    expect(root.querySelector<HTMLInputElement>('[data-profile-group="игрушки"]')!.checked).toBe(true);
    root.querySelector<HTMLButtonElement>('[data-action="profile-save"]')!.click();
    expect(send).toHaveBeenLastCalledWith(expect.objectContaining({
      type: "saveProfile", groups: ["игрушки"], sectors: ["shop"], manualGroups: { "обувь": false },
    }));
  });

  it("keeps manual browsing temporary without a profile and resets all group filters", () => {
    const root = document.createElement("div");
    const send = vi.fn();
    renderApp(root, model, send);
    expect(root.querySelectorAll("[data-group]:checked")).toHaveLength(2);
    const toys = root.querySelector<HTMLInputElement>('[data-group="игрушки"]')!;
    toys.checked = false;
    toys.dispatchEvent(new Event("change", { bubbles: true }));
    expect(root.querySelectorAll(".event-row")).toHaveLength(1);
    expect(root.querySelector('[data-event-id="2"]')).not.toBeNull();
    expect(root.querySelector(".filter-summary")!.textContent).toContain("1 группа");
    root.querySelector<HTMLButtonElement>('[data-group-mode="mine"]')!.click();
    expect(root.querySelectorAll("[data-group]:checked")).toHaveLength(0);
    expect(root.querySelectorAll(".event-row")).toHaveLength(0);
    root.querySelector<HTMLButtonElement>('[data-group-mode="all"]')!.click();
    expect(root.querySelectorAll(".event-row")).toHaveLength(1);
    root.querySelector<HTMLButtonElement>('[data-action="reset-filters"]')!.click();
    expect(root.querySelectorAll("[data-group]:checked")).toHaveLength(2);
    expect(root.querySelectorAll(".event-row")).toHaveLength(2);
    expect(send).not.toHaveBeenCalled();
  });

  it("updates download progress in About without losing its focus or scroll", () => {
    const root = document.createElement("div");
    document.body.append(root);
    const mounted = mountApp(root, vi.fn());
    mounted.update(model);
    root.querySelector<HTMLButtonElement>('[data-action="help"]')!.click();
    root.querySelector<HTMLButtonElement>('[data-action="about"]')!.click();
    const dialog = root.querySelector<HTMLElement>(".about-dialog")!;
    expect(document.activeElement).toBe(dialog.querySelector('[data-action="public-history"]'));
    const logs = dialog.querySelector<HTMLButtonElement>('[data-action="open-logs"]')!;
    logs.focus();
    dialog.scrollTop = 140;
    mounted.update({ ...model, appUpdate: { kind: "downloading", message: "Загрузка", progress: 45, version: "1.0", canRestart: false } });
    expect(root.querySelector(".about-dialog")).toBe(dialog);
    expect(document.activeElement).toBe(logs);
    expect(dialog.scrollTop).toBe(140);
    expect(dialog.querySelector(".app-update-status")!.textContent).toContain("45%");
    mounted.update({ ...model, appUpdate: { kind: "ready", message: "Готово", progress: 100, version: "1.0", canRestart: true } });
    expect(dialog.querySelector('[data-action="restart-update"]')).not.toBeNull();
    root.remove();
  });

  it("keeps subscribed removed groups visible in history", () => {
    const root = document.createElement("div");
    renderApp(root, { ...model, hasSelectedGroups: true, history: { unreadCount: 0, batches: [{
      id: "removed", checkedAt: "Сегодня", isUnread: false,
      counts: { added: 0, removed: 1, moved: 0, changed: 0, total: 1 }, mineCount: 1, othersCount: 0,
      items: [{ kind: "removed", title: "Удалённая группа", detail: "", stage: "", changedFields: [], mine: true, groupKey: "удаленная группа" }],
    }] } }, vi.fn());
    expect(root.querySelector(".history-list")!.textContent).toContain("Удалённая группа");
  });

  it("filters history immediately using the local group selection", () => {
    const root = document.createElement("div");
    const mounted = mountApp(root, vi.fn());
    mounted.update({ ...model, history: { unreadCount: 0, batches: [{
      id: "batch", checkedAt: "Сегодня", isUnread: false,
      counts: { added: 2, removed: 0, moved: 0, changed: 0, total: 2 }, mineCount: 0, othersCount: 2,
      items: [
        { kind: "added", title: "Игрушки — Старт", detail: "", stage: "", changedFields: [], mine: false, groupKey: "игрушки" },
        { kind: "added", title: "Обувь — Старт", detail: "", stage: "", changedFields: [], mine: false, groupKey: "обувь" },
      ],
    }] } });
    root.querySelector<HTMLButtonElement>('[data-group-mode="mine"]')!.click();
    const toys = root.querySelector<HTMLInputElement>('[data-group="игрушки"]')!;
    toys.checked = true;
    toys.dispatchEvent(new Event("change", { bubbles: true }));
    expect(root.querySelector(".history-list")!.textContent).toContain("Игрушки — Старт");
    expect(root.querySelector(".history-list")!.textContent).not.toContain("Обувь — Старт");
    expect(root.querySelectorAll(".history-list .change-row")).toHaveLength(1);
  });

  it("updates the open event contents when a host event really changes", () => {
    const root = document.createElement("div");
    const mounted = mountApp(root, vi.fn());
    mounted.update(model);
    root.querySelector<HTMLButtonElement>("[data-card-key]")!.click();
    const dialog = root.querySelector(".event-dialog");
    mounted.update({ ...model, status: { kind: "checking", message: "Проверка" } });
    expect(root.querySelector(".event-dialog")).toBe(dialog);
    mounted.update({ ...model, events: [{ ...model.events[0], description: "Новое описание события" }, model.events[1]] });
    expect(root.querySelector(".event-dialog")!.textContent).toContain("Новое описание события");
  });

  it("keeps the last category unchecked until reset", () => {
    const root = document.createElement("div");
    const mounted = mountApp(root, vi.fn());
    mounted.update(model);
    root.querySelector<HTMLButtonElement>('[data-category="retail"]')!.click();
    root.querySelector<HTMLButtonElement>('[data-category="marking"]')!.click();
    mounted.update(model);
    expect(root.querySelectorAll(".event-row")).toHaveLength(0);
    expect(root.querySelector('[data-category="marking"]')!.getAttribute("aria-pressed")).toBe("false");
    root.querySelector<HTMLButtonElement>('[data-action="reset-filters"]')!.click();
    expect(root.querySelectorAll(".event-row")).toHaveLength(2);
  });

  it("makes sidebar choices available to profile and retains explicit choices matching a sector", () => {
    const root = document.createElement("div");
    const send = vi.fn();
    const mounted = mountApp(root, send);
    const profiled = { ...model, profile: { ...model.profile, sectors: [
      { id: "toys", label: "Игрушки", activeGroupCount: 1, groupKeys: ["игрушки"] },
    ] } };
    mounted.update(profiled);
    root.querySelector<HTMLButtonElement>('[data-group-mode="mine"]')!.click();
    const toys = root.querySelector<HTMLInputElement>('[data-group="игрушки"]')!;
    toys.checked = true;
    toys.dispatchEvent(new Event("change", { bubbles: true }));
    root.querySelector<HTMLButtonElement>('[data-action="help"]')!.click();
    root.querySelector<HTMLButtonElement>('[data-action="profile"]')!.click();
    expect(root.querySelector<HTMLInputElement>('[data-profile-group="игрушки"]')!.checked).toBe(true);
    root.querySelector<HTMLButtonElement>('[data-profile-sector="toys"]')!.click();
    root.querySelector<HTMLButtonElement>('[data-action="profile-save"]')!.click();
    mounted.update({ ...profiled, selectedGroups: ["игрушки"], hasSelectedGroups: true, selectionRevision: 2,
      profile: { ...profiled.profile, selectedSectors: ["toys"], manualGroups: { игрушки: true } } });
    expect(send).toHaveBeenLastCalledWith(expect.objectContaining({
      type: "saveProfile", sectors: ["toys"], manualGroups: { "игрушки": true },
    }));
    root.querySelector<HTMLButtonElement>('[data-action="help"]')!.click();
    root.querySelector<HTMLButtonElement>('[data-action="profile"]')!.click();
    root.querySelector<HTMLButtonElement>('[data-profile-sector="toys"]')!.click();
    expect(root.querySelector<HTMLInputElement>('[data-profile-group="игрушки"]')!.checked).toBe(true);
  });

  it("applies authoritative renamed selection without rolling back newer local choices", () => {
    const root = document.createElement("div");
    const mounted = mountApp(root, vi.fn());
    mounted.update(model);
    root.querySelector<HTMLButtonElement>('[data-group-mode="mine"]')!.click();
    const toys = root.querySelector<HTMLInputElement>('[data-group="игрушки"]')!;
    toys.checked = true;
    toys.dispatchEvent(new Event("change", { bubbles: true }));
    const shoes = root.querySelector<HTMLInputElement>('[data-group="обувь"]')!;
    shoes.checked = true;
    shoes.dispatchEvent(new Event("change", { bubbles: true }));
    mounted.update({ ...model, selectedGroups: ["игрушки"], hasSelectedGroups: true, selectionRevision: 1 } as AppViewModel);
    expect(root.querySelector<HTMLInputElement>('[data-group="обувь"]')!.checked).toBe(true);
    mounted.update({ ...model, selectedGroups: ["новые игрушки", "обувь"], hasSelectedGroups: true, selectionRevision: 2,
      groups: [{ ...model.groups[0], key: "новые игрушки", name: "Новые игрушки" }, model.groups[1]],
    } as AppViewModel);
    expect(root.querySelector<HTMLInputElement>('[data-group="новые игрушки"]')!.checked).toBe(true);
  });

  it("keeps a failed draft separate, previews categories and commits only after confirmation", async () => {
    const root = document.createElement("div");
    document.body.append(root);
    const send = vi.fn().mockResolvedValueOnce({ ok: false, message: "Запись отклонена" })
      .mockResolvedValueOnce({ ok: true, message: null });
    const mounted = mountApp(root, send);
    const profile = { ...model.profile, roles: [{ id: "producer", label: "Производство", categories: ["marking"] as const }],
      sectors: [{ id: "toys", label: "Магазин", activeGroupCount: 2, groupKeys: ["игрушки", "обувь"] }],
      selectedRoles: ["producer"], roleCategories: ["marking"] as const };
    const saved = { ...model, profile, hasSelectedGroups: true, selectedGroups: ["обувь"] };
    mounted.update(saved);
    root.querySelector<HTMLButtonElement>('[data-action="profile"]')!.click();
    const role = root.querySelector<HTMLButtonElement>("[data-profile-role]")!;
    role.focus();
    role.click();
    expect(document.activeElement).toBe(role);
    root.querySelector<HTMLButtonElement>("[data-profile-sector]")!.click();
    expect(root.querySelector(".profile-total")?.textContent).toContain("2 группы");
    expect(root.querySelector(".profile-total")?.textContent).toContain("Розничная продажа");
    const save = root.querySelector<HTMLButtonElement>('[data-action="profile-save"]')!;
    save.click();
    expect(save.disabled).toBe(true);
    mounted.update({ ...saved, groups: saved.groups.map(group => ({ ...group, eventCount: group.eventCount + 1 })) });
    expect(root.querySelector('[data-action="profile-save"]')).toBe(save);
    expect(root.querySelectorAll(".event-row")).toHaveLength(1);
    await Promise.resolve();
    expect(root.querySelector(".profile-error")?.textContent).toContain("1 группа");
    expect(root.querySelectorAll("[data-profile-group]:checked")).toHaveLength(2);
    expect(save.textContent).toBe("Повторить");
    expect(root.querySelectorAll(".event-row")).toHaveLength(1);
    save.click();
    mounted.update({ ...saved, selectionRevision: 2, selectedGroups: ["игрушки", "обувь"],
      profile: { ...profile, roleCategories: [], selectedRoles: [], selectedSectors: ["toys"] } });
    await Promise.resolve();
    expect(root.querySelector(".profile-dialog")).toBeNull();
    expect(root.querySelectorAll('[data-category][aria-pressed="true"]')).toHaveLength(2);
    expect(root.querySelectorAll(".event-row")).toHaveLength(2);
    root.remove();
  });

  it("undoes a group choice without pinning a sector default as a manual override", async () => {
    const root = document.createElement("div");
    document.body.append(root);
    const send = vi.fn().mockResolvedValue({ ok: true, message: null });
    const mounted = mountApp(root, send);
    const profile = { ...model.profile, selectedSectors: ["store"], manualGroups: { обувь: false },
      sectors: [{ id: "store", label: "Магазин", activeGroupCount: 2, groupKeys: ["игрушки", "обувь"] }] };
    mounted.update({ ...model, profile, selectedGroups: ["игрушки"], hasSelectedGroups: true });
    root.querySelector<HTMLInputElement>('[data-group="игрушки"]')!.click();
    mounted.update({ ...model, selectionRevision: 1, profile: { ...profile, manualGroups: { обувь: false, игрушки: false } } });
    await Promise.resolve();
    root.querySelector<HTMLButtonElement>(".toast-action")!.click();
    expect(send).toHaveBeenLastCalledWith({
      type: "saveProfile", roles: [], sectors: ["store"], groups: ["игрушки"], manualGroups: { обувь: false }, selectionRevision: 2,
    });
    expect(root.querySelector<HTMLInputElement>('[data-group="игрушки"]')!.checked).toBe(true);
    root.remove();
  });

  it("rolls back instant settings and sidebar selections when writes fail", async () => {
    const root = document.createElement("div");
    document.body.append(root);
    const send = vi.fn().mockResolvedValue({ ok: false, message: "Не удалось сохранить настройки." });
    const mounted = mountApp(root, send);
    mounted.update({ ...model, selectedGroups: ["обувь"], hasSelectedGroups: true });
    const checkbox = root.querySelector<HTMLInputElement>('[data-group="игрушки"]')!;
    checkbox.checked = true;
    checkbox.dispatchEvent(new Event("change", { bubbles: true }));
    await Promise.resolve();
    expect(root.querySelector<HTMLInputElement>('[data-group="игрушки"]')?.checked).toBe(false);
    root.querySelector<HTMLButtonElement>('[data-action="about"]')!.click();
    const shared = root.querySelector<HTMLInputElement>('[data-action="public-history"]')!;
    shared.click();
    expect(shared.getAttribute("aria-disabled")).toBe("true");
    shared.click();
    expect(send.mock.calls.filter(([command]) => command.type === "setPublicHistory")).toHaveLength(1);
    await Promise.resolve();
    expect(shared.checked).toBe(true);
    expect(shared.hasAttribute("aria-disabled")).toBe(false);
    expect(root.querySelector<HTMLElement>(".toast")?.hidden).toBe(true);
    expect(root.querySelector(".about-dialog [role=alert]")?.textContent).toContain("Не удалось сохранить");
    expect(document.activeElement).toBe(shared);
    shared.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(root.querySelector(".about-dialog")).toBeNull();
    root.remove();
  });

  it("preserves the focused open profile details on status updates", () => {
    const root = document.createElement("div");
    document.body.append(root);
    const mounted = mountApp(root, vi.fn());
    mounted.update({ ...model, profile: { ...model.profile, onboardingCompleted: false } });
    const dialog = root.querySelector<HTMLElement>(".profile-dialog")!;
    const details = dialog.querySelector<HTMLDetailsElement>("details")!;
    details.open = true;
    dialog.scrollTop = 135;
    const summary = details.querySelector("summary")!;
    summary.focus();
    mounted.update({ ...model, profile: { ...model.profile, onboardingCompleted: false }, status: { kind: "checking", message: "Проверка" } });
    expect(root.querySelector(".profile-dialog")).toBe(dialog);
    expect(details.open).toBe(true);
    expect(dialog.scrollTop).toBe(135);
    expect(document.activeElement).toBe(summary);
    root.remove();
  });

  beforeEach(() => {
    localStorage.clear();
    localStorage.setItem(GUIDE_STORAGE_KEY, "done");
  });

  it("uses the browser's default interface scale", () => {
    const root = document.createElement("div");

    mountApp(root, vi.fn());

    expect(document.documentElement.style.zoom).toBe("");
  });

  it("blocks repeated checks until the product list finishes and shows the actual fallback", () => {
    const root = document.createElement("div");
    const send = vi.fn();
    const mounted = mountApp(root, send);
    const status = { kind: "error" as const, message: "Источник недоступен", source: "Встроенная версия" };
    mounted.update({ ...model, status: { ...status, productsChecking: true } });
    const check = root.querySelector<HTMLButtonElement>('[data-action="refresh"]')!;
    expect(check.textContent).toContain("Проверяем перечни");
    expect(check.textContent).toContain("Источник недоступен");
    expect(check.textContent).toContain("Встроенная версия");
    check.click();
    expect(send).not.toHaveBeenCalled();
    const failed = { ...products, kind: "error" as const };
    mounted.update({ ...model, status, products: failed });
    expect(check.textContent).toContain("Календарь · Проверить");
    expect(check.textContent).toContain("Перечни не обновлены");
    check.click();
    expect(send).toHaveBeenCalledWith({ type: "refresh" });
    mounted.update({ ...model, about: { ...model.about, publicHistoryEnabled: false }, products: failed });
    expect(check.textContent).not.toContain("Перечни не обновлены");
  });

  it("separates the snapshot date from the last successful check and preserves both during filtering", () => {
    const root = document.createElement("div");
    const mounted = mountApp(root, vi.fn());
    mounted.update(model);
    expect(root.querySelector(".status-copy")!.textContent).toContain("Данные от 02.09.2026, 10:00");
    expect(root.querySelector(".status-copy")!.textContent).toContain("Ещё не проверено");
    const checked = { ...model, status: { ...model.status, checkedAt: "10.09.2026, 11:45" } };
    mounted.update(checked);
    root.querySelector<HTMLButtonElement>('[data-select-groups="none"]')!.click();
    expect(root.querySelector(".status-copy")!.textContent).toContain("Данные от 02.09.2026, 10:00");
    expect(root.querySelector(".status-copy")!.textContent).toContain("Проверено 10.09.2026, 11:45");
    expect(root.querySelector(".feed-status")!.textContent).toContain("По фильтрам 0 из 2");
    mounted.update({ ...checked, status: { kind: "error", message: "Не удалось обновить", checkedAt: "10.09.2026, 11:45" } });
    expect(root.querySelector(".status-copy strong")!.textContent).toBe("Не удалось обновить");
    expect(root.querySelector(".status-copy")!.textContent).toContain("Последняя попытка 10.09.2026, 11:45");
    expect(root.querySelector(".status-copy")!.textContent).not.toContain("Проверено");
    mounted.update({ ...checked, status: { kind: "checking", message: "Проверяем обновления…", checkedAt: "10.09.2026, 11:45" } });
    expect(root.querySelector(".status-copy")!.textContent).not.toContain("11:45");
    expect(root.querySelector(".status-copy")!.textContent).toContain("Данные от 02.09.2026, 10:00");
    mounted.update({ ...checked, status: { kind: "updated", message: "Обновлено", checkedAt: "10.09.2026, 11:47" } });
    expect(root.querySelector(".status-copy")!.textContent).toContain("Проверено 10.09.2026, 11:47");
    mounted.update({ ...checked, status: { kind: "error", message: "Не удалось обновить" } });
    expect(root.querySelector(".status-copy")!.textContent).not.toContain("Ещё не проверено");
    expect(root.querySelector(".status-copy")!.textContent).not.toContain("Проверено");
  });

  it("mounts one stable shell and updates dependent regions without replacing it", () => {
    const root = document.createElement("div");
    const mounted = mountApp(root, vi.fn());
    mounted.update(model);
    const shell = root.querySelector(".app-shell");

    mounted.update({ ...model, status: { kind: "checking", message: "Проверяем обновления…" } });

    expect(root.querySelector(".app-shell")).toBe(shell);
    expect(root.querySelector(".status-copy strong")?.textContent).toBe("Проверяем обновления…");
  });

  it("keeps the pinned header visually stable while the event pane scrolls", () => {
    const root = document.createElement("div");
    mountApp(root, vi.fn());
    const topbar = root.querySelector<HTMLElement>(".topbar");
    const content = root.querySelector<HTMLElement>(".content");

    if (content) content.scrollTop = 120;
    content?.dispatchEvent(new Event("scroll"));
    expect(topbar?.classList.contains("is-compact")).toBe(false);
  });

  it("keeps event search and compact year navigation with the continuous feed", () => {
    const root = document.createElement("div");
    renderApp(root, model, vi.fn());

    expect(Array.from(root.querySelectorAll<HTMLElement>(".sidebar-section")).map((item) => item.dataset.section)).toEqual([
      "groups", "categories", "past",
    ]);
    expect(root.querySelector('[data-filter="query"]')?.closest(".content")).not.toBeNull();
    expect(root.querySelector('[data-filter="query"]')?.closest(".sidebar")).toBeNull();
    expect(root.querySelectorAll(".feed-month")).toHaveLength(2);
    expect(Array.from(root.querySelectorAll<HTMLButtonElement>("[data-year]")).map((item) => item.dataset.year)).toEqual(["2026", "2027"]);
    expect(root.querySelector("[data-year-current]")?.textContent).toBe("2026");
    expect(root.querySelectorAll("[data-year-direction]")).toHaveLength(2);
    expect(root.querySelectorAll("article.feed-card")).toHaveLength(2);
    expect(root.querySelectorAll(".event-row")).toHaveLength(2);
    expect(root.querySelector(".feed-status")?.textContent).toContain("По фильтрам 2 из 2");
    expect(root.querySelector(".filter-summary")?.textContent).toContain("2 категории");
  });

  it("shows group view modes and bulk selection controls", () => {
    const root = document.createElement("div");
    renderApp(root, model, vi.fn());

    const groupSection = root.querySelector<HTMLElement>('[data-section="groups"]');
    expect(groupSection?.querySelector<HTMLInputElement>('[data-filter="group-query"]')?.labels?.length).toBe(1);
    expect(Array.from(groupSection?.querySelectorAll("button") ?? [], (button) => button.textContent?.trim())).toEqual([
      "Мой профиль",
      "Временный отбор",
      "Выбрать все 2",
      "Снять все 2",
    ]);
    root.querySelector<HTMLButtonElement>('[data-group-mode="mine"]')!.click();
    expect(root.querySelector(".feed-empty")?.textContent).toContain("В профиле пока нет групп");
    root.querySelector<HTMLButtonElement>(".feed-empty button")!.click();
    expect(root.querySelectorAll(".event-row")).toHaveLength(2);
  });

  it("opens the changes view for a host notification", () => {
    const root = document.createElement("div");
    const send = vi.fn();
    const mounted = mountApp(root, send);
    mounted.update(model);

    mounted.openChanges("batch-1");

    expect(root.querySelector<HTMLElement>(".changes-view")?.hidden).toBe(false);
    expect(send).toHaveBeenCalledWith({ type: "openChanges", batchId: "batch-1" });
  });

  it("defers a notification link while the user is editing a profile", async () => {
    const root = document.createElement("div");
    const send = vi.fn();
    const mounted = mountApp(root, send);
    mounted.update(model);
    root.querySelector<HTMLButtonElement>('[data-action="profile"]')!.click();
    const group = root.querySelector<HTMLInputElement>("[data-profile-group]")!;
    group.click();
    mounted.openChanges("picked");
    expect(root.querySelector("[data-profile-group]")).toBe(group);
    expect(group.checked).toBe(true);
    expect(root.querySelector(".dialog-feedback")?.textContent).toContain("после");
    expect(send).not.toHaveBeenCalled();
    root.querySelector<HTMLButtonElement>('[data-action="profile-skip"]')!.click();
    await Promise.resolve();
    expect(send).toHaveBeenCalledWith({ type: "openChanges", batchId: "picked" });
    expect(root.querySelector<HTMLElement>(".changes-view")?.hidden).toBe(false);
  });

  it("shows a background notice as soon as the current dialog is closed", async () => {
    const root = document.createElement("div");
    const mounted = mountApp(root, vi.fn());
    mounted.update(model);
    root.querySelector<HTMLButtonElement>('[data-action="about"]')!.click();
    mounted.update({ ...model, updateNotice: {
      batchId: "background", counts: { moved: 0, added: 1, changed: 0, removed: 0, total: 1 }, mineCount: 0, othersCount: 1,
      items: [{ kind: "added", title: "Игрушки", detail: "01.10.2026", stage: "Старт", changedFields: [], mine: false }],
    } });
    expect(root.querySelector(".update-dialog")).toBeNull();
    root.querySelector<HTMLButtonElement>(".about-dialog .dialog-actions button:last-child")!.click();
    await Promise.resolve();
    expect(root.querySelector(".update-dialog")?.textContent).toContain("Игрушки");
  });

  it("explains an empty recent history without proposing an empty archive", () => {
    const root = document.createElement("div");
    document.body.append(root);
    renderApp(root, model, vi.fn());
    root.querySelector<HTMLInputElement>('[data-filter="changed"]')!.click();
    expect(root.querySelector(".feed-empty")?.textContent).toContain("История пока пуста");
    expect(root.querySelector(".feed-empty button")).toBeNull();
    root.remove();
  });

  it("keeps the query and the empty selection after hiding its only past match", () => {
    const frame = vi.spyOn(window, "requestAnimationFrame").mockImplementation(callback => { callback(0); return 1; });
    try {
      const root = document.createElement("div");
      renderApp(root, { ...model, events: [{ ...model.events[0], start: "2026-08-29" }, model.events[1]] }, vi.fn());
      const past = root.querySelector<HTMLInputElement>('[data-filter="past"]')!;
      past.checked = true;
      past.dispatchEvent(new Event("change"));
      const query = root.querySelector<HTMLInputElement>('[data-filter="query"]')!;
      query.value = "игрушки";
      query.dispatchEvent(new Event("input"));
      expect(root.querySelectorAll(".event-row")).toHaveLength(1);
      past.checked = false;
      past.dispatchEvent(new Event("change"));
      expect(query.value).toBe("игрушки");
      expect(root.querySelectorAll(".event-row")).toHaveLength(0);
      expect(root.querySelectorAll(".print-actions button:disabled")).toHaveLength(3);
      expect(root.querySelector(".feed-empty")?.textContent).toContain("Показать прошедшие");
    } finally { frame.mockRestore(); }
  });

  it("keeps group search separate from selection and narrows temporarily with one action", () => {
    const root = document.createElement("div");
    const send = vi.fn();
    renderApp(root, { ...model, selectedGroups: ["игрушки", "обувь"], hasSelectedGroups: true }, send);
    const groupQuery = root.querySelector<HTMLInputElement>('[data-filter="group-query"]')!;
    groupQuery.value = "игр";
    groupQuery.dispatchEvent(new Event("input"));
    expect(root.querySelector(".group-summary")?.textContent).toContain("1 из 2 · выбрано 2");
    expect(root.querySelectorAll(".event-row")).toHaveLength(2);
    root.querySelector<HTMLButtonElement>("[data-only-group]")!.click();
    expect(root.querySelector('[data-group-mode="all"]')?.getAttribute("aria-pressed")).toBe("true");
    root.querySelector<HTMLButtonElement>('[data-action="export-calendar"]')!.click();
    expect(send.mock.calls).toEqual([[{ type: "exportCalendar", eventIds: ["1"] }]]);
    root.querySelector<HTMLButtonElement>('[data-group-mode="mine"]')!.click();
    expect(root.querySelectorAll(".event-row")).toHaveLength(2);
    root.querySelector<HTMLButtonElement>('[data-group-mode="all"]')!.click();
    expect(root.querySelectorAll(".event-row")).toHaveLength(1);
    root.querySelector<HTMLButtonElement>('[data-action="reset-filters"]')!.click();
    expect(groupQuery.value).toBe("");
  });

  it("distinguishes ongoing periods from new events when both share today's tile", () => {
    const root = document.createElement("div");
    document.body.append(root);
    renderApp(root, { ...model, events: [
      { ...model.events[0], start: "2025-09-01", end: model.today },
      { ...model.events[1], start: model.today },
    ] }, vi.fn());
    const tile = root.querySelector<HTMLButtonElement>(".upcoming-tile")!;
    expect(tile.textContent).toContain("продолжается · 1");
    tile.click();
    expect(document.activeElement?.getAttribute("data-date")).toBe(model.today);
    root.remove();
  });

  it("shows a period from the source once and keeps the original text near its dates", () => {
    const root = document.createElement("div");
    document.body.append(root);
    const event = { ...model.events[0], start: "2025-09-01", end: "2026-10-01",
      description: "Для учёта  сканеров до 31 августа.", url: "https://честныйзнак.рф/a" };
    renderApp(root, { ...model, events: [event], eventCount: 1 }, vi.fn());
    root.querySelector<HTMLButtonElement>('[data-upcoming-date="2026-09-02"]')!.click();
    expect(root.querySelector<HTMLDetailsElement>(".ongoing")?.open).toBe(true);
    expect(root.querySelector(".upcoming-relative")?.textContent).toBe("продолжается");
    const query = root.querySelector<HTMLInputElement>('[data-filter="query"]')!;
    query.value = "игр";
    query.dispatchEvent(new Event("input"));
    expect(root.querySelector(".card-title > span mark")?.textContent).toBe("Игр");
    query.value = "учета сканеров";
    query.dispatchEvent(new Event("input"));
    expect(root.querySelector(".event-row mark")?.textContent).toBe("учёта  сканеров");
    expect(root.querySelector(".match-fragment")?.textContent).toContain("В описании");
    const details = root.querySelector<HTMLButtonElement>(".card-details")!;
    expect(details.getAttribute("aria-label")).toMatch(/^Подробнее.*Игрушки.*01.09.2025/);
    details.click();
    expect(root.querySelector(".drawer-period")?.textContent).toContain("Период в календаре ЧЗ");
    expect(root.querySelector(".drawer-period")?.textContent).toContain("01.09.2025 – 01.10.2026");
    expect(root.querySelector(".drawer-description")?.textContent).toBe(event.description);
    expect(root.querySelector(".drawer-event h3")).toBeNull();
    root.querySelector<HTMLButtonElement>(".drawer-close")!.click();
    const past = root.querySelector<HTMLInputElement>('[data-filter="past"]')!;
    past.checked = true;
    past.dispatchEvent(new Event("change"));
    expect(root.querySelector(".ongoing")).toBeNull();
    expect(root.querySelector(".feed-day.is-past")).toBeNull();
    expect(root.querySelectorAll(".event-row")).toHaveLength(1);
    root.querySelector<HTMLButtonElement>('.upcoming-tile')!.click();
    expect(document.activeElement?.closest(".feed-day")?.getAttribute("data-date")).toBe(event.start);
    expect(query.value).toBe("учета сканеров");
    root.remove();
  });

  it("starts a new search and a reset at the top of a long calendar without moving on service updates", () => {
    const root = document.createElement("div");
    document.body.append(root);
    const mounted = mountApp(root, vi.fn());
    mounted.update(model);
    const pane = root.querySelector<HTMLElement>(".content")!;
    pane.style.overflowY = "auto";
    pane.scrollTop = 3200;
    mounted.update({ ...model, status: { kind: "checking", message: "Проверка" } });
    expect(pane.scrollTop).toBe(3200);
    const search = root.querySelector<HTMLInputElement>('[data-filter="query"]')!;
    search.value = "Обувь";
    search.dispatchEvent(new Event("input"));
    expect(pane.scrollTop).toBe(0);
    pane.scrollTop = 180;
    root.querySelector<HTMLButtonElement>('[data-action="reset-filters"]')!.click();
    expect(pane.scrollTop).toBe(0);
    root.remove();
  });

  it("exports exactly the events visible after filters", () => {
    const root = document.createElement("div");
    const send = vi.fn();
    renderApp(root, model, send);
    const query = root.querySelector<HTMLInputElement>('[data-filter="query"]');
    if (query) {
      query.value = "И";
      query.dispatchEvent(new Event("input", { bubbles: true }));
      expect(root.querySelector(".feed-status")?.textContent).toContain("ещё один символ");
      query.value = "Игрушки";
      query.dispatchEvent(new Event("input", { bubbles: true }));
    }

    const exportButton = root.querySelector<HTMLButtonElement>('[data-action="export-calendar"]');
    expect(exportButton?.textContent).toBe("Сохранить ICS · 1");
    exportButton?.click();

    expect(send).toHaveBeenCalledWith({ type: "exportCalendar", eventIds: ["1"] });
  });

  it("moves to the adjacent available year with the compact navigator", () => {
    const root = document.createElement("div");
    renderApp(root, model, vi.fn());
    const current = root.querySelector<HTMLButtonElement>("[data-year-current]");
    const previous = root.querySelector<HTMLButtonElement>('[data-year-direction="previous"]');
    const next = root.querySelector<HTMLButtonElement>('[data-year-direction="next"]');

    expect(current?.textContent).toBe("2026");
    expect(previous?.disabled).toBe(true);
    expect(next?.disabled).toBe(false);

    next?.click();

    expect(current?.textContent).toBe("2027");
    expect(previous?.disabled).toBe(false);
    expect(next?.disabled).toBe(true);
  });

  it("renders 90 dates initially and keeps the visible event count exact when loading more", () => {
    const root = document.createElement("div");
    const start = Date.UTC(2026, 8, 2);
    const events = Array.from({ length: 95 }, (_, index) => ({
      ...model.events[0],
      id: `page-${index}`,
      start: new Date(start + index * 86_400_000).toISOString().slice(0, 10),
    }));
    renderApp(root, {
      ...model,
      eventCount: events.length,
      events,
      groups: [{ key: "игрушки", name: "Игрушки", eventCount: events.length }],
    }, vi.fn());

    expect(root.querySelectorAll(".feed-day")).toHaveLength(90);
    expect(root.querySelectorAll(".event-row")).toHaveLength(90);
    expect(root.querySelector(".feed-status")?.textContent).toContain("По фильтрам 95 из 95 · На экране 90");
    expect(root.querySelector('[data-action="load-more"]')?.textContent).toBe("Показать ещё 5 дат · 5 событий");

    root.querySelector<HTMLButtonElement>('[data-action="load-more"]')?.click();

    expect(root.querySelectorAll(".feed-day")).toHaveLength(95);
    expect(root.querySelectorAll(".event-row")).toHaveLength(95);
    expect(root.querySelector(".feed-status")?.textContent).toContain("По фильтрам 95 из 95");
    expect(root.querySelector('[data-action="load-more"]')).toBeNull();
  });

  it("renders Upcoming by date, expands its window and uses the text search", () => {
    const root = document.createElement("div");
    const dates = ["2026-10-17", "2026-10-18", "2026-10-19", "2026-10-20", "2026-10-21"];
    const groups = ["БАД", "Вода", "Игрушки", "Обувь"];
    const events = [
      ...groups.map((group, index) => ({ ...model.events[0], id: `near-group-${index}`, start: dates[0]!, group })),
      ...dates.slice(1).map((start, index) => ({ ...model.events[0], id: `near-date-${index}`, start })),
    ];
    renderApp(root, {
      ...model,
      eventCount: events.length,
      events,
      groups: groups.map((name) => ({ key: name.toLocaleLowerCase("ru-RU"), name, eventCount: events.filter((event) => event.group === name).length })),
    }, vi.fn());

    expect(root.querySelector<HTMLElement>(".upcoming")?.hidden).toBe(false);
    expect(root.querySelector(".upcoming-window")?.textContent).toContain("60 дней");
    expect(root.querySelectorAll(".upcoming-tile")).toHaveLength(4);
    const firstUpcoming = root.querySelector<HTMLElement>(".upcoming-tile");
    expect(Array.from(firstUpcoming?.querySelectorAll(".upcoming-group-name") ?? [], (item) => item.textContent)).toEqual([
      "БАД",
      "Вода",
      "Игрушки",
    ]);
    expect(firstUpcoming?.querySelectorAll(".product-group-icon")).toHaveLength(3);
    expect(firstUpcoming?.querySelector(".upcoming-count")?.textContent).toBe("4 события");
    expect(firstUpcoming?.textContent).not.toContain("4 группы");
    expect(firstUpcoming?.textContent).toContain("ещё 1 группа");
    expect(root.querySelector(".upcoming-more")?.textContent).toContain("Ещё 1 дата");
    const fifth = root.querySelector<HTMLElement>('[data-date="2026-10-21"]')!;
    fifth.scrollIntoView = vi.fn();
    root.querySelector<HTMLButtonElement>(".upcoming-more")!.click();
    expect(fifth.scrollIntoView).toHaveBeenCalled();

    const target = root.querySelector<HTMLElement>('[data-date="2026-10-17"]');
    const scrollIntoView = vi.fn();
    if (target) target.scrollIntoView = scrollIntoView;
    root.querySelector<HTMLButtonElement>('[data-upcoming-date="2026-10-17"]')?.click();
    expect(scrollIntoView).toHaveBeenCalledWith({ behavior: "smooth", block: "center" });

    const search = root.querySelector<HTMLInputElement>('[data-filter="query"]');
    if (search) {
      search.value = "несовпадение";
      search.dispatchEvent(new Event("input", { bubbles: true }));
    }
    expect(root.querySelector(".feed-empty")).not.toBeNull();
    expect(root.querySelectorAll(".upcoming-tile")).toHaveLength(0);
  });

  it("keeps group selection local and sends only normalized group keys", () => {
    const root = document.createElement("div");
    const send = vi.fn();
    renderApp(root, model, send);

    root.querySelector<HTMLButtonElement>('[data-group-mode="mine"]')!.click();
    const checkbox = root.querySelector<HTMLInputElement>('[data-group="игрушки"]');
    expect(checkbox).not.toBeNull();
    if (checkbox) {
      checkbox.checked = true;
      checkbox.dispatchEvent(new Event("change", { bubbles: true }));
    }

    expect(send).toHaveBeenCalledWith({ type: "setGroups", groups: ["игрушки"], selectionRevision: 1 });
    expect(root.querySelector('[data-event-id="1"]')).not.toBeNull();
    expect(root.querySelector('[data-event-id="2"]')).toBeNull();
    expect(root.querySelector(".feed-status")?.textContent).toContain("По фильтрам 1 из 2");
  });

  it("keeps a new-group banner visible across other filters and remembers a local hide across updates", () => {
    const root = document.createElement("div");
    const send = vi.fn();
    const withSuggestion: AppViewModel = {
      ...model,
      selectedGroups: ["обувь"],
      hasSelectedGroups: true,
      groupSuggestions: [{ key: "игрушки", name: "Игрушки", eventCount: 1, firstEventDate: "2026-10-01", message: "Новая группа в календаре" }],
    };
    const mounted = mountApp(root, send);
    mounted.update(withSuggestion);

    expect(root.querySelector(".group-suggestions")?.textContent).toContain("Игрушки");
    root.querySelector<HTMLButtonElement>('[data-hide-group="игрушки"]')?.click();
    mounted.update(withSuggestion);

    expect(root.querySelector(".group-suggestions")?.textContent).not.toContain("Игрушки");
    expect(send).toHaveBeenCalledWith({ type: "hideGroupSuggestion", key: "игрушки" });
  });

  it("adds a suggested group to the complete normalized selection", () => {
    const root = document.createElement("div");
    const send = vi.fn();
    renderApp(root, {
      ...model,
      selectedGroups: ["обувь"],
      hasSelectedGroups: true,
      groupSuggestions: [{ key: "игрушки", name: "Игрушки", eventCount: 1, firstEventDate: "2026-10-01", message: "Новая группа в календаре" }],
      groups: [
        { ...model.groups[0]!, isNew: true },
        { ...model.groups[1]!, isNew: false },
      ],
    }, send);

    root.querySelector<HTMLButtonElement>('[data-add-group="игрушки"]')?.click();

    expect(send).toHaveBeenCalledWith({ type: "setGroups", groups: ["игрушки", "обувь"], selectionRevision: 1 });
    expect(root.querySelector(".group-suggestions")?.textContent).not.toContain("Игрушки");
    expect(root.querySelector('[data-group="игрушки"]')?.parentElement?.querySelector(".group-new-badge")).not.toBeNull();
    expect(root.querySelector('[data-group="обувь"]')?.parentElement?.querySelector(".group-new-badge")).toBeNull();
  });

  it("labels a completed product group", () => {
    const root = document.createElement("div");
    renderApp(root, {
      ...model,
      groups: [{ ...model.groups[0]!, isCompleted: true }],
    }, vi.fn());

    expect(root.querySelector(".group-completed-badge")?.textContent).toBe("завершено");
  });

  it("supports multiple roles, sector unions, and persistent manual group choices in onboarding", () => {
    const root = document.createElement("div");
    const send = vi.fn();
    renderApp(root, {
      ...model,
      groups: [
        { key: "бад", name: "БАД", eventCount: 1 },
        { key: "лекарства", name: "Лекарства", eventCount: 1 },
      ],
      profile: {
        roles: [{ id: "retail", label: "Розница", categories: ["retail"] }, { id: "producer", label: "Производство или импорт", categories: ["marking"] }],
        sectors: [
          { id: "food", label: "Продукты", activeGroupCount: 1, groupKeys: ["бад"] },
          { id: "pharma", label: "Аптека", activeGroupCount: 2, groupKeys: ["бад", "лекарства"] },
        ],
        selectedRoles: [], selectedSectors: [], manualGroups: {}, roleCategories: [], onboardingCompleted: false,
      },
    }, send);

    root.querySelector<HTMLButtonElement>('[data-profile-role="retail"]')?.click();
    root.querySelector<HTMLButtonElement>('[data-profile-role="producer"]')?.click();
    root.querySelector<HTMLButtonElement>('[data-profile-sector="food"]')?.click();
    root.querySelector<HTMLButtonElement>('[data-profile-sector="pharma"]')?.click();
    root.querySelector<HTMLButtonElement>('[data-profile-sector="pharma"]')?.click();
    expect(root.querySelector<HTMLInputElement>('[data-profile-group="бад"]')?.checked).toBe(true);
    root.querySelector<HTMLButtonElement>('[data-profile-sector="food"]')?.click();
    expect(root.querySelector<HTMLInputElement>('[data-profile-group="бад"]')?.checked).toBe(false);
    const bad = root.querySelector<HTMLInputElement>('[data-profile-group="бад"]');
    if (bad) { bad.checked = true; bad.dispatchEvent(new Event("change", { bubbles: true })); }
    root.querySelector<HTMLButtonElement>('[data-profile-sector="food"]')?.click();
    root.querySelector<HTMLButtonElement>('[data-profile-sector="food"]')?.click();
    root.querySelector<HTMLButtonElement>('[data-action="profile-save"]')?.click();

    expect(send).toHaveBeenCalledWith({ type: "saveProfile", roles: ["retail", "producer"], sectors: [], groups: ["бад"], manualGroups: { "бад": true }, selectionRevision: 1 });
  });

  it("skips onboarding on Escape and reopens profile from Help", () => {
    const root = document.createElement("div");
    const send = vi.fn();
    const mounted = mountApp(root, send);
    mounted.update({ ...model, profile: { ...model.profile, onboardingCompleted: false } });

    root.querySelector<HTMLElement>('.profile-dialog')?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(send).toHaveBeenCalledWith({ type: "skipProfile" });

    mounted.update(model);
    root.querySelector<HTMLButtonElement>('[data-action="help"]')?.click();
    root.querySelector<HTMLButtonElement>('[data-action="profile"]')?.click();
    expect(root.querySelector(".profile-dialog")).not.toBeNull();
  });

  it("opens one accessible dialog with every event from the date and group card", () => {
    const root = document.createElement("div");
    const send = vi.fn();
    const mounted = mountApp(root, send);
    const groupedModel = {
      ...model,
      eventCount: 2,
      groups: [{ key: "бад", name: "БАД", eventCount: 2, groupUrl: "https://честныйзнак.рф/a", goodsUrl: "https://честныйзнак.рф/business/projects/grocery/mark_goods/?from=calendar#details" }],
      events: [
        { ...model.events[0], id: "same-a", start: "2026-09-10", group: "БАД", url: "https://честныйзнак.рф/a" },
        { ...model.events[1], id: "same-b", start: "2026-09-10", group: "БАД", description: "Полное описание", period: "с 10 сентября", url: "https://честныйзнак.рф/business/projects/grocery?from=calendar#details" },
      ],
    };
    mounted.update(groupedModel);
    const card = root.querySelector<HTMLElement>("article.feed-card");
    const opener = root.querySelector<HTMLButtonElement>("article.feed-card [data-card-key]");
    expect(card?.firstElementChild?.tagName).toBe("H3");
    expect(card?.querySelectorAll("button")).toHaveLength(1);
    expect(opener?.textContent).toBe("Подробнее");
    opener?.click();

    expect(root.querySelector(".event-dialog")?.getAttribute("aria-modal")).toBe("true");
    expect(root.querySelector(".modal-layer")?.classList.contains("has-drawer")).toBe(false);
    expect(root.querySelector(".drawer-title")?.textContent).toContain("10.09.2026");
    expect(root.querySelector(".drawer-title")?.textContent).toContain("БАД");
    expect(root.querySelectorAll(".drawer-event")).toHaveLength(2);
    expect(root.querySelectorAll(".drawer-category")).toHaveLength(2);
    expect(root.querySelector(".event-dialog")?.textContent).toContain("Полное описание");
    expect(root.querySelector(".event-dialog a")).toBeNull();

    const sources = Array.from(root.querySelectorAll("[data-source-event-id]"), button => button.getAttribute("aria-label"));
    expect(new Set(sources).size).toBe(2);
    expect(sources.every(label => label?.startsWith("Открыть источник"))).toBe(true);
    expect(root.querySelector(".drawer-group-actions [data-group-page]")).toBeNull();
    root.querySelector<HTMLButtonElement>('[data-source-event-id="same-b"]')?.click();
    expect(send).toHaveBeenCalledWith({ type: "openExternal", url: "https://честныйзнак.рф/business/projects/grocery?from=calendar#details" });

    root.querySelector<HTMLButtonElement>('[data-goods-event-id="same-b"]')?.click();
    expect(send).toHaveBeenCalledWith({ type: "openExternal", url: "https://честныйзнак.рф/business/projects/grocery/mark_goods/?from=calendar#details" });

    mounted.update({ ...groupedModel, status: { kind: "checking", message: "Проверяем обновления…" } });
    expect(root.querySelectorAll(".drawer-event")).toHaveLength(2);
    expect(root.querySelector(".event-dialog")).not.toBeNull();
  });

  it("does not show external event actions when the source URL is absent", () => {
    const root = document.createElement("div");
    const event = { ...model.events[0], url: null };

    renderApp(root, { ...model, events: [event] }, vi.fn());
    root.querySelector<HTMLButtonElement>("[data-card-key]")?.click();

    expect(root.querySelector("[data-source-event-id]")).toBeNull();
    expect(root.querySelector("[data-goods-event-id]")).toBeNull();
  });

  it("explains an unavailable product list and hides its missing page action", () => {
    const root = document.createElement("div");
    const event = {
      ...model.events[0],
      id: "no-goods-page",
      group: "Средства гигиены",
      url: "https://честныйзнак.рф/business/projects/chemistry/",
    };

    renderApp(root, {
      ...model,
      groups: [{ key: "средства гигиены", name: "Средства гигиены", eventCount: 1, hasGoodsPage: false }],
      events: [event],
    }, vi.fn());
    root.querySelector<HTMLButtonElement>("[data-card-key]")?.click();

    expect(root.querySelector("[data-source-event-id]")).not.toBeNull();
    expect(root.querySelector("[data-goods-event-id]")).toBeNull();
    expect(root.querySelector(".event-products")?.textContent).toContain("Перечень этой группы пока недоступен");
  });

  it("shows recent-change badges without adding a separate calendar legend", () => {
    const root = document.createElement("div");
    const changedEvent = {
      ...model.events[1],
      id: "changed",
      start: "2026-10-01",
      recentChange: { kind: "moved" as const, checkedAt: "2026-09-02T10:00:00+03:00", previousStart: "2026-09-15", previousEnd: null, previousStage: null, previousDescription: null, changedFields: [] },
      moveCount: 2,
      history: [],
    };

    renderApp(root, { ...model, events: [model.events[0], changedEvent] }, vi.fn());

    expect(root.querySelector(".change-badge")?.textContent).toBe("перенесено с 15.09.2026");
    expect(root.querySelector(".move-count-badge")?.textContent).toBe("переносилось 2 раза");
    expect(root.querySelector(".change-legend")).toBeNull();

    renderApp(root, model, vi.fn());
    expect(root.querySelector(".change-badge")).toBeNull();
    expect(root.querySelector(".change-legend")).toBeNull();
  });

  it("filters the feed to recently changed events without asking the host for new state", () => {
    const root = document.createElement("div");
    const send = vi.fn();
    const changedEvent = {
      ...model.events[1],
      id: "changed",
      start: "2026-10-01",
      recentChange: { kind: "added" as const, checkedAt: "2026-09-02T10:00:00+03:00", previousStart: null, previousEnd: null, previousStage: null, previousDescription: null, changedFields: [] },
    };
    renderApp(root, { ...model, events: [model.events[0], changedEvent] }, send);

    const checkbox = root.querySelector<HTMLInputElement>('[data-filter="changed"]');
    if (checkbox) {
      checkbox.checked = true;
      checkbox.dispatchEvent(new Event("change", { bubbles: true }));
    }

    expect(root.querySelector('[data-event-id="1"]')).toBeNull();
    expect(root.querySelector('[data-event-id="changed"]')).not.toBeNull();
    expect(send).not.toHaveBeenCalled();
  });

  it("describes a changed end in the badge and uses the same period change as the check", () => {
    const root = document.createElement("div");
    const entry = { kind: "moved" as const, checkedAt: "2026-09-02T02:30:00+03:00",
      previousStart: "2025-02-25", previousEnd: "2027-02-28",
      periodChange: "Окончание: 28.02.2027 → 29.12.2026", previousStage: null, previousDescription: null, changedFields: [] };
    const event = { ...model.events[0], start: "2025-02-25", end: "2026-12-29", history: [entry], recentChange: entry };
    renderApp(root, { ...model, events: [event], eventCount: 1 }, vi.fn());
    expect(root.querySelector(".change-badge")?.textContent).toBe("изменено окончание");
    root.querySelector<HTMLButtonElement>(".card-details")!.click();
    expect(root.querySelector(".event-history-item")?.textContent).toBe("02.09.2026 — " + entry.periodChange);
  });

  it("renders event history newest first in the drawer", () => {
    const root = document.createElement("div");
    const eventWithHistory = {
      ...model.events[1],
      id: "history-event",
      start: "2026-10-01",
      history: [
        { kind: "moved" as const, checkedAt: "2026-09-02T10:00:00+03:00", previousStart: "2026-09-15", previousEnd: null, periodChange: "15.09.2026 → 01.10.2026", previousStage: null, previousDescription: null, changedFields: [] },
        { kind: "changed" as const, checkedAt: "2026-08-20T09:30:00+03:00", previousStart: null, previousEnd: null, previousStage: "Прежний этап", previousDescription: "Прежнее описание", changedFields: [] },
        { kind: "added" as const, checkedAt: "2026-08-01T08:00:00+03:00", previousStart: null, previousEnd: null, previousStage: null, previousDescription: null, changedFields: [] },
      ],
    };
    renderApp(root, { ...model, eventCount: 1, events: [eventWithHistory], groups: [{ key: "обувь", name: "Обувь", eventCount: 1 }] }, vi.fn());

    root.querySelector<HTMLButtonElement>("[data-card-key]")?.click();

    const items = Array.from(root.querySelectorAll<HTMLElement>(".event-history-item")).map((item) => item.textContent);
    expect(root.querySelector(".event-history")?.textContent).toContain("Данные от 02.09.2026, 10:00");
    expect(items).toEqual([
      "02.09.2026 — 15.09.2026 → 01.10.2026",
      "20.08.2026 — изменена формулировка",
      "01.08.2026 — добавлено",
    ]);
  });

  it("expands word-level before and after text in history, notice and drawer", () => {
    const changedFields = [{ field: "stage" as const, previous: "Начало передачи сведений", current: "Старт обязательной передачи сведений" }];
    const summary = { kind: "changed" as const, title: "Игрушки", detail: "изменены параметры", stage: "Старт", changedFields, mine: false };

    const historyRoot = document.createElement("div");
    renderApp(historyRoot, {
      ...model,
      history: { unreadCount: 0, batches: [{ id: "changed", checkedAt: "02.09.2026, 10:00", isUnread: false, counts: { moved: 0, added: 0, changed: 1, removed: 0, total: 1 }, mineCount: 0, othersCount: 1, items: [summary] }] },
    }, vi.fn());
    historyRoot.querySelector<HTMLButtonElement>('[data-view="changes"]')?.click();
    historyRoot.querySelector<HTMLButtonElement>(".history-batch .diff-toggle")?.click();
    expect(historyRoot.querySelector(".history-batch .text-diff del")?.textContent).toBe("Начало");
    expect(historyRoot.querySelector(".history-batch .text-diff ins")?.textContent).toContain("Старт обязательной");

    const noticeRoot = document.createElement("div");
    renderApp(noticeRoot, {
      ...model,
      updateNotice: { batchId: "changed", counts: { moved: 0, added: 0, changed: 1, removed: 0, total: 1 }, mineCount: 0, othersCount: 1, items: [summary] },
    }, vi.fn());
    noticeRoot.querySelector<HTMLButtonElement>(".notice-item .diff-toggle")?.click();
    expect(noticeRoot.querySelector(".notice-item .text-diff")?.textContent).toContain("Было");
    expect(noticeRoot.querySelector(".notice-item .text-diff")?.textContent).toContain("Стало");

    const drawerRoot = document.createElement("div");
    const eventWithDiff = {
      ...model.events[1],
      start: "2026-10-01",
      history: [{ kind: "changed" as const, checkedAt: "2026-09-02T10:00:00+03:00", previousStart: null, previousEnd: null, previousStage: "Начало передачи сведений", previousDescription: null, changedFields }],
    };
    renderApp(drawerRoot, { ...model, eventCount: 1, events: [eventWithDiff], groups: [{ key: "обувь", name: "Обувь", eventCount: 1 }] }, vi.fn());
    drawerRoot.querySelector<HTMLButtonElement>("[data-card-key]")?.click();
    drawerRoot.querySelector<HTMLButtonElement>(".event-history .diff-toggle")?.click();
    expect(drawerRoot.querySelector(".event-history .text-diff del")?.textContent).toBe("Начало");
    expect(drawerRoot.querySelector(".event-history .text-diff ins")?.textContent).toContain("Старт обязательной");
  });

  it("applies and persists a local theme choice from the themed menu without waiting for host state", () => {
    const root = document.createElement("div");
    const send = vi.fn();
    const mounted = mountApp(root, send);
    mounted.update(model);
    const theme = root.querySelector<HTMLButtonElement>('[data-theme-current]');
    const menu = root.querySelector<HTMLElement>('.theme-menu');
    expect(root.querySelector("select[data-theme-picker]")).toBeNull();
    expect(theme?.textContent?.trim()).toBe("Авто");
    expect(menu?.hidden).toBe(true);

    theme?.click();
    expect(menu?.hidden).toBe(false);
    root.querySelector<HTMLButtonElement>('[data-theme="dark"]')?.click();

    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(theme?.textContent?.trim()).toBe("Тёмная");
    expect(root.querySelector('[data-theme="dark"]')?.getAttribute("aria-selected")).toBe("true");
    expect(menu?.hidden).toBe(true);
    expect(send).toHaveBeenCalledWith({ type: "setTheme", theme: "dark" });

    mounted.update({ ...model, status: { kind: "checking", message: "Проверяем обновления…" } });
    expect(document.documentElement.dataset.theme).toBe("dark");

    theme?.click();
    root.querySelector<HTMLButtonElement>('[data-theme="auto"]')?.click();
    expect(document.documentElement.dataset.theme).toBeUndefined();
  });

  it("supports keyboard navigation and dismisses the theme menu", () => {
    const root = document.createElement("div");
    document.body.append(root);
    renderApp(root, model, vi.fn());
    const current = root.querySelector<HTMLButtonElement>("[data-theme-current]");
    const menu = root.querySelector<HTMLElement>(".theme-menu");
    const options = Array.from(root.querySelectorAll<HTMLButtonElement>('.theme-menu [role="option"]'));

    current?.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    expect(menu?.hidden).toBe(false);
    expect(document.activeElement).toBe(options[0]);
    options[0]?.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    expect(document.activeElement).toBe(options[1]);
    options[1]?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(menu?.hidden).toBe(true);
    expect(document.activeElement).toBe(current);

    current?.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true }));
    options.at(-1)?.click();
    expect(document.activeElement).toBe(current);
    current?.click();
    root.querySelector<HTMLButtonElement>('[data-action="refresh"]')?.click();
    expect(menu?.hidden).toBe(true);
    expect(current?.getAttribute("aria-expanded")).toBe("false");
    root.remove();
  });

  it("resets an empty search and labels a day equal to injected today without a divider", () => {
    const root = document.createElement("div");
    renderApp(root, {
      ...model,
      events: [{ ...model.events[0], start: model.today }],
      eventCount: 1,
      groups: [{ key: "игрушки", name: "Игрушки", eventCount: 1 }],
    }, vi.fn());
    const search = root.querySelector<HTMLInputElement>('[data-filter="query"]');
    if (search) {
      search.value = "ничего не найдено";
      search.dispatchEvent(new Event("input", { bubbles: true }));
    }
    expect(root.querySelector(".feed-empty")).not.toBeNull();

    root.querySelector<HTMLButtonElement>('[data-action="reset-filters"]')?.click();

    expect(root.querySelector(".feed-empty")).toBeNull();
    expect(root.querySelector(".today-line")).toBeNull();
    expect(root.querySelector(".day-mark span")?.textContent).toBe("сегодня");
  });

  it("shows distinct decorative icons without replacing product group names", () => {
    const root = document.createElement("div");

    renderApp(root, model, vi.fn());

    const filterIcons = Array.from(root.querySelectorAll<HTMLElement>(".group-list .product-group-icon"));
    expect(filterIcons).toHaveLength(2);
    expect(new Set(filterIcons.map((icon) => icon.dataset.icon)).size).toBe(2);
    expect(filterIcons.every((icon) => icon.getAttribute("aria-hidden") === "true")).toBe(true);
    expect(root.querySelector('[data-group="игрушки"]')?.closest("label")?.textContent).toContain("Игрушки");
    expect(root.querySelector('[data-group="обувь"]')?.closest("label")?.textContent).toContain("Обувь");

    const cardIcons = Array.from(root.querySelectorAll<HTMLElement>(".card-title .product-group-icon"));
    expect(cardIcons).toHaveLength(2);
    expect(cardIcons.map((icon) => icon.dataset.icon)).toEqual(expect.arrayContaining(
      filterIcons.map((icon) => icon.dataset.icon),
    ));
    expect(Array.from(root.querySelectorAll(".card-title"), (title) => title.textContent)).toEqual(["Игрушки", "Обувь"]);
  });

  it("places the today divider before the next month heading", () => {
    const root = document.createElement("div");
    renderApp(root, {
      ...model,
      events: [
        { ...model.events[0], id: "before", start: "2026-09-01" },
        { ...model.events[1], id: "after", start: "2026-10-01" },
      ],
    }, vi.fn());

    const marker = root.querySelector<HTMLElement>(".today-line");
    const october = root.querySelectorAll<HTMLElement>(".feed-month")[1];
    expect(marker?.parentElement).toBe(root.querySelector(".timeline-feed"));
    expect(marker && october && (marker.compareDocumentPosition(october) & Node.DOCUMENT_POSITION_FOLLOWING)).toBeTruthy();
  });

  it("recalculates group and category counts from the other active filters", () => {
    const root = document.createElement("div");
    renderApp(root, model, vi.fn());

    root.querySelector<HTMLButtonElement>('[data-category="retail"]')?.click();
    const groupLabels = Array.from(root.querySelectorAll<HTMLLabelElement>(".group-list label"));
    expect(groupLabels.map((label) => label.querySelector(".group-name")?.textContent)).toEqual(["Обувь", "Игрушки"]);
    expect(groupLabels[1]?.classList.contains("is-empty")).toBe(true);
    expect(groupLabels[1]?.querySelector(".filter-count")?.textContent).toBe("0");

    root.querySelector<HTMLButtonElement>('[data-select-groups="none"]')!.click();
    const shoes = root.querySelector<HTMLInputElement>('[data-group="обувь"]');
    if (shoes) {
      shoes.checked = true;
      shoes.dispatchEvent(new Event("change", { bubbles: true }));
    }
    expect(root.querySelector('[data-category="retail"] .filter-count')?.textContent).toBe("0");
    expect(root.querySelector('[data-category="marking"] .filter-count')?.textContent).toBe("1");
  });

  it("moves focus through available years without committing until activation", () => {
    const root = document.createElement("div");
    document.body.append(root);
    renderApp(root, model, vi.fn());
    const current = root.querySelector<HTMLButtonElement>("[data-year-current]")!;
    current.click();
    expect(document.activeElement).toBe(root.querySelector('[data-year="2026"]'));
    document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    expect(document.activeElement).toBe(root.querySelector('[data-year="2027"]'));
    document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(current.textContent).toBe("2026");
    expect(document.activeElement).toBe(current);
    root.remove();
  });

  it("reveals past events when an old year is chosen from the compact navigator", () => {
    const root = document.createElement("div");
    renderApp(root, {
      ...model,
      eventCount: 2,
      groups: [{ key: "игрушки", name: "Игрушки", eventCount: 2 }],
      events: [
        { ...model.events[0], id: "old", start: "2016-01-01" },
        { ...model.events[0], id: "current", start: "2026-09-02" },
      ],
    }, vi.fn());

    const current = root.querySelector<HTMLButtonElement>("[data-year-current]");
    const menu = root.querySelector<HTMLElement>(".year-menu");
    const selectedYear = root.querySelector<HTMLElement>('[data-year="2026"]');
    const scrollIntoView = vi.fn();
    if (selectedYear) selectedYear.scrollIntoView = scrollIntoView;
    expect(Array.from(root.querySelectorAll<HTMLButtonElement>("[data-year]")).map((item) => item.dataset.year)).toEqual(["2016", "2026"]);
    expect(root.querySelector('[data-event-id="old"]')).toBeNull();
    current?.click();
    expect(menu?.hidden).toBe(false);
    expect(scrollIntoView).toHaveBeenCalledWith({ block: "nearest" });
    root.querySelector<HTMLButtonElement>('[data-year="2016"]')?.click();
    expect(root.querySelector<HTMLInputElement>('[data-filter="past"]')?.checked).toBe(true);
    expect(root.querySelector('[data-event-id="old"]')).not.toBeNull();
    expect(current?.textContent).toBe("2016");
    expect(menu?.hidden).toBe(true);
  });

  it("renders every matching date when past events are enabled", () => {
    const root = document.createElement("div");
    const pastEvents = Array.from({ length: 95 }, (_, index) => ({
      ...model.events[0],
      id: `past-${index}`,
      start: new Date(Date.UTC(2025, 0, index + 1)).toISOString().slice(0, 10),
    }));
    renderApp(root, {
      ...model,
      eventCount: 96,
      events: [...pastEvents, { ...model.events[0], id: "future", start: "2026-10-01" }],
      groups: [{ key: "игрушки", name: "Игрушки", eventCount: 96 }],
    }, vi.fn());

    const showPast = root.querySelector<HTMLInputElement>('[data-filter="past"]');
    if (showPast) {
      showPast.checked = true;
      showPast.dispatchEvent(new Event("change", { bubbles: true }));
    }

    expect(root.querySelectorAll(".feed-day")).toHaveLength(96);
    expect(root.querySelector('[data-action="load-more"]')).toBeNull();
  });

  it("scrolls only the calendar pane when jumping to an upcoming date in the fixed layout", () => {
    const root = document.createElement("div");
    renderApp(root, { ...model, events: [{ ...model.events[0], start: "2026-10-01" }] }, vi.fn());
    const content = root.querySelector<HTMLElement>(".content")!;
    const target = root.querySelector<HTMLElement>('[data-date="2026-10-01"]')!;
    content.style.overflowY = "auto";
    content.scrollTop = 120;
    Object.defineProperty(content, "clientHeight", { value: 400 });
    vi.spyOn(content, "getBoundingClientRect").mockReturnValue({ top: 100 } as DOMRect);
    vi.spyOn(target, "getBoundingClientRect").mockReturnValue({ top: 700, height: 100 } as DOMRect);
    content.scrollTo = vi.fn();
    target.scrollIntoView = vi.fn();

    root.querySelector<HTMLButtonElement>('[data-upcoming-date="2026-10-01"]')!.click();

    expect(content.scrollTo).toHaveBeenCalledWith({ top: 570, behavior: "smooth" });
    expect(target.scrollIntoView).not.toHaveBeenCalled();
  });

  it("respects reduced motion for a programmatic jump", () => {
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: query.includes("reduced-motion"), addEventListener: vi.fn() }));
    try {
      const root = document.createElement("div");
      renderApp(root, model, vi.fn());
      const target = root.querySelector<HTMLElement>('[data-date="2027-01-01"]')!;
      target.scrollIntoView = vi.fn();
      root.querySelector<HTMLButtonElement>('[data-upcoming-date="2027-01-01"]')!.click();
      expect(target.scrollIntoView).toHaveBeenCalledWith({ behavior: "instant", block: "center" });
    } finally { vi.unstubAllGlobals(); }
  });

  it("restores each section and the repeated tour to its own scroll position", () => {
    const root = document.createElement("div");
    document.body.append(root);
    renderApp(root, model, vi.fn());
    const content = root.querySelector<HTMLElement>(".content")!;
    content.style.overflowY = "auto";
    content.scrollTop = 850;
    root.querySelector<HTMLButtonElement>('[data-view="changes"]')!.click();
    expect(content.scrollTop).toBe(0);
    content.scrollTop = 125;
    root.querySelector<HTMLButtonElement>('[data-view="calendar"]')!.click();
    expect(content.scrollTop).toBe(850);
    root.querySelector<HTMLButtonElement>('[data-action="guide"]')!.click();
    content.scrollTop = 30;
    root.querySelector<HTMLElement>(".guide-dialog")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(content.scrollTop).toBe(850);
    root.remove();
  });

  it("smoothly returns to today after toggling past events", () => {
    const root = document.createElement("div");
    const scrolledElements: HTMLElement[] = [];
    const originalScrollIntoView = HTMLElement.prototype.scrollIntoView;
    const originalRequestAnimationFrame = window.requestAnimationFrame;
    const requestAnimationFrame = vi.fn((callback: FrameRequestCallback) => {
      callback(0);
      return 1;
    });
    HTMLElement.prototype.scrollIntoView = function scrollIntoView(): void { scrolledElements.push(this); };
    window.requestAnimationFrame = requestAnimationFrame;
    try {
      renderApp(root, {
        ...model,
        eventCount: 3,
        events: [
          { ...model.events[0], id: "old", start: "2019-01-01" },
          { ...model.events[0], id: "month-start", start: "2026-09-01" },
          { ...model.events[0], id: "future", start: "2026-10-01" },
        ],
        groups: [{ key: "игрушки", name: "Игрушки", eventCount: 3 }],
      }, vi.fn());

      root.querySelector<HTMLButtonElement>("[data-year-current]")?.click();
      root.querySelector<HTMLButtonElement>('[data-year="2019"]')?.click();
      expect(root.querySelector("[data-year-current]")?.textContent).toBe("2019");
      scrolledElements.length = 0;

      const showPast = root.querySelector<HTMLInputElement>('[data-filter="past"]');
      if (showPast) {
        showPast.checked = false;
        showPast.dispatchEvent(new Event("change", { bubbles: true }));
      }

      expect(requestAnimationFrame).toHaveBeenCalledOnce();
      expect(scrolledElements).toHaveLength(1);
      expect(scrolledElements[0]?.classList.contains("today-line")).toBe(true);
      expect(root.querySelector("[data-year-current]")?.textContent).toBe("2026");
    } finally {
      if (originalScrollIntoView) HTMLElement.prototype.scrollIntoView = originalScrollIntoView;
      else delete (HTMLElement.prototype as Partial<HTMLElement>).scrollIntoView;
      window.requestAnimationFrame = originalRequestAnimationFrame;
    }
  });

  it("preserves category filters and an open dialog across host updates", () => {
    const root = document.createElement("div");
    const mounted = mountApp(root, vi.fn());
    mounted.update(model);

    root.querySelector<HTMLButtonElement>('[data-category="retail"]')?.click();
    root.querySelector<HTMLButtonElement>('[data-action="help"]')?.click();
    root.querySelector<HTMLButtonElement>('[data-action="about"]')?.click();
    mounted.update({ ...model, status: { kind: "checking", message: "Проверяем обновления…" } });

    expect(root.querySelector<HTMLButtonElement>('[data-category="retail"]')?.getAttribute("aria-pressed")).toBe("false");
    expect(root.querySelector('[data-event-id="1"]')).toBeNull();
    expect(root.querySelector(".about-dialog")).not.toBeNull();
  });
  it("keeps the most recent error until dismissed regardless of earlier timers", () => {
    vi.useFakeTimers();
    try {
      const root = document.createElement("div");
      const mounted = mountApp(root, vi.fn());
      const toast = { kind: "success" as const, message: "Готово", action: null, batchId: null };
      mounted.update({ ...model, toast });
      mounted.update({ ...model, toast: { ...toast, kind: "error", message: "Первая" } });
      vi.advanceTimersByTime(3_500);
      mounted.update({ ...model, toast: { ...toast, kind: "error", message: "Вторая" } });
      vi.advanceTimersByTime(6_000);
      const current = root.querySelector<HTMLElement>(".toast")!;
      expect(current.hidden).toBe(false);
      expect(current.textContent).toContain("Вторая");
      current.querySelector("button")!.click();
      expect(current.hidden).toBe(true);
    } finally { vi.useRealTimers(); }
  });

  it("serializes file dialogs, confirms the filename and count, and never reports a cancelled save as successful", async () => {
    const root = document.createElement("div");
    const send = vi.fn().mockResolvedValueOnce({ ok: false, message: "Не удалось записать" })
      .mockResolvedValueOnce({ ok: true, message: "выборка.ics" })
      .mockResolvedValueOnce({ ok: true, message: null });
    renderApp(root, model, send);
    const save = root.querySelector<HTMLButtonElement>('[data-action="export-calendar"]')!;
    save.click();
    save.click();
    expect(send).toHaveBeenCalledTimes(1);
    await Promise.resolve();
    const result = root.querySelector<HTMLElement>(".export-result")!;
    expect(result.closest(".calendar-controls")).not.toBeNull();
    expect(result.querySelector("button")?.textContent).toBe("Повторить");
    expect(result.textContent).toContain("Не удалось записать");
    result.querySelector<HTMLButtonElement>("button")!.click();
    expect(result.textContent).not.toContain("Не удалось");
    await Promise.resolve();
    expect(result.textContent).toContain("выборка.ics");
    expect(result.textContent).toContain("2 события");
    root.querySelector<HTMLButtonElement>('[data-action="save-calendar-pdf"]')!.click();
    await Promise.resolve();
    expect(result.textContent).not.toContain("выборка.ics");
    expect(result.textContent).not.toContain("Сохранено");
    expect(save.disabled).toBe(false);
  });

  it("reports both copy failure and confirmed retry inside the active dialog", async () => {
    const root = document.createElement("div");
    const send = vi.fn().mockResolvedValueOnce({ ok: false, message: "Буфер занят" })
      .mockResolvedValueOnce({ ok: true, message: null });
    renderApp(root, model, send);
    root.querySelector<HTMLButtonElement>('[data-action="support"]')!.click();
    const button = root.querySelector<HTMLButtonElement>('[data-action="copy-support"]')!;
    button.click();
    await Promise.resolve();
    const dialog = root.querySelector(".support-dialog")!;
    expect(dialog.textContent).toContain("Буфер занят");
    button.click();
    await Promise.resolve();
    expect(dialog.textContent).not.toContain("Буфер занят");
    expect(dialog.textContent).toContain("Ссылка скопирована");
  });

  it("renders category controls as a color legend with non-color selected state", () => {
    const root = document.createElement("div");
    renderApp(root, model, vi.fn());

    const retail = root.querySelector<HTMLButtonElement>('[data-category="retail"]');
    expect(retail?.getAttribute("aria-pressed")).toBe("true");
    expect(retail?.querySelector<HTMLElement>(".legend-swatch")?.style.backgroundColor).toContain("--category-current-retail");
    expect(retail?.querySelector(".legend-check")?.textContent).toBe("✓");
  });

  it("skips long filters and keeps focus on a toggled item", () => {
    const root = document.createElement("div");
    document.body.append(root);
    const mounted = mountApp(root, vi.fn());
    mounted.update(model);
    root.querySelector<HTMLButtonElement>('[data-action="skip-to-search"]')!.click();
    expect(document.activeElement).toBe(root.querySelector('[data-filter="query"]'));
    root.querySelector<HTMLButtonElement>('[data-action="skip-to-filters"]')!.click();
    expect(document.activeElement).toBe(root.querySelector('[data-filter="group-query"]'));
    const category = root.querySelector<HTMLButtonElement>('[data-category="marking"]')!;
    category.focus();
    category.dispatchEvent(new KeyboardEvent("keydown", { key: " ", bubbles: true }));
    expect(document.activeElement).toBe(category);
    const group = root.querySelector<HTMLInputElement>('[data-group="обувь"]')!;
    group.focus();
    group.click();
    expect(document.activeElement).toBe(root.querySelector('[data-group="обувь"]'));
    mounted.update({ ...model, status: { kind: "checking", message: "Проверка" } });
    expect(document.activeElement).toBe(root.querySelector('[data-group="обувь"]'));
    root.remove();
  });

  it("supports keyboard category filtering and hides matching events", () => {
    const root = document.createElement("div");
    renderApp(root, model, vi.fn());
    const retail = root.querySelector<HTMLButtonElement>('[data-category="retail"]');

    retail?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));

    expect(root.querySelector<HTMLButtonElement>('[data-category="retail"]')?.getAttribute("aria-pressed")).toBe("false");
    expect(root.querySelector('[data-event-id="1"]')).toBeNull();
    expect(root.querySelector('[data-event-id="2"]')).not.toBeNull();
  });

  it("uses concise empty history copy", () => {
    const root = document.createElement("div");
    renderApp(root, model, vi.fn());
    root.querySelector<HTMLButtonElement>('[data-view="changes"]')?.click();

    expect(root.querySelector(".history-empty")?.textContent).toBe("Изменений пока нет");
    expect(root.textContent).not.toContain("Более старые записи");
    expect(root.querySelector<HTMLElement>(".sidebar")?.hidden).toBe(true);
    expect(root.querySelector(".layout")?.classList.contains("is-changes")).toBe(true);

    root.querySelector<HTMLButtonElement>('[data-view="calendar"]')?.click();
    expect(root.querySelector<HTMLElement>(".sidebar")?.hidden).toBe(false);
  });

  it("shows only unread history count and marks history seen when opened", () => {
    const root = document.createElement("div");
    const send = vi.fn();
    renderApp(root, {
      ...model,
      history: {
        unreadCount: 1,
        batches: [{
          id: "batch-1",
          checkedAt: "02.09.2026, 10:00",
          isUnread: true,
          counts: { moved: 0, added: 1, changed: 0, removed: 0, total: 1 },
          mineCount: 0,
          othersCount: 1,
          items: [{ kind: "added", title: "Игрушки", detail: "01.10.2026", stage: "Старт", changedFields: [], mine: false }],
        }],
      },
    }, send);

    expect(root.querySelector(".history-badge")?.textContent).toBe("1");
    const historyBatch = root.querySelector('[data-batch-id="batch-1"]');
    expect(historyBatch?.classList.contains("is-unread")).toBe(true);
    expect(historyBatch?.querySelectorAll(".change-count")).toHaveLength(0);
    expect(historyBatch?.textContent).toContain("Добавлены события");
    expect(historyBatch?.textContent).toContain("01.10.2026");
    expect(historyBatch?.textContent).toContain("Старт");
    historyBatch?.querySelector<HTMLButtonElement>("[data-copy-batch]")?.click();
    expect(send).toHaveBeenCalledWith({ type: "copyBatch", batchId: "batch-1" });
    root.querySelector<HTMLButtonElement>('[data-view="changes"]')?.click();
    expect(send).toHaveBeenCalledWith({ type: "markHistorySeen", batchIds: ["batch-1"] });
  });

  it("renders four change counts and no more than eight notice items", () => {
    const root = document.createElement("div");
    const send = vi.fn();
    const noticeModel: AppViewModel = {
      ...model,
      updateNotice: {
        batchId: "batch-1",
        counts: { moved: 2, added: 3, changed: 4, removed: 5, total: 14 },
        mineCount: 0,
        othersCount: 14,
        items: Array.from({ length: 12 }, (_, index) => ({ kind: "moved", title: `Событие ${index + 1}`, detail: "01.09.2026 → 01.10.2026", stage: "Старт", changedFields: [], mine: false })),
      },
    };

    renderApp(root, noticeModel, send);

    expect(root.querySelectorAll(".notice-count")).toHaveLength(4);
    expect(root.querySelectorAll(".notice-item")).toHaveLength(8);
    expect(root.querySelector(".notice-limit")?.textContent).toContain("8 из 14");
    expect(root.querySelector('[data-action="all-changes"]')).not.toBeNull();
    expect(root.querySelector('[data-action="close-notice"]')).not.toBeNull();
    root.querySelector<HTMLButtonElement>('[data-action="copy-notice"]')?.click();
    expect(send).toHaveBeenCalledWith({ type: "copyNotice", batchId: "batch-1" });
  });

  it("prioritizes my-group notification text and keeps the generic mode without selections", () => {
    const mine = { kind: "added" as const, title: "Игрушки", detail: "01.10.2026", stage: "Старт", changedFields: [], mine: true };
    const root = document.createElement("div");
    renderApp(root, {
      ...model,
      selectedGroups: ["игрушки"],
      hasSelectedGroups: true,
      updateNotice: { batchId: "mine", counts: { moved: 0, added: 3, changed: 0, removed: 0, total: 3 }, mineCount: 1, othersCount: 2, items: [mine] },
    }, vi.fn());

    expect(root.querySelector("#update-title")?.textContent).toBe("Календарь обновлён: 1 изменение по вашим группам, ещё 2 по остальным");

    const genericRoot = document.createElement("div");
    document.body.append(genericRoot);
    renderApp(genericRoot, {
      ...model,
      updateNotice: { batchId: "all", counts: { moved: 0, added: 1, changed: 0, removed: 0, total: 1 }, mineCount: 0, othersCount: 1, items: [{ ...mine, mine: false }] },
    }, vi.fn());
    expect(genericRoot.querySelector("#update-title")?.textContent).toBe("Календарь обновлён");
    expect(genericRoot.querySelectorAll(".notice-count")).toHaveLength(1);
    expect(genericRoot.querySelector(".update-dialog")?.textContent).not.toContain("ещё 0");
    const title = genericRoot.querySelector<HTMLElement>("#update-title")!;
    expect(document.activeElement).toBe(title);
    title.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", shiftKey: true, bubbles: true }));
    expect(document.activeElement).toBe(genericRoot.querySelector('[data-action="close-notice"]'));
    genericRoot.remove();
  });

  it("opens all changes from a non-blocking other-groups toast", () => {
    const root = document.createElement("div");
    const send = vi.fn();
    const batch = {
      id: "others",
      checkedAt: "02.09.2026, 10:00",
      isUnread: false,
      counts: { moved: 0, added: 1, changed: 0, removed: 0, total: 1 },
      mineCount: 0,
      othersCount: 1,
      items: [{ kind: "added" as const, title: "Обувь", detail: "01.10.2026", stage: "Старт", changedFields: [], mine: false }],
    };
    renderApp(root, {
      ...model,
      selectedGroups: ["игрушки"],
      hasSelectedGroups: true,
      history: { unreadCount: 0, batches: [batch] },
      toast: { kind: "success", message: "Обновлено: 1 изменение по другим группам", action: "openChanges", batchId: batch.id },
    }, send);

    expect(root.querySelector(".update-dialog")).toBeNull();
    root.querySelector<HTMLButtonElement>(".toast-action")?.click();
    expect(root.querySelector<HTMLElement>(".changes-view")?.hidden).toBe(false);
    expect(send).toHaveBeenCalledWith({ type: "openChanges", batchId: "others" });
  });

  it("limits both copied items and read receipts to the active history scope", () => {
    const root = document.createElement("div");
    const send = vi.fn();
    const mine = { kind: "changed" as const, title: "Игрушки", detail: "01.10.2026", stage: "Старт",
      changedFields: [{ field: "description" as const, previous: "Было", current: "Стало" }], mine: true, groupKey: "игрушки" };
    const other = { ...mine, title: "Обувь", mine: false, groupKey: "обувь" };
    const mixed = { id: "both", checkedAt: "02.09.2026, 10:00", isUnread: true,
      counts: { moved: 0, added: 0, changed: 2, removed: 0, total: 2 }, mineCount: 1, othersCount: 1, items: [mine, other] };
    // A group with the same name was added again after this check.
    const hidden = { ...mixed, id: "others", mineCount: 0, items: [{ ...other, groupKey: "игрушки" }], counts: { ...mixed.counts, changed: 1, total: 1 } };
    const loaded = { ...model, selectedGroups: ["игрушки"], hasSelectedGroups: true,
      history: { unreadCount: 2, batches: [mixed, hidden] } };
    const mounted = mountApp(root, send);
    mounted.update(loaded);
    root.querySelector<HTMLButtonElement>('[data-view="changes"]')!.click();
    expect(send).toHaveBeenLastCalledWith({ type: "markHistorySeen", batchIds: ["both"] });
    const copy = root.querySelectorAll<HTMLButtonElement>("[data-copy-batch]");
    expect(Array.from(copy, item => item.textContent)).toEqual(["Копировать мои · 1", "Всю проверку · 2"]);
    copy[0]!.click();
    expect(send).toHaveBeenLastCalledWith({ type: "copyBatch", batchId: "both", mineOnly: true });
    copy[1]!.click();
    expect(send).toHaveBeenLastCalledWith({ type: "copyBatch", batchId: "both" });
    root.querySelector<HTMLButtonElement>(".diff-toggle")!.click();
    mounted.update({ ...loaded, history: { unreadCount: 1, batches: [{ ...mixed, isUnread: false }, hidden] } });
    expect(root.querySelector(".diff-toggle")?.getAttribute("aria-expanded")).toBe("true");
    root.querySelector<HTMLButtonElement>('[data-history-mode="all"]')!.click();
    expect(send).toHaveBeenLastCalledWith({ type: "markHistorySeen", batchIds: ["others"] });
    mounted.update({ ...loaded, updateNotice: { ...mixed, batchId: mixed.id } });
    root.querySelector<HTMLButtonElement>('[data-history-mode="mine"]')!.click();
    root.querySelector<HTMLButtonElement>('[data-action="all-changes"]')!.click();
    expect(root.querySelector('[data-history-mode="all"]')?.getAttribute("aria-pressed")).toBe("true");
    expect(root.querySelectorAll('[data-batch-id="both"] .change-row')).toHaveLength(2);
  });

  it("defaults history to my groups and reveals others with the global switch", () => {
    const root = document.createElement("div");
    const mine = { kind: "added" as const, title: "Игрушки", detail: "01.10.2026", stage: "Старт", changedFields: [], mine: true };
    const other = { kind: "added" as const, title: "Обувь", detail: "02.10.2026", stage: "Старт", changedFields: [], mine: false };
    renderApp(root, {
      ...model,
      selectedGroups: ["игрушки"],
      hasSelectedGroups: true,
      history: { unreadCount: 0, batches: [{
        id: "mixed",
        checkedAt: "02.09.2026, 10:00",
        isUnread: false,
        counts: { moved: 0, added: 2, changed: 0, removed: 0, total: 2 },
        mineCount: 1,
        othersCount: 1,
        items: [mine, other],
      }] },
    }, vi.fn());
    root.querySelector<HTMLButtonElement>('[data-view="changes"]')?.click();

    expect(root.querySelector('[data-history-mode="mine"]')?.getAttribute("aria-pressed")).toBe("true");
    expect(root.querySelectorAll(".history-batch .change-row")).toHaveLength(1);
    expect(root.querySelector(".history-batch")?.textContent).toContain("Игрушки");
    expect(root.querySelector(".history-batch")?.textContent).not.toContain("Обувь");
    expect(root.querySelector(".other-changes")).toBeNull();

    root.querySelector<HTMLButtonElement>('[data-history-mode="all"]')?.click();
    expect(root.querySelector('[data-history-mode="all"]')?.getAttribute("aria-pressed")).toBe("true");
    expect(root.querySelectorAll(".history-batch .change-row")).toHaveLength(2);
  });

  it("shows all change kinds directly below dates without comparison controls or count tiles", () => {
    const root = document.createElement("div");
    const added = { kind: "added" as const, title: "Игрушки — Продажа", detail: "01.10.2026", stage: "Передача через кассу", changedFields: [], mine: true, groupKey: "игрушки" };
    const removed = { ...added, kind: "removed" as const, title: "Обувь — Запрет", mine: false, groupKey: "обувь" };
    const counts = { moved: 0, added: 1, changed: 0, removed: 1, total: 2 };
    renderApp(root, {
      ...model,
      archives: [{ id: "bundled", retrievedAt: "01.07.2026, 00:00" }],
      comparison: { baseRetrievedAt: "01.08.2026, 10:00", counts, mineCount: 1, othersCount: 1, items: [added, removed] },
      history: { unreadCount: 0, batches: [
        { id: "latest", checkedAt: "02.09.2026, 10:00", isUnread: false, counts, mineCount: 1, othersCount: 1, items: [added, removed] },
        { id: "older", checkedAt: "01.09.2026, 10:00", isUnread: false, counts, mineCount: 1, othersCount: 0, items: [added] },
      ] },
    }, vi.fn());
    const history = root.querySelector(".history-list")!;
    expect(Array.from(history.querySelectorAll("h3"), h => h.textContent)).toEqual(["02.09.2026, 10:00", "01.09.2026, 10:00"]);
    expect(history.querySelectorAll(".change-row")).toHaveLength(3);
    expect(history.textContent).toContain("Добавлены события");
    expect(history.textContent).toContain("Удалены события");
    expect(history.textContent).toContain("Передача через кассу");
    expect(root.querySelector(".archive-compare, .comparison-result, .history-count, [data-change-kind]")).toBeNull();
  });

  it("groups changes under one heading per kind and omits empty sections after filtering", () => {
    const root = document.createElement("div");
    const rename = { kind: "groupRenamed" as const, title: "Переименована товарная группа", detail: "Игрушки → Игры и игрушки", stage: "", changedFields: [], mine: true, groupKey: "игрушки" };
    const otherRename = { ...rename, detail: "Обувь → Обувная продукция", groupKey: "обувь", mine: false };
    const added = { ...otherRename, kind: "added" as const, title: "Обувь — Продажа", detail: "01.12.2026", stage: "Передача через кассу" };
    const removed = { ...otherRename, kind: "groupRemoved" as const, title: "Удалена товарная группа", detail: "Обувь" };
    renderApp(root, { ...model, hasSelectedGroups: true, selectedGroups: ["игрушки"], history: { unreadCount: 0, batches: [{
      id: "grouped", checkedAt: "07.10.2026, 12:15", isUnread: false,
      counts: { moved: 0, added: 1, changed: 0, removed: 0, total: 4, groupsRenamed: 2, groupsRemoved: 1 }, mineCount: 1, othersCount: 3,
      items: [rename, added, otherRename, removed],
    }] } }, vi.fn());
    expect(Array.from(root.querySelectorAll(".history-kind h4"), h => h.textContent)).toEqual(["Переименованы товарные группы"]);
    expect(root.querySelectorAll(".history-kind li")).toHaveLength(1);
    root.querySelector<HTMLButtonElement>('[data-history-mode="all"]')!.click();
    expect(Array.from(root.querySelectorAll(".history-kind h4"), h => h.textContent)).toEqual([
      "Добавлены события", "Переименованы товарные группы", "Удалены товарные группы",
    ]);
    const renames = root.querySelector('[data-history-kind="groupRenamed"]')!;
    expect(renames.querySelectorAll("li")).toHaveLength(2);
    expect(renames.textContent).toContain(rename.detail);
    expect(renames.textContent).toContain(otherRename.detail);
    expect(renames.textContent).not.toContain("Переименована товарная группа");
    expect(root.querySelector('[data-history-kind="groupRemoved"] li')?.textContent).toBe("Обувь");
    expect(root.querySelector('[data-history-kind="added"] li')?.textContent).toContain("Передача через кассу");
    expect(root.querySelectorAll(".history-kind[hidden], .history-kind details, .history-kind .change-marker")).toHaveLength(0);
  });

  it("hides dates without my changes and reveals a hidden batch when opened from a notification", () => {
    const root = document.createElement("div");
    const mounted = mountApp(root, vi.fn());
    mounted.update({ ...model, hasSelectedGroups: true, selectedGroups: ["игрушки"], history: { unreadCount: 1, batches: [{
      id: "other-only", checkedAt: "02.09.2026, 10:00", isUnread: true,
      counts: { moved: 0, added: 1, changed: 0, removed: 0, total: 1 }, mineCount: 0, othersCount: 1,
      items: [{ kind: "added", title: "Обувь", detail: "01.10.2026", stage: "Старт", changedFields: [], mine: false, groupKey: "обувь" }],
    }] } });
    expect(root.querySelectorAll(".history-batch")).toHaveLength(0);
    expect(root.querySelector(".history-empty")?.textContent).toBe("По вашим группам изменений пока нет");
    mounted.openChanges("other-only");
    expect(root.querySelector('[data-history-mode="all"]')?.getAttribute("aria-pressed")).toBe("true");
    expect(root.querySelector('[data-batch-id="other-only"]')?.classList.contains("is-highlighted")).toBe(true);
  });

  it("opens and highlights the matching history batch from an update notice", () => {
    const root = document.createElement("div");
    const send = vi.fn();
    const batch = {
      id: "batch-1",
      checkedAt: "02.09.2026, 10:00",
      isUnread: true,
      counts: { moved: 0, added: 1, changed: 0, removed: 0, total: 1 },
      mineCount: 0,
      othersCount: 1,
      items: [{ kind: "added" as const, title: "Игрушки", detail: "01.10.2026", stage: "Старт", changedFields: [], mine: false }],
    };
    const relatedBatch = {
      ...batch,
      id: "batch-2",
      checkedAt: "02.09.2026, 11:00",
    };
    renderApp(root, {
      ...model,
      history: { unreadCount: 2, batches: [batch, relatedBatch] },
      updateNotice: {
        batchId: batch.id,
        relatedBatchIds: [batch.id, relatedBatch.id],
        counts: batch.counts,
        mineCount: batch.mineCount,
        othersCount: batch.othersCount,
        items: batch.items,
      },
    }, send);

    Object.defineProperty(root.querySelector(".section-heading"), "offsetHeight", { value: 52 });
    root.querySelector<HTMLButtonElement>('[data-action="all-changes"]')?.click();

    expect(root.querySelector<HTMLElement>('[data-batch-id="batch-1"]')?.style.getPropertyValue("--section-height")).toBe("52px");
    expect(root.querySelector('[data-batch-id="batch-1"]')?.classList.contains("is-highlighted")).toBe(true);
    expect(root.querySelector('[data-batch-id="batch-2"]')?.classList.contains("is-highlighted")).toBe(true);
    expect(send).toHaveBeenCalledWith({ type: "markHistorySeen", batchIds: ["batch-1", "batch-2"] });
    expect(send).toHaveBeenCalledWith({ type: "openChanges", batchId: "batch-1" });
  });

  it("opens support from the help menu and sends only the configured support commands", () => {
    const root = document.createElement("div");
    const send = vi.fn();
    renderApp(root, model, send);

    root.querySelector<HTMLButtonElement>('[data-action="help"]')?.click();
    root.querySelector<HTMLButtonElement>('[data-action="support"]')?.click();

    const dialog = root.querySelector<HTMLElement>(".support-dialog");
    expect(dialog?.textContent).toContain("Поддержать разработку");
    expect(dialog?.textContent).toContain(model.about.supportUrl);
    expect(dialog?.querySelector<HTMLImageElement>(".support-qr")?.getAttribute("src")).toBe("/support-cloudtips-qr.png");

    dialog?.querySelector<HTMLButtonElement>('[data-action="open-support"]')?.click();
    dialog?.querySelector<HTMLButtonElement>('[data-action="copy-support"]')?.click();

    expect(send).toHaveBeenNthCalledWith(1, { type: "openExternal", url: model.about.supportUrl });
    expect(send).toHaveBeenNthCalledWith(2, { type: "copySupportUrl" });
  });

  it("does not interrupt the tenth launch with a support request", () => {
    vi.useFakeTimers();
    try {
      localStorage.setItem(SUPPORT_PROMPT_STORAGE_KEY, JSON.stringify({
        firstSeen: "2026-08-19",
        launchCount: 9,
        lastShown: null,
        disabled: false,
      }));
      const root = document.createElement("div");
      const send = vi.fn();

      renderApp(root, model, send);
      expect(root.querySelector(".support-prompt")).toBeNull();

      vi.advanceTimersByTime(30_000);

      expect(root.querySelector(".support-prompt")).toBeNull();
      expect(send).not.toHaveBeenCalled();
      expect(JSON.parse(localStorage.getItem(SUPPORT_PROMPT_STORAGE_KEY)!).launchCount).toBe(9);
    } finally { vi.useRealTimers(); }
  });

  it("shows the concise interface guide once after profile setup and remembers dismissal", () => {
    localStorage.removeItem(GUIDE_STORAGE_KEY);
    const root = document.createElement("div");
    const send = vi.fn();
    renderApp(root, model, send);

    expect(root.querySelector(".guide-dialog")?.textContent).toContain("Лента событий");
    expect(root.querySelector(".guide-progress")?.textContent).toBe("1 из 4");
    expect(root.querySelector(".guide-highlight")?.getAttribute("data-guide-target")).toBe("feed");

    root.querySelector<HTMLButtonElement>('[data-action="guide-next"]')?.click();
    expect(root.querySelector(".guide-dialog")?.textContent).toContain("Фильтры");
    expect(root.querySelector(".guide-highlight")?.getAttribute("data-guide-target")).toBe("filters");

    root.querySelector<HTMLButtonElement>('[data-action="guide-next"]')?.click();
    expect(root.querySelector(".guide-dialog")?.textContent).toContain("История изменений");
    expect(root.querySelector(".guide-highlight")?.getAttribute("data-guide-target")).toBe("changes");

    root.querySelector<HTMLButtonElement>('[data-action="guide-next"]')?.click();
    expect(root.querySelector(".guide-dialog")?.textContent).toContain("Настройки и справка");
    expect(root.querySelector(".guide-highlight")?.getAttribute("data-guide-target")).toBe("settings");
    expect(root.querySelector<HTMLButtonElement>('[data-action="guide-next"]')?.textContent).toBe("Готово");

    root.querySelector<HTMLButtonElement>('[data-action="guide-next"]')?.click();
    expect(root.querySelector(".guide-dialog")).toBeNull();
    expect(localStorage.getItem(GUIDE_STORAGE_KEY)).toBe("done");
    expect(send).not.toHaveBeenCalled();
  });

  it("shows the current interface guide when only the legacy guide was completed", () => {
    localStorage.clear();
    localStorage.setItem("marking-calendar.guide.v1", "done");
    const root = document.createElement("div");

    renderApp(root, model, vi.fn());

    expect(root.querySelector(".guide-dialog")?.textContent).toContain("Лента событий");
  });

  it("waits for the initial profile setup before opening the interface guide", () => {
    localStorage.removeItem(GUIDE_STORAGE_KEY);
    const root = document.createElement("div");
    const mounted = mountApp(root, vi.fn());

    mounted.update({ ...model, profile: { ...model.profile, onboardingCompleted: false } });
    expect(root.querySelector(".profile-dialog")).not.toBeNull();
    expect(root.querySelector(".guide-dialog")).toBeNull();

    root.querySelector<HTMLButtonElement>('[data-action="profile-skip"]')?.click();
    mounted.update(model);

    expect(root.querySelector(".guide-dialog")?.textContent).toContain("Лента событий");
  });

  it("reopens the interface guide from Help without changing application state", () => {
    const root = document.createElement("div");
    const send = vi.fn();
    renderApp(root, model, send);

    expect(root.querySelector(".guide-dialog")).toBeNull();
    root.querySelector<HTMLButtonElement>('[data-action="help"]')?.click();
    root.querySelector<HTMLButtonElement>('[data-action="guide"]')?.click();

    expect(root.querySelector(".guide-dialog")?.textContent).toContain("Лента событий");
    expect(send).not.toHaveBeenCalled();
  });

  it("closes a dialog with Escape and restores focus to its opener", () => {
    const root = document.createElement("div");
    document.body.append(root);
    renderApp(root, model, vi.fn());
    const help = root.querySelector<HTMLButtonElement>('[data-action="help"]');

    help?.click();
    root.querySelector<HTMLButtonElement>('[data-action="about"]')?.click();
    expect(root.querySelector(".about-dialog")).not.toBeNull();

    root.querySelector<HTMLElement>(".about-dialog")?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));

    expect(root.querySelector(".about-dialog")).toBeNull();
    expect(document.activeElement).toBe(help);
    root.remove();
  });

  it("returns to the same event action after a background refresh", () => {
    const root = document.createElement("div");
    document.body.append(root);
    const mounted = mountApp(root, vi.fn());
    mounted.update(model);
    root.querySelectorAll<HTMLButtonElement>(".card-details")[1]!.click();
    mounted.update({ ...model, status: { kind: "checking", message: "Проверка" } });
    root.querySelector<HTMLButtonElement>(".drawer-close")!.click();
    expect(document.activeElement).toBe(root.querySelectorAll(".card-details")[1]);
    root.remove();
  });

  it("traps focus inside a dialog and closes it from the backdrop", () => {
    const root = document.createElement("div");
    document.body.append(root);
    renderApp(root, model, vi.fn());
    const help = root.querySelector<HTMLButtonElement>('[data-action="help"]');
    help?.click();
    root.querySelector<HTMLButtonElement>('[data-action="support"]')?.click();
    const layer = root.querySelector<HTMLElement>(".modal-layer");
    const buttons = Array.from(root.querySelectorAll<HTMLButtonElement>(".support-dialog button"));
    const first = buttons[0];
    const last = buttons.at(-1);

    last?.focus();
    last?.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true }));
    expect(document.activeElement).toBe(first);
    first?.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", shiftKey: true, bubbles: true }));
    expect(document.activeElement).toBe(last);

    layer?.click();
    expect(root.querySelector(".support-dialog")).toBeNull();
    expect(document.activeElement).toBe(help);
    root.remove();
  });

  it("supports arrow navigation and dismisses the help menu with Escape or an outside click", () => {
    const root = document.createElement("div");
    document.body.append(root);
    renderApp(root, model, vi.fn());
    const help = root.querySelector<HTMLButtonElement>('[data-action="help"]');
    const menu = root.querySelector<HTMLElement>(".help-menu");
    const items = Array.from(root.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'));

    expect(help?.getAttribute("aria-controls")).toBe(menu?.id);
    help?.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    expect(menu?.hidden).toBe(false);
    expect(document.activeElement).toBe(items[0]);
    items[0]?.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    expect(document.activeElement).toBe(items[1]);
    items[1]?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(menu?.hidden).toBe(true);
    expect(document.activeElement).toBe(help);

    help?.click();
    root.querySelector<HTMLButtonElement>('[data-action="refresh"]')?.click();
    expect(menu?.hidden).toBe(true);
    expect(help?.getAttribute("aria-expanded")).toBe("false");
    root.remove();
  });

  it("shows product ownership and independent-project notice in About", () => {
    const root = document.createElement("div");
    const send = vi.fn();
    renderApp(root, model, send);

    root.querySelector<HTMLButtonElement>('[data-action="help"]')?.click();
    root.querySelector<HTMLButtonElement>('[data-action="about"]')?.click();

    const dialog = root.querySelector<HTMLElement>(".about-dialog");
    expect(dialog?.textContent).toContain(`${model.about.name} ${model.about.version}`);
    expect(dialog?.querySelectorAll("dt")[0]?.textContent).toBe("Разработчик:");
    expect(dialog?.querySelectorAll("dd")[0]?.textContent).toBe(model.about.developer);
    expect(dialog?.querySelectorAll("dt")[1]?.textContent).toBe("Владелец и издатель:");
    expect(dialog?.querySelectorAll("dd")[1]?.textContent).toBe(model.about.publisher);
    expect(dialog?.textContent).toContain(model.about.disclaimer);

    const publicHistory = dialog?.querySelector<HTMLInputElement>('[data-action="public-history"]');
    expect(publicHistory?.checked).toBe(true);
    if (publicHistory) {
      publicHistory.checked = false;
      publicHistory.dispatchEvent(new Event("change", { bubbles: true }));
    }
    const notifications = dialog?.querySelector<HTMLInputElement>('[data-action="change-notifications"]');
    expect(notifications?.checked).toBe(true);
    if (notifications) {
      notifications.checked = false;
      notifications.dispatchEvent(new Event("change", { bubbles: true }));
    }

    dialog?.querySelector<HTMLButtonElement>('[data-action="open-repository"]')?.click();
    dialog?.querySelector<HTMLButtonElement>('[data-action="open-public-history"]')?.click();
    dialog?.querySelector<HTMLButtonElement>('[data-action="open-logs"]')?.click();
    expect(send).toHaveBeenCalledWith({ type: "openExternal", url: model.about.repositoryUrl });
    expect(send).toHaveBeenCalledWith({ type: "openExternal", url: model.about.historyUrl });
    expect(send).toHaveBeenCalledWith({ type: "openLogs" });
    expect(send).toHaveBeenCalledWith({ type: "setPublicHistory", enabled: false });
    expect(send).toHaveBeenCalledWith({ type: "setChangeNotifications", enabled: false });
  });

  it("offers an explicit restart only after an application update is ready", () => {
    const root = document.createElement("div");
    const send = vi.fn();
    renderApp(root, {
      ...model,
      appUpdate: { kind: "ready", message: "Обновление готово к установке", progress: 100, version: "0.2.0", canRestart: true },
    }, send);

    root.querySelector<HTMLButtonElement>('[data-action="help"]')?.click();
    root.querySelector<HTMLButtonElement>('[data-action="about"]')?.click();

    const dialog = root.querySelector<HTMLElement>(".about-dialog");
    expect(dialog?.querySelector(".app-update-status")?.textContent).toContain("Обновление готово к установке");
    expect(root.querySelectorAll('[data-action="restart-update"]')).toHaveLength(1);
    expect(root.querySelector<HTMLElement>(".app-update-prompt")?.hidden).toBe(true);
    expect(dialog?.querySelector('[data-action="update-later"]')).not.toBeNull();
    dialog?.querySelector<HTMLButtonElement>('[data-action="restart-update"]')?.click();
    expect(send).toHaveBeenCalledWith({ type: "restartForUpdate" });
  });

  it("announces a downloaded application update in the main window", () => {
    const root = document.createElement("div");
    const send = vi.fn();
    renderApp(root, {
      ...model,
      appUpdate: { kind: "ready", message: "Обновление готово к установке", progress: 100, version: "0.2.0", canRestart: true },
    }, send);

    const prompt = root.querySelector<HTMLElement>(".app-update-prompt");
    expect(prompt?.hidden).toBe(false);
    expect(prompt?.textContent).toContain("Обновление 0.2.0 загружено");
    expect(prompt?.textContent).toContain("Перезапустите приложение, чтобы установить его");

    const restart = prompt!.querySelector<HTMLButtonElement>('[data-action="restart-update"]')!;
    restart.click();
    restart.click();
    expect(send).toHaveBeenCalledExactlyOnceWith({ type: "restartForUpdate" });
  });

  it("keeps a postponed application update hidden for the current session", () => {
    const root = document.createElement("div");
    const mounted = mountApp(root, vi.fn());
    const ready = {
      ...model,
      appUpdate: { kind: "ready", message: "Обновление готово к установке", progress: 100, version: "0.2.0", canRestart: true } as const,
    };
    mounted.update(ready);
    const later = root.querySelector<HTMLButtonElement>('[data-action="update-later"]')!;
    mounted.update({ ...ready, status: { kind: "checking", message: "Проверка" } });
    expect(root.querySelector('[data-action="update-later"]')).toBe(later);
    later.click();
    expect(root.querySelector<HTMLElement>(".app-update-prompt")?.hidden).toBe(true);

    mounted.update(ready);
    expect(root.querySelector<HTMLElement>(".app-update-prompt")?.hidden).toBe(true);
  });
});
