"use strict";

const attentionFilters = document.querySelector(".attention-filters");
if (attentionFilters) {
  const site = attentionFilters.querySelector('[name="site"]');
  const board = attentionFilters.querySelector('[name="board"]');
  if (site && board) site.addEventListener("change", () => { board.value = ""; });
}

const grid = document.querySelector("#detail-grid");
const menu = document.querySelector("#column-menu");

if (grid && menu) {
  const page = new URL(grid.dataset.url, location.origin);
  const filters = JSON.parse(page.searchParams.get("columns") || "{}");
  const search = menu.querySelector("#column-search");
  const items = menu.querySelector(".column-options");
  let column;
  let trigger;
  let candidates = [];
  let checked = new Set();

  function renderOptions() {
    const term = search.value.trim().toLocaleLowerCase();
    const visible = candidates.filter(([, label]) => label.toLocaleLowerCase().includes(term));
    items.replaceChildren();
    for (const [id, text, count] of visible) {
      const label = document.createElement("label");
      const input = document.createElement("input");
      input.type = "checkbox";
      input.value = id;
      input.checked = checked.has(id);
      input.addEventListener("change", () => {
        if (input.checked) checked.add(id);
        else checked.delete(id);
      });
      const name = document.createElement("span");
      name.textContent = text;
      name.title = text;
      const total = document.createElement("small");
      total.textContent = count;
      label.append(input, name, total);
      items.append(label);
    }
    if (!visible.length) items.textContent = "没有匹配的值";
  }

  function navigateColumn(selection) {
    if (selection === null) delete filters[column];
    else filters[column] = selection;
    if (Object.keys(filters).length) page.searchParams.set("columns", JSON.stringify(filters));
    else page.searchParams.delete("columns");
    location.assign(page);
  }

  grid.addEventListener("click", (event) => {
    const button = event.target.closest("button[data-column]");
    if (!button) return;
    trigger = button;
    column = button.dataset.column;
    candidates = JSON.parse(button.dataset.options);
    checked = new Set(filters[column] ?? candidates.map(([id]) => id));
    search.value = "";
    menu.querySelector("#column-menu-title").textContent = button.dataset.title;
    const sort = page.searchParams.get("sort");
    menu.querySelector('[data-sort="asc"]').setAttribute("aria-pressed", sort === column);
    menu.querySelector('[data-sort="desc"]').setAttribute("aria-pressed", sort === "-" + column);
    menu.querySelector('[data-sort="clear"]').disabled = !sort;
    renderOptions();
    trigger.setAttribute("aria-expanded", "true");
    menu.showModal();
    const anchor = button.getBoundingClientRect();
    const width = menu.offsetWidth;
    const height = menu.offsetHeight;
    menu.style.left = Math.max(8, Math.min(anchor.left, innerWidth - width - 8)) + "px";
    menu.style.top = Math.max(8, Math.min(anchor.bottom + 5, innerHeight - height - 8)) + "px";
    search.focus();
  });

  search.addEventListener("input", renderOptions);
  menu.querySelector("#column-all").addEventListener("click", () => {
    for (const option of items.querySelectorAll("input")) checked.add(option.value);
    renderOptions();
  });
  menu.querySelector("#column-none").addEventListener("click", () => {
    checked.clear();
    renderOptions();
  });
  menu.querySelector("#column-reset").addEventListener("click", () => navigateColumn(null));
  menu.querySelector("#column-cancel").addEventListener("click", () => menu.close());
  menu.querySelector("#column-apply").addEventListener("click", () => {
    const allChecked = candidates.every(([id]) => checked.has(id));
    navigateColumn(allChecked ? null : [...checked]);
  });
  for (const button of menu.querySelectorAll("[data-sort]")) {
    button.addEventListener("click", () => {
      const action = button.dataset.sort;
      if (action === "clear") page.searchParams.delete("sort");
      else page.searchParams.set("sort", action === "desc" ? "-" + column : column);
      location.assign(page);
    });
  }
  menu.addEventListener("click", (event) => {
    if (event.target !== menu) return;
    const bounds = menu.getBoundingClientRect();
    if (event.clientX < bounds.left || event.clientX > bounds.right ||
        event.clientY < bounds.top || event.clientY > bounds.bottom) menu.close();
  });
  menu.addEventListener("close", () => {
    trigger?.setAttribute("aria-expanded", "false");
    trigger?.focus();
  });
}

const preview = document.querySelector("#image-preview");
if (preview) {
  const enlarged = preview.querySelector("img");
  let opener;
  document.addEventListener("click", (event) => {
    const thumbnail = event.target.closest(".image-thumb");
    if (!thumbnail) return;
    opener = thumbnail;
    enlarged.src = thumbnail.querySelector("img").src;
    enlarged.alt = thumbnail.dataset.imageTitle;
    preview.showModal();
  });
  preview.addEventListener("click", (event) => {
    if (event.target === preview) preview.close();
  });
  preview.addEventListener("close", () => {
    enlarged.removeAttribute("src");
    opener?.focus();
  });
}
