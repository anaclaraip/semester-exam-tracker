/* Realm — start-up. Loaded after every module, so the first render can use all of them. */

(function boot() {
  const ls = state.lastSeen;
  if (ls && ls.date < todayStr() && ls.pending > 0) ui.missed = { count: ls.pending, date: ls.date };
  // Data saved by an older version was upgraded in memory by normalizeState(): save it now.
  if (state.migratedFrom) persist();
  const v = location.hash.slice(1);
  ui.view = VIEWS.includes(v) ? v : "today";
  render();
})();

/* Another tab saved: load its data, so two open tabs never overwrite each other's progress.
 * An open session keeps going on the reloaded objects. */
window.addEventListener("storage", (e) => {
  if (e.key !== STORE_KEY || !e.newValue) return;
  try {
    state = normalizeState(JSON.parse(e.newValue));
  } catch (err) {
    return;
  }
  const s = ui.session;
  if (s) {
    const subject = subjectById(s.subject.id);
    if (subject) {
      s.subject = subject;
      if (s.topic) s.topic = subject.topics.find((t) => t.id === s.topic.id) || s.topic;
      s.topics = s.topics.map((x) => subject.topics.find((t) => t.id === x.id) || x);
    }
  }
  render();
  toast("Updated with changes made in another Realm tab.");
});
