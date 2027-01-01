// Simple vanilla JS dashboard - no build step, no framework needed.

const API_BASE = "/api";

async function fetchJSON(url, options = {}) {
  const res = await fetch(url, options);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const message = Array.isArray(data.detail)
      ? data.detail.join(", ")
      : data.detail || "Request failed";
    throw new Error(message);
  }
  return data;
}

function formatCurrency(amount, currency = "INR") {
  return new Intl.NumberFormat("en-IN", { style: "currency", currency }).format(amount);
}

// Treat user input and API responses as text, never executable markup.
function escapeHTML(value) {
  return String(value).replace(/[&<>"\x27]/g, (char) => ({"&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "\x27": "&#39;"})[char]);
}

function formatDate(isoString) {
  const d = new Date(isoString);
  return d.toLocaleString();
}

function randomIdempotencyKey() {
  return "PAY-" + Math.random().toString(36).slice(2, 10).toUpperCase();
}

function filterTransactions(items, query) {
  const term = query.trim().toLowerCase();
  if (!term) return items;
  return items.filter((item) =>
    [item.transaction_id, item.order_id, item.selected_psp].some(
      value => String(value ?? "").toLowerCase().includes(term)
    )
  );
}

function setBusy(button, busy, label, idleLabel) {
  button.disabled = busy;
  button.setAttribute("aria-busy", String(busy));
  button.textContent = busy ? label : idleLabel;
}

function reveal(container) {
  container.classList.remove("content-reveal");
  void container.offsetWidth;
  container.classList.add("content-reveal");
}

// Each panel reports completion or error when its real API request settles.
async function loadPanel(id, errorId, loader) {
  const container = document.getElementById(id);
  const status = document.getElementById(errorId);
  container.setAttribute("aria-busy", "true");
  try {
    await loader();
    status.hidden = true;
    status.textContent = "";
    reveal(container);
  } catch (error) {
    status.hidden = false;
    status.textContent = "Could not load this section: " + error.message;
    container.querySelectorAll(".placeholder").forEach(element => element.remove());
  } finally {
    container.setAttribute("aria-busy", "false");
  }
}

// ---- summary cards -----------------------------------------------------

async function loadSummary() {
  return loadPanel("summary-cards", "summary-error", async () => {
    const summary = await fetchJSON(`${API_BASE}/analytics/summary`);
    document.getElementById("stat-total").textContent = summary.total_transactions;
    document.getElementById("stat-success").textContent = summary.successful_transactions;
    document.getElementById("stat-failed").textContent = summary.failed_transactions;
    document.getElementById("stat-rate").textContent = summary.success_rate + "%";
    document.getElementById("stat-amount").textContent = Object.entries(summary.amounts_by_currency).map(([currency, amount]) => formatCurrency(amount, currency)).join(" / ") || "—";
    document.getElementById("stat-latency").textContent =
      Math.round(summary.average_latency_ms) + " ms";
  });
}

// ---- PSP performance -----------------------------------------------------

async function loadPSPPerformance() {
  return loadPanel("psp-performance", "performance-error", async () => {
    const psps = await fetchJSON(`${API_BASE}/analytics/psps`);
    const container = document.getElementById("psp-performance");
    container.innerHTML = "";

    psps.forEach((psp) => {
      const card = document.createElement("div");
      card.className = "card";
      card.innerHTML = `
        <span class="card-label">${escapeHTML(psp.name)} ${psp.is_active ? "" : "(inactive)"}</span>
        <span class="card-value">${
          psp.observed_success_rate !== null ? psp.observed_success_rate + "%" : "-"
        }</span>
        <span class="hint">${psp.total_transactions_handled} txns · ${psp.failures} failed · configured ${(
        psp.configured_success_rate * 100
      ).toFixed(0)}% / ${psp.configured_avg_latency_ms}ms</span>
      `;
      container.appendChild(card);
    });
  });
}

// ---- PSP config panel -----------------------------------------------------

async function loadPSPConfig() {
  return loadPanel("psp-config-list", "config-error", async () => {
    const psps = await fetchJSON(`${API_BASE}/psps`);
    const container = document.getElementById("psp-config-list");
    container.innerHTML = "";

    psps.forEach((psp) => {
      const row = document.createElement("div");
      row.className = "psp-config-row";
      row.innerHTML = `
        <span class="psp-name">${escapeHTML(psp.name)}</span>
        <label>
          Success rate
          <input type="number" min="0" max="1" step="0.01" value="${psp.success_rate}" data-field="success_rate" />
        </label>
        <label>
          Latency (ms)
          <input type="number" min="1" max="10000" step="1" value="${psp.avg_latency_ms}" data-field="avg_latency_ms" />
        </label>
        <label class="switch-label">
          <input class="switch-input" type="checkbox" ${psp.is_active ? "checked" : ""} data-field="is_active" />
          <span class="switch-track" aria-hidden="true"></span>
          Active
        </label>
        <button class="small-btn progress-button" data-action="save">Save</button>
      `;

      const save = row.querySelector('[data-action="save"]');
      save.addEventListener("click", async () => {
        const successRateInput = row.querySelector('[data-field="success_rate"]');
        const latencyInput = row.querySelector('[data-field="avg_latency_ms"]');
        const activeInput = row.querySelector('[data-field="is_active"]');

        setBusy(save, true, "Saving…", "Save");
        try {
          await fetchJSON(`${API_BASE}/psps/${encodeURIComponent(psp.name)}`, {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              success_rate: parseFloat(successRateInput.value),
              avg_latency_ms: parseInt(latencyInput.value, 10),
              is_active: activeInput.checked,
            }),
          });
          await loadPSPPerformance();
        } catch (err) {
          alert("Failed to update PSP: " + err.message);
        } finally {
          setBusy(save, false, "Saving…", "Save");
        }
      });

      container.appendChild(row);
    });
  });
}

// ---- transaction table -----------------------------------------------------

let transactionCache = [];
let historyRequest = 0;
let historyReady = false;

async function loadTransactions() {
  const table = document.getElementById("transactions-table");
  const note = document.getElementById("history-status");
  const refresh = document.getElementById("refresh-btn");
  const request = ++historyRequest;
  historyReady = false;
  table.setAttribute("aria-busy", "true");
  setBusy(refresh, true, "Refreshing…", "Refresh");
  note.textContent = "Loading transaction history…";
  const status = document.getElementById("filter-status").value;
  const url = new URL(`${API_BASE}/payments`, window.location.origin);
  if (status) url.searchParams.set("status", status);

  try {
    const transactions = await fetchJSON(url);
    if (request !== historyRequest) return;
    transactionCache = transactions;
    historyReady = true;
    renderTransactions(true);
  } catch (error) {
    if (request !== historyRequest) return;
    note.textContent = "Could not refresh history: " + error.message;
    document.getElementById("transactions-body").querySelectorAll(".placeholder").forEach(element => element.closest("tr").remove());
  } finally {
    if (request === historyRequest) {
      table.setAttribute("aria-busy", "false");
      setBusy(refresh, false, "Refreshing…", "Refresh");
    }
  }
}

function renderTransactions(animate = false) {
  if (!historyReady) return;
  const query = document.getElementById("transaction-query").value;
  const transactions = filterTransactions(transactionCache, query);
  document.getElementById("history-status").textContent = transactions.length === 0
    ? "No matching transactions."
    : `${transactions.length} of ${transactionCache.length} transactions`;
  const tbody = document.getElementById("transactions-body");
  tbody.innerHTML = "";

  transactions.forEach((txn) => {
    const tr = document.createElement("tr");
    tr.innerHTML = `
      <td>${escapeHTML(txn.transaction_id)}</td>
      <td>${escapeHTML(txn.order_id)}</td>
      <td>${formatCurrency(txn.amount, txn.currency)}</td>
      <td>${escapeHTML(txn.selected_psp || "-")}</td>
      <td><span class="status-badge status-${escapeHTML(txn.status)}">${escapeHTML(txn.status)}</span></td>
      <td>${txn.retry_count}</td>
      <td>${formatDate(txn.created_at)}</td>
    `;
    tbody.appendChild(tr);
  });
  if (animate) reveal(tbody);
}

// ---- payment form -----------------------------------------------------

document.getElementById("generate-key-btn").addEventListener("click", () => {
  document.getElementById("idempotency_key").value = randomIdempotencyKey();
});

document.getElementById("payment-form").addEventListener("submit", async (e) => {
  e.preventDefault();

  const submitBtn = document.getElementById("submit-btn");
  let paymentAccepted = false;
  const resultBox = document.getElementById("payment-result");
  if (submitBtn.disabled) return;
  setBusy(submitBtn, true, "Processing simulation…", "Process Payment");

  const payload = {
    customer_id: document.getElementById("customer_id").value,
    order_id: document.getElementById("order_id").value,
    amount: parseFloat(document.getElementById("amount").value),
    currency: document.getElementById("currency").value,
    payment_method: document.getElementById("payment_method").value,
    idempotency_key: document.getElementById("idempotency_key").value,
  };

  try {
    const txn = await fetchJSON(`${API_BASE}/payments`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });

    paymentAccepted = true;
    resultBox.classList.remove("hidden");
    resultBox.innerHTML = `
      <div class="row"><span>Transaction ID</span><strong>${escapeHTML(txn.transaction_id)}</strong></div>
      <div class="row"><span>Status</span><strong>${escapeHTML(txn.status)}</strong></div>
      <div class="row"><span>Selected PSP</span><strong>${escapeHTML(txn.selected_psp || "-")}</strong></div>
      <div class="row"><span>Retry Count</span><strong>${txn.retry_count}</strong></div>
      <div class="row"><span>Processing Time</span><strong>${txn.processing_time_ms} ms</strong></div>
    `;

    await Promise.all([loadSummary(), loadPSPPerformance(), loadTransactions()]);
  } catch (err) {
    resultBox.classList.remove("hidden");
    resultBox.innerHTML = `<div class="row"><span>Error</span><strong>${escapeHTML(err.message)}</strong></div>`;
  } finally {
    setBusy(submitBtn, false, "Processing simulation…", "Process Payment");
    // Keep the key after a network/API failure so the same request can be retried.
    if (paymentAccepted) document.getElementById("idempotency_key").value = randomIdempotencyKey();
  }
});

document.getElementById("refresh-btn").addEventListener("click", loadTransactions);
document.getElementById("filter-status").addEventListener("change", loadTransactions);
document.getElementById("transaction-query").addEventListener("input", () => renderTransactions());

// Move the label only; the Generate control's hit target remains stable.
const generateButton = document.getElementById("generate-key-btn");
const generateLabel = document.createElement("span");
generateLabel.textContent = generateButton.textContent;
generateButton.replaceChildren(generateLabel);
generateButton.classList.add("magnetic-label");
generateButton.addEventListener("pointermove", (event) => {
  if (event.pointerType !== "mouse" || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const rect = generateButton.getBoundingClientRect();
  generateLabel.style.setProperty("--mx", Math.max(-3, Math.min(3, (event.clientX - rect.left - rect.width / 2) * .08)) + "px");
  generateLabel.style.setProperty("--my", Math.max(-2, Math.min(2, (event.clientY - rect.top - rect.height / 2) * .15)) + "px");
});
generateButton.addEventListener("pointerleave", () => {
  generateLabel.style.removeProperty("--mx");
  generateLabel.style.removeProperty("--my");
});

// ---- initial load -----------------------------------------------------

document.getElementById("order_id").value = "ORD" + Math.floor(1000 + Math.random() * 9000);
document.getElementById("idempotency_key").value = randomIdempotencyKey();

loadSummary();
loadPSPPerformance();
loadPSPConfig();
loadTransactions();
