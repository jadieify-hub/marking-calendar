import { afterEach, describe, expect, it, vi } from "vitest";
import { connectBridge } from "./bridge";
import type { AppViewModel, UiCommand } from "./contracts";
import { developmentFixture } from "./development-fixture";
import { mountApp } from "./render";

const validModel: AppViewModel = {
  updatedAt: "02.09.2026, 10:00",
  eventCount: 0,
  today: "2026-09-02",
  groups: [],
  groupSuggestions: [],
  profile: { roles: [], sectors: [], selectedRoles: [], selectedSectors: [], manualGroups: {}, roleCategories: [], onboardingCompleted: true },
  selectedGroups: [],
  hasSelectedGroups: false,
  theme: "auto",
  categories: [],
  events: [],
  archives: [],
  comparison: null,
  history: { unreadCount: 0, batches: [] },
  status: { kind: "ready", message: "Данные актуальны" },
  toast: null,
  updateNotice: null,
  appUpdate: { kind: "current", message: "Установлена последняя версия", progress: null, version: null, canRestart: false },
  about: { name: "Календарь маркировки", version: "0.1.5", developer: "Руслан Керусов", publisher: "KRS", repositoryUrl: "https://github.com/jadieify-hub/marking-calendar", historyUrl: "https://github.com/jadieify-hub/marking-calendar/blob/data/CHANGELOG.md", supportUrl: "https://pay.cloudtips.ru/p/53698013", disclaimer: "Независимый проект", publicHistoryEnabled: true, changeNotificationsEnabled: true },
};

describe("connectBridge", () => {
  it.each(["groupAdded", "groupRemoved", "groupRenamed"] as const)("renders host state containing %s instead of leaving an empty shell", (kind) => {
    let listener: ((event: { data: unknown }) => void) | undefined;
    Object.defineProperty(window, "chrome", { configurable: true, value: { webview: {
      postMessage: vi.fn(),
      addEventListener: (_: "message", handler: (event: { data: unknown }) => void) => { listener = handler; },
    } } });
    const root = document.createElement("div");
    const mounted = mountApp(root, vi.fn());
    const receive = vi.fn((model: AppViewModel) => mounted.update(model));
    connectBridge(receive);
    const summary = {
      kind, title: "Изменена товарная группа",
      detail: "Косметика, бытовая химия и товары личной гигиены → Косметика, бытовая химия, бритвы и санитарно-хозяйственные товары",
      stage: "", changedFields: [], mine: false, groupKey: "косметика", previousGroupKey: "старое название",
    };
    const counts = { moved: 0, added: 0, changed: 0, removed: 0, total: 1, groupsAdded: 0, groupsRemoved: 0, groupsRenamed: 1 };
    const change = { counts, mineCount: 0, othersCount: 1, items: [summary] };
    const model = {
      ...developmentFixture,
      history: { unreadCount: 1, batches: [{ ...change, id: "rename", checkedAt: "23.09.2026, 13:25", isUnread: true }] },
      comparison: { ...change, baseRetrievedAt: "21.09.2026, 10:06" },
      updateNotice: { ...change, batchId: "rename" },
    };
    listener?.({ data: JSON.parse(JSON.stringify({ type: "state", model })) });

    expect(receive).toHaveBeenCalledOnce();
    expect(root.querySelectorAll(".group-list input")).toHaveLength(model.groups.length);
    expect(root.querySelector(".category-list")?.textContent).toContain("Розничная продажа");
    expect(root.querySelector(".status")?.textContent).toContain(model.status.message);
    expect(root.querySelector(".history-list")?.textContent).toContain(summary.detail);
  });

  afterEach(() => {
    Reflect.deleteProperty(window, "chrome");
  });

  it("sends ready and routes host state only after shape validation", () => {
    const postMessage = vi.fn();
    let listener: ((event: { data: unknown }) => void) | undefined;
    Object.defineProperty(window, "chrome", { configurable: true, value: { webview: {
      postMessage,
      addEventListener: (_: "message", handler: (event: { data: unknown }) => void) => { listener = handler; },
    } } });
    const receive = vi.fn();
    const openChanges = vi.fn();

    const bridge = connectBridge(receive, undefined, openChanges);
    listener?.({ data: { type: "state", model: validModel } });
    listener?.({ data: { type: "state", model: { events: "not-an-array" } } });
    listener?.({ data: { type: "state", model: { ...validModel, status: { ...validModel.status, checkedAt: 42 } } } });
    listener?.({ data: { type: "state", model: { ...validModel, selectionRevision: -1 } } });
    listener?.({ data: { type: "state", model: { ...validModel, selectionRevision: "1" } } });
    listener?.({ data: { type: "openChanges", batchId: "batch-1" } });
    listener?.({ data: { type: "openChanges", batchId: "" } });
    bridge.send({ type: "refresh" });
    bridge.send({ type: "exportCalendar", eventIds: ["one", "two"] });
    bridge.send({ type: "exportCalendar", eventIds: [""] } as UiCommand);
    bridge.send({ type: "printCalendar" });
    bridge.send({ type: "saveCalendarPdf" });

    expect(postMessage).toHaveBeenNthCalledWith(1, { type: "ready" });
    expect(postMessage).toHaveBeenNthCalledWith(2, { type: "refresh" });
    expect(postMessage).toHaveBeenNthCalledWith(3, { type: "exportCalendar", eventIds: ["one", "two"], requestId: 1 });
    expect(postMessage).toHaveBeenNthCalledWith(4, { type: "printCalendar", requestId: 2 });
    expect(postMessage).toHaveBeenNthCalledWith(5, { type: "saveCalendarPdf", requestId: 3 });
    expect(postMessage).toHaveBeenCalledTimes(5);
    expect(receive).toHaveBeenCalledOnce();
    expect(receive).toHaveBeenCalledWith(validModel);
    expect(openChanges).toHaveBeenCalledOnce();
    expect(openChanges).toHaveBeenCalledWith("batch-1");
  });

  it("pairs replies with the right pending operation even when they arrive in reverse order", async () => {
    const postMessage = vi.fn();
    let listener: ((event: { data: unknown }) => void) | undefined;
    Object.defineProperty(window, "chrome", { configurable: true, value: { webview: {
      postMessage,
      addEventListener: (_: "message", handler: (event: { data: unknown }) => void) => { listener = handler; },
    } } });
    const bridge = connectBridge(vi.fn());
    const first = bridge.send({ type: "setGroups", groups: ["обувь"], selectionRevision: 1 });
    const second = bridge.send({ type: "setTheme", theme: "dark" });
    const requestId = postMessage.mock.calls[1]![0].requestId;
    expect(requestId).toBeGreaterThan(0);
    listener?.({ data: { type: "commandResult", requestId: requestId + 1, ok: true, message: null } });
    listener?.({ data: { type: "commandResult", requestId, ok: false, message: "Ошибка записи" } });
    expect(await first).toMatchObject({ ok: false, message: "Ошибка записи" });
    expect(await second).toMatchObject({ ok: true });
  });

  it("uses an explicit development fixture when WebView2 is absent", async () => {
    const receive = vi.fn();

    connectBridge(receive, validModel);
    await Promise.resolve();

    expect(receive).toHaveBeenCalledWith(validModel);
  });

  it("rejects change summaries without the before-and-after field contract", () => {
    let listener: ((event: { data: unknown }) => void) | undefined;
    Object.defineProperty(window, "chrome", { configurable: true, value: { webview: {
      postMessage: vi.fn(),
      addEventListener: (_: "message", handler: (event: { data: unknown }) => void) => { listener = handler; },
    } } });
    const receive = vi.fn();
    connectBridge(receive);
    const invalidModel = {
      ...validModel,
      history: { unreadCount: 1, batches: [{
        id: "batch",
        checkedAt: "02.09.2026, 10:00",
        isUnread: true,
        counts: { moved: 0, added: 0, changed: 1, removed: 0, total: 1 },
        items: [{ kind: "changed", title: "Игрушки", detail: "изменено", stage: "Старт" }],
      }] },
    };

    listener?.({ data: { type: "state", model: invalidModel } });

    expect(receive).not.toHaveBeenCalled();
  });
});
