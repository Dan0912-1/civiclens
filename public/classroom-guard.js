// /classroom arrives with the signed-out introduction already in its HTML.
// Someone with a saved sign-in or joined classes would see it flash before
// their classes load, so they get "Loading classrooms..." instead and no
// sign-in buttons. Loaded in <head>, before the page draws; the styles are in
// scripts/prerender.mjs. Same question as mayHaveClasses() in
// src/pages/TeacherDashboard.jsx.
try {
  for (var i = 0; i < localStorage.length; i++) {
    var key = localStorage.key(i)
    if (/^sb-.*-auth-token$/.test(key) || (key === 'ck_joined_classrooms' && localStorage.getItem(key).length > 2)) {
      document.documentElement.classList.add('ck-has-classes')
    }
  }
} catch (e) { /* storage blocked: show the introduction */ }
