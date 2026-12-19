/* 浅色 / 深色双主题：首次跟随系统偏好，手动选择保存在本机 localStorage。只改外观，不读写业务数据。 */
(function () {
  'use strict';
  var KEY = 'jianganjishi-theme';
  var root = document.documentElement;
  var mq = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;
  function stored() {
    try { var v = localStorage.getItem(KEY); return v === 'light' || v === 'dark' ? v : null; } catch (e) { return null; }
  }
  function label() {
    var dark = root.dataset.theme === 'dark';
    var list = document.querySelectorAll('[data-theme-toggle]');
    for (var i = 0; i < list.length; i++) {
      var b = list[i];
      b.textContent = dark ? '☀ 浅色' : '☾ 深色';
      b.setAttribute('aria-label', dark ? '切换到浅色主题' : '切换到深色主题');
      b.title = dark ? '切换到浅色主题' : '切换到深色主题';
    }
  }
  function set(mode, save) {
    root.dataset.theme = mode;
    if (save) { try { localStorage.setItem(KEY, mode); } catch (e) {} }
    label();
  }
  set(stored() || (mq && mq.matches ? 'dark' : 'light'), false);
  if (mq && mq.addEventListener) mq.addEventListener('change', function (e) { if (!stored()) set(e.matches ? 'dark' : 'light', false); });
  document.addEventListener('click', function (e) {
    var t = e.target && e.target.closest ? e.target.closest('[data-theme-toggle]') : null;
    if (!t) return;
    e.preventDefault();
    set(root.dataset.theme === 'dark' ? 'light' : 'dark', true);
  });
  document.addEventListener('DOMContentLoaded', label);
})();