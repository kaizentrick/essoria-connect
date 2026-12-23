const authorize = document.getElementById("authorize");
if (authorize) {
  const form = authorize.form;
  const options = [
    ...form.querySelectorAll('input[name="number"],input[name="channel"]'),
  ];
  const all = document.getElementById("select-all");
  if (all) {
    all.closest("label").hidden = false;
    all.addEventListener("change", () => {
      for (const option of options) option.checked = all.checked;
    });
  }
  function updateSelection() {
    const checked = options.filter((option) => option.checked);
    authorize.disabled = !checked.length;
    if (all) {
      all.checked = checked.length === options.length;
      all.indeterminate = checked.length > 0 && !all.checked;
    }
    for (const [option, permission] of [
      ["number", "send"],
      ["channel", "reply"],
      ["history", "history"],
    ]) {
      const box = form.elements.namedItem(permission);
      if (!box) continue;
      box.disabled = !checked.some((input) =>
        option === "history"
          ? input.dataset.history === "yes"
          : input.name === option,
      );
      if (box.disabled) box.checked = false;
    }
  }
  form.addEventListener("change", updateSelection);
  window.addEventListener("pageshow", updateSelection);
  updateSelection();
}
