'use strict';

(function () {
  var reload = document.getElementById('maintenanceReload');
  if (reload) reload.addEventListener('click', function () { location.reload(); });

  var token = localStorage.getItem('aurora_token');
  if (!token) return;
  fetch('/api/bootstrap', { headers: { Authorization: 'Bearer ' + token } })
    .then(function (r) { return r.ok ? r.json() : null; })
    .then(function (d) { if (d && d.me && d.me.role === 'admin') location.replace('/?admin=1'); })
    .catch(function () {});
})();
