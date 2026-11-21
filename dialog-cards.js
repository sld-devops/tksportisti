// Every dialog form gets the same look: its fields sit in one glass card and the
// buttons below it (owner, 2026-11-21 - one style for all dialogs). The children
// are MOVED, not copied, so ids, listeners and the date-picker keep working. The
// edit-training dialog and the log dialog build their own cards (index.html / app.js).
document.querySelectorAll("dialog.session-dialog form").forEach((form) => {
  if (form.closest("#editPlanDialog, #logDialog")) return;
  const actions = form.querySelector(":scope > .dialog-actions");
  if (!actions) return;
  const kids = [...form.children].filter((k) => k !== actions);
  if (!kids.length) return;
  const card = document.createElement("div");
  card.className = "dlg-card";
  form.insertBefore(card, kids[0]);
  kids.forEach((k) => card.appendChild(k));
});
