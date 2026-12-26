(() => {
  const calculator = document.querySelector(".plan-calculator");
  if (calculator) {
    const input = calculator.querySelector("input");
    const output = calculator.querySelector("output");
    const update = () => {
      const count = input.valueAsNumber,
        valid = Number.isInteger(count) && input.validity.valid;
      const cents =
        Number(calculator.dataset.base) +
        (count - 1) * Number(calculator.dataset.extra);
      output.textContent = valid
        ? "USD " +
          (cents / 100).toLocaleString("es-MX", {
            minimumFractionDigits: cents % 100 === 0 ? 0 : 2,
          }) +
          " al mes"
        : "Elige una cantidad válida";
      for (const btn of calculator.querySelectorAll("button")) {
        btn.disabled =
          valid &&
          (btn.dataset.delta === "-1"
            ? count <= 1
            : count >= Number(input.max));
      }
    };
    for (const btn of calculator.querySelectorAll("button"))
      btn.onclick = () => {
        if (!input.value || !input.validity.valid) input.value = "1";
        else if (btn.dataset.delta === "1") input.stepUp();
        else input.stepDown();
        update();
      };
    input.addEventListener("input", update);
    update();
  }
  const menus = document.querySelectorAll(".topbar details");
  function closeMenus(event) {
    for (const menu of menus) {
      if (!menu.open) continue;
      if (event.key === "Escape") menu.querySelector("summary").focus();
      else if (
        menu.contains(event.target) &&
        (event.type !== "click" || !event.target.closest("a"))
      )
        continue;
      menu.open = false;
    }
  }
  document.addEventListener("click", closeMenus);
  document.addEventListener("focusin", closeMenus);
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") closeMenus(e);
  });
  const choices = document.querySelector(".scenarios, .tour-choices");
  if (choices) {
    const scenes = document.querySelectorAll(".scene, .tour-case");
    const buttons = [...choices.querySelectorAll("button")];
    const select = (index) => {
      scenes.forEach((scene, i) => {
        scene.hidden = i !== index;
        buttons[i].setAttribute("aria-pressed", String(i === index));
      });
    };
    buttons.forEach((button, i) => {
      button.onclick = () => select(i);
      button.onanimationend = (event) => {
        if (event.animationName === "tour-progress")
          select((i + 1) % buttons.length);
      };
    });
    (choices.closest(".tour-bar") || choices).hidden = false;
  }
  const toggle = document.querySelector(".motion-toggle");
  if (toggle) {
    toggle.hidden = false;
    toggle.onclick = () => {
      const paused = document.body.toggleAttribute("data-paused");
      toggle.setAttribute(
        "aria-label",
        paused ? "Reanudar animación" : "Pausar animación",
      );
    };
  }

  // Content is visible by default. Only elements entering the viewport animate.
  const preference = matchMedia("(prefers-reduced-motion: reduce)");
  const art = document.querySelector(".art");
  const steps = [...document.querySelectorAll(".steps li:not(:last-child)")];
  const active = new Set();
  const reveal =
    "IntersectionObserver" in window &&
    new IntersectionObserver(
      (entries) => {
        for (const { target, isIntersecting } of entries) {
          if (!isIntersecting) continue;
          reveal.unobserve(target);
          target.classList.add("visible");
          if (preference.matches || !target.animate) continue;
          const animation = target.animate(
            [
              { opacity: 0.18, transform: "translateY(30px)" },
              { opacity: 1, transform: "none" },
            ],
            { duration: 660, easing: "cubic-bezier(.2,.75,.25,1)" },
          );
          active.add(animation);
          animation.onfinish = () => active.delete(animation);
        }
      },
      { rootMargin: "0px 0px -3% 0px" },
    );
  if (reveal)
    document
      .querySelectorAll("[data-enter]")
      .forEach((el) => reveal.observe(el));

  if (!art && !steps.length) return;
  // Keep the drawing and its ports aligned. The lighter tiles drift further
  // than the stack as it leaves the viewport.
  const layers = [
    [".core", 18],
    [".wa", -32],
    [".gm", 38],
    [".cl", -21],
    [".gpt", 28],
  ].map(([key, distance]) => [art?.querySelector(key), distance]);
  const clamp = (n) => Math.min(1, Math.max(0, n));
  let frame;
  function draw() {
    frame = 0;
    const box = art?.getBoundingClientRect();
    const progress = steps.map((el) => {
      const bounds = el.getBoundingClientRect();
      return clamp((innerHeight * 0.63 - bounds.top - 22) / bounds.height);
    });
    if (box?.bottom > 0) {
      const distance = clamp((90 - box.top) / box.height);
      for (const [layer, offset] of layers)
        layer.style.setProperty("--drift", distance * offset + "px");
    }
    steps.forEach((el, i) => el.style.setProperty("--progress", progress[i]));
  }
  function queueDraw() {
    if (!frame) frame = requestAnimationFrame(draw);
  }
  function updateMotion() {
    if (preference.matches) {
      removeEventListener("scroll", queueDraw);
      removeEventListener("resize", queueDraw);
      cancelAnimationFrame(frame);
      frame = 0;
      active.forEach((animation) => animation.cancel());
      active.clear();
      layers.forEach(([el]) => el?.style.removeProperty("--drift"));
      steps.forEach((el) => el.style.removeProperty("--progress"));
    } else {
      addEventListener("scroll", queueDraw, { passive: true });
      addEventListener("resize", queueDraw);
      queueDraw();
    }
  }
  updateMotion();
  preference.addEventListener("change", updateMotion);
})();
