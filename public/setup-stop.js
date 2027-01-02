const token = location.hash.slice(1);
history.replaceState(null, "", location.pathname + location.search);
const button = document.querySelector("button");
const notice = document.getElementById("form-status");
if (!/^[\w-]{43}$/.test(token)) {
  notice.textContent = notice.dataset.error;
} else {
  button.disabled = false;
  button.onclick = async () => {
    button.disabled = true;
    const response = await fetch("/api/app/setup-help/stop", {
      method: "POST",
      credentials: "omit",
      redirect: "error",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token }),
    }).catch(() => null);
    if (response?.status === 204) {
      button.hidden = true;
      notice.textContent = notice.dataset.done;
    } else {
      button.disabled = false;
      notice.textContent = notice.dataset.error;
    }
  };
}
